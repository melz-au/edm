import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanAttribute, cleanGlossary, glossaryCsv, glossaryEntry, inferAttributeType, moveGlossary, renameGlossaryColumns, setGlossaryAttribute,
} from './glossary.js';
import { emptyProposal, proposedTableId, removeEntity, retargetContent, setAttributeGlossary, upsertEntity, validateProposal } from './proposals.js';

const col = (name, type, extra = {}) => ({ name, type, nullable: true, pk: false, fk: false, comment: null, ...extra });
const orders = {
  id: 'main.sales.orders',
  name: 'orders',
  columns: [
    col('order_id', 'bigint', { pk: true }),
    col('customer_id', 'bigint', { fk: true }),
    col('status_code', 'string'),
    col('total_amount', 'decimal(12,2)', { comment: 'Order total incl. tax' }),
    col('ordered_at', 'timestamp'),
    col('is_paid', 'boolean'),
    col('net_amount', 'decimal(12,2)'),
  ],
};

test('attribute types are inferred from keys, types and names', () => {
  const types = Object.fromEntries(orders.columns.map((c) => [c.name, inferAttributeType(c)]));
  assert.deepEqual(types, {
    order_id: 'Identifier', customer_id: 'Identifier', status_code: 'Code', total_amount: 'Amount',
    ordered_at: 'Date Time', is_paid: 'Indicator', net_amount: 'Amount',
  });
  const of = (name, type, extra) => inferAttributeType(col(name, type, extra));
  assert.equal(of('description', 'string'), 'Text');
  assert.equal(of('customer_name', 'string'), 'Name');
  assert.equal(of('class', 'string'), 'Code');
  assert.equal(of('subclass', 'string'), 'Code');
  assert.equal(of('order_date', 'date'), 'Date');
  assert.equal(of('quantity', 'int'), 'Quantity');
  assert.equal(of('tax_rate', 'decimal(5,4)'), 'Rate');
  assert.equal(of('discount_pct', 'decimal(5,2)'), 'Percent');
  assert.equal(of('weight_kg', 'double'), 'Measure');
  assert.equal(of('phone_number', 'string'), 'Number');
  assert.equal(of('line_no', 'int', { pk: true }), 'Identifier');
  assert.equal(of('invoice_number', 'string'), 'Number');
  assert.equal(of('photo', 'binary'), 'Binary Object');
  assert.equal(of('active_ind', 'string'), 'Indicator');
});

test('a glossary entry: set values win, the rest is taken or inferred from the model', () => {
  let glossary = setGlossaryAttribute({}, orders.id, 'status_code', { definition: 'Where the order is in fulfilment', lookupTable: 'ref.order_status', defaultRule: "'NEW'" });
  const entry = glossaryEntry({
    table: orders,
    glossary,
    meta: { description: 'One row per customer order', notes: 'Cancelled orders stay' },
    derivations: { net_amount: { rule: 'total_amount - tax', sources: [{ table: 'main.sales.orders', column: 'total_amount' }] } },
    relationships: [{ from: { table: orders.id, columns: ['customer_id'] }, to: { table: 'main.sales.customers', columns: ['customer_id'] } }],
    labelOf: (id) => id.split('.').pop(),
  });
  assert.deepEqual(entry.entity.definition, { value: 'One row per customer order', from: 'set' });
  assert.equal(entry.entity.authoritativeSource, undefined, 'no entity-level authoritative source');
  const f = (c) => entry.attributes.find((a) => a.column.name === c).fields;
  assert.deepEqual(f('status_code').definition, { value: 'Where the order is in fulfilment', from: 'set' });
  assert.deepEqual(f('status_code').lookupTable, { value: 'ref.order_status', from: 'set' });
  assert.deepEqual(f('status_code').defaultRule, { value: "'NEW'", from: 'set' });
  assert.deepEqual(f('status_code').sourceAttribute, { value: 'main.sales', from: 'inferred' }, 'defaults to the schema');
  assert.deepEqual(f('total_amount').definition, { value: 'Order total incl. tax', from: 'model' });
  assert.deepEqual(f('customer_id').lookupTable, { value: 'customers', from: 'inferred' });
  assert.deepEqual(f('customer_id').derivationType, { value: 'Lookup', from: 'inferred' });
  assert.deepEqual(f('net_amount').derivationType, { value: 'Derived - Filtered Subtype', from: 'inferred' });
  assert.deepEqual(f('net_amount').derivationRule, { value: 'total_amount - tax', from: 'set' });
  assert.deepEqual(f('net_amount').sourceAttribute, { value: 'orders.total_amount', from: 'model' });
  assert.deepEqual(f('order_id').derivationType, { value: 'Direct Mapping', from: 'inferred' });
  assert.deepEqual(f('order_id').notes, { value: null, from: null });

  const csv = glossaryCsv('Order', entry).split('\r\n');
  assert.equal(csv.length, 1 + orders.columns.length);
  assert.match(csv[0], /^Entity,Entity definition,Attribute,Data type,Business definition,Authoritative source,Attribute type,Derivation type,Derivation rule,Lookup table,Default rule,Notes$/);
  assert.match(csv.find((r) => r.includes('status_code')), /,status_code,string,Where the order is in fulfilment,main\.sales,Code,Direct Mapping,,ref\.order_status,'NEW',$/);
});

