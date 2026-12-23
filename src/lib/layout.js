import dagre from '@dagrejs/dagre';

// Keep in step with the .table-node sizes in styles.css.
export const NODE_WIDTH = 220;
export const CONCEPT_WIDTH = 140;
export const CONCEPT_HEIGHT = 44;
export const HEADER_HEIGHT = 28;
export const ROW_HEIGHT = 18;
export const FOOTER_HEIGHT = 4;
export const MORE_HEIGHT = 14;

export const TABLE_HANDLE_IN = '__table-in';
export const TABLE_HANDLE_OUT = '__table-out';
export const TABLE_HANDLE_TOP = '__table-top';
export const TABLE_HANDLE_BOTTOM = '__table-bottom';

// Space between separately laid-out groups of tables.
const GROUP_GAP = 36;
const DEFAULT_VIEWPORT = { width: 1200, height: 800 };

export function visibleColumns(table, columnMode) {
  if (columnMode === 'keys') return table.columns.filter((c) => c.pk || c.fk);
  if (columnMode === 'none') return [];
  return table.columns;
}

/**
 * The handles a relationship line uses, on the facing sides of its two
 * tables: right/left when they sit side by side, bottom/top when one is above
 * the other (whichever gap between them is larger). Rects are { x, y, width,
 * height }. On the left or right side the line meets the key column's row
 * when exactly one column is named and it is shown (`fromCols`/`toCols` are
 * the shown column names).
 */
export function sideHandles(rel, a, b, fromCols = new Set(), toCols = new Set()) {
  const gapX = Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width));
  const gapY = Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height));
  if (gapY > gapX) {
    const down = b.y + b.height / 2 > a.y + a.height / 2;
    return {
      sourceHandle: down ? TABLE_HANDLE_BOTTOM : TABLE_HANDLE_TOP,
      targetHandle: down ? TABLE_HANDLE_TOP : TABLE_HANDLE_BOTTOM,
    };
  }
  const right = b.x + b.width / 2 >= a.x + a.width / 2;
  const fromCol = rel.from.columns.length === 1 && fromCols.has(rel.from.columns[0]) ? rel.from.columns[0] : null;
  const toCol = rel.to.columns.length === 1 && toCols.has(rel.to.columns[0]) ? rel.to.columns[0] : null;
  // Column rows have a handle on each side: '-in' on the left, '-out' on the right.
  const side = (col, onRight) => (col ? `${col}-${onRight ? 'out' : 'in'}` : onRight ? TABLE_HANDLE_OUT : TABLE_HANDLE_IN);
  return { sourceHandle: side(fromCol, right), targetHandle: side(toCol, !right) };
}

/**
 * Handles for a lineage line from a source column to the column derived from
 * it. Lineage is about columns, so it meets the column rows whenever both are
 * shown: on facing sides when the tables sit side by side, or both on the right
 * when one is above the other. Otherwise it joins the tables like any line.
 */
export function lineageHandles(fromCol, toCol, a, b) {
  const rel = { from: { columns: [fromCol] }, to: { columns: [toCol] } };
  const sides = sideHandles(rel, a, b, a.cols, b.cols);
  const bothShown = a.cols?.has(fromCol) && b.cols?.has(toCol);
  if (!bothShown || sides.sourceHandle.startsWith(`${fromCol}-`)) return sides;
  return { sourceHandle: `${fromCol}-out`, targetHandle: `${toCol}-out` };
}

export function nodeHeight(columnCount, hasMore = false) {
  return HEADER_HEIGHT + columnCount * ROW_HEIGHT + (hasMore ? MORE_HEIGHT : 0) + FOOTER_HEIGHT;
}

