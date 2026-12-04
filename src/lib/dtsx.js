// Reads an SSIS package (.dtsx) and finds the tables it touches and how they
// relate, to propose entities and relationships for a data model.
//
// What it understands:
//   - data flows: OLE DB / ADO.NET sources and destinations (table or SQL
//     command), their columns and data types, and Lookups (the reference
//     table, its join columns and the columns copied into the flow);
//   - SQL in Execute SQL tasks and in source and lookup commands:
//     CREATE TABLE (columns, primary and foreign keys) and JOIN ... ON a.x = b.y.
// Relationships come from foreign keys, from Lookups (a destination column
// filled from a lookup's reference column, or the lookup's join) and from
// SQL joins. Everything else is reported in `notes`.
//
// Used in the browser; no browser or Node APIs here.
import { XMLParser } from 'fast-xml-parser';
import { IDENT, proposedTableId, validateProposal, upsertEntity } from './proposals.js';

const ARRAYS = new Set([
  'Executable', 'ConnectionManager', 'component', 'property', 'input', 'output', 'inputColumn', 'outputColumn',
  'externalMetadataColumn', 'path', 'connection', 'SqlTaskData', 'pipeline',
]);
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (name) => ARRAYS.has(name),
});

const arr = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const text = (v) => (v === undefined || v === null ? '' : typeof v === 'object' ? String(v['#text'] ?? '') : String(v));
const props = (el) => Object.fromEntries(arr(el?.properties?.property).map((p) => [p['@name'], text(p)]));

// --- names -----------------------------------------------------------------

const NAME = String.raw`(?:\[[^\]]+\]|"[^"]+"|\x60[^\x60]+\x60|[A-Za-z_#@][\w$#@]*)`;
const QNAME = String.raw`${NAME}(?:\s*\.\s*${NAME}){0,3}`;
const unquote = (p) => p.trim().replace(/^[[\x22\x60]|[\]\x22\x60]$/g, '');
/** "[dbo].[FactSales]" -> { name: "FactSales", qualified: "dbo.FactSales" } */
export function tableName(raw) {
  const parts = String(raw ?? '').split(/\s*\.\s*(?![^[]*\])/).map(unquote).filter(Boolean);
  if (!parts.length) return null;
  return { name: parts[parts.length - 1], qualified: parts.join('.') };
}
const keyOf = (name) => name.toLowerCase();

/** Whether a column looks like its table's own key: id, <table>_id, <table>Key, <table>Num, <table>Code… */
function looksLikeKey(e, col) {
  const c = col.toLowerCase();
  const t = e.name.toLowerCase().replace(/^(dim|fact|fct)_?/, '').replace(/s$/, '');
  return Boolean(e.columns.get(c)?.pk) || c === 'id' || ['id', '_id', 'key', '_key', 'num', '_num', 'no', '_no', 'code', '_code'].some((s) => c === `${t}${s}`);
}

const NOT_ALIAS = new Set(['where', 'on', 'join', 'inner', 'left', 'right', 'full', 'cross', 'outer', 'group', 'order',
  'set', 'values', 'select', 'with', 'union', 'as', 'having', 'go', 'and', 'or', 'from', 'into', 'output', 'option',
  'apply', 'pivot', 'unpivot', 'when', 'then', 'else', 'end', 'limit', 'qualify', 'natural', 'using']);

// --- types -----------------------------------------------------------------

