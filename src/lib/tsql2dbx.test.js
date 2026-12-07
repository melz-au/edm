import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildUcScript, databricksType, defaultTargets, tableMapper, translateTsql } from './tsql2dbx.js';
import { parseDtsx } from './dtsx.js';

const fed = tableMapper({ '*': { catalog: 'sales_fed', schema: '' } });
const rules = (r) => r.changes.map((c) => c.rule);

test('queries: names, hints, functions, TOP, concatenation and parameters', () => {
  const r = translateTsql(
    "SELECT TOP 10 [o].[OrderID], ISNULL(c.Name, N'(none)') + ' - ' + c.City AS Label, CONVERT(varchar(8), o.OrderDate, 112) AS Ymd, " +
      'DATEADD(dd, -7, GETDATE()) AS WeekAgo, LEN(c.Name) n, CAST(o.Total AS money) t ' +
      'FROM dbo.Orders o WITH (NOLOCK) JOIN [Sales].[dbo].[Customers] c ON c.CustomerID = o.CustomerID ' +
      'WHERE o.Status = @status ORDER BY o.OrderDate DESC OPTION (RECOMPILE)',
    { mapTable: fed },
  );
  assert.equal(
    r.sql,
    "SELECT `o`.`OrderID`, coalesce(c.Name, '(none)') || ' - ' || c.City AS Label, date_format(o.OrderDate, 'yyyyMMdd') AS Ymd, " +
      'dateadd(DAY, -7, current_timestamp()) AS WeekAgo, length(c.Name) n, cast(o.Total AS DECIMAL(19,4)) t ' +
      'FROM `sales_fed`.`dbo`.`orders` o JOIN `sales_fed`.`dbo`.`customers` c ON c.CustomerID = o.CustomerID ' +
      'WHERE o.Status = :status ORDER BY o.OrderDate DESC\nLIMIT 10',
  );
  assert.ok(rules(r).includes('TOP n → LIMIT n'));
  assert.ok(rules(r).includes('Removed table hints'));
  assert.equal(r.changes.find((c) => c.rule.startsWith('Mapped table')).count, 1);
  assert.deepEqual(r.review, []);
});

test('string literals and comments are never changed', () => {
  const sql = "SELECT 'GETDATE() + [x] WITH (NOLOCK)' AS t -- TOP 5 ISNULL(a)\n/* DATEADD(dd,1,x) */ FROM t";
  const r = translateTsql(sql);
  assert.equal(r.sql, sql);
  assert.deepEqual(r.changes, []);
});

test('CREATE TABLE: types, identity, keys and SQL Server options', () => {
  const r = translateTsql(
    `IF OBJECT_ID('dbo.OrderLine') IS NULL
CREATE TABLE [dbo].[OrderLine] (
  [LineID] int IDENTITY(1,1) NOT NULL,
  OrderID int NOT NULL,
  ProductID int NULL CONSTRAINT FK_P REFERENCES dbo.Product (ProductID),
  Qty decimal(9,2) NULL CHECK (Qty > 0),
  Note nvarchar(max) COLLATE Latin1_General_CI_AS NULL,
  CreatedAt datetime2 NOT NULL DEFAULT (GETDATE()),
  CONSTRAINT PK_OrderLine PRIMARY KEY CLUSTERED (LineID ASC),
  CONSTRAINT UQ_Line UNIQUE (OrderID, ProductID),
  CONSTRAINT FK_O FOREIGN KEY (OrderID) REFERENCES dbo.Orders (OrderID) ON DELETE CASCADE
) ON [PRIMARY]`,
    { mapTable: tableMapper({ '*': { catalog: 'main', schema: 'sales' } }) },
  );
  assert.equal(
    r.sql,
    `CREATE TABLE IF NOT EXISTS \`main\`.\`sales\`.\`orderline\` (
  \`LineID\` BIGINT GENERATED ALWAYS AS IDENTITY NOT NULL,
  OrderID INT NOT NULL,
  ProductID INT,
  Qty DECIMAL(9,2),
  Note STRING,
  CreatedAt TIMESTAMP NOT NULL DEFAULT (current_timestamp()),
  CONSTRAINT PK_OrderLine PRIMARY KEY (LineID),
  CONSTRAINT \`fk_orderline_productid\` FOREIGN KEY (ProductID) REFERENCES \`main\`.\`sales\`.\`product\` (ProductID),
  CONSTRAINT FK_O FOREIGN KEY (OrderID) REFERENCES \`main\`.\`sales\`.\`orders\` (OrderID)
)`,
  );
  assert.deepEqual(r.review.map((x) => x.rule).sort(), ['CHECK', 'Column defaults', 'ON DELETE / ON UPDATE', 'UNIQUE']);
  assert.ok(r.changes.some((c) => c.rule === 'IDENTITY → BIGINT GENERATED ALWAYS AS IDENTITY' && /widened from INT/.test(c.detail)));
  assert.equal(databricksType('nvarchar', ['50']), 'STRING');
  assert.equal(databricksType('decimal', ['18', '2']), 'DECIMAL(18,2)');
});

