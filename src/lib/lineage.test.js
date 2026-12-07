import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineageOf } from './lineage.js';

// stg.order.amount_raw → stg.order.amount (same table) → dw.fact.net → dw.summary.total
const derivations = {
  'stg.order': { amount: { rule: 'coalesce(amount_raw, 0)', sources: [{ table: 'stg.order', column: 'amount_raw' }] } },
  'dw.fact': {
    net: { rule: 'stg.order.amount - stg.order.discount', sources: [{ table: 'stg.order', column: 'AMOUNT' }, { table: 'stg.order', column: 'discount' }] },
    other: { rule: 'upper(x.code)', sources: [{ table: 'x', column: 'code' }] },
  },
  'dw.summary': { total: { rule: 'sum(dw.fact.net)', sources: [{ table: 'dw.fact', column: 'net' }] } },
};

test('lineage of a derived column: upstream through derived sources, and downstream', () => {
  const l = lineageOf(derivations, { table: 'dw.fact', column: 'net' });
  assert.deepEqual([...l.tables].sort(), ['dw.fact', 'dw.summary', 'stg.order']);
  assert.deepEqual([...l.columns.get('stg.order')].sort(), ['AMOUNT', 'amount_raw', 'discount']);
  assert.deepEqual([...l.edges].sort(), ['lineage:dw.fact:net:0', 'lineage:dw.fact:net:1', 'lineage:dw.summary:total:0', 'lineage:stg.order:amount:0']);
  assert.equal(l.upstream, 3, 'net from amount and discount, and amount from amount_raw (column names matched case-insensitively)');
  assert.equal(l.downstream, 1);
  assert.ok(!l.tables.has('x'), "another column's sources aren't part of it");
});

test('a plain source column shows what is derived from it; cycles end', () => {
  const l = lineageOf(derivations, { table: 'stg.order', column: 'amount_raw' });
  assert.deepEqual(l.steps.map((s) => `${s.from.column}>${s.to.table}.${s.to.column}`), ['amount_raw>stg.order.amount', 'amount>dw.fact.net', 'net>dw.summary.total']);
  const loop = lineageOf({ t: { a: { rule: 'b', sources: [{ table: 't', column: 'b' }] }, b: { rule: 'a', sources: [{ table: 't', column: 'a' }] } } }, { table: 't', column: 'a' });
  assert.equal(loop.upstream, 2);
  assert.equal(loop.downstream, 2);
});
