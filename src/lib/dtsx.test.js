import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyDtsxProposal, createTables, dialectType, parseDtsx, proposeFromDtsx, safeName, selectColumns, sqlJoins, ssisType, tableName } from './dtsx.js';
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
  assert.deepEqual(r.relationships.map((x) => `${x.from.table}.${x.from.column}>${x.to.table}.${x.to.column}`), [
    'dimasset.SiteKey>dimsite.SiteKey',
    'workorder.ASSETNUM>asset.ASSETNUM',
    'factworkorder.AssetKey>dimasset.AssetKey',
    'factworkorder.ReportDateKey>dimdate.DateKey',
  ]);
  assert.match(r.relationships[1].via, /joined on ASSETNUM, SITEID/);
  assert.match(r.relationships[3].via, /lookup "Lookup date"/);
  assert.deepEqual(r.notes, []);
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
