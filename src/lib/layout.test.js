import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONCEPT_HEIGHT, CONCEPT_WIDTH, NODE_WIDTH, TABLE_HANDLE_BOTTOM, TABLE_HANDLE_IN, TABLE_HANDLE_OUT, TABLE_HANDLE_TOP,
  buildGraph, connectedComponents, diagramStats, lineageHandles, nodeHeight, shelfPack, sideHandles, straightenSnap, tidyGroup, tidyLayout,
} from './layout.js';
import { deriveView } from './modelLevels.js';
import { demoModel } from '../../server/model.js';

const table = (name, cols = 4) => ({
  id: `s.${name}`,
  name,
  columns: Array.from({ length: cols }, (_, i) => ({ name: `c${i}`, type: 'int', pk: i === 0, fk: false, nullable: true })),
});

const bounds = (nodes, sizeOf) => {
  const xs = nodes.map((n) => n.position.x);
  const ys = nodes.map((n) => n.position.y);
  const right = Math.max(...nodes.map((n) => n.position.x + sizeOf(n).width));
  const bottom = Math.max(...nodes.map((n) => n.position.y + sizeOf(n).height));
  return { width: right - Math.min(...xs), height: bottom - Math.min(...ys) };
};

const overlaps = (nodes, w, h) =>
  nodes.some((a, i) =>
    nodes.slice(i + 1).some(
      (b) => Math.abs(a.position.x - b.position.x) < w(a, b) && Math.abs(a.position.y - b.position.y) < h(a, b),
    ),
  );

test('connectedComponents groups linked tables', () => {
  const groups = connectedComponents(['a', 'b', 'c', 'd'], [{ from: { table: 'a' }, to: { table: 'b' } }]);
  assert.deepEqual(groups.map((g) => g.sort()).sort(), [['a', 'b'], ['c'], ['d']]);
});

test('shelfPack wraps rows at the target width', () => {
  const items = Array.from({ length: 4 }, () => ({ width: 100, height: 50 }));
  const packed = shelfPack(items, 250, 10);
  assert.equal(packed.width, 210);
  assert.equal(packed.height, 110);
});

test('unrelated tables fill a landscape viewport instead of one column', () => {
  const model = { tables: Array.from({ length: 24 }, (_, i) => table(`t${i}`)), relationships: [] };
  const { nodes } = buildGraph(model, { viewport: { width: 1600, height: 900 } });
  const b = bounds(nodes, () => ({ width: NODE_WIDTH, height: nodeHeight(4) }));
  const columns = new Set(nodes.map((n) => n.position.x)).size;
  assert.ok(columns >= 5, `expected several columns, got ${columns}`);
  assert.ok(b.width / b.height > 1, 'drawing should be landscape like the viewport');
  assert.ok(!overlaps(nodes, () => NODE_WIDTH, () => nodeHeight(4)));
});

test('a portrait viewport gives a taller arrangement', () => {
  const model = { tables: Array.from({ length: 24 }, (_, i) => table(`t${i}`)), relationships: [] };
  const wide = buildGraph(model, { viewport: { width: 1600, height: 900 } }).nodes;
  const tall = buildGraph(model, { viewport: { width: 600, height: 1200 } }).nodes;
  const cols = (nodes) => new Set(nodes.map((n) => n.position.x)).size;
  assert.ok(cols(tall) < cols(wide));
});

test('conceptual chains switch to top-to-bottom in a tall viewport', () => {
  const view = deriveView(demoModel(), 'conceptual');
  const { nodes, edges } = buildGraph(view, { viewport: { width: 500, height: 1400 } });
  assert.ok(edges.some((e) => e.sourceHandle === '__table-bottom' && e.targetHandle === '__table-top'));
  assert.ok(!overlaps(nodes, () => CONCEPT_WIDTH, () => CONCEPT_HEIGHT));
});

test('physical view keeps left-to-right column-level edges', () => {
  const { nodes, edges } = buildGraph(deriveView(demoModel(), 'physical'), { viewport: { width: 500, height: 1400 } });
  assert.ok(edges.every((e) => e.sourceHandle !== '__table-bottom'));
  assert.ok(edges.some((e) => e.sourceHandle.endsWith('-out') && e.sourceHandle !== '__table-out'));
  assert.equal(nodes.length, 9);
});

