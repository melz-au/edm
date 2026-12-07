// The lineage of one derived column, through `derivations` (see proposals.js):
// upstream to the columns it is computed from (and theirs, when those are
// derived too) and downstream to the columns computed from it.
//
// Returns {
//   tables:  Set of table ids in the chain,
//   columns: Map of table id -> Set of column names in the chain,
//   edges:   Set of lineage line ids (`lineage:<table>:<column>:<source index>`),
//   steps:   [{ from: { table, column }, to: { table, column }, rule, direction }],
//   upstream, downstream: how many steps each way,
// }

const key = (t, c) => `${t}\u0000${String(c).toLowerCase()}`;

export function lineageOf(derivations = {}, start) {
  const tables = new Set([start.table]);
  const columns = new Map([[start.table, new Set([start.column])]]);
  const edges = new Set();
  const steps = [];
  const addColumn = (t, c) => {
    tables.add(t);
    if (!columns.has(t)) columns.set(t, new Set());
    columns.get(t).add(c);
  };
  const derivationOf = (t, c) => {
    const cols = derivations[t] ?? {};
    const name = Object.keys(cols).find((n) => n.toLowerCase() === String(c).toLowerCase());
    return name ? { name, d: cols[name] } : null;
  };

  // Upstream: what the column is computed from, and so on.
  const seenUp = new Set([key(start.table, start.column)]);
  const up = [start];
  let upstream = 0;
  while (up.length) {
    const cur = up.shift();
    const found = derivationOf(cur.table, cur.column);
    if (!found) continue;
    found.d.sources.forEach((src, i) => {
      addColumn(src.table, src.column);
      edges.add(`lineage:${cur.table}:${found.name}:${i}`);
      steps.push({ from: src, to: { table: cur.table, column: found.name }, rule: found.d.rule, direction: 'up' });
      upstream++;
      if (!seenUp.has(key(src.table, src.column))) {
        seenUp.add(key(src.table, src.column));
        up.push(src);
      }
    });
  }

  // Downstream: columns computed from it, and so on.
  const users = new Map(); // source key -> [{ table, column, index, rule }]
  for (const [t, cols] of Object.entries(derivations)) {
    for (const [c, d] of Object.entries(cols)) {
      d.sources.forEach((src, i) => {
        const k = key(src.table, src.column);
        if (!users.has(k)) users.set(k, []);
        users.get(k).push({ table: t, column: c, index: i, rule: d.rule });
      });
    }
  }
  const seenDown = new Set([key(start.table, start.column)]);
  const down = [start];
  let downstream = 0;
  while (down.length) {
    const cur = down.shift();
    for (const u of users.get(key(cur.table, cur.column)) ?? []) {
      addColumn(u.table, u.column);
      edges.add(`lineage:${u.table}:${u.column}:${u.index}`);
      steps.push({ from: cur, to: { table: u.table, column: u.column }, rule: u.rule, direction: 'down' });
      downstream++;
      if (!seenDown.has(key(u.table, u.column))) {
        seenDown.add(key(u.table, u.column));
        down.push({ table: u.table, column: u.column });
      }
    }
  }
  return { tables, columns, edges, steps, upstream, downstream };
}
