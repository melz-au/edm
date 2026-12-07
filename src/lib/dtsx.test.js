import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyDtsxProposal, connectionParts, createTables, packageSqlScript, packageTableUses, tracePackages, dialectType, parseDtsx, proposeFromDtsx, safeName, selectColumns, sqlJoins, ssisType, tableName } from './dtsx.js';
import { applyProposals, emptyProposal } from './proposals.js';

const sample = fs.readFileSync(new URL('../../sample-data/ssis/LoadWorkOrders.dtsx', import.meta.url), 'utf8');

test('names, types and SQL helpers', () => {
  assert.deepEqual(tableName('[dbo].[Fact Sales]'), { name: 'Fact Sales', qualified: 'dbo.Fact Sales' });
  assert.equal(safeName('Fact Sales'), 'Fact_Sales');
  assert.equal(safeName('2024 data'), 't_2024_data');
  assert.equal(dialectType(ssisType({ dataType: 'wstr', length: '30' }), 'lakebase'), 'varchar(30)');
  assert.equal(dialectType(ssisType({ dataType: 'wstr', length: '30' }), 'uc'), 'STRING');
  assert.equal(dialectType(ssisType({ dataType: 'numeric', precision: '10', scale: '3' }), 'uc'), 'DECIMAL(10,3)');
  assert.equal(dialectType(ssisType({ dataType: 'dbTimeStamp2' }), 'lakebase'), 'timestamp');

  const sql = 'SELECT o.OrderID, c.Name AS CustomerName FROM dbo.Orders o INNER JOIN [dbo].[Customers] AS c ON c.CustomerID = o.CustomerID';
  assert.deepEqual([...selectColumns(sql)].map(([k, v]) => [k, v.table.name, v.column]), [['orderid', 'Orders', 'OrderID'], ['customername', 'Customers', 'Name']]);
  assert.deepEqual(sqlJoins(sql).map((j) => [j.left.table.name, j.left.column, j.right.table.name, j.right.column]), [['Customers', 'CustomerID', 'Orders', 'CustomerID']]);

  const [t] = createTables(`CREATE TABLE dbo.OrderLine (OrderID int NOT NULL, LineNo int NOT NULL, Qty decimal(9,2),
    ProductID int CONSTRAINT FK_P REFERENCES dbo.Product(ProductID), CONSTRAINT PK_OL PRIMARY KEY (OrderID, LineNo),
    FOREIGN KEY (OrderID) REFERENCES dbo.Orders (OrderID))`);
  assert.deepEqual(t.columns.map((c) => [c.name, c.type.base, c.pk, c.nullable]), [
    ['OrderID', 'int', true, false], ['LineNo', 'int', true, false], ['Qty', 'decimal', false, true], ['ProductID', 'int', false, true],
  ]);
  assert.deepEqual(t.foreignKeys.map((f) => `${f.column}>${f.references.table.name}.${f.references.column}`), ['ProductID>Product.ProductID', 'OrderID>Orders.OrderID']);
});