test('an unspecified end draws no marker', () => {
  const model = {
    tables: [
      { id: 's.a', name: 'a', columns: [{ name: 'id', pk: true }, { name: 'b_id' }] },
      { id: 's.b', name: 'b', columns: [{ name: 'id', pk: true }] },
    ],
    relationships: [{ id: 'r', from: { table: 's.a', columns: ['b_id'] }, to: { table: 's.b', columns: ['id'] }, override: { fromEnd: 'none', toEnd: 'one' } }],
  };
  const [edge] = buildGraph(deriveView(model, 'physical')).edges;
  assert.equal(edge.markerStart, undefined);
  assert.equal(edge.markerEnd, 'erd-one');
  assert.equal(deriveView(model, 'physical').relationships[0].cardinality, '?:1');
});

test('lines join the facing sides of their tables', () => {
  const rel = { from: { table: 'a', columns: ['b_id'] }, to: { table: 'b', columns: ['id'] } };
  const box = (x, y) => ({ x, y, width: 220, height: 100 });
  const cols = (...names) => new Set(names);
  // Side by side: right of the child to left of the parent, on the key rows when shown.
  assert.deepEqual(sideHandles(rel, box(0, 0), box(400, 20), cols('b_id'), cols('id')), { sourceHandle: 'b_id-out', targetHandle: 'id-in' });
  assert.deepEqual(sideHandles(rel, box(400, 0), box(0, 0), cols('b_id'), cols('id')), { sourceHandle: 'b_id-in', targetHandle: 'id-out' });
  assert.deepEqual(sideHandles(rel, box(0, 0), box(400, 0)), { sourceHandle: TABLE_HANDLE_OUT, targetHandle: TABLE_HANDLE_IN }, 'columns hidden');
  // Stacked: bottom to top, or top to bottom.
  assert.deepEqual(sideHandles(rel, box(0, 0), box(40, 300)), { sourceHandle: TABLE_HANDLE_BOTTOM, targetHandle: TABLE_HANDLE_TOP });
  assert.deepEqual(sideHandles(rel, box(0, 300), box(40, 0)), { sourceHandle: TABLE_HANDLE_TOP, targetHandle: TABLE_HANDLE_BOTTOM });
  // Diagonal: the larger gap decides.
  assert.equal(sideHandles(rel, box(0, 0), box(600, 150)).sourceHandle, TABLE_HANDLE_OUT);
  assert.equal(sideHandles(rel, box(0, 0), box(240, 400)).sourceHandle, TABLE_HANDLE_BOTTOM);
});

test('an arrow end draws an arrowhead', () => {
  const model = {
    tables: [
      { id: 's.a', name: 'a', columns: [{ name: 'id', pk: true }] },
      { id: 's.b', name: 'b', columns: [{ name: 'id', pk: true }] },
    ],
    relationships: [{ id: 'r', from: { table: 's.a', columns: [] }, to: { table: 's.b', columns: [] }, override: { fromEnd: 'none', toEnd: 'arrow' } }],
  };
  const [edge] = buildGraph(deriveView(model, 'physical')).edges;
  assert.equal(edge.markerStart, undefined);
  assert.equal(edge.markerEnd, 'erd-arrow');
  assert.equal(deriveView(model, 'logical').relationships[0].label, 'A → B');
});

test('proposed business names replace generated entity names above the physical level', () => {
  const model = {
    tables: [
      { id: 's.order_items', name: 'order_items', columns: [{ name: 'id', pk: true }, { name: 'order_id' }] },
      { id: 's.orders', name: 'orders', columns: [{ name: 'id', pk: true }] },
    ],
    relationships: [{ id: 'r', from: { table: 's.order_items', columns: ['order_id'] }, to: { table: 's.orders', columns: ['id'] } }],
  };
  const names = new Map([['s.orders', 'Customer Order']]);
  assert.deepEqual(deriveView(model, 'conceptual', { names }).tables.map((t) => t.label), ['Order Item', 'Customer Order']);
  assert.equal(deriveView(model, 'logical', { names }).relationships[0].label, 'Order Item N:1 Customer Order');
  assert.equal(deriveView(model, 'physical', { names }).tables[1].label, 'orders', 'physical keeps table names');
  assert.deepEqual(deriveView(model, 'conceptual', { names }).tables.map((t) => t.renamedFrom), [undefined, 'orders'], 'renamed entities keep their table name for reference');
  assert.equal(deriveView(model, 'physical', { names }).tables[1].renamedFrom, undefined);
});