/** A neutral type from an SSIS data type: { base, length?, precision?, scale? } */
export function ssisType({ dataType, length, precision, scale }) {
  const t = String(dataType ?? '').toLowerCase();
  if (['i1', 'i2', 'ui1'].includes(t)) return { base: 'smallint' };
  if (['i4', 'ui2'].includes(t)) return { base: 'int' };
  if (['i8', 'ui4', 'ui8'].includes(t)) return { base: 'bigint' };
  if (t === 'r4') return { base: 'float' };
  if (t === 'r8') return { base: 'double' };
  if (t === 'numeric' || t === 'decimal') return { base: 'decimal', precision: Number(precision) || 18, scale: Number(scale) || 0 };
  if (t === 'cy') return { base: 'decimal', precision: 19, scale: 4 };
  if (t === 'bool') return { base: 'bool' };
  if (t === 'str' || t === 'wstr') return Number(length) > 0 ? { base: 'string', length: Number(length) } : { base: 'string' };
  if (t === 'text' || t === 'ntext') return { base: 'string' };
  if (t === 'date' || t === 'dbdate') return { base: 'date' };
  if (t === 'dbtime' || t === 'dbtime2') return { base: 'time' };
  if (t === 'dbtimestampoffset') return { base: 'timestamptz' };
  if (t.startsWith('dbtimestamp') || t === 'filetime') return { base: 'timestamp' };
  if (t === 'guid') return { base: 'uuid' };
  if (t === 'bytes' || t === 'image') return { base: 'binary' };
  return { base: 'string' };
}

/** A neutral type from a SQL (mostly SQL Server) type name and its arguments. */
export function sqlType(name, args = []) {
  const t = String(name ?? '').toLowerCase();
  const [a, b] = args.map((x) => Number(x));
  if (['tinyint', 'smallint'].includes(t)) return { base: 'smallint' };
  if (['int', 'integer'].includes(t)) return { base: 'int' };
  if (t === 'bigint') return { base: 'bigint' };
  if (['decimal', 'numeric'].includes(t)) return { base: 'decimal', precision: a || 18, scale: b || 0 };
  if (['money', 'smallmoney'].includes(t)) return { base: 'decimal', precision: 19, scale: 4 };
  if (['float', 'double'].includes(t)) return { base: 'double' };
  if (t === 'real') return { base: 'float' };
  if (['bit', 'boolean', 'bool'].includes(t)) return { base: 'bool' };
  if (['char', 'nchar', 'varchar', 'nvarchar'].includes(t)) return a > 0 ? { base: 'string', length: a } : { base: 'string' };
  if (['text', 'ntext', 'string', 'xml', 'sysname'].includes(t)) return { base: 'string' };
  if (t === 'date') return { base: 'date' };
  if (t === 'time') return { base: 'time' };
  if (t === 'datetimeoffset') return { base: 'timestamptz' };
  if (['datetime', 'datetime2', 'smalldatetime', 'timestamp'].includes(t)) return { base: 'timestamp' };
  if (t === 'uniqueidentifier') return { base: 'uuid' };
  if (['binary', 'varbinary', 'image'].includes(t)) return { base: 'binary' };
  return { base: 'string' };
}

/** A neutral type in the model's dialect: Postgres (Lakebase) or Spark SQL (Unity Catalog, demo). */
export function dialectType(spec, source) {
  const pg = source === 'lakebase';
  switch (spec.base) {
    case 'smallint': return pg ? 'smallint' : 'SMALLINT';
    case 'int': return pg ? 'integer' : 'INT';
    case 'bigint': return pg ? 'bigint' : 'BIGINT';
    case 'float': return pg ? 'real' : 'FLOAT';
    case 'double': return pg ? 'double precision' : 'DOUBLE';
    case 'decimal': return pg ? `numeric(${spec.precision},${spec.scale})` : `DECIMAL(${spec.precision},${spec.scale})`;
    case 'bool': return pg ? 'boolean' : 'BOOLEAN';
    case 'date': return pg ? 'date' : 'DATE';
    case 'time': return pg ? 'time' : 'STRING';
    case 'timestamp': return pg ? 'timestamp' : 'TIMESTAMP';
    case 'timestamptz': return pg ? 'timestamptz' : 'TIMESTAMP';
    case 'uuid': return pg ? 'uuid' : 'STRING';
    case 'binary': return pg ? 'bytea' : 'BINARY';
    default: return pg ? (spec.length ? `varchar(${spec.length})` : 'text') : 'STRING';
  }
}

// --- SQL -------------------------------------------------------------------

