import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { daxReferences, decodeText, oledbType, parseSsas, projectFiles, tabularType, xsdType } from './ssas.js';
import { applyDtsxProposal, dialectType, packageTableUses, proposeFromDtsx } from './dtsx.js';
import { applyProposals, emptyProposal } from './proposals.js';
import { generateDdl } from './ddl.js';

const file = (name) => ({ name: name.split('/').pop(), text: fs.readFileSync(new URL(`../../sample-data/ssas/${name}`, import.meta.url), 'utf8') });
const PROJECT = ['Sales.cube', 'Sales.partitions', 'Product.dim', 'SalesDW.dsv', 'SalesDW.ds', 'SalesOLAP.database', 'SalesOLAP.dwproj'].map((n) => `SalesOLAP/${n}`);
const cols = (e) => e.columns.map((c) => `${c.name}:${c.type.base}${c.type.length ?? ''}${c.pk ? '*' : ''}`);
const all = (list) => new Set(list.map((x) => x.key));

test('types and DAX references', () => {
  assert.equal(dialectType(tabularType('int64'), 'uc'), 'BIGINT');
  assert.equal(dialectType(tabularType('decimal'), 'lakebase'), 'numeric(19,4)');
  assert.equal(dialectType(tabularType('dateTime'), 'uc'), 'TIMESTAMP');
  assert.equal(dialectType(xsdType('xs:string', { maxLength: '40' }), 'lakebase'), 'varchar(40)');
  assert.equal(dialectType(xsdType('xs:string', { dataType: 'System.Guid, mscorlib' }), 'lakebase'), 'uuid');
  assert.equal(dialectType(oledbType('WChar', '50'), 'lakebase'), 'varchar(50)');
  assert.equal(dialectType(oledbType('Currency'), 'uc'), 'DECIMAL(19,4)');
  const isColumn = (t, c) => ({ sales: ['amount', 'cost'], customer: ['region'] })[t.toLowerCase()]?.includes(c.toLowerCase());
  assert.deepEqual(daxReferences(`[Amount] - Sales[Cost] + RELATED('Customer'[Region]) + [Total] // [Cost]`, 'Sales', isColumn), [
    { table: 'sales', column: 'Amount' }, { table: 'sales', column: 'Cost' }, { table: 'customer', column: 'Region' },
  ]);
});

test('reads a Tabular .bim: tables, keys, relationships, calculated columns and partitions', () => {
  const p = parseSsas([file('SalesTabular.bim')]);
  assert.equal(p.package, 'SalesTabular');
  assert.equal(p.source.package.kind, 'SSAS Tabular');
  assert.deepEqual(p.entities.map((e) => `${e.name}<${e.qualified}`), ['Customer<dbo.DimCustomer', 'Date<dbo.DimDate', 'Sales<dbo.FactSales']);
  // Date has no isKey: the one side of its relationships makes DateKey its key.
  assert.deepEqual(cols(p.entities[1]), ['DateKey:bigint*', 'Date:timestamp', 'Year:bigint']);
  assert.ok(cols(p.entities[2]).includes('Amount:decimal'));
  assert.deepEqual(p.relationships.map((r) => `${r.from.table}.${r.from.column}>${r.to.table}.${r.to.column}`), [
    'sales.CustomerKey>customer.CustomerKey', 'sales.OrderDateKey>date.DateKey', 'sales.ShipDateKey>date.DateKey',
  ]);
  assert.match(p.relationships[2].via, /inactive/);
  assert.deepEqual(p.derivations.map((d) => [d.column, d.rule, d.sources.map((s) => `${s.table}.${s.column}`)]), [
    ['Margin', '[Amount] - Sales[Cost]', ['sales.Amount', 'sales.Cost']],
    ['Customer Region', "RELATED ( 'Customer'[Region] )", ['customer.Region']],
  ]);
  assert.deepEqual(p.source.measures.map((m) => m.name), ['Total Amount', 'Margin %']);
  assert.deepEqual(p.source.connections.map((c) => `${c.name}@${c.server}/${c.database}`), ['SQL/sqldw;SalesDW@sqldw/SalesDW', 'SalesDW Legacy@sqldw/SalesDW']);
  // Partition queries and Power Query tables are traceable like a package's queries.
  assert.deepEqual([...packageTableUses(p.source).keys()].sort(), ['dimcustomer', 'dimdate', 'factsales']);
});