test('the sample package: entities, keys and relationships from SQL, sources, lookups and destinations', () => {
  const r = parseDtsx(sample);
  assert.equal(r.package, 'LoadWorkOrders');
  const byName = Object.fromEntries(r.entities.map((e) => [e.name, e]));
  assert.deepEqual(Object.keys(byName).sort(), ['ASSET', 'DimAsset', 'DimDate', 'DimSite', 'FactWorkOrder', 'WORKORDER']);
  assert.deepEqual(byName.FactWorkOrder.columns.map((c) => [c.name, c.type.base]), [
    ['WorkOrderKey', 'int'], ['WorkOrderNumber', 'string'], ['AssetKey', 'int'], ['ReportDateKey', 'int'], ['LabourCost', 'decimal'],
  ]);
  const pk = (n) => byName[n].columns.filter((c) => c.pk).map((c) => c.name);
  assert.deepEqual([pk('DimSite'), pk('DimAsset'), pk('DimDate'), pk('FactWorkOrder'), pk('WORKORDER')], [['SiteKey'], ['AssetKey'], ['DateKey'], ['WorkOrderKey'], []]);
  assert.deepEqual(byName.WORKORDER.columns.map((c) => c.name), ['ASSETNUM', 'SITEID', 'WONUM', 'REPORTDATE', 'ACTLABCOST'], 'source columns land on their own table');
  assert.deepEqual(byName.WORKORDER.columns[0].type, { base: 'string', length: 30 }, 'the declared type wins over the join guess');
  assert.deepEqual(byName.WORKORDER.columns.find((c) => c.name === 'ACTLABCOST').type, { base: 'decimal', precision: 18, scale: 2 }, 'COALESCE of one column keeps its type');
  assert.deepEqual(r.derivations.map((d) => [d.table, d.column, d.rule]), [['factworkorder', 'LabourCost', 'COALESCE(WORKORDER.ACTLABCOST, 0)']]);
  assert.deepEqual(r.relationships.map((x) => `${x.from.table}.${x.from.column}>${x.to.table}.${x.to.column}`), [
    'dimasset.SiteKey>dimsite.SiteKey',
    'workorder.ASSETNUM>asset.ASSETNUM',
    'factworkorder.AssetKey>dimasset.AssetKey',
    'factworkorder.ReportDateKey>dimdate.DateKey',
  ]);
  assert.match(r.relationships[1].via, /joined on ASSETNUM, SITEID/);
  assert.match(r.relationships[3].via, /lookup "Lookup date"/);
  assert.deepEqual(r.notes, ['1 script found; its code is under Package source and isn\'t used for the model.']);
});

test('proposing against a schema: existing tables are reused, the rest become entities with keys', () => {
  const model = { tables: [{ id: 'water.dimdate', name: 'dimdate', columns: [{ name: 'datekey', pk: true }] }], relationships: [] };
  const review = proposeFromDtsx(parseDtsx(sample), { source: 'lakebase', scope: 'water', model, proposal: emptyProposal() });
  const byName = Object.fromEntries(review.entities.map((e) => [e.name, e]));
  assert.equal(byName.dimdate.status, 'exists');
  assert.equal(byName.FactWorkOrder.status, 'new');
  assert.equal(byName.FactWorkOrder.columns.find((c) => c.name === 'LabourCost').type, 'numeric(18,2)');
  assert.equal(review.relationships.find((r) => r.to.name === 'dimdate').to.column, 'datekey', 'matched to the existing column');

  const all = (xs) => new Set(xs.map((x) => x.key));
  const next = applyDtsxProposal(emptyProposal(), 'water', review, { entities: all(review.entities), relationships: all(review.relationships) });
  assert.deepEqual(next.tables.map((t) => t.name).sort(), ['ASSET', 'DimAsset', 'DimSite', 'FactWorkOrder', 'WORKORDER']);
  const fact = next.tables.find((t) => t.name === 'FactWorkOrder');
  assert.deepEqual(fact.columns.filter((c) => c.references).map((c) => `${c.name}>${c.references.table}.${c.references.column}`), [
    'AssetKey>water.DimAsset.AssetKey', 'ReportDateKey>water.dimdate.datekey',
  ]);
  const merged = applyProposals(model, { source: 'lakebase', scope: 'water', proposal: next });
  assert.equal(merged.broken.length, 0);
  assert.equal(merged.model.relationships.filter((r) => r.proposed).length, 4);

  // A target table without the column gets a drawn relationship, not a broken key.
  const withAsset = { tables: [...model.tables, { id: 'water.asset', name: 'asset', columns: [{ name: 'asset_id', pk: true }] }], relationships: [] };
  const r2 = proposeFromDtsx(parseDtsx(sample), { source: 'lakebase', scope: 'water', model: withAsset, proposal: emptyProposal() });
  const n2 = applyDtsxProposal(emptyProposal(), 'water', r2, { entities: all(r2.entities), relationships: all(r2.relationships) });
  assert.equal(n2.tables.find((t) => t.name === 'WORKORDER').columns.find((c) => c.name === 'ASSETNUM').references, undefined);
  assert.deepEqual(n2.relationships.map((d) => [d.from.table, d.from.column, d.to.table, d.to.column, d.fromEnd, d.toEnd]), [
    ['water.WORKORDER', 'ASSETNUM', 'water.asset', null, 'many', 'one'],
  ]);
  assert.equal(applyProposals(withAsset, { source: 'lakebase', scope: 'water', proposal: n2 }).broken.length, 0);

  // Only some chosen: a relationship to an entity left out is dropped.
  const partial = applyDtsxProposal(emptyProposal(), 'water', review, {
    entities: new Set(review.entities.filter((e) => e.name === 'FactWorkOrder').map((e) => e.key)),
    relationships: all(review.relationships),
  });
  assert.deepEqual(partial.tables.map((t) => t.name), ['FactWorkOrder']);
  assert.deepEqual(partial.tables[0].columns.filter((c) => c.references).map((c) => c.name), ['ReportDateKey']);
});

