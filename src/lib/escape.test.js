import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEscapeStack } from './escape.js';

const key = (k = 'Escape') => ({ key: k, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } });

test('Escape closes only the most recently opened thing', () => {
  const s = createEscapeStack();
  const closed = [];
  const focus = { current: () => closed.push('lineage focus') };
  const modal = { current: () => closed.push('dialog') };
  const removeFocus = s.add(focus);
  const removeModal = s.add(modal);
  const e = key();
  assert.equal(s.handle(e), true);
  assert.deepEqual(closed, ['dialog'], 'one press, one thing');
  assert.equal(e.defaultPrevented, true);
  removeModal(); // the dialog unmounts once closed
  s.handle(key());
  assert.deepEqual(closed, ['dialog', 'lineage focus']);
  removeFocus();
  assert.equal(s.handle(key()), false, 'nothing open: nothing to do');
  assert.equal(s.handle(key('Enter')), false);
});

test('an Escape already handled (e.g. by an input) closes nothing', () => {
  const s = createEscapeStack();
  let closed = 0;
  s.add({ current: () => closed++ });
  const e = key();
  e.defaultPrevented = true;
  assert.equal(s.handle(e), false);
  assert.equal(closed, 0);
});