test('a TMSL script, alone or inside XMLA, reads like the .bim', () => {
  const bim = JSON.parse(file('SalesTabular.bim').text);
  const tmsl = JSON.stringify({ createOrReplace: { object: { database: 'SalesTabular' }, database: bim } });
  assert.equal(parseSsas([{ name: 'deploy.json', text: tmsl }]).entities.length, 3);
  const xmla = `<Execute xmlns="urn:schemas-microsoft-com:xml-analysis"><Command><Statement>${tmsl.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</Statement></Command></Execute>`;
  const p = parseSsas([{ name: 'deploy.xmla', text: xmla }]);
  assert.equal(p.relationships.length, 3);
});

test('reads a multidimensional project: DSV, dimensions, cube, partitions, data source and database, in any order', () => {
  const p = parseSsas(PROJECT.map(file));
  assert.equal(p.source.package.kind, 'SSAS Multidimensional');
  assert.equal(p.package, 'Sales OLAP');
  assert.equal(p.source.package.description, 'Order analysis cube');
  assert.deepEqual(p.source.connections.map((c) => `${c.name}@${c.server}/${c.database}`), ['SalesDW@sqldw/SalesDW']);
  assert.ok(p.notes.some((n) => /Nothing to read in SalesOLAP\.dwproj/.test(n)));
  assert.deepEqual(p.entities.map((e) => `${e.name}<${e.qualified}`), ['DimProduct<dbo.DimProduct', 'FactOrders<FactOrders']);
  assert.deepEqual(cols(p.entities[0]), ['ProductKey:int*', 'ProductName:string100', 'ListPrice:decimal', 'ProductGuid:uuid', 'DisplayName:string130']);
  assert.equal(p.entities[0].columns[0].nullable, false);
  assert.deepEqual(cols(p.entities[1]), ['OrderKey:bigint*', 'ProductKey:int', 'OrderDate:timestamp', 'Qty:smallint', 'Price:double']);
  assert.deepEqual(p.relationships.map((r) => `${r.from.table}.${r.from.column}>${r.to.table}.${r.to.column}`), ['factorders.ProductKey>dimproduct.ProductKey']);
  assert.deepEqual(p.derivations.map((d) => [d.column, d.sources.map((s) => s.column)]), [['DisplayName', ['ProductName', 'ListPrice']]]);
  assert.deepEqual(p.source.measures.map((m) => `${m.name}=${m.expression}`), [
    'Qty=Sum(FactOrders.Qty)', 'Sales Amount=Sum(FactOrders.Price)', '[Measures].[Avg Price]=[Measures].[Sales Amount] / [Measures].[Qty]',
  ]);
  // Partitions from the .partitions file: a query, and a DSV table binding.
  assert.deepEqual(p.source.queries.map((q) => `${q.kind}:${q.connection ?? ''}:${q.table ?? ''}`), [
    'Source table:SalesDW:dbo.DimProduct', 'Named query:SalesDW:', 'Partition query:SalesDW:', 'Partition table::dbo.DimProduct',
  ]);

  // As one .asdatabase: the same model.
  const strip = (t) => t.replace(/<\?xml[^>]*>/, '');
  const db = `<Database xmlns="http://schemas.microsoft.com/analysisservices/2003/engine"><ID>Sales</ID><Name>Sales OLAP</Name>
    <DataSources><DataSource><ID>SalesDW</ID><Name>SalesDW</Name><ConnectionString>Provider=SQLNCLI11.1;Data Source=sqldw;Initial Catalog=SalesDW;Password=secret</ConnectionString></DataSource></DataSources>
    <DataSourceViews>${strip(file('SalesOLAP/SalesDW.dsv').text)}</DataSourceViews>
    <Dimensions>${strip(file('SalesOLAP/Product.dim').text)}</Dimensions>
    <Cubes>${strip(file('SalesOLAP/Sales.cube').text)}</Cubes></Database>`;
  const whole = parseSsas([{ name: 'Sales.asdatabase', text: db }]);
  assert.equal(whole.package, 'Sales OLAP');
  assert.deepEqual(whole.entities.map(cols), p.entities.map(cols));
  assert.equal(whole.relationships.length, 1);
  assert.match(whole.source.connections[0].connectionString, /Password=••••/);

  // A cube on its own: its fact table from the measures and keys, with a note.
  const cube = parseSsas([file('SalesOLAP/Sales.cube')]);
  assert.deepEqual(cols(cube.entities[0]), ['Qty:int', 'Price:double', 'ProductKey:int']);
  assert.ok(cube.notes.some((n) => /no data source view/.test(n)));
});