test('composite primary keys are numbered PK1, PK2 in key order', async () => {
  const { pkLabels } = await import('./modelLevels.js');
  const cols = (...c) => ({ columns: c.map(([name, pk, pkSeq]) => ({ name, pk, pkSeq })) });
  assert.deepEqual([...pkLabels(cols(['id', true], ['name']))], [['id', 'PK']], 'a single-column key stays PK');
  assert.deepEqual([...pkLabels(cols(['line_no', true, 2], ['order_id', true, 1]))], [['order_id', 'PK1'], ['line_no', 'PK2']]);
  assert.deepEqual([...pkLabels(cols(['a', true], ['b'], ['c', true]))], [['a', 'PK1'], ['c', 'PK2']], 'column order when the source gives none');
  assert.equal(pkLabels(cols(['x'])).size, 0);
});

test('lineage lines meet the column rows', () => {
  const box = (x, y, cols) => ({ x, y, width: 220, height: 100, cols: new Set(cols) });
  // Side by side: facing sides, on the rows.
  assert.deepEqual(lineageHandles('cost', 'labour', box(0, 0, ['cost']), box(400, 0, ['labour'])), { sourceHandle: 'cost-out', targetHandle: 'labour-in' });
  // Stacked: both rows' right-hand side.
  assert.deepEqual(lineageHandles('cost', 'labour', box(0, 300, ['cost']), box(0, 0, ['labour'])), { sourceHandle: 'cost-out', targetHandle: 'labour-out' });
  // A column not shown: join the tables.
  assert.deepEqual(lineageHandles('cost', 'labour', box(0, 300, []), box(0, 0, ['labour'])), { sourceHandle: TABLE_HANDLE_TOP, targetHandle: TABLE_HANDLE_BOTTOM });
});

test('diagramStats counts crossing lines and lines over other tables', () => {
  const box = (x, y) => ({ x, y, width: 100, height: 60 });
  // a—b and c—d cross like an X; e sits on the a—b line.
  const rects = new Map([['a', box(0, 0)], ['b', box(400, 400)], ['c', box(400, 0)], ['d', box(0, 400)], ['e', box(200, 200)]]);
  const stats = diagramStats(rects, [{ from: 'a', to: 'b' }, { from: 'c', to: 'd' }, { from: 'b', to: 'a' }]);
  assert.equal(stats.crossings, 1);
  assert.equal(stats.throughTables, 2);
  // Lines sharing a table don't count as crossing.
  assert.equal(diagramStats(rects, [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }]).crossings, 0);
});

test('tidyLayout reduces line crossings and leaves no overlapping tables', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const tables = Array.from({ length: 30 }, (_, i) => table(`t${i}`, 3 + (i % 5)));
  const relationships = [];
  for (let i = 0; i < 45; i++) {
    const a = Math.floor(random() * 30);
    const b = Math.floor(random() * 30);
    if (a !== b) relationships.push({ id: `r${i}`, from: { table: `s.t${a}`, columns: ['c1'] }, to: { table: `s.t${b}`, columns: ['c0'] } });
  }
  const model = { tables, relationships };
  const plain = buildGraph(model);
  const current = Object.fromEntries(plain.nodes.map((n) => [n.id, n.position]));
  const result = tidyLayout(model, { current, budgetMs: 800 });
  assert.equal(Object.keys(result.positions).length, 30);
  assert.ok(result.after.crossings <= result.before.crossings, `${result.after.crossings} > ${result.before.crossings}`);
  assert.ok(result.after.crossings + result.after.throughTables < result.before.crossings + result.before.throughTables);
  const byId = new Map(tables.map((t) => [t.id, t]));
  const nodes = Object.entries(result.positions).map(([id, position]) => ({ id, position }));
  const h = (n) => nodeHeight(byId.get(n.id).columns.length);
  assert.equal(overlaps(nodes, () => NODE_WIDTH, (a, b) => (a.position.y < b.position.y ? h(a) : h(b))), false);
});