test('what it leaves for a person is reported, not guessed', () => {
  const flags = (sql) => translateTsql(sql).review.map((x) => x.rule);
  assert.ok(flags('UPDATE t SET a = s.a FROM t JOIN s ON s.id = t.id').includes('UPDATE ... FROM'));
  assert.ok(flags('SELECT * INTO #tmp FROM t').includes('Temporary tables'));
  assert.ok(flags('EXEC dbo.LoadSales @Day = 1').includes('Stored procedures'));
  assert.ok(flags('SELECT * FROM a CROSS APPLY f(a.x)').includes('APPLY'));
  assert.ok(flags("SELECT CONVERT(varchar(10), d, 999) FROM t").some((r) => r.startsWith('CONVERT style')));
  const sub = translateTsql('SELECT * FROM (SELECT TOP 5 * FROM t ORDER BY x) q');
  assert.ok(sub.review.some((x) => x.rule === 'TOP') && /TOP 5/.test(sub.sql), 'TOP in a subquery is left alone');
  const vars = translateTsql('DECLARE @d date = GETDATE(); SELECT * FROM t WHERE d > @d');
  assert.ok(vars.review.some((x) => x.rule === 'Variables'));
  assert.match(vars.sql, /@d/, 'variables are not turned into parameter markers');
});

test('the sample package becomes views, translated SQL and an INSERT per destination', () => {
  const { source } = parseDtsx(fs.readFileSync(new URL('../../sample-data/ssis/LoadWorkOrders.dtsx', import.meta.url), 'utf8'));
  const targets = defaultTargets(source, { catalog: 'main', schema: 'water_dw' });
  assert.deepEqual(targets, { Maximo: { catalog: 'maximo', schema: '' }, Warehouse: { catalog: 'main', schema: 'water_dw' } });
  const { script, items } = buildUcScript(source, { targets, viewsAt: { catalog: 'main', schema: 'ssis' }, now: new Date('2026-12-06') });
  assert.match(script, /^-- Databricks SQL for Unity Catalog, converted from SSIS package LoadWorkOrders by ERD Explorer on 2026-12-06\./);
  assert.match(script, /DELETE FROM `main`\.`water_dw`\.`workorder` WHERE LoadDate < dateadd\(DAY, -30, current_timestamp\(\)\);/);
  assert.match(script, /CREATE TABLE IF NOT EXISTS `main`\.`water_dw`\.`dimsite`/);
  assert.match(script, /CREATE OR REPLACE VIEW `main`\.`ssis`\.`v_work_orders` AS\nSELECT w\.WONUM, w\.ASSETNUM, w\.SITEID, w\.REPORTDATE, COALESCE\(w\.ACTLABCOST, 0\) AS ACTLABCOST\nFROM `maximo`\.`dbo`\.`workorder` w/);
  assert.match(script, /-- REVIEW: At run time an SSIS expression replaces this query/);
  assert.equal(items.find((i) => i.kind === 'Source query').review[0].rule, 'Expression');
  assert.match(script, /CREATE OR REPLACE VIEW `main`\.`ssis`\.`v_lookup_asset` AS\nSELECT AssetKey, AssetNum FROM `main`\.`water_dw`\.`dimasset`;/);
  assert.ok(script.includes([
    'INSERT INTO `main`.`water_dw`.`factworkorder` (`WorkOrderNumber`, `AssetKey`, `ReportDateKey`, `LabourCost`)',
    'SELECT',
    '  s.`WONUM` AS `WorkOrderNumber`,',
    '  l1.`AssetKey` AS `AssetKey`,',
    '  l2.`DateKey` AS `ReportDateKey`,',
    '  s.`ACTLABCOST` AS `LabourCost`',
    'FROM `main`.`ssis`.`v_work_orders` AS s',
    'LEFT JOIN `main`.`ssis`.`v_lookup_asset` AS l1 ON l1.`AssetNum` = s.`ASSETNUM`',
    'LEFT JOIN `main`.`ssis`.`v_lookup_date` AS l2 ON l2.`FullDate` = s.`REPORTDATE`;',
  ].join('\n')));
  assert.deepEqual(items.map((i) => i.kind), ['Execute SQL', 'Execute SQL', 'Source query', 'Lookup query', 'Lookup query']);
});

test('columns made by other components are left for review', () => {
  const pkg = `<DTS:Executable xmlns:DTS="www.microsoft.com/SqlServer/Dts" DTS:ExecutableType="Microsoft.Package" DTS:ObjectName="P">
    <DTS:Executables><DTS:Executable DTS:ExecutableType="Microsoft.Pipeline" DTS:ObjectName="F"><DTS:ObjectData><pipeline><components>
      <component componentClassID="Microsoft.OLEDBSource" name="Src"><properties><property name="OpenRowset">[dbo].[A]</property></properties>
        <outputs><output name="out"><outputColumns><outputColumn name="Id" dataType="i4" lineageId="L1"/></outputColumns></output></outputs></component>
      <component componentClassID="Microsoft.DerivedColumn" name="Add code"><outputs><output name="o"><outputColumns>
        <outputColumn name="Code" dataType="wstr" lineageId="L2"><properties><property name="FriendlyExpression">"A-" + (DT_WSTR,10)Id</property></properties></outputColumn>
      </outputColumns></output></outputs></component>
      <component componentClassID="Microsoft.OLEDBDestination" name="Dst"><properties><property name="OpenRowset">[dbo].[B]</property></properties>
        <inputs><input name="in"><inputColumns><inputColumn cachedName="Id" lineageId="L1"/><inputColumn cachedName="Code" lineageId="L2"/></inputColumns></input></inputs></component>
    </components></pipeline></DTS:ObjectData></DTS:Executable></DTS:Executables></DTS:Executable>`;
  const { source } = parseDtsx(pkg);
  const { script } = buildUcScript(source, { targets: { '*': { catalog: 'c', schema: 's' } } });
  assert.match(script, /CREATE OR REPLACE VIEW `v_src` AS\nSELECT \* FROM `c`\.`s`\.`a`;/);
  assert.match(script, /REVIEW: this data flow also has "Add code"/);
  assert.match(script, /  s\.`Id` AS `Id`,\n  NULL AS `Code` \/\* REVIEW: from "Add code": "A-" \+ \(DT_WSTR,10\)Id \*\//);
});