test('the SSIS review and apply steps take an SSAS model, and Generate DDL makes the SQL', () => {
  const p = parseSsas([file('SalesTabular.bim')]);
  const review = proposeFromDtsx(p, { source: 'lakebase', scope: 'sales', model: { tables: [], relationships: [] }, proposal: emptyProposal() });
  assert.deepEqual(review.entities.map((e) => e.name), ['Customer', 'Date', 'Sales']);
  const next = applyDtsxProposal(emptyProposal(), 'sales', review, { entities: all(review.entities), relationships: all(review.relationships) });
  const sales = next.tables.find((t) => t.name === 'Sales');
  assert.deepEqual(sales.columns.filter((c) => c.references).map((c) => `${c.name}>${c.references.table}.${c.references.column}`), [
    'CustomerKey>sales.Customer.CustomerKey', 'OrderDateKey>sales.Date.DateKey', 'ShipDateKey>sales.Date.DateKey',
  ]);
  assert.equal(next.derivations['sales.Sales'].Margin.rule, '[Amount] - Sales[Cost]');
  const { model, broken } = applyProposals({ tables: [], relationships: [] }, { source: 'lakebase', scope: 'sales', proposal: next });
  assert.equal(broken.length, 0);
  const sql = generateDdl(model, { source: 'lakebase' });
  assert.match(sql, /CREATE TABLE IF NOT EXISTS[^\n]*"?Sales"?/);
  assert.match(sql, /"?Amount"? numeric\(19,4\)/);
  assert.match(sql, /REFERENCES[^\n]*Customer/);
});

test('errors say what is wrong', () => {
  assert.throws(() => parseSsas([]), /Choose an Analysis Services file/);
  assert.throws(() => parseSsas([{ name: 'x.bim', text: '{ "name": 1 }' }]), /isn't a Tabular model/);
  assert.throws(() => parseSsas([{ name: 'x.xml', text: '<Foo/>' }]), /doesn't look like an Analysis Services model/);
  // A project's data source and database alone have no tables.
  assert.throws(() => parseSsas([file('SalesOLAP/SalesDW.ds'), file('SalesOLAP/SalesOLAP.database')]), /These files don't look like.*choose its folder/);
  assert.throws(() => parseSsas([{ name: 'x.txt', text: 'hello' }]), /isn't an Analysis Services file/);
});

test('a project folder: model files only, without the build output', () => {
  const f = (path) => ({ name: path.split('/').pop(), path });
  const picked = projectFiles([
    'SalesOLAP/SalesOLAP.dwproj', 'SalesOLAP/SalesDW.dsv', 'SalesOLAP/Sales.cube', 'SalesOLAP/Sales.partitions', 'SalesOLAP/SalesDW.ds',
    'SalesOLAP/bin/SalesOLAP.asdatabase', 'SalesOLAP/obj/Development/Sales.cube', 'SalesOLAP/notes.xml', 'SalesOLAP/readme.txt',
  ].map(f));
  assert.deepEqual(picked.map((x) => x.path), ['SalesOLAP/SalesDW.dsv', 'SalesOLAP/Sales.cube', 'SalesOLAP/Sales.partitions', 'SalesOLAP/SalesDW.ds']);
  // Only the build output: read that.
  assert.deepEqual(projectFiles([f('Out/bin/SalesOLAP.asdatabase'), f('Out/bin/x.txt')]).map((x) => x.name), ['SalesOLAP.asdatabase']);
  // Visual Studio may save UTF-16.
  const utf16 = new Uint8Array([0xff, 0xfe, ...[...'<Cube/>'].flatMap((ch) => [ch.charCodeAt(0), 0])]);
  assert.equal(decodeText(utf16), '<Cube/>');
});