test('tidyLayout keeps a group together with no other table inside its box', () => {
  const model = demoModel();
  const ids = model.tables.map((t) => t.id);
  const groups = [{ id: 'g1', members: [ids[0], ids[5], ids[8]] }, { id: 'g2', members: [ids[2], ids[3]] }];
  const { positions } = tidyLayout(model, { groups, budgetMs: 300 });
  const size = (id) => ({ width: NODE_WIDTH, height: nodeHeight(model.tables.find((t) => t.id === id).columns.length) });
  for (const g of groups) {
    // The group box as App.jsx draws it: members' bounds plus padding and a header.
    const x0 = Math.min(...g.members.map((id) => positions[id].x)) - 16;
    const y0 = Math.min(...g.members.map((id) => positions[id].y)) - 40;
    const x1 = Math.max(...g.members.map((id) => positions[id].x + size(id).width)) + 16;
    const y1 = Math.max(...g.members.map((id) => positions[id].y + size(id).height)) + 16;
    for (const id of ids.filter((i) => !g.members.includes(i))) {
      const p = positions[id];
      const s = size(id);
      assert.ok(!(p.x < x1 && p.x + s.width > x0 && p.y < y1 && p.y + s.height > y0), `${id} inside ${g.id}`);
    }
  }
});

test('tidyLayout lays tables out by extra links such as lineage', () => {
  const model = { tables: [table('a'), table('b'), table('c')], relationships: [] };
  const { after } = tidyLayout(model, { links: [{ from: 's.a', to: 's.b' }, { from: 's.b', to: 's.c' }], budgetMs: 100 });
  assert.equal(after.crossings, 0);
  assert.ok(after.length > 0);
});

test('straightenSnap lines up the nearest line on each axis', () => {
  const pairs = [
    { side: 'right', mine: { x: 0, y: 100 }, other: { x: 300, y: 112 } },
    { side: 'left', mine: { x: 0, y: 140 }, other: { x: -300, y: 135 } },
    { side: 'bottom', mine: { x: 50, y: 0 }, other: { x: 80, y: 400 } },
  ];
  assert.deepEqual(straightenSnap(pairs), { dx: 30, dy: -5 });
  // Too far to snap: stays put.
  assert.deepEqual(straightenSnap([{ side: 'right', mine: { x: 0, y: 0 }, other: { x: 300, y: 200 } }]), { dx: 0, dy: 0 });
  // Any distance, one axis: the smaller nudge wins and the other axis stays free.
  assert.deepEqual(straightenSnap(pairs, Infinity, { oneAxis: true }), { dx: 0, dy: -5 });
  assert.deepEqual(straightenSnap([{ side: 'right', mine: { x: 0, y: 0 }, other: { x: 300, y: 200 } }], Infinity, { oneAxis: true }), { dx: 0, dy: 200 });
});