/** Groups of tables connected by relationships (direction ignored). */
export function connectedComponents(ids, relationships) {
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (id) => {
    while (parent.get(id) !== id) {
      parent.set(id, parent.get(parent.get(id)));
      id = parent.get(id);
    }
    return id;
  };
  for (const r of relationships) parent.set(find(r.from.table), find(r.to.table));

  const groups = new Map();
  for (const id of ids) {
    const root = find(id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(id);
  }
  return [...groups.values()];
}

/** Lays out one connected group with dagre; positions are top-left, relative to the group. */
function layoutGroup(ids, sizes, relationships, dir, compact) {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({
    rankdir: dir,
    nodesep: compact ? 30 : 20,
    ranksep: dir === 'TB' ? 60 : compact ? 100 : 80,
    marginx: 0,
    marginy: 0,
  });
  g.setDefaultEdgeLabel(() => ({}));
  for (const id of ids) g.setNode(id, { ...sizes.get(id) });
  for (const r of relationships) {
    if (r.from.table !== r.to.table) g.setEdge(r.from.table, r.to.table, {}, r.id);
  }
  dagre.layout(g);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const raw = new Map();
  for (const id of ids) {
    const { x, y, width, height } = g.node(id);
    const left = x - width / 2;
    const top = y - height / 2;
    raw.set(id, { x: left, y: top });
    minX = Math.min(minX, left);
    minY = Math.min(minY, top);
    maxX = Math.max(maxX, left + width);
    maxY = Math.max(maxY, top + height);
  }
  const positions = new Map([...raw].map(([id, p]) => [id, { x: p.x - minX, y: p.y - minY }]));
  return { dir, positions, width: maxX - minX, height: maxY - minY };
}

/** Zoom at which a width × height drawing fits the viewport (capped at 1). */
function fitZoom(width, height, viewport) {
  return Math.min(1, viewport.width / width, viewport.height / height);
}

/**
 * Shelf-packs groups into rows no wider than `maxWidth`, tallest first.
 * Returns each group's offset and the overall bounds.
 */
export function shelfPack(items, maxWidth, gap = GROUP_GAP) {
  const order = [...items.keys()].sort(
    (a, b) => items[b].height - items[a].height || items[b].width - items[a].width,
  );
  const offsets = new Array(items.length);
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  let width = 0;
  for (const i of order) {
    const item = items[i];
    if (x > 0 && x + item.width > maxWidth) {
      y += rowHeight + gap;
      x = 0;
      rowHeight = 0;
    }
    offsets[i] = { x, y };
    x += item.width + gap;
    rowHeight = Math.max(rowHeight, item.height);
    width = Math.max(width, x - gap);
  }
  return { offsets, width, height: y + rowHeight };
}

/**
 * Packs the groups at the row width that lets the whole diagram fit the
 * viewport at the largest zoom. Candidate widths run from the widest group
 * up to everything on a single row.
 */
export function packToViewport(items, viewport) {
  const minWidth = Math.max(...items.map((i) => i.width));
  const maxWidth = items.reduce((sum, i) => sum + i.width + GROUP_GAP, -GROUP_GAP);
  const steps = 24;
  let best = null;
  for (let s = 0; s <= steps; s++) {
    const target = minWidth + ((maxWidth - minWidth) * s) / steps;
    const packed = shelfPack(items, target);
    const zoom = fitZoom(packed.width, packed.height, viewport);
    const area = packed.width * packed.height;
    if (!best || zoom > best.zoom + 1e-6 || (Math.abs(zoom - best.zoom) <= 1e-6 && area < best.area)) {
      best = { ...packed, zoom, area };
    }
  }
  return best;
}

/**
 * Converts the ERD model into React Flow nodes/edges and positions them to
 * make the best use of the viewport:
 *
 *   1. Tables are split into connected groups, so unrelated tables no longer
 *      pile up in one long column.
 *   2. Each group is laid out with dagre left-to-right (referencing tables sit
 *      left of the tables they reference). When only entity names are shown,
 *      a top-to-bottom layout is also tried, which suits long chains.
 *   3. Groups are shelf-packed into rows at whichever width lets the whole
 *      diagram fit the viewport at the largest zoom.
 */
export function buildGraph(
  model,
  { columnMode = 'all', showInferred = true, viewport = DEFAULT_VIEWPORT } = {},
) {
  const conceptual = model.level === 'conceptual';
  if (conceptual) columnMode = 'none';
  const vp = viewport?.width > 0 && viewport?.height > 0 ? viewport : DEFAULT_VIEWPORT;

  const tableIds = new Set(model.tables.map((t) => t.id));
  const visibleCols = new Map();
  const sizes = new Map();

  for (const table of model.tables) {
    const cols = visibleColumns(table, columnMode);
    visibleCols.set(table.id, new Set(cols.map((c) => c.name)));
    const hasMore = columnMode !== 'none' && cols.length < table.columns.length;
    sizes.set(
      table.id,
      conceptual
        ? { width: CONCEPT_WIDTH, height: CONCEPT_HEIGHT }
        : { width: NODE_WIDTH, height: nodeHeight(cols.length, hasMore) },
    );
  }

  const relationships = model.relationships.filter(
    (r) => tableIds.has(r.from.table) && tableIds.has(r.to.table) && (showInferred || !r.inferred),
  );

  // Column-level handles sit on the left/right of each row, so top-to-bottom
  // only reads well when columns are hidden.
  const allowVertical = columnMode === 'none';
  const groups = connectedComponents([...tableIds], relationships).map((ids) => {
    const members = new Set(ids);
    const rels = relationships.filter((r) => members.has(r.from.table));
    const options = [layoutGroup(ids, sizes, rels, 'LR', conceptual)];
    if (allowVertical && rels.some((r) => r.from.table !== r.to.table)) {
      options.push(layoutGroup(ids, sizes, rels, 'TB', conceptual));
    }
    return options;
  });

  // Try every group horizontal, every group vertical, and each group in
  // whichever direction best matches the viewport's shape.
  const aspect = vp.width / vp.height;
  const closestToViewport = (opts) =>
    opts.reduce((a, b) =>
      Math.abs(Math.log(a.width / a.height / aspect)) <= Math.abs(Math.log(b.width / b.height / aspect)) ? a : b,
    );
  const candidates = [groups.map((opts) => opts[0])];
  if (groups.some((opts) => opts.length > 1)) {
    candidates.push(groups.map((opts) => opts.at(-1)));
    candidates.push(groups.map(closestToViewport));
  }

  let chosen = null;
  for (const layouts of candidates) {
    const packed = packToViewport(layouts, vp);
    if (!chosen || packed.zoom > chosen.packed.zoom + 1e-6) chosen = { layouts, packed };
  }

  const placement = new Map();
  chosen.layouts.forEach((layout, i) => {
    const offset = chosen.packed.offsets[i];
    for (const [id, p] of layout.positions) {
      placement.set(id, { x: offset.x + p.x, y: offset.y + p.y, dir: layout.dir });
    }
  });

  const nodes = model.tables.map((table) => {
    const { x, y } = placement.get(table.id);
    return {
      id: table.id,
      type: 'table',
      position: { x, y },
      data: { table, columnMode, level: model.level ?? 'physical' },
    };
  });

  const edges = relationships.map((r) => {
    const vertical = placement.get(r.from.table).dir === 'TB' && r.from.table !== r.to.table;
    const fromCol = r.from.columns[0];
    const toCol = r.to.columns[0];
    let sourceHandle;
    let targetHandle;
    if (vertical) {
      sourceHandle = TABLE_HANDLE_BOTTOM;
      targetHandle = TABLE_HANDLE_TOP;
    } else {
      sourceHandle =
        r.from.columns.length === 1 && visibleCols.get(r.from.table).has(fromCol)
          ? `${fromCol}-out`
          : TABLE_HANDLE_OUT;
      targetHandle =
        r.to.columns.length === 1 && visibleCols.get(r.to.table).has(toCol)
          ? `${toCol}-in`
          : TABLE_HANDLE_IN;
    }
    return {
      id: r.id,
      source: r.from.table,
      target: r.to.table,
      sourceHandle,
      targetHandle,
      type: 'smoothstep',
      // An unspecified ('none') end has no marker.
      markerStart: r.childEnd === 'none' ? undefined : `erd-${r.childEnd ?? 'many'}`,
      markerEnd: r.parentEnd === 'none' ? undefined : `erd-${r.parentEnd ?? 'one'}`,
      className: ['erd-edge', r.inferred && 'inferred', r.proposed && 'proposed', r.drawn && 'drawn', r.defined && 'defined', r.override && 'overridden']
        .filter(Boolean)
        .join(' '),
      data: { relationship: r },
    };
  });

  return { nodes, edges };
}

// ---------------------------------------------------------------------------
// Tidy up: an optimised arrangement.
//
// The plain auto layout runs dagre once per connected group. Tidy up tries
// many variants of each group — left-to-right and top-to-bottom, dagre's three
// rankers, several spacings and node orders — and keeps whichever draws the
// fewest line crossings, then the fewest lines running through other tables,
// then the shortest lines. Tables in the same user-defined group are laid out
// together, so their group box doesn't straddle other tables.
// ---------------------------------------------------------------------------

/** Deterministic pseudo-random numbers, so Tidy up gives the same result each time. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const orient = (ax, ay, bx, by, cx, cy) => Math.sign((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));

function segmentsCross(p, q) {
  return (
    orient(p.x1, p.y1, p.x2, p.y2, q.x1, q.y1) * orient(p.x1, p.y1, p.x2, p.y2, q.x2, q.y2) < 0 &&
    orient(q.x1, q.y1, q.x2, q.y2, p.x1, p.y1) * orient(q.x1, q.y1, q.x2, q.y2, p.x2, p.y2) < 0
  );
}

/** Whether a segment passes through a rectangle (Liang–Barsky clipping). */
function segmentHitsRect(s, r) {
  let t0 = 0;
  let t1 = 1;
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  const edges = [
    [-dx, s.x1 - r.x],
    [dx, r.x + r.width - s.x1],
    [-dy, s.y1 - r.y],
    [dy, r.y + r.height - s.y1],
  ];
  for (const [pp, qq] of edges) {
    if (pp === 0) {
      if (qq < 0) return false;
      continue;
    }
    const t = qq / pp;
    if (pp < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}

/** Each pair of linked tables once (direction and self-links ignored). */
function uniquePairs(links) {
  const seen = new Set();
  const pairs = [];
  for (const { from, to } of links) {
    if (from === to) continue;
    const key = from < to ? `${from}\u0000${to}` : `${to}\u0000${from}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push([from, to]);
  }
  return pairs;
}

/**
 * How tidy an arrangement is: `crossings` (pairs of lines that cross),
 * `throughTables` (lines that pass over a table they don't join) and `length`
 * (total line length). Lines are measured centre to centre. `rects` maps a
 * table id to { x, y, width, height }; `links` are { from, to } table ids.
 */
export function diagramStats(rects, links) {
  const segments = [];
  for (const [a, b] of uniquePairs(links)) {
    const ra = rects.get(a);
    const rb = rects.get(b);
    if (!ra || !rb) continue;
    segments.push({
      a,
      b,
      x1: ra.x + ra.width / 2,
      y1: ra.y + ra.height / 2,
      x2: rb.x + rb.width / 2,
      y2: rb.y + rb.height / 2,
    });
  }
  let crossings = 0;
  for (let i = 0; i < segments.length; i++) {
    const p = segments[i];
    for (let j = i + 1; j < segments.length; j++) {
      const q = segments[j];
      if (p.a === q.a || p.a === q.b || p.b === q.a || p.b === q.b) continue;
      if (segmentsCross(p, q)) crossings++;
    }
  }
  let throughTables = 0;
  let length = 0;
  // Shrink tables a little, so a line grazing a corner doesn't count.
  const inset = [...rects].map(([id, r]) => [id, { x: r.x + 4, y: r.y + 4, width: r.width - 8, height: r.height - 8 }]);
  for (const s of segments) {
    length += Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
    for (const [id, r] of inset) {
      if (id !== s.a && id !== s.b && r.width > 0 && r.height > 0 && segmentHitsRect(s, r)) throughTables++;
    }
  }
  return { crossings, throughTables, length };
}

/** One dagre run for a group of tables, with clusters for user-defined groups. */
function tidyRun(ids, sizes, links, clusterOf, { dir, ranker, nodesep, ranksep, order }) {
  const hasClusters = ids.some((id) => clusterOf.has(id));
  const g = new dagre.graphlib.Graph({ multigraph: true, compound: hasClusters });
  g.setGraph({ rankdir: dir, ranker, nodesep, ranksep, edgesep: 12, marginx: 0, marginy: 0 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const id of order) {
    g.setNode(id, { ...sizes.get(id) });
    if (clusterOf.has(id)) {
      const c = `\u0000cluster:${clusterOf.get(id)}`;
      // Room for the group's header and border.
      if (!g.hasNode(c)) g.setNode(c, { paddingTop: 48, paddingBottom: 24, paddingLeft: 24, paddingRight: 24 });
      g.setParent(id, c);
    }
  }
  links.forEach(({ from, to }, i) => {
    if (from !== to) g.setEdge(from, to, {}, `e${i}`);
  });
  dagre.layout(g);

  const raw = new Map();
  for (const id of ids) {
    const { x, y, width, height } = g.node(id);
    raw.set(id, { x: x - width / 2, y: y - height / 2, width, height });
  }
  return raw;
}

/** Moves a set of rects so the top-left of their bounds is at 0,0. */
function normalise(rects) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects.values()) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  const out = new Map([...rects].map(([id, r]) => [id, { ...r, x: r.x - minX, y: r.y - minY }]));
  return { rects: out, width: maxX - minX, height: maxY - minY };
}

/**
 * Lays the diagram out for the tidiest view. Takes the same model and options
 * as `buildGraph`, plus:
 *
 *   groups:  [{ id, members }] — user-defined groups, kept together,
 *   links:   extra { from, to } table links to lay out by (e.g. lineage),
 *   current: { [id]: { x, y } } — where the tables are now, to report on,
 *   budgetMs: how long to spend searching (roughly).
 *
 * Returns { positions: { [id]: { x, y } }, before, after, tried }, where
 * `before`/`after` are `diagramStats` for the current and tidied arrangement.
 */
export function tidyLayout(
  model,
  {
    columnMode = 'all',
    showInferred = true,
    viewport = DEFAULT_VIEWPORT,
    groups = [],
    links: extraLinks = [],
    current = null,
    budgetMs = 1500,
  } = {},
) {
  const started = Date.now();
  const conceptual = model.level === 'conceptual';
  if (conceptual) columnMode = 'none';
  const vp = viewport?.width > 0 && viewport?.height > 0 ? viewport : DEFAULT_VIEWPORT;

  const tableIds = new Set(model.tables.map((t) => t.id));
  const sizes = new Map();
  for (const table of model.tables) {
    const cols = visibleColumns(table, columnMode);
    const hasMore = columnMode !== 'none' && cols.length < table.columns.length;
    sizes.set(
      table.id,
      conceptual
        ? { width: CONCEPT_WIDTH, height: CONCEPT_HEIGHT }
        : { width: NODE_WIDTH, height: nodeHeight(cols.length, hasMore) },
    );
  }
  const links = [
    ...model.relationships
      .filter((r) => tableIds.has(r.from.table) && tableIds.has(r.to.table) && (showInferred || !r.inferred))
      .map((r) => ({ from: r.from.table, to: r.to.table })),
    ...extraLinks.filter((l) => tableIds.has(l.from) && tableIds.has(l.to)),
  ];

  const clusterOf = new Map();
  for (const g of groups ?? []) {
    const members = (g.members ?? []).filter((id) => tableIds.has(id) && !clusterOf.has(id));
    if (members.length > 1) for (const id of members) clusterOf.set(id, g.id);
  }
  // Tables in the same group are laid out together even when nothing links them.
  const together = [...links.map((l) => ({ from: { table: l.from }, to: { table: l.to } }))];
  const firstOf = new Map();
  for (const [id, c] of clusterOf) {
    if (firstOf.has(c)) together.push({ from: { table: firstOf.get(c) }, to: { table: id } });
    else firstOf.set(c, id);
  }
  const components = connectedComponents([...tableIds], together);

  const unit = conceptual ? (CONCEPT_WIDTH + CONCEPT_HEIGHT) / 2 : NODE_WIDTH;
  const aspect = vp.width / vp.height;
  const score = (stats, width, height) =>
    stats.crossings * 10 +
    stats.throughTables * 6 +
    stats.length / unit +
    // A slight preference for groups shaped like the screen.
    Math.abs(Math.log(Math.max(width, 1) / Math.max(height, 1) / aspect)) * 2;

  let tried = 0;
  const totalLinks = Math.max(1, links.length);
  let linksLeft = totalLinks;
  const laid = components.map((ids) => {
    const members = new Set(ids);
    const own = links.filter((l) => members.has(l.from) && members.has(l.to));
    if (ids.length === 1) {
      const id = ids[0];
      return { rects: new Map([[id, { x: 0, y: 0, ...sizes.get(id) }]]), ...sizes.get(id) };
    }
    // Each group gets a share of the time in proportion to its lines.
    const share = Math.max(1, own.length) / linksLeft;
    linksLeft = Math.max(1, linksLeft - own.length);
    const deadline = Date.now() + Math.max(40, (budgetMs - (Date.now() - started)) * share);

    const random = seeded(ids.length * 7919 + own.length);
    const byDegree = [...ids].sort(
      (a, b) =>
        own.filter((l) => l.from === b || l.to === b).length - own.filter((l) => l.from === a || l.to === a).length,
    );
    const orders = [ids, [...ids].reverse(), byDegree, ...Array.from({ length: 4 }, () => shuffled(ids, random))];
    const variants = [];
    for (const order of orders) {
      for (const ranker of ['network-simplex', 'tight-tree', 'longest-path']) {
        for (const spread of [1, 1.6]) {
          for (const dir of ['LR', 'TB']) {
            variants.push({
              dir,
              ranker,
              order,
              nodesep: Math.round((conceptual ? 30 : 24) * spread),
              ranksep: Math.round((dir === 'TB' ? 60 : conceptual ? 100 : 90) * spread),
            });
          }
        }
      }
    }

    let best = null;
    for (const [i, v] of variants.entries()) {
      // The first few (the plain layout each way) always run; the rest while time allows.
      if (i >= 4 && Date.now() > deadline) break;
      let raw;
      try {
        raw = tidyRun(ids, sizes, own, clusterOf, v);
      } catch {
        continue;
      }
      tried++;
      const placed = normalise(raw);
      const stats = diagramStats(placed.rects, own);
      const s = score(stats, placed.width, placed.height);
      if (!best || s < best.score - 1e-9) best = { ...placed, stats, score: s };
      if (best.stats.crossings === 0 && best.stats.throughTables === 0 && i >= 12) break;
    }
    return best;
  });

  const packed = packToViewport(laid, vp);
  const positions = {};
  const finalRects = new Map();
  laid.forEach((l, i) => {
    const offset = packed.offsets[i];
    for (const [id, r] of l.rects) {
      positions[id] = { x: Math.round(offset.x + r.x), y: Math.round(offset.y + r.y) };
      finalRects.set(id, { ...r, ...positions[id] });
    }
  });

  let before = null;
  if (current) {
    const rects = new Map();
    for (const id of tableIds) if (current[id]) rects.set(id, { ...sizes.get(id), ...current[id] });
    before = diagramStats(rects, links);
  }
  return { positions, before, after: diagramStats(finalRects, links), tried };
}

/** Each table's box at a model level and column mode. */
function tableSizes(model, columnMode) {
  const conceptual = model.level === 'conceptual';
  const sizes = new Map();
  for (const table of model.tables) {
    const cols = visibleColumns(table, conceptual ? 'none' : columnMode);
    const hasMore = !conceptual && columnMode !== 'none' && cols.length < table.columns.length;
    sizes.set(
      table.id,
      conceptual ? { width: CONCEPT_WIDTH, height: CONCEPT_HEIGHT } : { width: NODE_WIDTH, height: nodeHeight(cols.length, hasMore) },
    );
  }
  return sizes;
}

/**
 * Tables in a grid, in `order`: by rows (`byRows`) of `across` tables, each row
 * as tall as its tallest table, or by columns of `across` tables stacked
 * tightly. Wide gaps across leave room for the labels on lines between them.
 */
function gridRun(order, sizes, across, byRows, gapX, gapY) {
  const raw = new Map();
  if (byRows) {
    let y = 0;
    for (let i = 0; i < order.length; i += across) {
      const row = order.slice(i, i + across);
      let x = 0;
      for (const id of row) {
        raw.set(id, { x, y, ...sizes.get(id) });
        x += sizes.get(id).width + gapX;
      }
      y += Math.max(...row.map((id) => sizes.get(id).height)) + gapY;
    }
  } else {
    const per = Math.ceil(order.length / across);
    let x = 0;
    for (let i = 0; i < order.length; i += per) {
      const col = order.slice(i, i + per);
      let y = 0;
      for (const id of col) {
        raw.set(id, { x, y, ...sizes.get(id) });
        y += sizes.get(id).height + gapY;
      }
      x += Math.max(...col.map((id) => sizes.get(id).width)) + gapX;
    }
  }
  return raw;
}

/** Tables in the order a walk along their lines meets them, busiest first. */
function walkOrder(ids, links) {
  const next = new Map(ids.map((id) => [id, []]));
  for (const { from, to } of links) {
    if (from !== to && next.has(from) && next.has(to)) {
      next.get(from).push(to);
      next.get(to).push(from);
    }
  }
  const byDegree = [...ids].sort((a, b) => next.get(b).length - next.get(a).length);
  const seen = new Set();
  const out = [];
  for (const start of byDegree) {
    if (seen.has(start)) continue;
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const id = queue.shift();
      out.push(id);
      for (const n of [...next.get(id)].sort((a, b) => next.get(b).length - next.get(a).length)) {
        if (!seen.has(n)) {
          seen.add(n);
          queue.push(n);
        }
      }
    }
  }
  return out;
}

/** How much two sets of boxes overlap (area), with `margin` of clear space wanted around each. */
function overlapArea(mine, others, margin) {
  let area = 0;
  for (const a of mine.values()) {
    for (const b of others.values()) {
      const w = Math.min(a.x + a.width + margin, b.x + b.width) - Math.max(a.x - margin, b.x);
      const h = Math.min(a.y + a.height + margin, b.y + b.height) - Math.max(a.y - margin, b.y);
      if (w > 0 && h > 0) area += w * h;
    }
  }
  return area;
}

/**
 * Tidies one group of tables where it is: the arrangement of just its members
 * with the fewest crossing lines and lines over tables, the shortest lines and
 * the least space, keeping room between tables for line labels. Lines to tables
 * outside the group count too (those tables stay put), so linked tables end up
 * on the side facing what they link to, and the group keeps clear of its
 * neighbours. The group's top-left corner stays where it is.
 *
 * Takes the view's model, the group's table ids and:
 *   columnMode, showInferred  as for buildGraph,
 *   current: { [id]: { x, y } } — where every table is now (required),
 *   links: extra { from, to } table links (e.g. lineage),
 *   budgetMs: how long to search (roughly).
 *
 * Returns null for fewer than two tables on the diagram, else
 * { positions: { [id]: { x, y } } for the members, before, after, tried,
 * shape ('grid', 'columns', 'layered' or 'current'), unchanged }.
 */
export function tidyGroup(model, members, options = {}) {
  // One time budget for every pass: about 1.5 s at most for a big group.
  const deadline = Date.now() + 2 * (options.budgetMs ?? 700);
  const first = tidyGroupOnce(model, members, { ...options, deadline });
  if (!first || first.unchanged) return first;
  // Search again from the new arrangement until it stops improving, so the
  // result doesn't depend on where the tables happened to start.
  let result = first;
  for (let pass = 0; pass < 3 && Date.now() < deadline; pass++) {
    const next = tidyGroupOnce(model, members, { ...options, current: { ...options.current, ...result.positions }, deadline });
    if (!next || next.unchanged) break;
    result = { ...next, before: first.before, tried: result.tried + next.tried };
  }
  return { ...result, unchanged: false };
}

function tidyGroupOnce(
  model,
  members,
  { columnMode = 'all', showInferred = true, current = {}, links: extraLinks = [], budgetMs = 700, deadline = Infinity } = {},
) {
  const started = Date.now();
  // Layouts to try until here; refining until the deadline.
  const searchUntil = Math.min(started + budgetMs, deadline - budgetMs / 2);
  const conceptual = model.level === 'conceptual';
  const sizes = tableSizes(model, columnMode);
  const ids = [...new Set(members)].filter((id) => sizes.has(id) && current[id]);
  if (ids.length < 2) return null;
  const inside = new Set(ids);
  const placed = (id) => sizes.has(id) && current[id];
  const links = [
    ...model.relationships.filter((r) => showInferred || !r.inferred).map((r) => ({ from: r.from.table, to: r.to.table })),
    ...extraLinks,
  ].filter((l) => placed(l.from) && placed(l.to) && l.from !== l.to);
  const own = links.filter((l) => inside.has(l.from) && inside.has(l.to));
  // Every line that a move of the group can change.
  const touching = links.filter((l) => inside.has(l.from) || inside.has(l.to));
  const others = new Map();
  for (const id of sizes.keys()) if (!inside.has(id) && current[id]) others.set(id, { ...sizes.get(id), ...current[id] });
  const anchor = { x: Math.min(...ids.map((id) => current[id].x)), y: Math.min(...ids.map((id) => current[id].y)) };

  const unit = conceptual ? (CONCEPT_WIDTH + CONCEPT_HEIGHT) / 2 : NODE_WIDTH;
  const rectsAt = (rel) => {
    const out = new Map(others);
    for (const [id, r] of rel) out.set(id, { ...r, x: anchor.x + r.x, y: anchor.y + r.y });
    return out;
  };
  const evaluate = (rel, width, height) => {
    const all = rectsAt(rel);
    const stats = diagramStats(all, touching);
    const mine = new Map([...rel].map(([id, r]) => [id, all.get(id)]));
    let overlap = overlapArea(mine, others, 24);
    // Members on top of each other (only ever in the arrangement as it is now).
    const list = [...mine.values()];
    for (let i = 0; i < list.length; i++) overlap += overlapArea(new Map([[0, list[i]]]), new Map(list.slice(i + 1).map((r, j) => [j, r])), 0);
    // Less space used is better, but never at the cost of legible lines.
    const score =
      stats.crossings * 15 + stats.throughTables * 15 + stats.length / unit + (width * height) / (unit * unit) * 0.35 + (overlap / (unit * unit)) * 25;
    return { stats, score };
  };
  const extent = (rel) => ({
    width: Math.max(...[...rel.values()].map((r) => r.x + r.width)) - Math.min(...[...rel.values()].map((r) => r.x)),
    height: Math.max(...[...rel.values()].map((r) => r.y + r.height)) - Math.min(...[...rel.values()].map((r) => r.y)),
  });
  // The best arrangement, and a few runners-up to refine.
  const top = [];
  const keep = (c) => {
    if (!best || c.score < best.score - 1e-9) best = c;
    top.push(c);
    top.sort((a, b) => a.score - b.score);
    if (top.length > 4) top.pop();
  };
  const consider = (raw, label) => {
    const n = normalise(raw);
    const flips = touching.length > own.length ? [[false, false], [true, false], [false, true], [true, true]] : [[false, false]];
    for (const [fx, fy] of flips) {
      const rel = new Map(
        [...n.rects].map(([id, r]) => [id, { ...r, x: fx ? n.width - r.x - r.width : r.x, y: fy ? n.height - r.y - r.height : r.y }]),
      );
      const { stats, score } = evaluate(rel, n.width, n.height);
      tried++;
      keep({ rel, stats, score, label });
    }
  };

  let tried = 0;
  let best = null;
  // The arrangement as it is: tidying never makes the group worse.
  {
    const rel = new Map(ids.map((id) => [id, { ...sizes.get(id), x: current[id].x - anchor.x, y: current[id].y - anchor.y }]));
    const width = Math.max(...[...rel.values()].map((r) => r.x + r.width));
    const height = Math.max(...[...rel.values()].map((r) => r.y + r.height));
    best = { rel, ...evaluate(rel, width, height), label: 'current' };
  }
  const asIs = best;
  top.push(asIs);
  const reading = [...ids].sort((a, b) => current[a].y - current[b].y || current[a].x - current[b].x);
  const walk = walkOrder(ids, own);
  const gapX = conceptual ? 60 : 72;
  const gapY = conceptual ? 36 : 44;
  // Compact grids: for groups with few lines between their tables, these use the least space.
  for (const order of [walk, reading]) {
    for (let across = 1; across <= Math.min(ids.length, Math.ceil(Math.sqrt(ids.length)) + 2); across++) {
      consider(gridRun(order, sizes, across, true, gapX, gapY), 'grid');
      consider(gridRun(order, sizes, across, false, gapX, gapY), 'columns');
    }
  }
  // Layered layouts along the lines.
  if (own.length) {
    const random = seeded(ids.length * 7919 + own.length);
    const orders = [walk, reading, [...ids].reverse(), ...Array.from({ length: 3 }, () => shuffled(ids, random))];
    let i = 0;
    search: for (const order of orders) {
      for (const ranker of ['network-simplex', 'tight-tree', 'longest-path']) {
        for (const dir of ['LR', 'TB']) {
          for (const spread of [1, 1.4]) {
            if (i++ >= 4 && Date.now() > searchUntil) break search;
            try {
              consider(
                tidyRun(ids, sizes, own, new Map(), {
                  dir,
                  ranker,
                  order,
                  nodesep: Math.round((conceptual ? 30 : 28) * spread),
                  ranksep: Math.round((dir === 'TB' ? 64 : conceptual ? 100 : 96) * spread),
                }),
                'layered',
              );
            } catch {
              // dagre gave up on this one: try the next.
            }
          }
        }
      }
    }
  }

  // Refine the best few: swap tables between their places while that helps
  // (linked tables end up side by side, lines stop running through tables).
  for (const start of top) {
    let cur = start;
    for (let improved = true; improved && Date.now() < Math.min(started + budgetMs * 2, deadline); ) {
      improved = false;
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const a = cur.rel.get(ids[i]);
          const b = cur.rel.get(ids[j]);
          const rel = new Map(cur.rel);
          rel.set(ids[i], { ...a, x: b.x, y: b.y });
          rel.set(ids[j], { ...b, x: a.x, y: a.y });
          const { width, height } = extent(rel);
          const { stats, score } = evaluate(rel, width, height);
          tried++;
          if (score < cur.score - 1e-9) {
            cur = { rel, stats, score, label: cur.label };
            improved = true;
          }
        }
      }
    }
    if (cur.score < best.score - 1e-9) best = cur;
  }
  // Only a clear improvement moves the tables (not rounding to whole pixels).
  if (best.score > asIs.score - 0.05) best = asIs;
  // A refined arrangement can start off its corner: put it back.
  if (best !== asIs) {
    const minX = Math.min(...[...best.rel.values()].map((r) => r.x));
    const minY = Math.min(...[...best.rel.values()].map((r) => r.y));
    if (minX || minY) {
      const rel = new Map([...best.rel].map(([id, r]) => [id, { ...r, x: r.x - minX, y: r.y - minY }]));
      const { width, height } = extent(rel);
      best = { ...best, rel, ...evaluate(rel, width, height) };
    }
  }

  const positions = {};
  for (const [id, r] of best.rel) positions[id] = { x: Math.round(anchor.x + r.x), y: Math.round(anchor.y + r.y) };
  const beforeRects = new Map(others);
  for (const id of ids) beforeRects.set(id, { ...sizes.get(id), ...current[id] });
  return { positions, before: diagramStats(beforeRects, touching), after: best.stats, tried, shape: best.label, unchanged: best === asIs };
}

/**
 * Shift-drag: how far to nudge a dragged table so a line runs straight. Each
 * pair is one line's ends, the dragged table's (`mine`) and the other table's
 * (`other`), as { x, y } points, with `side` the dragged table's handle side
 * ('left' | 'right' | 'top' | 'bottom'). A line leaving from the left or right
 * is straight when both ends share a y; from the top or bottom, when they
 * share an x. The nearest alignment within `threshold` wins on each axis.
 * With `oneAxis`, only the axis needing the smaller nudge is snapped, so the
 * table still slides freely along the line it is straightening.
 * Returns { dx, dy }.
 */
export function straightenSnap(pairs, threshold = 40, { oneAxis = false } = {}) {
  let dx = null;
  let dy = null;
  let bestX = threshold;
  let bestY = threshold;
  for (const { side, mine, other } of pairs) {
    if (side === 'left' || side === 'right') {
      const d = other.y - mine.y;
      if (Math.abs(d) <= bestY) {
        bestY = Math.abs(d);
        dy = d;
      }
    } else if (side === 'top' || side === 'bottom') {
      const d = other.x - mine.x;
      if (Math.abs(d) <= bestX) {
        bestX = Math.abs(d);
        dx = d;
      }
    }
  }
  if (oneAxis && dx !== null && dy !== null) {
    if (Math.abs(dx) <= Math.abs(dy)) dy = null;
    else dx = null;
  }
  return { dx: dx ?? 0, dy: dy ?? 0 };
}

/**
 * Free connection points: a line end pinned anywhere along a table's side
 * (Alt while dropping it), rather than at one of the fixed handles. The id is
 * "free:<side>:<percent>", percent measured along the side from the left (top
 * and bottom) or from the top (left and right).
 */
export const FREE_HANDLE = 'free:';
const SIDES = ['top', 'right', 'bottom', 'left'];
export function parseFreeHandle(id) {
  const m = /^free:(top|right|bottom|left):(\d{1,3})$/.exec(id ?? '');
  return m && Number(m[2]) <= 100 ? { side: m[1], pct: Number(m[2]) } : null;
}
export const freeHandleId = (side, pct) => `${FREE_HANDLE}${side}:${Math.round(pct)}`;

/**
 * The free connection point nearest `point` on the edge of `rect` ({ x, y,
 * width, height }, same coordinates). Kept a little in from the corners.
 */
export function freeHandleAt(rect, point) {
  const fx = (point.x - rect.x) / (rect.width || 1);
  const fy = (point.y - rect.y) / (rect.height || 1);
  const dist = {
    top: Math.abs(point.y - rect.y),
    bottom: Math.abs(point.y - (rect.y + rect.height)),
    left: Math.abs(point.x - rect.x),
    right: Math.abs(point.x - (rect.x + rect.width)),
  };
  const side = SIDES.reduce((best, s) => (dist[s] < dist[best] ? s : best), 'top');
  const along = side === 'top' || side === 'bottom' ? fx : fy;
  return freeHandleId(side, Math.min(96, Math.max(4, along * 100)));
}
