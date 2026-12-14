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
import { IDENT, proposedTableId, setDerivation, validateProposal, upsertEntity } from './proposals.js';

const ARRAYS = new Set([
  'Executable', 'ConnectionManager', 'component', 'property', 'input', 'output', 'inputColumn', 'outputColumn',
  'externalMetadataColumn', 'path', 'connection', 'SqlTaskData', 'pipeline', 'Variable', 'PropertyExpression',
  'ScriptProject', 'ProjectItem', 'arrayElement',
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
  // A keyword after the table (FROM in "INTO #t FROM a") isn't its alias: leave it to start the next match.
  const keyword = String.raw`(?!(?:${[...NOT_ALIAS].join('|')})\b)`;
  const re = new RegExp(String.raw`\b(?:FROM|JOIN|INTO|UPDATE)\s+(${QNAME})(?:\s+(?:AS\s+)?${keyword}(${NAME}))?`, 'gi');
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
  const aliased = new RegExp(String.raw`^([\s\S]+?)\s+(?:AS\s+)?(${NAME})$`, 'i');
  const assigned = new RegExp(String.raw`^(${NAME})\s*=\s*([\s\S]+)$`);
  for (const part of splitTop(sel[1])) {
    const m = item.exec(part);
    if (m) {
      const table = m[1] ? byAlias.get(unquote(m[1]).toLowerCase()) : only;
      if (!table) continue;
      const column = unquote(m[2]);
      out.set((m[3] ? unquote(m[3]) : column).toLowerCase(), { table, column });
      continue;
    }
    // An expression: "expr AS name" or T-SQL's "name = expr". It is derived from the columns it reads.
    const a = assigned.exec(part);
    const e = a ? { expr: a[2], name: a[1] } : (() => {
      const x = aliased.exec(part);
      return x && /[(+\-*/|]|\bCASE\b/i.test(x[1]) ? { expr: x[1], name: x[2] } : null;
    })();
    if (!e) continue;
    const derived = derivedFrom(e.expr.trim(), byAlias, only);
    out.set(unquote(e.name).toLowerCase(), { derived: true, ...derived });
  }
  return out;
}

/**
 * What an SQL expression reads: { expression, sources: [{ table, column }] }, with
 * aliases in the expression replaced by table names (string literals untouched).
 */
function derivedFrom(expr, byAlias, only) {
  const saved = [];
  let masked = expr.replace(/N?'(?:[^']|'')*'/g, (m) => (saved.push(m), `\u0001${saved.length - 1}\u0002`));
  const sources = [];
  const add = (table, column) => {
    if (!sources.some((x) => x.table.name === table.name && x.column.toLowerCase() === column.toLowerCase())) sources.push({ table, column });
  };
  masked = masked.replace(new RegExp(String.raw`(${NAME})\s*\.\s*(${NAME})(?!\s*\()`, 'g'), (m, q, c) => {
    const table = byAlias.get(unquote(q).toLowerCase());
    if (!table) return m;
    add(table, unquote(c));
    return `${table.name}.${unquote(c)}`;
  });
  // With one table, unqualified names that aren't functions or keywords are its columns.
  if (only) {
    for (const m of masked.matchAll(new RegExp(String.raw`(?<![.\w\u0001])(${NAME})(?!\s*[.(])`, 'g'))) {
      const n = unquote(m[1]);
      if (/^\d/.test(n) || SQL_WORDS.has(n.toLowerCase()) || n.toLowerCase() === only.name.toLowerCase()) continue;
      add(only, n);
    }
  }
  const expression = masked.replace(/\u0001(\d+)\u0002/g, (m, i) => saved[Number(i)]).replace(/\s+/g, ' ');
  return { expression, sources };
}

const SQL_WORDS = new Set(['case', 'when', 'then', 'else', 'end', 'and', 'or', 'not', 'null', 'is', 'in', 'like', 'between',
  'as', 'cast', 'convert', 'distinct', 'true', 'false', 'varchar', 'nvarchar', 'char', 'nchar', 'int', 'bigint', 'smallint',
  'decimal', 'numeric', 'date', 'datetime', 'datetime2', 'bit', 'float', 'real', 'money', 'max', 'over', 'partition', 'by',
  'order', 'asc', 'desc', 'rows', 'range', 'preceding', 'following', 'current', 'row', 'unbounded', 'year', 'month', 'day',
  'hour', 'minute', 'second', 'dd', 'mm', 'yy', 'yyyy', 'hh', 'mi', 'ss', 'string', 'collate']);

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

/**
 * Everything of interest in the package, with the name of the task it is in:
 * data flows, Execute SQL statements, variables, property expressions and scripts.
 */
function collect(node, task, out) {
  if (Array.isArray(node)) {
    for (const n of node) collect(n, task, out);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const isTask = Boolean(node['@ExecutableType']);
  const here = isTask && node['@ObjectName'] ? node['@ObjectName'] : task;
  if (isTask && /ScriptTask/i.test(node['@ExecutableType'])) {
    // SSIS 2012+ keeps the script's source files as text in the package.
    const project = arr(node.ObjectData?.ScriptProject)[0];
    out.scripts.push({ kind: 'Script task', where: `"${here}"`, language: project?.['@Language'] ?? null, files: scriptFiles(project) });
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === 'pipeline') for (const p of arr(v)) out.flows.push({ task: here, pipeline: p });
    else if (k === 'SqlTaskData') {
      for (const t of arr(v)) {
        out.sql.push({
          task: here,
          sql: t['@SqlStatementSource'] ?? '',
          connection: t['@Connection'] ?? null,
          sourceType: t['@SqlStatementSourceType'] ?? 'DirectInput',
        });
      }
    } else if (k === 'Variables') {
      for (const x of arr(v?.Variable)) {
        out.variables.push({
          scope: here,
          name: `${x['@Namespace'] ?? 'User'}::${x['@ObjectName']}`,
          value: text(x.VariableValue),
          expression: String(x['@EvaluateAsExpression']).toLowerCase() === 'true' ? x['@Expression'] ?? null : null,
        });
      }
    } else if (k === 'PropertyExpression') {
      for (const x of arr(v)) out.expressions.push({ where: here, property: x['@Name'], expression: text(x) });
    } else collect(v, here, out);
  }
}

const CODE_FILE = /\.(cs|vb)$/i;
const isGenerated = (name) => /(AssemblyInfo|\.Designer)\.(cs|vb)$/i.test(name);

/** Source files of a script task's project: [{ name, code }]. */
function scriptFiles(project) {
  return arr(project?.ProjectItem)
    .map((i) => ({ name: i['@Name'] ?? 'script', code: text(i) }))
    .filter((f) => CODE_FILE.test(f.name) && !isGenerated(f.name) && f.code.trim());
}

/** Source files of a script component (its SourceCode property holds name, code, name, code…). */
function componentScriptFiles(component) {
  const prop = arr(component.properties?.property).find((p) => p['@name'] === 'SourceCode');
  const items = arr(prop?.arrayElements?.arrayElement).map(text);
  const files = [];
  for (let i = 0; i + 1 < items.length; i += 2) files.push({ name: items[i], code: items[i + 1] });
  return files.filter((f) => CODE_FILE.test(f.name) && !isGenerated(f.name) && f.code.trim());
}

const PROTECTION = {
  0: 'Do not save sensitive data',
  1: 'Encrypt sensitive data with user key',
  2: 'Encrypt sensitive data with password',
  3: 'Encrypt all data with password',
  4: 'Encrypt all data with user key',
  5: 'Rely on server storage for encryption',
};

/** Server, database and provider from a connection string, with passwords masked. */
export function connectionParts(cs) {
  const parts = {};
  for (const piece of String(cs ?? '').split(';')) {
    const i = piece.indexOf('=');
    if (i > 0) parts[piece.slice(0, i).trim().toLowerCase()] = piece.slice(i + 1).trim();
  }
  const pick = (...keys) => keys.map((k) => parts[k]).find(Boolean) ?? null;
  return {
    server: pick('data source', 'server', 'address', 'addr', 'network address', 'host'),
    database: pick('initial catalog', 'database'),
    provider: pick('provider', 'driver'),
    connectionString: String(cs ?? '').replace(/((?:password|pwd)\s*=\s*)[^;]*/gi, '$1••••'),
  };
}

/** The package's connection managers, findable by name, refId or DTSID. */
function connectionsOf(root) {
  const list = [];
  const byRef = new Map();
  for (const cm of arr(root.ConnectionManagers?.ConnectionManager)) {
    const inner = arr(cm.ObjectData?.ConnectionManager)[0] ?? {};
    const cs = inner['@ConnectionString'] ?? '';
    const type = cm['@CreationName'] ?? null;
    const file = /^(FLATFILE|FILE|EXCEL)/i.test(type ?? '') ? cs : null;
    const c = { name: cm['@ObjectName'], type, ...(file ? { file, server: null, database: null, provider: null, connectionString: null } : connectionParts(cs)) };
    list.push(c);
    for (const key of [cm['@refId'], cm['@DTSID'], cm['@ObjectName'], `{${cm['@ObjectName']}}`]) if (key) byRef.set(String(key).toLowerCase(), c);
  }
  return { list, find: (ref) => (ref ? byRef.get(String(ref).toLowerCase()) ?? null : null) };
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

  const found = { flows: [], sql: [], variables: [], expressions: [], scripts: [] };
  const derivations = []; // [{ table: key, column, rule, sources: [{ table: key, column }], via }]
  collect(root, root['@ObjectName'] ?? 'Package', found);
  const connections = connectionsOf(root);
  const variable = (ref) => {
    if (!ref) return null;
    const name = String(ref).replace(/^@\[|\]$/g, '');
    return found.variables.find((v) => v.name.toLowerCase() === name.toLowerCase() || v.name.split('::')[1]?.toLowerCase() === name.toLowerCase()) ?? null;
  };
  const expressionFor = (task, property) =>
    found.expressions.find((x) => x.where === task && x.property.toLowerCase() === property.toLowerCase())?.expression ?? null;
  const connectionName = (ref) => connections.find(ref)?.name ?? (ref ? String(ref) : null);
  // What the package runs, for the source view.
  const queries = [];

  for (const { task, sql: statement, connection, sourceType } of found.sql) {
    const base = { kind: 'Execute SQL', where: `Execute SQL task "${task}"`, connection: connectionName(connection), expression: expressionFor(task, 'SqlStatementSource') };
    if (/^variable$/i.test(sourceType)) {
      const v = variable(statement);
      queries.push({ ...base, sql: v?.value || null, variable: statement, variableExpression: v?.expression ?? null, note: v ? null : `The statement is in variable ${statement}, which isn't in the package.` });
      if (v?.value) fromSql(v.value, `Execute SQL task "${task}"`);
    } else if (/^file/i.test(sourceType)) {
      queries.push({ ...base, sql: null, note: `The statement is read at run time from the file in connection "${connectionName(statement)}".` });
    } else {
      queries.push({ ...base, sql: statement || null });
      if (statement) fromSql(statement, `Execute SQL task "${task}"`);
    }
  }

  // Each data flow as sources, lookups and destinations with column lineage, to rebuild it as SQL.
  const flowsOut = [];
  for (const { task, pipeline } of found.flows) {
    const components = arr(pipeline.components?.component);
    const lineage = new Map(); // lineage id -> { role, component, column, table?, copyFrom?, outName? }
    const lookups = [];
    const destinations = [];
    const flow = { task, sources: [], lookups: [], destinations: [], others: [] };
    flowsOut.push(flow);
    for (const c of components) {
      const p = props(c);
      const role = roleOf(c, p);
      const label = `"${c['@name']}" in data flow "${task}"`;
      const outputs = arr(c.outputs?.output).filter((o) => String(o['@isErrorOut']).toLowerCase() !== 'true');
      const where = `"${c['@name']}" in data flow "${task}"`;
      const conn = connectionName(arr(c.connections?.connection)[0]?.['@connectionManagerRefId'] ?? arr(c.connections?.connection)[0]?.['@connectionManagerID']);
      const exprFor = (prop) => expressionFor(task, `[${c['@name']}].[${prop}]`);
      if (/script\s*component/i.test(`${p.UserComponentTypeName ?? ''} ${c['@componentClassID'] ?? ''} ${c['@description'] ?? ''}`)) {
        found.scripts.push({ kind: 'Script component', where, language: p.ScriptLanguage || null, files: componentScriptFiles(c) });
      }
      if (role === 'source') {
        const sqlVar = p.SqlCommandVariable ? variable(p.SqlCommandVariable) : null;
        const tableVar = p.OpenRowsetVariable ? variable(p.OpenRowsetVariable) : null;
        const sql = p.SqlCommand || sqlVar?.value || '';
        const direct = tableName(p.OpenRowset || p.TableOrViewName || tableVar?.value || '');
        queries.push({
          kind: sql ? 'Source query' : direct ? 'Source table' : 'Source',
          where,
          connection: conn,
          sql: sql || (direct ? `SELECT * FROM ${direct.qualified}` : null),
          table: direct?.qualified ?? null,
          variable: p.SqlCommandVariable || p.OpenRowsetVariable || null,
          variableExpression: (sqlVar ?? tableVar)?.expression ?? null,
          expression: exprFor('SqlCommand') ?? exprFor('OpenRowset'),
          note: sql || direct ? null : (p.SqlCommandVariable || p.OpenRowsetVariable)
            ? `Reads from variable ${p.SqlCommandVariable || p.OpenRowsetVariable}, which isn't in the package.`
            : 'No table or SQL command (for example a file source).',
        });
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
            if (mapped?.derived) {
              // Not a column of any table: the columns it reads are, and it is derived from them.
              // COALESCE / ISNULL / NULLIF of one column keeps that column's type.
              const sameType = mapped.sources.length === 1 && /^\s*(COALESCE|ISNULL|NULLIF)\s*\(/i.test(mapped.expression);
              for (const src of mapped.sources) addColumn(entity(src.table, `source ${label}`), { name: src.column, type: sameType ? col.type : undefined });
              lineage.set(lineageOf(oc), {
                role, component: c, table: null, column: col.name, outName: col.name,
                derivation: { rule: mapped.expression, sources: mapped.sources.map((x) => ({ table: x.table.name, column: x.column })) },
              });
              continue;
            }
            // A column the select list doesn't explain isn't put on a table by guesswork.
            const table = direct ?? mapped?.table ?? (fromSqlCols.size ? null : target);
            const column = direct ? external.get(oc['@externalMetadataColumnId']) ?? col.name : mapped?.column ?? col.name;
            if (table) addColumn(entity(table, `source ${label}`), { name: column, type: col.type });
            lineage.set(lineageOf(oc), { role, component: c, table: table?.name, column, outName: col.name });
          }
        }
        flow.sources.push({ name: c['@name'], connection: conn, sql: sql || null, table: direct?.qualified ?? null });
      } else if (role === 'lookup') {
        const sql = p.SqlCommand || p.SqlCommandParam || '';
        const ref = tableName(p.OpenRowset || '') ?? (sql ? tableRefs(sql)[0] : null);
        queries.push({ kind: 'Lookup query', where, connection: conn, sql: sql || (ref ? `SELECT * FROM ${ref.qualified}` : null), table: ref?.qualified ?? null, expression: exprFor('SqlCommand') });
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
        flow.lookups.push({ name: c['@name'], connection: conn, sql: sql || null, table: ref.qualified, joins });
      } else if (role === 'destination') {
        const tableVar = p.OpenRowsetVariable ? variable(p.OpenRowsetVariable) : null;
        const t = tableName(p.OpenRowset || p.TableOrViewName || tableVar?.value || '');
        queries.push({
          kind: 'Destination table',
          where,
          connection: conn,
          sql: null,
          table: t?.qualified ?? null,
          variable: p.OpenRowsetVariable || null,
          expression: exprFor('OpenRowset'),
          note: t ? null : 'Writes to a table named in a variable, or to a file.',
        });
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
        const columns = [];
        for (const input of inputs) {
          const external = new Map(arr(input.externalMetadataColumns?.externalMetadataColumn).map((x) => [x['@refId'] ?? x['@id'], x['@name']]));
          for (const ic of arr(input.inputColumns?.inputColumn)) {
            columns.push({ name: external.get(ic['@externalMetadataColumnId']) ?? ic['@cachedName'], lineage: lineageOf(ic) });
          }
        }
        flow.destinations.push({ name: c['@name'], connection: conn, table: t.qualified, columns });
      } else {
        if (role === 'mergejoin') notes.push(`Merge join "${c['@name']}" in data flow "${task}" isn't analysed; check the relationship between its inputs by hand.`);
        // Anything else (derived columns, conversions, splits…): note its new columns and their expressions.
        flow.others.push(c['@name']);
        const inputsByName = new Map(arr(c.inputs?.input).flatMap((i) => arr(i.inputColumns?.inputColumn)).map((ic) => [String(ic['@cachedName'] ?? '').toLowerCase(), lineageOf(ic)]));
        for (const o of outputs) {
          for (const oc of arr(o.outputColumns?.outputColumn)) {
            const op = props(oc);
            const expression = op.FriendlyExpression || op.Expression || null;
            // The input columns an expression names, traced back to their tables.
            const sources = [];
            if (expression) {
              for (const m of expression.matchAll(/\[([^\]]+)\]|\b([A-Za-z_][\w]*)\b/g)) {
                const up = lineage.get(inputsByName.get((m[1] ?? m[2]).toLowerCase()));
                const src = up?.role === 'lookup' ? { table: up.table, column: up.copyFrom } : up?.table ? { table: up.table, column: up.column } : null;
                if (src && !sources.some((x) => x.table === src.table && x.column === src.column)) sources.push(src);
              }
            }
            lineage.set(lineageOf(oc), {
              role: 'other', component: c, column: oc['@name'], outName: oc['@name'], expression,
              derivation: expression ? { rule: expression, sources } : null,
            });
          }
        }
      }
    }
    // Lineage as names: where each lookup join and destination column comes from.
    const from = (id) => {
      const up = lineage.get(id);
      if (!up) return null;
      return { role: up.role, component: up.component['@name'], column: up.role === 'lookup' ? up.copyFrom : up.outName ?? up.column, expression: up.expression ?? null };
    };
    for (const l of flow.lookups) l.joins = l.joins.map((j) => ({ from: from(j.lineage), refColumn: j.refColumn }));
    for (const d of flow.destinations) d.columns = d.columns.map((c) => ({ name: c.name, from: from(c.lineage) }));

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
    // A destination column filled from an expression is derived.
    for (const d of destinations) {
      for (const input of d.inputs) {
        const external = new Map(arr(input.externalMetadataColumns?.externalMetadataColumn).map((x) => [x['@refId'] ?? x['@id'], x['@name']]));
        for (const ic of arr(input.inputColumns?.inputColumn)) {
          const up = lineage.get(lineageOf(ic));
          if (!up?.derivation) continue;
          derivations.push({
            table: keyOf(d.table.name),
            column: external.get(ic['@externalMetadataColumnId']) ?? ic['@cachedName'],
            rule: up.derivation.rule,
            sources: up.derivation.sources.map((x) => ({ table: keyOf(x.table), column: x.column })),
            via: `"${up.component['@name']}" in data flow "${task}"`,
          });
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

  const level = root['@ProtectionLevel'] ?? '1';
  const encryptedAll = ['3', '4'].includes(String(level)) || JSON.stringify(root).includes('"EncryptedData"');
  if (encryptedAll) notes.push(`The package is encrypted (${PROTECTION[level] ?? 'encrypt all'}), so its contents can't be read. Save it with another protection level to import it.`);
  else if (!found.flows.length && !found.sql.length) notes.push('The package has no data flows or Execute SQL tasks to read.');
  if (found.scripts.length) {
    const noCode = found.scripts.filter((x) => !x.files.length).length;
    const one = found.scripts.length === 1;
    notes.push(`${found.scripts.length} script${one ? '' : 's'} found; ${one ? 'its' : 'their'} code is under Package source and isn't used for the model${noCode ? ` (${noCode} stored only as compiled code, as older packages do)` : ''}.`);
  }
  return {
    package: root['@ObjectName'] ?? null,
    source: {
      package: {
        name: root['@ObjectName'] ?? null,
        description: root['@Description'] ?? null,
        creator: root['@CreatorName'] ?? null,
        created: root['@CreationDate'] ?? null,
        productVersion: root['@LastModifiedProductVersion'] ?? null,
        protection: PROTECTION[level] ?? String(level),
        encryptedAll,
      },
      connections: connections.list,
      queries,
      flows: flowsOut,
      variables: found.variables,
      expressions: found.expressions,
      scripts: found.scripts,
    },
    entities: [...entities.values()].map((e) => ({ ...e, columns: [...e.columns.values()].map(({ typed, ...c }) => c), origins: [...e.origins] })),
    relationships,
    derivations,
    notes,
  };
}

/** All of a package's SQL as one script, each statement headed by where it came from. */
export function packageSqlScript(source, { now = new Date() } = {}) {
  const conns = new Map((source.connections ?? []).map((c) => [c.name, c]));
  const comment = (s) => String(s).split('\n').map((l) => `-- ${l}`.trimEnd()).join('\n');
  const where = (q) => {
    const c = conns.get(q.connection);
    const at = c ? `${c.name}${c.server || c.database ? ` (${[c.server, c.database].filter(Boolean).join(' / ')})` : ''}` : q.connection ?? 'not set';
    return `${q.kind}: ${q.where}\nConnection: ${at}`;
  };
  const out = [
    comment(`SQL from ${source.package?.kind ?? 'SSIS package'} ${source.package?.name ?? ''}`.trim()),
    comment(`Extracted by ERD Explorer on ${now.toISOString().slice(0, 10)}, as stored in the package (values set at run time are noted).`),
    '',
  ];
  for (const q of source.queries ?? []) {
    out.push(comment(`=====  ${where(q)}`));
    if (q.variable) out.push(comment(`From variable ${q.variable}${q.variableExpression ? `, set by the expression: ${q.variableExpression}` : ''}`));
    if (q.expression) out.push(comment(`At run time this is replaced by the expression:\n${q.expression}`));
    if (q.note) out.push(comment(q.note));
    if (q.sql) out.push(`${q.sql.trim().replace(/;?\s*$/, ';')}`, 'GO');
    else if (q.table) out.push(comment(`Table: ${q.table}`));
    out.push('');
  }
  return out.join('\n');
}

// --- tracing tables back to packages -------------------------------------------

// Statements that change a table, and the table they change.
const WRITE_RE = new RegExp(
  String.raw`\b(?:INSERT\s+(?:INTO\s+)?|UPDATE\s+(?:TOP\s*\([^)]*\)\s*)?|MERGE\s+(?:INTO\s+)?|DELETE\s+(?:TOP\s*\([^)]*\)\s*)?(?:FROM\s+)?|TRUNCATE\s+TABLE\s+|SELECT\b[\s\S]*?\bINTO\s+)(${QNAME})`,
  'gi',
);
const CREATE_RE = new RegExp(String.raw`\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QNAME})`, 'gi');
const NOT_TABLES = new Set(["select", "set", "values", "output", "with", "from", "where", "into"]);

/** The order uses are listed in: what makes a table first. */
export const USE_ORDER = ['creates', 'writes', 'reads', 'looks up'];

/**
 * Every table an imported package's source touches, and how: `creates`,
 * `writes`, `reads` or `looks up`. Returns a Map of lower-case table name ->
 * [{ role, name, qualified, kind, where, connection, query }] where `query`
 * is the index into source.queries.
 */
const usesCache = new WeakMap();
export function packageTableUses(source) {
  if (source && typeof source === 'object' && usesCache.has(source)) return usesCache.get(source);
  const uses = new Map();
  const add = (raw, role, q, query) => {
    const t = typeof raw === 'string' ? tableName(raw) : raw;
    if (!t?.name || /^[#@]/.test(t.name) || SQL_WORDS.has(t.name.toLowerCase())) return;
    const key = t.name.toLowerCase();
    if (!uses.has(key)) uses.set(key, []);
    const list = uses.get(key);
    if (list.some((u) => u.role === role && u.query === query)) return;
    list.push({ role, name: t.name, qualified: t.qualified, kind: q.kind, where: q.where, connection: q.connection ?? null, query });
  };
  (source?.queries ?? []).forEach((q, i) => {
    const sql = q.sql ? stripComments(q.sql) : '';
    if (q.kind === 'Destination table') {
      if (q.table) add(q.table, 'writes', q, i);
      return;
    }
    const readRole = q.kind === 'Lookup query' ? 'looks up' : 'reads';
    // A source table's generated "SELECT * FROM t" is the same read.
    if (q.table) add(q.table, readRole, q, i);
    if (!sql) return;
    const changed = new Set();
    for (const m of sql.matchAll(CREATE_RE)) {
      const t = tableName(m[1]);
      if (t) {
        add(t, 'creates', q, i);
        changed.add(t.name.toLowerCase());
      }
    }
    for (const m of sql.matchAll(WRITE_RE)) {
      const t = tableName(m[1]);
      if (t && !changed.has(t.name.toLowerCase())) {
        add(t, 'writes', q, i);
        changed.add(t.name.toLowerCase());
      }
    }
    for (const t of tableRefs(sql)) if (!changed.has(t.name.toLowerCase())) add(t, readRole, q, i);
  });
  for (const list of uses.values()) list.sort((a, b) => USE_ORDER.indexOf(a.role) - USE_ORDER.indexOf(b.role) || a.query - b.query);
  if (source && typeof source === 'object') usesCache.set(source, uses);
  return uses;
}

/**
 * The imported packages that touch a table, matched by name (as typed in the
 * package, or as the safe name it was proposed under). Returns
 * [{ package, uses }] with the packages that create or write the table first.
 */
export function tracePackages(packages, table) {
  const names = new Set([table?.name, table?.label].filter(Boolean).map((n) => n.toLowerCase()));
  if (!names.size) return [];
  const out = [];
  for (const pkg of packages ?? []) {
    if (!pkg?.source) continue;
    const uses = [];
    for (const [key, list] of packageTableUses(pkg.source)) {
      if (names.has(key) || names.has(safeName(key).toLowerCase())) uses.push(...list);
    }
    if (uses.length) {
      uses.sort((a, b) => USE_ORDER.indexOf(a.role) - USE_ORDER.indexOf(b.role) || a.query - b.query);
      out.push({ package: pkg, uses });
    }
  }
  const rank = (t) => Math.min(...t.uses.map((u) => USE_ORDER.indexOf(u.role)));
  return out.sort((a, b) => rank(a) - rank(b));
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
  // Derived columns, on the entity they belong to; sources name the entity when it's known.
  const derivations = (parsed.derivations ?? [])
    .map((d, i) => {
      const e = byKey.get(d.table);
      if (!e) return null;
      return {
        key: `d${i}`,
        id: e.id,
        name: e.name,
        column: columnIn(e, d.column) ?? safeName(d.column),
        rule: d.rule,
        sources: d.sources.map((x) => {
          const src = byKey.get(x.table);
          return { table: src?.id ?? x.table, column: src ? columnIn(src, x.column) ?? safeName(x.column) : x.column };
        }),
        via: d.via,
      };
    })
    .filter(Boolean);
  return { package: parsed.package, entities, relationships, derivations, notes: parsed.notes };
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
  // Derived columns of the tables now in the model.
  for (const d of review.derivations ?? []) {
    if (onDiagram(d.id)) next = setDerivation(next, d.id, d.column, { rule: d.rule, sources: d.sources });
  }
  return validateProposal(next);
}