test('older packages, SQL in variables and unreadable files', () => {
  const old = `<DTS:Executable xmlns:DTS="www.microsoft.com/SqlServer/Dts" DTS:ExecutableType="SSIS.Package.2" DTS:ObjectName="Old">
    <DTS:Executable DTS:ExecutableType="SSIS.Pipeline.2" DTS:ObjectName="Flow"><DTS:ObjectData><pipeline><components>
      <component id="1" componentClassID="{BCEFE59B-6819-47F7-A125-63753B33ABB7}" contactInfo="OLE DB Source;Microsoft Corporation" name="Src">
        <properties><property name="OpenRowsetVariable">User::Table</property></properties></component>
      <component id="2" componentClassID="{E2568105-9550-4F71-A638-B7FE42E66922}" contactInfo="OLE DB Destination;Microsoft Corporation" name="Dst">
        <properties><property name="OpenRowset">[dbo].[Target]</property></properties>
        <inputs><input id="3"><externalMetadataColumns><externalMetadataColumn id="4" name="TargetID" dataType="i4"/></externalMetadataColumns></input></inputs>
      </component></components></pipeline></DTS:ObjectData></DTS:Executable></DTS:Executable>`;
  const r = parseDtsx(old);
  assert.deepEqual(r.entities.map((e) => [e.name, e.columns.map((c) => `${c.name}${c.pk ? '*' : ''}`)]), [['Target', ['TargetID*']]]);
  assert.match(r.notes[0], /variable/);
  assert.throws(() => parseDtsx('<html><body>hi</body></html>'), /SSIS package/);
  assert.throws(() => parseDtsx('not xml <'), /readable|SSIS/);
});