const stripComments = (sql) => sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');

/** Tables after FROM / JOIN / INTO / UPDATE, with their aliases. */
export function tableRefs(sql) {
  const out = [];
  const re = new RegExp(String.raw`\b(?:FROM|JOIN|INTO|UPDATE)\s+(${QNAME})(?:\s+(?:AS\s+)?(${NAME}))?`, 'gi');
  for (const m of stripComments(sql).matchAll(re)) {
    const t = tableName(m[1]);
    if (!t || t.name.startsWith('#') || t.name.startsWith('@')) continue;
    const alias = m[2] && !NOT_ALIAS.has(unquote(m[2]).toLowerCase()) ? unquote(m[2]) : null;
    out.push({ ...t, alias, order: out.length });
  }
  return out;
}

/** Column pairs joined with a.x = b.y between two different tables. */
export function sqlJoins(sql) {
  const refs = tableRefs(sql);
  const byAlias = new Map();
  for (const r of refs) {
    byAlias.set(r.name.toLowerCase(), r);
    if (r.alias) byAlias.set(r.alias.toLowerCase(), r);
  }
  const out = [];
  const re = new RegExp(String.raw`(${NAME})\s*\.\s*(${NAME})\s*=\s*(${NAME})\s*\.\s*(${NAME})`, 'g');
  for (const m of stripComments(sql).matchAll(re)) {
    const a = byAlias.get(unquote(m[1]).toLowerCase());
    const b = byAlias.get(unquote(m[3]).toLowerCase());
    if (!a || !b || a.name.toLowerCase() === b.name.toLowerCase()) continue;
    out.push({ left: { table: a, column: unquote(m[2]) }, right: { table: b, column: unquote(m[4]) } });
  }
  return out;
}

/** Splits at top-level commas. */
function splitTop(s) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/** Output columns of a SELECT mapped to the table they come from: name -> { table, column }. */
export function selectColumns(sql) {
  const clean = stripComments(sql);
  const sel = /\bSELECT\s+(?:DISTINCT\s+|TOP\s*\(?\s*\d+\s*\)?\s+)*([\s\S]*?)\bFROM\b/i.exec(clean);
  if (!sel) return new Map();
  const refs = tableRefs(clean);
  const byAlias = new Map();
  for (const r of refs) {
    byAlias.set(r.name.toLowerCase(), r);
    if (r.alias) byAlias.set(r.alias.toLowerCase(), r);
  }
  const only = refs.length === 1 ? refs[0] : null;
  const out = new Map();
  const item = new RegExp(String.raw`^(?:(${NAME})\s*\.\s*)?(${NAME})(?:\s+(?:AS\s+)?(${NAME}))?$`, 'i');
  for (const part of splitTop(sel[1])) {
    const m = item.exec(part);
    if (!m) continue;
    const table = m[1] ? byAlias.get(unquote(m[1]).toLowerCase()) : only;
    if (!table) continue;
    const column = unquote(m[2]);
    out.set((m[3] ? unquote(m[3]) : column).toLowerCase(), { table, column });
  }
  return out;
}