test('tidyGroup lays a messy group out compactly where it is, without crossings or overlaps', () => {
  const names = ['hub', 'a', 'b', 'c', 'd', 'out'];
  const rel = (from, to) => ({ from: { table: `s.${from}`, column: 'c1' }, to: { table: `s.${to}`, column: 'c0' } });
  const model = { tables: names.map((n) => table(n)), relationships: [rel('a', 'hub'), rel('b', 'hub'), rel('c', 'hub'), rel('d', 'hub'), rel('a', 'b'), rel('hub', 'out')] };
  // Scattered far apart, lines crossing; `out` sits outside the group to the right.
  const current = {
    's.hub': { x: 1200, y: 900 }, 's.a': { x: 1900, y: 100 }, 's.b': { x: 100, y: 1400 }, 's.c': { x: 1900, y: 1500 }, 's.d': { x: 300, y: 200 },
    's.out': { x: 2600, y: 700 },
  };
  const members = ['s.hub', 's.a', 's.b', 's.c', 's.d'];
  const r = tidyGroup(model, members, { current });
  assert.deepEqual(Object.keys(r.positions).sort(), [...members].sort(), 'only the group moves');
  assert.equal(r.after.crossings, 0);
  assert.equal(r.after.throughTables, 0);
  assert.ok(r.after.length < r.before.length);
  const h = nodeHeight(4);
  const nodes = members.map((id) => ({ position: r.positions[id] }));
  assert.ok(!overlaps(nodes, () => NODE_WIDTH + 20, () => h + 20), 'tables keep room between them for line labels');
  const size = bounds(nodes, () => ({ width: NODE_WIDTH, height: h }));
  assert.ok(size.width * size.height < 2000 * 1500 / 4, `much smaller than before (${size.width}×${size.height})`);
  // The group stays where it was: its top-left corner doesn't move.
  assert.equal(Math.min(...nodes.map((n) => n.position.x)), 100);
  assert.equal(Math.min(...nodes.map((n) => n.position.y)), 100);
  // The table linked to `out` is on the side facing it.
  assert.ok(r.positions['s.hub'].x >= Math.max(...members.map((id) => r.positions[id].x)) - NODE_WIDTH);
  // Tidy again: already as tidy as it gets.
  const again = tidyGroup(model, members, { current: { ...current, ...r.positions } });
  assert.equal(again.unchanged, true);
});

test('tidyGroup packs unlinked tables into a compact grid clear of their neighbours', () => {
  const names = ['t0', 't1', 't2', 't3', 't4', 't5', 'neighbour'];
  const model = { tables: names.map((n) => table(n, 3)), relationships: [] };
  const current = Object.fromEntries(names.slice(0, 6).map((n, i) => [`s.${n}`, { x: i * 600, y: 0 }]));
  current['s.neighbour'] = { x: 0, y: 260 };
  const members = names.slice(0, 6).map((n) => `s.${n}`);
  const r = tidyGroup(model, members, { current });
  const h = nodeHeight(3);
  const nodes = members.map((id) => ({ position: r.positions[id] }));
  const size = bounds(nodes, () => ({ width: NODE_WIDTH, height: h }));
  assert.ok(size.width < 3000, `narrower than a 3,200px row (${size.width})`);
  const neighbour = { position: current['s.neighbour'] };
  assert.ok(!overlaps([...nodes, neighbour], () => NODE_WIDTH, () => h), 'clear of the neighbour');
  assert.equal(tidyGroup(model, ['s.t0'], { current }), null);
  assert.equal(tidyGroup(model, ['s.t0', 's.missing'], { current }), null);
});

test('tidyGroup works on the conceptual view', () => {
  const view = deriveView(demoModel(), 'conceptual');
  const members = view.tables.slice(0, 4).map((t) => t.id);
  const current = Object.fromEntries(view.tables.map((t, i) => [t.id, { x: (i % 3) * 700, y: Math.floor(i / 3) * 500 }]));
  const r = tidyGroup(view, members, { current });
  const nodes = members.map((id) => ({ position: r.positions[id] }));
  assert.ok(!overlaps(nodes, () => CONCEPT_WIDTH, () => CONCEPT_HEIGHT));
  assert.ok(r.after.crossings <= r.before.crossings);
});

test('free connection points: nearest side and position along it', async () => {
  const { freeHandleAt, parseFreeHandle } = await import('./layout.js');
  const rect = { x: 100, y: 100, width: 200, height: 100 };
  assert.equal(freeHandleAt(rect, { x: 160, y: 95 }), 'free:top:30');
  assert.equal(freeHandleAt(rect, { x: 305, y: 175 }), 'free:right:75');
  assert.equal(freeHandleAt(rect, { x: 298, y: 199 }), 'free:bottom:96'); // kept off the corner
  assert.equal(freeHandleAt(rect, { x: 102, y: 120 }), 'free:left:20');
  assert.deepEqual(parseFreeHandle('free:left:20'), { side: 'left', pct: 20 });
  assert.equal(parseFreeHandle('free:middle:20'), null);
  assert.equal(parseFreeHandle('order_id-in'), null);
});