test('glossary edits: clearing removes, renames and removals follow, junk is trimmed away', () => {
  let g = setGlossaryAttribute({}, 't.a', 'x', { notes: 'n', definition: 'd' });
  g = setGlossaryAttribute(g, 't.a', 'x', { notes: '' });
  assert.deepEqual(g, { 't.a': { columns: { x: { definition: 'd' } } } });
  g = setGlossaryAttribute(g, 't.a', 'y', { notes: 'y notes' });
  g = renameGlossaryColumns(g, 't.a', { x: 'x2' }, new Set(['x2']));
  assert.deepEqual(g, { 't.a': { columns: { x2: { definition: 'd' } } } });
  assert.deepEqual(moveGlossary(g, 't.a', 't.b'), { 't.b': g['t.a'] });
  assert.deepEqual(setGlossaryAttribute(g, 't.a', 'x2', { definition: null }), {});
  assert.deepEqual(cleanGlossary({ 't.a': { columns: { x: { definition: '  d  ', bogus: 'no', notes: 'z'.repeat(5000) } } }, bad: 7 }), {
    't.a': { columns: { x: { definition: 'd', notes: 'z'.repeat(4000) } } },
  });
});

test('in a data model: saved, kept through renames, removals and moves; proposed comments and derivation rules stay single-sourced', () => {
  const scope = 'main.sales';
  let p = upsertEntity(emptyProposal(), scope, { name: 'orders', comment: null, columns: [{ name: 'id', type: 'BIGINT', nullable: false, pk: true, comment: null }, { name: 'net', type: 'DECIMAL(12,2)', nullable: true, pk: false, comment: null }] });
  const id = proposedTableId(scope, 'orders');
  p = { ...p, derivations: { [id]: { net: { rule: 'gross - tax', sources: [] } } } };
  p = setAttributeGlossary(p, scope, id, 'id', { definition: 'Order number', sourceAttribute: 'VBAK.VBELN' });
  p = setAttributeGlossary(p, scope, id, 'net', { derivationRule: 'gross - tax - discount', derivationType: 'Derived' });
  // The definition of a proposed column is its comment; the rule is the derivation's.
  assert.equal(p.tables[0].columns[0].comment, 'Order number');
  assert.equal(p.derivations[id].net.rule, 'gross - tax - discount');
  assert.deepEqual(p.glossary[id].columns, { id: { sourceAttribute: 'VBAK.VBELN' }, net: { derivationType: 'Derived - Filtered Subtype' } });
  // Clearing a derived column's rule in the glossary leaves the derivation alone.
  assert.equal(setAttributeGlossary(p, scope, id, 'net', { derivationRule: '' }).derivations[id].net.rule, 'gross - tax - discount');

  const valid = validateProposal(JSON.parse(JSON.stringify(p)));
  assert.deepEqual(valid.glossary, p.glossary);
  assert.deepEqual(validateProposal({ ...emptyProposal(), glossary: undefined }).glossary, {});

  const renamed = upsertEntity(p, scope, { ...p.tables[0], name: 'sales_orders' }, 'orders');
  assert.ok(renamed.glossary[proposedTableId(scope, 'sales_orders')]);
  assert.equal(renamed.glossary[id], undefined);
  assert.deepEqual(removeEntity(p, scope, 'orders').glossary, {});
  assert.ok(retargetContent(p, scope, 'main.gold').glossary['main.gold.orders']);
});

test('renamed derivation types saved under their old names read as the new ones', () => {
  assert.deepEqual(cleanAttribute({ derivationType: 'Direct' }), { derivationType: 'Direct Mapping' });
  assert.deepEqual(cleanAttribute({ derivationType: 'Derived' }), { derivationType: 'Derived - Filtered Subtype' });
  assert.deepEqual(cleanAttribute({ derivationType: 'Lookup' }), { derivationType: 'Lookup' });
  assert.deepEqual(
    ['Foreign key', 'Descriptive', 'Flag', 'Date/time', 'Code'].map((v) => cleanAttribute({ attributeType: v }).attributeType),
    ['Identifier', 'Text', 'Indicator', 'Date Time', 'Code'],
  );
});

test('an older model\'s entity-level authoritative source is dropped; attribute ones are kept', () => {
  const clean = cleanGlossary({
    'main.sales.orders': { entity: { authoritativeSource: 'SAP ECC' }, columns: { status_code: { authoritativeSource: 'CRM' } } },
    'main.sales.customers': { entity: { authoritativeSource: 'SAP ECC' } },
  });
  assert.deepEqual(clean, { 'main.sales.orders': { columns: { status_code: { sourceAttribute: 'CRM' } } } }, 'an old attribute-level authoritative source carries over');
});

test('an attribute linked to a code set is a lookup into it, unless a foreign key says otherwise', () => {
  const table = { id: 's.orders', name: 'orders', columns: [{ name: 'status', type: 'string', codeSet: { id: 1, name: 'Order status' } }] };
  const f = glossaryEntry({ table, glossary: {}, meta: {} }).attributes[0].fields;
  assert.deepEqual(f.lookupTable, { value: 'Order status (code set)', from: 'model' });
  assert.equal(f.derivationType.value, 'Lookup');
});