/** CREATE TABLE statements: columns, primary keys and foreign keys. */
export function createTables(sql) {
  const clean = stripComments(sql);
  const out = [];
  const re = new RegExp(String.raw`\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QNAME})\s*\(`, 'gi');
  for (const m of clean.matchAll(re)) {
    const t = tableName(m[1]);
    if (!t || t.name.startsWith('#')) continue;
    // The body runs to the matching closing parenthesis.
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < clean.length && depth; i++) {
      if (clean[i] === '(') depth++;
      if (clean[i] === ')') depth--;
    }
    const body = clean.slice(start, i - 1);
    const table = { ...t, columns: [], foreignKeys: [] };
    const pk = new Set();
    for (let part of splitTop(body)) {
      part = part.replace(new RegExp(String.raw`^CONSTRAINT\s+${NAME}\s+`, 'i'), '');
      const tablePk = /^PRIMARY\s+KEY(?:\s+(?:CLUSTERED|NONCLUSTERED))?\s*\(([^)]*)\)/i.exec(part);
      if (tablePk) {
        tablePk[1].split(',').map((c) => unquote(c.replace(/\s+(ASC|DESC)$/i, ''))).forEach((c) => pk.add(c.toLowerCase()));
        continue;
      }
      const tableFk = new RegExp(String.raw`^FOREIGN\s+KEY\s*\(([^)]*)\)\s*REFERENCES\s+(${QNAME})\s*\(([^)]*)\)`, 'i').exec(part);
      if (tableFk) {
        const from = tableFk[1].split(',').map(unquote);
        const to = tableFk[3].split(',').map(unquote);
        from.forEach((c, k) => to[k] && table.foreignKeys.push({ column: c, references: { table: tableName(tableFk[2]), column: to[k] } }));
        continue;
      }
      if (/^(UNIQUE|CHECK|INDEX|KEY|PERIOD)\b/i.test(part)) continue;
      const col = new RegExp(String.raw`^(${NAME})\s+([A-Za-z_][\w]*)\s*(?:\(\s*([^)]*)\))?([\s\S]*)$`).exec(part);
      if (!col) continue;
      const name = unquote(col[1]);
      const rest = col[4] ?? '';
      const args = (col[3] ?? '').split(',').map((x) => x.trim()).filter((x) => /^\d+$/.test(x));
      table.columns.push({ name, type: sqlType(col[2], args), nullable: !/\bNOT\s+NULL\b/i.test(rest) && !/\bPRIMARY\s+KEY\b/i.test(rest) });
      if (/\bPRIMARY\s+KEY\b/i.test(rest)) pk.add(name.toLowerCase());
      const ref = new RegExp(String.raw`\bREFERENCES\s+(${QNAME})\s*\(\s*(${NAME})\s*\)`, 'i').exec(rest);
      if (ref) table.foreignKeys.push({ column: name, references: { table: tableName(ref[1]), column: unquote(ref[2]) } });
    }
    for (const c of table.columns) c.pk = pk.has(c.name.toLowerCase());
    out.push(table);
  }
  return out;
}

// --- package ---------------------------------------------------------------

function roleOf(component, p) {
  const id = `${component['@componentClassID'] ?? ''} ${p.UserComponentTypeName ?? ''} ${component['@contactInfo'] ?? ''} ${component['@description'] ?? ''}`;
  if (/lookup/i.test(id)) return 'lookup';
  if (/merge\s*join|mergejoin/i.test(id)) return 'mergejoin';
  if (/destination|\bdest\b/i.test(id)) return 'destination';
  if (/source|\bsrc\b/i.test(id)) return 'source';
  return null;
}

const colOf = (el) => ({
  name: el['@name'] ?? el['@cachedName'],
  type: ssisType({
    dataType: el['@dataType'] ?? el['@cachedDataType'],
    length: el['@length'] ?? el['@cachedLength'],
    precision: el['@precision'] ?? el['@cachedPrecision'],
    scale: el['@scale'] ?? el['@cachedScale'],
  }),
});
const lineageOf = (el) => el['@lineageId'] ?? el['@id'];

