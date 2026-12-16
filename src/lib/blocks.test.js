import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchBlockTypes, parseBlocks, parseInline, plainText, serializeBlocks, shortcutOf, toggleMark } from './blocks.js';

const shape = (blocks) => blocks.map((b) => [b.type, b.text, ...(b.type === 'todo' ? [b.checked] : [])]);

test('Markdown round-trips through blocks', () => {
  const md = [
    '# Customer',
    'A person or company that **buys** from us.  ',
    'Second line of the same paragraph.',
    '## Rules',
    '- active when they ordered in the last year',
    '- one row per account',
    '1. load from CRM',
    '2. dedupe on email',
    '- [x] agreed with finance',
    '- [ ] agreed with sales',
    '> Owned by the customer team',
    '---',
    '```sql',
    'SELECT *',
    'FROM crm.account',
    '```',
    'Plain end',
  ].join('\n');
  const blocks = parseBlocks(md);
  assert.deepEqual(shape(blocks), [
    ['h1', 'Customer'],
    ['p', 'A person or company that **buys** from us.\nSecond line of the same paragraph.'],
    ['h2', 'Rules'],
    ['bullet', 'active when they ordered in the last year'],
    ['bullet', 'one row per account'],
    ['numbered', 'load from CRM'],
    ['numbered', 'dedupe on email'],
    ['todo', 'agreed with finance', true],
    ['todo', 'agreed with sales', false],
    ['quote', 'Owned by the customer team'],
    ['divider', ''],
    ['code', 'SELECT *\nFROM crm.account'],
    ['p', 'Plain end'],
  ]);
  assert.equal(blocks[11].lang, 'sql');
  assert.equal(serializeBlocks(blocks), md);
  // Plain text written before stays as it was: a paragraph per line.
  assert.deepEqual(shape(parseBlocks('one\ntwo')), [['p', 'one'], ['p', 'two']]);
  assert.equal(serializeBlocks(parseBlocks('one\n\ntwo')), 'one\n\ntwo');
  assert.deepEqual(shape(parseBlocks('')), [['p', '']]);
  assert.equal(serializeBlocks(parseBlocks(null)), '');
});

test('shortcuts, slash menu matching and plain previews', () => {
  assert.deepEqual(shortcutOf('# '), { type: 'h1', text: '' });
  assert.deepEqual(shortcutOf('### Title'), { type: 'h3', text: 'Title' });
  assert.deepEqual(shortcutOf('- '), { type: 'bullet', text: '' });
  assert.deepEqual(shortcutOf('1. '), { type: 'numbered', text: '' });
  assert.deepEqual(shortcutOf('[] '), { type: 'todo', text: '', checked: false });
  assert.deepEqual(shortcutOf('> '), { type: 'quote', text: '' });
  assert.deepEqual(shortcutOf('---'), { type: 'divider', text: '' });
  assert.deepEqual(shortcutOf('```'), { type: 'code', text: '' });
  assert.equal(shortcutOf('#hashtag'), null);
  assert.equal(shortcutOf('plain'), null);
  assert.deepEqual(matchBlockTypes('head').map((t) => t.type), ['h1', 'h2', 'h3']);
  assert.deepEqual(matchBlockTypes('list').map((t) => t.type), ['bullet', 'numbered', 'todo']);
  assert.deepEqual(matchBlockTypes('sql').map((t) => t.type), ['code']);
  assert.equal(matchBlockTypes('').length, 10);
  assert.equal(plainText('# Customer\nA **paying** customer\n- one row'), 'Customer · A paying customer · one row');
});

test('inline formatting keeps where each piece starts in the source', () => {
  assert.deepEqual(parseInline('a **b** *c* `d` ~~e~~ [f](https://x.io) _g_'), [
    { kind: 'text', text: 'a ', start: 0 },
    { kind: 'bold', text: 'b', start: 4 },
    { kind: 'text', text: ' ', start: 7 },
    { kind: 'italic', text: 'c', start: 9 },
    { kind: 'text', text: ' ', start: 11 },
    { kind: 'code', text: 'd', start: 13 },
    { kind: 'text', text: ' ', start: 15 },
    { kind: 'strike', text: 'e', start: 18 },
    { kind: 'text', text: ' ', start: 21 },
    { kind: 'link', text: 'f', href: 'https://x.io', start: 23 },
    { kind: 'text', text: ' ', start: 39 },
    { kind: 'italic', text: 'g', start: 41 },
  ]);
  // Only web and mail links become links.
  assert.deepEqual(parseInline('[x](javascript:alert(1))').map((t) => t.kind), ['text']);
  assert.deepEqual(toggleMark('make bold', 5, 9, '**'), { text: 'make **bold**', from: 7, to: 11 });
  assert.deepEqual(toggleMark('make **bold**', 7, 11, '**'), { text: 'make bold', from: 5, to: 9 });
});
