import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskChange, maskRow, piiColumns } from './maskrows.js';
import { assertReadableSchema, isProtectedSchema, protectSchema } from './lakebase.js';
import { assertPathName } from './ingest.js';

test('piiColumns and maskRow mask personal data by name or value', () => {
  const rows = [
    { id: 1, email: 'jane.doe@example.com', note: 'gold', mobile: '0412 345 678' },
    { id: 2, email: 'sam@example.org', note: 'silver', mobile: '0498 765 432' },
  ];
  const cols = piiColumns(['id', 'email', 'note', 'mobile'], rows);
  assert.deepEqual([...cols.keys()].sort(), ['email', 'mobile']);
  const masked = maskRow(rows[0], cols);
  assert.equal(masked.id, 1);
  assert.equal(masked.note, 'gold');
  assert.notEqual(masked.email, 'jane.doe@example.com');
  assert.ok(!JSON.stringify(masked).includes('jane.doe'));
  assert.ok(!JSON.stringify(masked).includes('345 678'));
});

test('maskChange hides row values in master data changes and their summary', () => {
  const change = {
    kind: 'master_row',
    action: 'delete',
    target: { schema: 'crm', table: 'customer', key: { email: 'jane.doe@example.com' } },
    payload: {},
    previous: { email: 'jane.doe@example.com', tier: 'gold' },
    summary: 'Delete crm.customer row jane.doe@example.com',
  };
  const out = maskChange(change);
  assert.ok(!JSON.stringify(out).includes('jane.doe'), JSON.stringify(out));
  assert.equal(out.previous.tier, 'gold');
  assert.match(out.summary, /^Delete crm\.customer row /);
  // Other kinds are left alone.
  const codeSet = { kind: 'code_set', payload: { name: 'States' } };
  assert.equal(maskChange(codeSet), codeSet);
});

test('system schemas and the app store are not readable through the generic endpoints', () => {
  for (const s of ['pg_catalog', 'information_schema', 'pg_toast', 'pg_temp_3', 'pg_toast_temp_3']) {
    assert.ok(isProtectedSchema(s), s);
    assert.throws(() => assertReadableSchema(s), (e) => e.status === 403);
  }
  assert.ok(!isProtectedSchema('crm'));
  protectSchema('app_store_t');
  assert.ok(isProtectedSchema('app_store_t'));
});

test('upload catalog and schema names cannot step out of their folder', () => {
  for (const ok of ['main', 'my-catalog', 'bronze_2024']) assert.doesNotThrow(() => assertPathName(ok, 'catalog'));
  for (const bad of ['..', '../x', 'a/b', 'a\\b', 'a.b', '', 'x\ny']) {
    assert.throws(() => assertPathName(bad, 'catalog'), (e) => e.status === 400, bad);
  }
});
