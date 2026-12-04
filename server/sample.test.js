import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoRows, maskSample, sampleLimit } from './sample.js';

test('sample rows mask personal data, shorten long text and keep other values', () => {
  const columns = [{ name: 'id' }, { name: 'email' }, { name: 'notes' }, { name: 'created' }, { name: 'tags' }];
  const rows = [
    { id: 1, email: 'jane.doe@example.com', notes: 'x'.repeat(300), created: new Date('2024-05-01T00:00:00Z'), tags: ['a'] },
    { id: 2, email: 'sam@example.org', notes: null, created: null, tags: null },
  ];
  const out = maskSample(columns, rows);
  assert.deepEqual(out.columns.map((c) => [c.name, c.masked]), [['id', false], ['email', true], ['notes', false], ['created', false], ['tags', false]]);
  assert.equal(out.columns[1].pii, 'Email address');
  assert.equal(out.rows[0][1], 'j•••@example.com');
  assert.ok(!out.rows.flat().some((v) => typeof v === 'string' && v.includes('jane.doe')), 'no raw email leaves');
  assert.equal(out.rows[0][2].length, 201, 'long text is shortened');
  assert.equal(out.rows[0][3], '2024-05-01T00:00:00.000Z');
  assert.equal(out.rows[0][4], '["a"]');
  assert.deepEqual(out.rows[1].slice(2), [null, null, null]);
});

test('free text holding personal data is hidden entirely', () => {
  // The free-text check needs at least five multi-word values.
  const rows = ['call me on 0412 345 678', 'email bob@example.com please', 'my number is 0400 111 222', 'ring 0499 888 777 after 5', 'mobile 0411 222 333 any time']
    .map((comment) => ({ comment }));
  const out = maskSample([{ name: 'comment' }], rows);
  assert.equal(out.columns[0].masked, true);
  assert.ok(out.rows.every((r) => r[0] === '•••'));
});

test('sample limits and made-up demo rows', () => {
  assert.deepEqual([sampleLimit(undefined), sampleLimit(5), sampleLimit(5000), sampleLimit(-1)], [20, 5, 100, 1]);
  const rows = demoRows({ columns: [{ name: 'order_id', type: 'bigint' }, { name: 'status', type: 'string' }, { name: 'paid_at', type: 'timestamp' }] });
  assert.equal(rows.length, 5);
  assert.deepEqual(rows[0], { order_id: 1, status: 'status 1', paid_at: '2024-01-01T09:00:00.000Z' });
});