test('package source: connections, queries, variables, expressions and scripts', () => {
  const { source } = parseDtsx(sample);
  assert.deepEqual(source.package.protection, 'Do not save sensitive data');
  assert.equal(source.package.encryptedAll, false);
  assert.deepEqual(source.connections.map((c) => [c.name, c.server, c.database]), [['Maximo', 'maximo-db', 'MAXIMO'], ['Warehouse', 'dw-db', 'WaterDW']]);
  assert.match(source.connections[1].connectionString, /Password=••••;/);
  assert.ok(!JSON.stringify(source).includes('NotARealPassword1'), 'no password leaves the parser');

  const byWhere = Object.fromEntries(source.queries.map((q) => [q.where, q]));
  const purge = byWhere['Execute SQL task "Purge staging"'];
  assert.equal(purge.connection, 'Warehouse', 'Execute SQL connections are found by DTSID');
  assert.equal(purge.variable, 'User::PurgeSql');
  assert.match(purge.sql, /^DELETE FROM stg\.WorkOrder/);
  const src = byWhere['"Work orders" in data flow "Load FactWorkOrder"'];
  assert.equal(src.kind, 'Source query');
  assert.equal(src.connection, 'Maximo');
  assert.match(src.expression, /@\[User::MinReportDate\]/, 'the run-time expression is attached');
  assert.equal(byWhere['"Lookup date" in data flow "Load FactWorkOrder"'].table, 'dbo.DimDate');
  assert.equal(byWhere['"FactWorkOrder" in data flow "Load FactWorkOrder"'].kind, 'Destination table');
  assert.deepEqual(source.queries.map((q) => q.kind), ['Execute SQL', 'Execute SQL', 'Source query', 'Lookup query', 'Lookup query', 'Destination table']);

  assert.deepEqual(source.variables.map((v) => [v.name, Boolean(v.expression)]), [['User::MinReportDate', true], ['User::PurgeSql', false]]);
  assert.deepEqual(source.expressions.map((x) => [x.where, x.property]), [['Load FactWorkOrder', '[Work orders].[SqlCommand]']]);
  assert.deepEqual(source.scripts.map((x) => [x.kind, x.where, x.language, x.files.map((f) => f.name)]), [['Script task', '"Log start"', 'CSharp', ['ScriptMain.cs']]]);
  assert.match(source.scripts[0].files[0].code, /FireInformation/);

  const script = packageSqlScript(source, { now: new Date('2026-12-06T00:00:00Z') });
  assert.match(script, /^-- SQL from SSIS package LoadWorkOrders\n-- Extracted by ERD Explorer on 2026-12-06/);
  assert.match(script, /-- =====  Execute SQL: Execute SQL task "Purge staging"\n-- Connection: Warehouse \(dw-db \/ WaterDW\)\n-- From variable User::PurgeSql\nDELETE FROM stg\.WorkOrder[^\n]*;\nGO/);
  assert.match(script, /-- At run time this is replaced by the expression:\n-- "SELECT w\.WONUM/);
  assert.match(script, /-- Table: dbo\.FactWorkOrder/);
  assert.equal((script.match(/^GO$/gm) ?? []).length, 5);
});

test('connection strings, script components, file and encrypted packages', () => {
  assert.deepEqual(connectionParts('Server=tcp:x.database.windows.net;Database=Sales;Uid=me;Pwd=secret;'), {
    server: 'tcp:x.database.windows.net', database: 'Sales', provider: null, connectionString: 'Server=tcp:x.database.windows.net;Database=Sales;Uid=me;Pwd=••••;',
  });
  const pkg = `<DTS:Executable xmlns:DTS="www.microsoft.com/SqlServer/Dts" DTS:ExecutableType="Microsoft.Package" DTS:ObjectName="P">
    <DTS:ConnectionManagers><DTS:ConnectionManager DTS:refId="Package.ConnectionManagers[Script]" DTS:CreationName="FILE" DTS:ObjectName="Script">
      <DTS:ObjectData><DTS:ConnectionManager DTS:ConnectionString="C:\\etl\\load.sql" /></DTS:ObjectData></DTS:ConnectionManager></DTS:ConnectionManagers>
    <DTS:Executables>
      <DTS:Executable DTS:ExecutableType="Microsoft.ExecuteSQLTask" DTS:ObjectName="Run file"><DTS:ObjectData>
        <SQLTask:SqlTaskData xmlns:SQLTask="www.microsoft.com/sqlserver/dts/tasks/sqltask" SQLTask:SqlStatementSourceType="FileConnection" SQLTask:SqlStatementSource="Script" />
      </DTS:ObjectData></DTS:Executable>
      <DTS:Executable DTS:ExecutableType="Microsoft.Pipeline" DTS:ObjectName="Flow"><DTS:ObjectData><pipeline><components>
        <component componentClassID="Microsoft.ManagedComponentHost" name="Clean names">
          <properties><property name="UserComponentTypeName">Microsoft.ScriptComponentHost</property><property name="ScriptLanguage">CSharp</property>
            <property name="SourceCode" isArray="true"><arrayElements arrayElementCount="4">
              <arrayElement dataType="System.String">main.cs</arrayElement><arrayElement dataType="System.String">public class ScriptMain { }</arrayElement>
              <arrayElement dataType="System.String">Properties\\AssemblyInfo.cs</arrayElement><arrayElement dataType="System.String">[assembly: x]</arrayElement>
            </arrayElements></property></properties>
        </component></components></pipeline></DTS:ObjectData></DTS:Executable>
    </DTS:Executables></DTS:Executable>`;
  const { source } = parseDtsx(pkg);
  assert.deepEqual(source.connections[0], { name: 'Script', type: 'FILE', file: 'C:\\etl\\load.sql', server: null, database: null, provider: null, connectionString: null });
  assert.match(source.queries[0].note, /read at run time from the file in connection "Script"/);
  assert.deepEqual(source.scripts.map((x) => [x.kind, x.language, x.files.map((f) => f.name)]), [['Script component', 'CSharp', ['main.cs']]]);

  const locked = parseDtsx(`<DTS:Executable xmlns:DTS="www.microsoft.com/SqlServer/Dts" DTS:ExecutableType="Microsoft.Package" DTS:ObjectName="L" DTS:ProtectionLevel="3"><EncryptedData>abc</EncryptedData></DTS:Executable>`);
  assert.equal(locked.source.package.encryptedAll, true);
  assert.match(locked.notes[0], /encrypted \(Encrypt all data with password\)/);
});

test('expression columns are derived, not put on the first table', () => {
  const pkg = `<DTS:Executable xmlns:DTS="www.microsoft.com/SqlServer/Dts" DTS:ExecutableType="Microsoft.Package" DTS:ObjectName="P"><DTS:Executables>
  <DTS:Executable DTS:ExecutableType="Microsoft.Pipeline" DTS:ObjectName="F"><DTS:ObjectData><pipeline><components>
    <component componentClassID="Microsoft.OLEDBSource" name="Src"><properties><property name="SqlCommand">SELECT c.CustomerID, COALESCE(c.MobilePhone, c.HomePhone, 'none') AS ContactPhone, FullName = c.FirstName + ' ' + c.LastName FROM dbo.Customer c LEFT JOIN dbo.Address a ON a.CustomerID = c.CustomerID</property></properties>
      <outputs><output name="out"><outputColumns><outputColumn name="CustomerID" dataType="i4" lineageId="L1"/><outputColumn name="ContactPhone" dataType="wstr" length="20" lineageId="L2"/><outputColumn name="FullName" dataType="wstr" lineageId="L3"/></outputColumns></output></outputs></component>
    <component componentClassID="Microsoft.DerivedColumn" name="Add code"><inputs><input><inputColumns><inputColumn cachedName="CustomerID" lineageId="L1"/></inputColumns></input></inputs><outputs><output name="o"><outputColumns>
        <outputColumn name="CustomerCode" dataType="wstr" lineageId="L4"><properties><property name="FriendlyExpression">"C-" + (DT_WSTR,10)[CustomerID]</property></properties></outputColumn></outputColumns></output></outputs></component>
    <component componentClassID="Microsoft.OLEDBDestination" name="Dst"><properties><property name="OpenRowset">[dbo].[DimCustomer]</property></properties>
      <inputs><input name="in"><inputColumns><inputColumn cachedName="CustomerID" lineageId="L1" externalMetadataColumnId="E1"/><inputColumn cachedName="ContactPhone" lineageId="L2" externalMetadataColumnId="E2"/><inputColumn cachedName="FullName" lineageId="L3" externalMetadataColumnId="E3"/><inputColumn cachedName="CustomerCode" lineageId="L4" externalMetadataColumnId="E4"/></inputColumns>
      <externalMetadataColumns><externalMetadataColumn refId="E1" name="CustomerID" dataType="i4"/><externalMetadataColumn refId="E2" name="ContactPhone" dataType="wstr" length="20"/><externalMetadataColumn refId="E3" name="FullName" dataType="wstr"/><externalMetadataColumn refId="E4" name="Code" dataType="wstr"/></externalMetadataColumns></input></inputs></component>
  </components></pipeline></DTS:ObjectData></DTS:Executable></DTS:Executables></DTS:Executable>`;
  const r = parseDtsx(pkg);
  const cols = (n) => r.entities.find((e) => e.name === n).columns.map((c) => c.name);
  assert.deepEqual(cols('Customer'), ['CustomerID', 'MobilePhone', 'HomePhone', 'FirstName', 'LastName'], 'the columns an expression reads, not the expression');
  assert.deepEqual(cols('DimCustomer'), ['CustomerID', 'ContactPhone', 'FullName', 'Code']);
  assert.deepEqual(r.derivations.map((d) => [d.table, d.column, d.rule, d.sources.map((x) => `${x.table}.${x.column}`)]), [
    ['dimcustomer', 'ContactPhone', "COALESCE(Customer.MobilePhone, Customer.HomePhone, 'none')", ['customer.MobilePhone', 'customer.HomePhone']],
    ['dimcustomer', 'FullName', "Customer.FirstName + ' ' + Customer.LastName", ['customer.FirstName', 'customer.LastName']],
    ['dimcustomer', 'Code', '"C-" + (DT_WSTR,10)[CustomerID]', ['customer.CustomerID']],
  ]);

  const review = proposeFromDtsx(r, { source: 'uc', scope: 'main.dw', model: { tables: [], relationships: [] }, proposal: emptyProposal() });
  const next = applyDtsxProposal(emptyProposal(), 'main.dw', review, { entities: new Set(review.entities.map((e) => e.key)), relationships: new Set() });
  assert.deepEqual(next.derivations['main.dw.DimCustomer'].ContactPhone, {
    rule: "COALESCE(Customer.MobilePhone, Customer.HomePhone, 'none')",
    sources: [{ table: 'main.dw.Customer', column: 'MobilePhone' }, { table: 'main.dw.Customer', column: 'HomePhone' }],
  });
  const onlyFact = applyDtsxProposal(emptyProposal(), 'main.dw', review, { entities: new Set(), relationships: new Set() });
  assert.deepEqual(onlyFact.derivations, {}, 'derivations of tables left out are not added');
});

test('tracing tables back to the package: what creates, writes, reads and looks them up', () => {
  const { source } = parseDtsx(sample);
  const uses = packageTableUses(source);
  const roles = (name) => uses.get(name).map((u) => u.role);
  assert.deepEqual(roles('factworkorder'), ['writes']);
  assert.deepEqual(roles('dimasset'), ['creates', 'looks up']);
  assert.deepEqual(roles('dimdate'), ['looks up']);
  assert.ok(roles('workorder').includes('reads'));
  const fact = uses.get('factworkorder')[0];
  assert.equal(source.queries[fact.query].kind, 'Destination table');
  assert.match(fact.where, /data flow/);

  const pkg = { id: 'p1', name: 'LoadWorkOrders', source };
  const other = { id: 'p2', name: 'Other', source: { queries: [{ kind: 'Execute SQL', where: 'Execute SQL task "Audit"', sql: 'INSERT INTO audit_log (t) SELECT name FROM FactWorkOrder; UPDATE x SET a = 1' }] } };
  // Matched by name, case-insensitively; packages that write it come first.
  const trace = tracePackages([other, pkg, { id: 'p3', name: 'No source' }], { name: 'factworkorder' });
  assert.deepEqual(trace.map((t) => t.package.id), ['p1', 'p2']);
  assert.deepEqual(trace[1].uses.map((u) => u.role), ['reads']);
  assert.deepEqual(tracePackages([other], { name: 'audit_log' })[0].uses.map((u) => u.role), ['writes']);
  assert.deepEqual(tracePackages([other], { name: 'nothing' }), []);
});

test('package SQL: CREATE, INSERT, MERGE, SELECT INTO, DELETE and TRUNCATE are writes; temp tables are skipped', () => {
  const source = {
    queries: [
      {
        kind: 'Execute SQL',
        where: 'Execute SQL task "T"',
        sql: `CREATE TABLE dbo.stage (id int);
              -- INSERT INTO commented_out
              MERGE INTO [dbo].[Target] AS t USING dbo.stage s ON t.id = s.id WHEN MATCHED THEN UPDATE SET t.v = s.v;
              SELECT * INTO #tmp FROM src.a JOIN src.b ON a.id = b.id;
              DELETE FROM old_rows; TRUNCATE TABLE scratch;`,
      },
    ],
  };
  const uses = packageTableUses(source);
  const role = (n) => uses.get(n)?.map((u) => u.role);
  assert.deepEqual(role('stage'), ['creates']);
  assert.deepEqual(role('target'), ['writes']);
  assert.deepEqual(role('a'), ['reads']);
  assert.deepEqual(role('b'), ['reads']);
  assert.deepEqual(role('old_rows'), ['writes']);
  assert.deepEqual(role('scratch'), ['writes']);
  assert.equal(uses.has('#tmp'), false);
  assert.equal(uses.has('commented_out'), false);
});