/** Every data flow and SQL statement in the package, with the name of the task it is in. */
function collect(node, task, out) {
  if (Array.isArray(node)) {
    for (const n of node) collect(n, task, out);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const here = node['@ObjectName'] && (node['@ExecutableType'] || node['@CreationName']) ? node['@ObjectName'] : task;
  for (const [k, v] of Object.entries(node)) {
    if (k === 'pipeline') for (const p of arr(v)) out.flows.push({ task: here, pipeline: p });
    else if (k === 'SqlTaskData') {
      for (const t of arr(v)) if (t['@SqlStatementSource']) out.sql.push({ task: here, sql: t['@SqlStatementSource'] });
    } else collect(v, here, out);
  }
}

/**
 * Parses a .dtsx file. Returns { package, entities, relationships, notes }:
 *   entities       [{ key, name, qualified, columns: [{ name, type, nullable, pk }], origins: [text] }]
 *   relationships  [{ from: { table: key, column }, to: { table: key, column }, via }]
 * Column types are neutral ({ base, ... }); see dialectType().
 */
export function parseDtsx(xml) {
  let doc;
  try {
    doc = parser.parse(xml);
  } catch (err) {
    throw new Error(`This isn't a readable .dtsx file: ${err.message}`);
  }
  const root = doc.Executable?.[0] ?? doc.Executable;
  if (!root) throw new Error("This doesn't look like an SSIS package: there is no DTS:Executable root element.");

  const entities = new Map();
  const relationships = [];
  const notes = [];
  const seenRels = new Set();

  const entity = (t, origin) => {
    const key = keyOf(t.name);
    if (!entities.has(key)) entities.set(key, { key, name: t.name, qualified: t.qualified, columns: new Map(), origins: new Set() });
    const e = entities.get(key);
    if (origin) e.origins.add(origin);
    return e;
  };
  const addColumn = (e, col, extra = {}) => {
    if (!col?.name) return;
    const k = col.name.toLowerCase();
    const cur = e.columns.get(k);
    // A declared type wins over a guess (a column first seen in a join has none); any key flag stays.
    const type = cur?.typed ? cur.type : col.type ?? cur?.type ?? { base: 'string' };
    e.columns.set(k, {
      name: cur?.name ?? col.name,
      type,
      typed: Boolean(cur?.typed || col.type),
      nullable: cur?.nullable ?? col.nullable ?? true,
      pk: Boolean(cur?.pk || col.pk || extra.pk),
    });
  };
  const relate = (from, to, via) => {
    if (!from?.column || !to?.column) return;
    const id = `${keyOf(from.table)}.${from.column.toLowerCase()}>${keyOf(to.table)}.${to.column.toLowerCase()}`;
    if (seenRels.has(id) || keyOf(from.table) === keyOf(to.table)) return;
    seenRels.add(id);
    relationships.push({ from: { table: keyOf(from.table), column: from.column }, to: { table: keyOf(to.table), column: to.column }, via });
  };
  const fromSql = (sql, origin) => {
    for (const ct of createTables(sql)) {
      const e = entity(ct, origin);
      for (const c of ct.columns) addColumn(e, c);
      for (const fk of ct.foreignKeys) {
        if (!fk.references.table) continue;
        const target = entity(fk.references.table, origin);
        addColumn(target, { name: fk.references.column, type: e.columns.get(fk.column.toLowerCase())?.type, pk: true });
        relate({ table: ct.name, column: fk.column }, { table: fk.references.table.name, column: fk.references.column }, `foreign key in ${origin}`);
      }
    }
    // One relationship per pair of joined tables; a join on several columns is noted in `via`.
    const pairs = new Map();
    for (const j of sqlJoins(sql)) {
      const id = [j.left.table.name, j.right.table.name].map(keyOf).sort().join('|');
      if (!pairs.has(id)) pairs.set(id, []);
      pairs.get(id).push(j);
    }
    for (const joins of pairs.values()) {
      for (const j of joins) {
        addColumn(entity(j.left.table, origin), { name: j.left.column });
        addColumn(entity(j.right.table, origin), { name: j.right.column });
      }
      const j = joins[0];
      const a = entities.get(keyOf(j.left.table.name));
      const b = entities.get(keyOf(j.right.table.name));
      // The parent is the side whose column looks like its own key; failing that, the table joined in later.
      const aKey = looksLikeKey(a, j.left.column);
      const bKey = looksLikeKey(b, j.right.column);
      const leftIsParent = aKey !== bKey ? aKey : j.left.table.order > j.right.table.order;
      const [child, parent] = leftIsParent ? [j.right, j.left] : [j.left, j.right];
      const on = joins.length > 1 ? ` (joined on ${joins.map((x) => (x === j || leftIsParent ? x.right.column : x.left.column)).join(', ')})` : '';
      relate({ table: child.table.name, column: child.column }, { table: parent.table.name, column: parent.column }, `join in ${origin}${on}`);
    }
  };

  const found = { flows: [], sql: [] };
  collect(root, root['@ObjectName'] ?? 'Package', found);

  for (const { task, sql } of found.sql) fromSql(sql, `Execute SQL task "${task}"`);

  for (const { task, pipeline } of found.flows) {
    const components = arr(pipeline.components?.component);
    const lineage = new Map(); // lineage id -> { role, component, column, table?, copyFrom? }
    const lookups = [];
    const destinations = [];
    for (const c of components) {
      const p = props(c);
      const role = roleOf(c, p);
      const label = `"${c['@name']}" in data flow "${task}"`;
      const outputs = arr(c.outputs?.output).filter((o) => String(o['@isErrorOut']).toLowerCase() !== 'true');
      if (role === 'source') {
        const sql = p.SqlCommand || '';
        const direct = tableName(p.OpenRowset || p.TableOrViewName || '');
        const fromSqlCols = sql ? selectColumns(sql) : new Map();
        if (sql) fromSql(sql, `source ${label}`);
        const target = direct ?? (sql ? tableRefs(sql)[0] : null);
        if (!target && !fromSqlCols.size) {
          if (p.OpenRowsetVariable || p.SqlCommandVariable) notes.push(`Source ${label} reads a table named in a variable, so its table is unknown.`);
          else notes.push(`Source ${label} has no table or SQL command it could read.`);
        }
        for (const o of outputs) {
          const external = new Map(arr(o.externalMetadataColumns?.externalMetadataColumn).map((x) => [x['@refId'] ?? x['@id'], x['@name']]));
          for (const oc of arr(o.outputColumns?.outputColumn)) {
            const col = colOf(oc);
            const mapped = fromSqlCols.get(String(col.name).toLowerCase());
            const table = direct ?? mapped?.table ?? target;
            const column = direct ? external.get(oc['@externalMetadataColumnId']) ?? col.name : mapped?.column ?? col.name;
            if (table) addColumn(entity(table, `source ${label}`), { name: column, type: col.type });
            lineage.set(lineageOf(oc), { role, component: c, table: table?.name, column });
          }
        }
      } else if (role === 'lookup') {
        const sql = p.SqlCommand || p.SqlCommandParam || '';
        const ref = tableName(p.OpenRowset || '') ?? (sql ? tableRefs(sql)[0] : null);
        if (sql) fromSql(sql, `lookup ${label}`);
        if (!ref) {
          notes.push(`Lookup ${label} has no reference table it could read.`);
          continue;
        }
        const refEntity = entity(ref, `lookup ${label}`);
        const joins = [];
        for (const input of arr(c.inputs?.input)) {
          for (const ic of arr(input.inputColumns?.inputColumn)) {
            const joinTo = props(ic).JoinToReferenceColumn;
            if (!joinTo) continue;
            addColumn(refEntity, { name: joinTo, type: colOf(ic).type });
            joins.push({ lineage: lineageOf(ic), refColumn: joinTo });
          }
        }
        const copies = [];
        for (const o of outputs) {
          for (const oc of arr(o.outputColumns?.outputColumn)) {
            const copyFrom = props(oc).CopyFromReferenceColumn;
            if (!copyFrom) continue;
            const isKey = /(key|id)$/i.test(copyFrom);
            addColumn(refEntity, { name: copyFrom, type: colOf(oc).type }, { pk: isKey && copies.every((x) => !x.isKey) });
            copies.push({ copyFrom, isKey });
            lineage.set(lineageOf(oc), { role, component: c, table: ref.name, column: copyFrom, copyFrom });
          }
        }
        // With nothing copied, the reference table's join column is its key.
        if (!copies.some((x) => x.isKey) && joins.length === 1) addColumn(refEntity, { name: joins[0].refColumn }, { pk: true });
        lookups.push({ component: c, ref, joins, label });
      } else if (role === 'destination') {
        const t = tableName(p.OpenRowset || p.TableOrViewName || '');
        if (!t) {
          notes.push(`Destination ${label} writes to a table named in a variable or a file, so it isn't proposed.`);
          continue;
        }
        const e = entity(t, `destination ${label}`);
        const inputs = arr(c.inputs?.input);
        for (const input of inputs) {
          const external = arr(input.externalMetadataColumns?.externalMetadataColumn);
          for (const x of external) addColumn(e, colOf(x));
          if (!external.length) for (const ic of arr(input.inputColumns?.inputColumn)) addColumn(e, colOf(ic));
        }
        destinations.push({ component: c, table: t, inputs, label });
      } else if (role === 'mergejoin') {
        notes.push(`Merge join "${c['@name']}" in data flow "${task}" isn't analysed; check the relationship between its inputs by hand.`);
      }
    }

    // A destination column filled from a lookup's reference column refers to that table.
    const usedLookups = new Set();
    for (const d of destinations) {
      for (const input of d.inputs) {
        const external = new Map(arr(input.externalMetadataColumns?.externalMetadataColumn).map((x) => [x['@refId'] ?? x['@id'], x['@name']]));
        for (const ic of arr(input.inputColumns?.inputColumn)) {
          const up = lineage.get(lineageOf(ic));
          if (up?.role !== 'lookup' || !up.copyFrom) continue;
          const column = external.get(ic['@externalMetadataColumnId']) ?? ic['@cachedName'];
          relate({ table: d.table.name, column }, { table: up.table, column: up.copyFrom }, `lookup "${up.component['@name']}" in data flow "${task}"`);
          usedLookups.add(up.component);
        }
      }
    }
    // Otherwise the lookup's join says how the source relates to the reference table.
    for (const l of lookups) {
      if (usedLookups.has(l.component)) continue;
      for (const j of l.joins) {
        const up = lineage.get(j.lineage);
        if (up?.table) relate({ table: up.table, column: up.column }, { table: l.ref.name, column: j.refColumn }, `lookup ${l.label}`);
      }
    }
  }

  // A table with no known key gets one when exactly one column is named like its key.
  for (const e of entities.values()) {
    if ([...e.columns.values()].some((c) => c.pk)) continue;
    const keys = [...e.columns.values()].filter((c) => looksLikeKey(e, c.name));
    if (keys.length === 1) Object.assign(keys[0], { pk: true, nullable: false });
  }

  if (!found.flows.length && !found.sql.length) notes.push('The package has no data flows or Execute SQL tasks to read.');
  return {
    package: root['@ObjectName'] ?? null,
    entities: [...entities.values()].map((e) => ({ ...e, columns: [...e.columns.values()].map(({ typed, ...c }) => c), origins: [...e.origins] })),
    relationships,
    notes,
  };
}

// --- proposal ----------------------------------------------------------------

/** A valid entity or column name from a source name. */
export function safeName(name) {
  let n = String(name ?? '').replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (!/^[A-Za-z_]/.test(n)) n = `t_${n}`;
  return n.slice(0, 63) || 'unnamed';
}

/**
 * Matches a parsed package against the schema on the canvas and the data model.
 * Returns { entities, relationships, notes } ready for review:
 *   entities       [{ key, name, id, status: 'new' | 'exists' | 'proposed', columns, origins }]
 *   relationships  [{ key, from: { id, column }, to: { id, column }, via, label }]
 */
export function proposeFromDtsx(parsed, { source, scope, model, proposal }) {
  const schemaTables = new Map((model?.tables ?? []).filter((t) => !t.external && !t.proposed).map((t) => [t.name.toLowerCase(), t]));
  const proposed = new Map((proposal?.tables ?? []).map((t) => [t.name.toLowerCase(), t]));
  const byKey = new Map();
  const entities = parsed.entities.map((e) => {
    const name = safeName(e.name);
    const existing = schemaTables.get(name.toLowerCase());
    const already = proposed.get(name.toLowerCase());
    const status = existing ? 'exists' : already ? 'proposed' : 'new';
    const seen = new Set();
    const columns = e.columns
      .map((c) => ({ name: safeName(c.name), type: dialectType(c.type, source), nullable: c.pk ? false : c.nullable !== false, pk: Boolean(c.pk), comment: null }))
      .filter((c) => !seen.has(c.name.toLowerCase()) && seen.add(c.name.toLowerCase()));
    const out = {
      key: e.key,
      name: existing?.name ?? already?.name ?? name,
      id: existing?.id ?? proposedTableId(scope, already?.name ?? name),
      status,
      columns: existing ? existing.columns : already ? already.columns : columns,
      origins: e.origins,
    };
    byKey.set(e.key, out);
    return out;
  });
  const columnIn = (e, name) => e.columns.find((c) => c.name.toLowerCase() === safeName(name).toLowerCase())?.name ?? null;
  const relationships = parsed.relationships
    .map((r, i) => {
      const from = byKey.get(r.from.table);
      const to = byKey.get(r.to.table);
      if (!from || !to) return null;
      const fromColumn = columnIn(from, r.from.column) ?? safeName(r.from.column);
      const toColumn = columnIn(to, r.to.column) ?? safeName(r.to.column);
      return {
        key: `r${i}`,
        from: { id: from.id, name: from.name, column: fromColumn },
        to: { id: to.id, name: to.name, column: toColumn },
        via: r.via,
        label: `${from.name}.${fromColumn} → ${to.name}.${toColumn}`,
      };
    })
    .filter(Boolean);
  return { package: parsed.package, entities, relationships, notes: parsed.notes };
}

/**
 * Adds the chosen entities and relationships to a data model. A relationship
 * from a new entity becomes a foreign key on its column (the column is added
 * when missing); any other becomes a drawn many-to-one relationship.
 */
export function applyDtsxProposal(proposal, scope, review, { entities: pickedEntities, relationships: pickedRels }) {
  const chosen = review.entities.filter((e) => e.status === 'new' && pickedEntities.has(e.key));
  const adding = new Map(chosen.map((e) => [e.id, { name: e.name, comment: null, columns: e.columns.map((c) => ({ ...c })) }]));
  const onDiagram = (id) => adding.has(id) || review.entities.some((e) => e.id === id && e.status !== 'new');
  // The columns a table has, so a key is only made to a column that is really there.
  const columnsOf = (id) => new Set((adding.get(id)?.columns ?? review.entities.find((e) => e.id === id)?.columns ?? []).map((c) => c.name));
  const drawn = [];
  for (const r of review.relationships.filter((x) => pickedRels.has(x.key))) {
    if (!onDiagram(r.from.id) || !onDiagram(r.to.id)) continue;
    const child = adding.get(r.from.id);
    const targetHas = columnsOf(r.to.id).has(r.to.column);
    if (child && targetHas && IDENT.test(r.from.column) && IDENT.test(r.to.column)) {
      let col = child.columns.find((c) => c.name === r.from.column);
      if (!col) child.columns.push((col = { name: r.from.column, type: 'BIGINT', nullable: true, pk: false, comment: null }));
      if (!col.references) {
        col.references = { table: r.to.id, column: r.to.column };
        continue;
      }
    }
    drawn.push({
      id: `dtsx:${Date.now().toString(36)}${drawn.length}`,
      from: { table: r.from.id, column: IDENT.test(r.from.column) ? r.from.column : null },
      to: { table: r.to.id, column: targetHas && IDENT.test(r.to.column) ? r.to.column : null },
      fromEnd: 'many',
      toEnd: 'one',
      phrase: null,
    });
  }
  let next = proposal;
  for (const e of adding.values()) next = upsertEntity(next, scope, e);
  next = { ...next, relationships: [...(next.relationships ?? []), ...drawn] };
  return validateProposal(next);
}
