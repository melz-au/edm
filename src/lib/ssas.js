// Reads an SQL Server Analysis Services model and finds its tables, columns,
// keys, relationships and calculated columns, to propose them as entities for
// a data model. The SQL comes from the model then (Generate DDL).
//
// What it understands:
//   - Tabular models: a .bim file (JSON, compatibility level 1200 and later) or
//     a TMSL script (createOrReplace / create) in a .xmla or .json file. Tables,
//     columns and data types, key columns, relationships, calculated columns
//     (DAX, kept as derivation rules), partition queries and measures.
//   - Multidimensional models (and Tabular 1100/1103 .bim files, which are
//     XML): a data source view (.dsv) with its tables, named queries, computed
//     columns, primary keys and relationships; dimensions (.dim) and their key
//     attributes; cubes (.cube) with their measure groups, measures and
//     partition queries; or a whole database (.asdatabase, or an XMLA script).
// Several files can be read together (a .dsv with its .dim and .cube files).
//
// The result has the same shape as parseDtsx(), so the SSIS review and apply
// steps (proposeFromDtsx, applyDtsxProposal) take it as it is.
//
// Used in the browser; no browser or Node APIs here.
import { XMLParser } from 'fast-xml-parser';
import { connectionParts, tableName } from './dtsx.js';

const ARRAYS = new Set([
  'element', 'unique', 'field', 'Relationship', 'DataSource', 'DataSourceView', 'Dimension', 'Attribute', 'KeyColumn',
  'Cube', 'MeasureGroup', 'Measure', 'Partition', 'Create', 'Alter', 'Command', 'MdxScript', 'Annotation',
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
const keyOf = (name) => String(name).toLowerCase();
const lines = (v) => (Array.isArray(v) ? v.join('\n') : String(v ?? ''));
const RULE_MAX = 2000;

// --- types -----------------------------------------------------------------

/** A neutral type from a Tabular column data type. */
export function tabularType(dataType) {
  switch (String(dataType ?? '').toLowerCase()) {
    case 'int64': return { base: 'bigint' };
    case 'double': return { base: 'double' };
    case 'decimal': return { base: 'decimal', precision: 19, scale: 4 }; // "Fixed decimal number" (currency)
    case 'boolean': return { base: 'bool' };
    case 'datetime': return { base: 'timestamp' };
    case 'binary': return { base: 'binary' };
    default: return { base: 'string' };
  }
}

/** A neutral type from an XML Schema type in a data source view (with msdata:DataType for GUIDs). */
export function xsdType(type, { maxLength, dataType } = {}) {
  if (/System\.Guid/i.test(dataType ?? '')) return { base: 'uuid' };
  const t = String(type ?? '').replace(/^\w+:/, '').toLowerCase();
  if (['byte', 'unsignedbyte', 'short'].includes(t)) return { base: 'smallint' };
  if (['int', 'unsignedshort'].includes(t)) return { base: 'int' };
  if (['long', 'unsignedint', 'unsignedlong', 'integer'].includes(t)) return { base: 'bigint' };
  if (t === 'decimal') return { base: 'decimal', precision: 19, scale: 4 };
  if (t === 'double') return { base: 'double' };
  if (t === 'float') return { base: 'float' };
  if (t === 'boolean') return { base: 'bool' };
  if (t === 'date') return { base: 'date' };
  if (t === 'datetime') return { base: 'timestamp' };
  if (t === 'time' || t === 'duration') return { base: 'time' };
  if (t === 'base64binary' || t === 'hexbinary') return { base: 'binary' };
  return Number(maxLength) > 0 ? { base: 'string', length: Number(maxLength) } : { base: 'string' };
}

/** A neutral type from an Analysis Services (OLE DB) data type, as on dimension key columns and measures. */
export function oledbType(dataType, size) {
  const t = String(dataType ?? '').toLowerCase();
  if (['tinyint', 'unsignedtinyint', 'smallint'].includes(t)) return { base: 'smallint' };
  if (['integer', 'unsignedsmallint'].includes(t)) return { base: 'int' };
  if (['bigint', 'unsignedint', 'unsignedbigint'].includes(t)) return { base: 'bigint' };
  if (t === 'single') return { base: 'float' };
  if (t === 'double') return { base: 'double' };
  if (t === 'currency') return { base: 'decimal', precision: 19, scale: 4 };
  if (t === 'numeric' || t === 'decimal') return { base: 'decimal', precision: 18, scale: 4 };
  if (t === 'boolean') return { base: 'bool' };
  if (t === 'dbdate') return { base: 'date' };
  if (t === 'dbtime') return { base: 'time' };
  if (['date', 'dbtimestamp', 'filetime'].includes(t)) return { base: 'timestamp' };
  if (t === 'guid') return { base: 'uuid' };
  if (['binary', 'varbinary'].includes(t)) return { base: 'binary' };
  return Number(size) > 0 ? { base: 'string', length: Number(size) } : { base: 'string' };
}

// --- collecting ----------------------------------------------------------------

/** Builds the parsed result up as files are read. */
function collector() {
  const entities = new Map();
  const relationships = [];
  const derivations = [];
  const notes = [];
  const queries = [];
  const connections = [];
  const measures = [];
  const seenRels = new Set();

  const entity = (name, { qualified, origin } = {}) => {
    const key = keyOf(name);
    if (!entities.has(key)) entities.set(key, { key, name, qualified: qualified ?? name, columns: new Map(), origins: new Set() });
    const e = entities.get(key);
    if (qualified && e.qualified === e.name) e.qualified = qualified;
    if (origin) e.origins.add(origin);
    return e;
  };
  const column = (e, name, { type, nullable = true, pk = false } = {}) => {
    const k = keyOf(name);
    const c = e.columns.get(k);
    if (!c) e.columns.set(k, { name, type: type ?? { base: 'string' }, nullable: pk ? false : nullable, pk, typed: Boolean(type) });
    else {
      if (type && !c.typed) Object.assign(c, { type, typed: true });
      if (pk) Object.assign(c, { pk: true, nullable: false });
    }
    return e.columns.get(k);
  };
  const relate = (from, to, via) => {
    const id = `${from.table}.${keyOf(from.column)}>${to.table}.${keyOf(to.column)}`;
    if (seenRels.has(id) || from.table === to.table && keyOf(from.column) === keyOf(to.column)) return;
    seenRels.add(id);
    relationships.push({ from, to, via });
  };
  const connection = (c) => {
    if (c?.name && !connections.some((x) => x.name === c.name)) connections.push(c);
  };
  return { entities, relationships, derivations, notes, queries, connections, measures, entity, column, relate, connection };
}

// --- Tabular (JSON) -----------------------------------------------------------

/** The Tabular model in a .bim file or a TMSL command, with the database name when there is one. */
function tabularModel(doc) {
  if (doc?.model) return { model: doc.model, name: doc.name ?? doc.model.name ?? null, level: doc.compatibilityLevel };
  for (const verb of ['createOrReplace', 'create', 'alter']) {
    const db = doc?.[verb]?.database;
    if (db?.model) return { model: db.model, name: db.name ?? doc[verb].object?.database ?? null, level: db.compatibilityLevel };
  }
  const steps = doc?.sequence?.operations;
  for (const op of arr(steps)) {
    const found = tabularModel(op);
    if (found) return found;
  }
  return null;
}

/** Tables, columns and queries named in a Power Query (M) expression. */
function fromPowerQuery(m) {
  const out = { tables: [], sql: [] };
  for (const x of m.matchAll(/\[\s*Schema\s*=\s*"([^"]+)"\s*,\s*Item\s*=\s*"([^"]+)"\s*\]/g)) out.tables.push(`${x[1]}.${x[2]}`);
  for (const x of m.matchAll(/\[\s*Name\s*=\s*"([^"]+)"\s*(?:,\s*Kind\s*=\s*"(?:Table|View)")?\s*\]/g)) out.tables.push(x[1]);
  for (const x of m.matchAll(/(?:Value\.NativeQuery\s*\([^,]+,|Query\s*=)\s*"((?:[^"]|"")*)"/g)) out.sql.push(x[1].replace(/""/g, '"').replace(/#\(lf\)/g, '\n').replace(/#\(cr\)/g, '').replace(/#\(tab\)/g, '\t'));
  return out;
}

/** Columns a DAX expression reads: 'Table'[Column], Table[Column], or [Column] of its own table. */
export function daxReferences(expr, ownTable, isColumn) {
  const out = [];
  const seen = new Set();
  const add = (table, column) => {
    const k = `${keyOf(table)}.${keyOf(column)}`;
    if (!seen.has(k) && isColumn(table, column)) {
      seen.add(k);
      out.push({ table: keyOf(table), column });
    }
  };
  const src = String(expr ?? '').replace(/\/\/[^\n]*|--[^\n]*|\/\*[\s\S]*?\*\//g, ' ').replace(/"(?:[^"]|"")*"/g, '""');
  const re = /(?:'((?:[^']|'')+)'|([A-Za-z_][\w]*))?\s*\[([^\]]+)\]/g;
  for (const m of src.matchAll(re)) {
    const table = m[1] ? m[1].replace(/''/g, "'") : m[2];
    add(table ?? ownTable, m[3].trim());
  }
  return out;
}

function readTabular(doc, file, c) {
  const found = tabularModel(doc);
  if (!found?.model) throw new Error(`${file} isn't a Tabular model: there's no "model" in it.`);
  const { model } = found;
  const origin = `Tabular model ${found.name ?? file}`;
  for (const ds of arr(model.dataSources)) {
    const addr = ds.connectionDetails?.address ?? {};
    const parts = ds.connectionString ? connectionParts(ds.connectionString) : { server: addr.server ?? addr.url ?? addr.path ?? null, database: addr.database ?? null, provider: ds.connectionDetails?.protocol ?? null, connectionString: null };
    c.connection({ name: ds.name, type: ds.type ?? 'provider', ...parts });
  }
  const tables = arr(model.tables);
  const known = new Map(tables.map((t) => [keyOf(t.name), new Set(arr(t.columns).map((col) => keyOf(col.name)))]));
  const isColumn = (table, column) => Boolean(known.get(keyOf(table))?.has(keyOf(column)));

  let calculated = 0;
  let hidden = 0;
  for (const t of tables) {
    const parts = arr(t.partitions);
    let sourceTable = null;
    for (const p of parts) {
      const s = p.source ?? {};
      const where = `${t.name} / partition ${p.name ?? t.name}`;
      const type = String(s.type ?? (s.query ? 'query' : '')).toLowerCase();
      if (type === 'query' && s.query) {
        const sql = lines(s.query);
        c.queries.push({ kind: 'Partition query', where, connection: s.dataSource ?? null, sql });
        // A query on one table names the table the model's table is loaded from.
        const one = !/\bJOIN\b|\bUNION\b/i.test(sql) && sql.match(/\bFROM\s+((?:\[[^\]]+\]|[\w$#@]+)(?:\s*\.\s*(?:\[[^\]]+\]|[\w$#@]+)){0,3})/i);
        if (one) sourceTable ??= tableName(one[1]);
      } else if (type === 'm' && s.expression) {
        const pq = fromPowerQuery(lines(s.expression));
        for (const tbl of pq.tables) {
          c.queries.push({ kind: 'Partition table', where, connection: null, table: tbl, note: 'Read by a Power Query (M) partition.' });
          sourceTable ??= tableName(tbl);
        }
        for (const sql of pq.sql) c.queries.push({ kind: 'Partition query', where, connection: null, sql, note: 'A native query in a Power Query (M) partition.' });
        if (!pq.tables.length && !pq.sql.length) c.queries.push({ kind: 'Power Query (M)', where, connection: null, note: lines(s.expression).slice(0, 4000) });
      } else if (type === 'calculated') {
        c.notes.push(`${t.name} is a calculated table (${lines(s.expression).slice(0, 120)}); its columns are proposed, and the DAX that fills it is under Model source.`);
        c.measures.push({ table: t.name, name: `${t.name} (calculated table)`, expression: lines(s.expression), language: 'DAX' });
      }
    }
    const e = c.entity(t.name, { qualified: sourceTable?.qualified, origin: sourceTable ? `${origin}, from ${sourceTable.qualified}` : origin });
    if (t.isHidden) hidden += 1;
    for (const col of arr(t.columns)) {
      if (String(col.type ?? '').toLowerCase() === 'rownumber') continue;
      c.column(e, col.name, { type: tabularType(col.dataType), nullable: col.isNullable !== false, pk: Boolean(col.isKey) });
      if (String(col.type ?? '').toLowerCase() === 'calculated' && col.expression) {
        calculated += 1;
        const rule = lines(col.expression).trim();
        c.derivations.push({
          table: e.key,
          column: col.name,
          rule: rule.slice(0, RULE_MAX),
          sources: daxReferences(rule, t.name, isColumn).filter((x) => !(x.table === e.key && keyOf(x.column) === keyOf(col.name))),
          via: `calculated column (DAX) in ${t.name}`,
        });
      }
    }
    for (const m of arr(t.measures)) c.measures.push({ table: t.name, name: m.name, expression: lines(m.expression), language: 'DAX', format: m.formatString ?? null });
  }

  for (const r of arr(model.relationships)) {
    if (!r.fromTable || !r.toTable || !r.fromColumn || !r.toColumn) continue;
    // A relationship's "from" is its many side, unless the model says otherwise.
    const flip = r.fromCardinality === 'one' && r.toCardinality === 'many';
    const [many, one] = flip ? [[r.toTable, r.toColumn], [r.fromTable, r.fromColumn]] : [[r.fromTable, r.fromColumn], [r.toTable, r.toColumn]];
    const kind = [
      r.isActive === false && 'inactive',
      r.fromCardinality === 'many' && r.toCardinality === 'many' && 'many-to-many',
      r.fromCardinality === 'one' && r.toCardinality === 'one' && 'one-to-one',
      r.crossFilteringBehavior === 'bothDirections' && 'filters both ways',
    ].filter(Boolean);
    c.relate({ table: keyOf(many[0]), column: many[1] }, { table: keyOf(one[0]), column: one[1] }, `relationship ${r.name ?? `${many[0]} → ${one[0]}`}${kind.length ? ` (${kind.join(', ')})` : ''}`);
    // The one side of a relationship is that table's key, when it has none of its own.
    const target = c.entities.get(keyOf(one[0]));
    if (target && !kind.includes('many-to-many') && ![...target.columns.values()].some((x) => x.pk)) c.column(target, one[1], { pk: true });
  }
  if (calculated) c.notes.push(`${calculated} calculated column${calculated === 1 ? ' is' : 's are'} proposed as derived columns, with ${calculated === 1 ? 'its' : 'their'} DAX as the rule.`);
  if (hidden) c.notes.push(`${hidden} table${hidden === 1 ? ' is' : 's are'} hidden in the model; ${hidden === 1 ? 'it is' : 'they are'} proposed too.`);
  return { name: found.name, kind: 'SSAS Tabular', level: found.level ?? null, description: model.description ?? null };
}

// --- Multidimensional (XML) ------------------------------------------------------

/** Every element called `name` anywhere under `node`, not looking inside elements named in `skip`. */
function findAll(node, name, skip = [], out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const x of node) findAll(x, name, skip, out);
    return out;
  }
  for (const [k, v] of Object.entries(node)) {
    if (k.startsWith('@') || k === '#text' || skip.includes(k)) continue;
    if (k === name) out.push(...arr(v));
    else findAll(v, name, skip, out);
  }
  return out;
}

/** The tables of a data source view, keyed by their DSV id (e.g. dbo_FactSales). */
function readDsv(dsv, c, byId) {
  const name = text(dsv.Name) || text(dsv.ID) || 'Data source view';
  const origin = `data source view ${name}`;
  const schema = dsv.Schema?.schema ?? findAll(dsv.Schema, 'schema')[0];
  if (!schema) {
    c.notes.push(`The data source view ${name} has no table schema in it.`);
    return;
  }
  const dataset = arr(schema.element).find((x) => x['@IsDataSet'] === 'true') ?? arr(schema.element)[0];
  const tables = arr(dataset?.complexType?.choice?.element ?? dataset?.complexType?.sequence?.element);
  for (const t of tables) {
    const id = t['@name'];
    if (!id) continue;
    const query = t['@QueryDefinition'];
    const dbName = t['@DbTableName'];
    const qualified = dbName ? [t['@DbSchemaName'], dbName].filter(Boolean).join('.') : null;
    const label = query ? (t['@FriendlyName'] || id) : (dbName || t['@FriendlyName'] || id);
    const e = c.entity(label, { qualified: qualified ?? label, origin: query ? `named query in ${origin}` : origin });
    byId.set(keyOf(id), e);
    if (query) c.queries.push({ kind: 'Named query', where: `${name} / ${label}`, connection: text(dsv.DataSourceID) || null, sql: query });
    else if (qualified) c.queries.push({ kind: 'Source table', where: `${name} / ${label}`, connection: text(dsv.DataSourceID) || null, table: qualified });
    const computed = [];
    for (const col of arr(t.complexType?.sequence?.element)) {
      const colName = col['@DbColumnName'] || col['@name'];
      if (!colName) continue;
      const restriction = col.simpleType?.restriction;
      const type = xsdType(col['@type'] ?? restriction?.['@base'], { maxLength: restriction?.maxLength?.['@value'], dataType: col['@DataType'] });
      // In a DSV a column without minOccurs="0" is required.
      c.column(e, colName, { type, nullable: col['@minOccurs'] === '0' });
      if (col['@ComputedColumnExpression']) computed.push([colName, col['@ComputedColumnExpression']]);
    }
    // Named calculations, with the table's columns they read.
    for (const [colName, expr] of computed) {
      c.derivations.push({
        table: e.key,
        column: colName,
        rule: expr.slice(0, RULE_MAX),
        sources: [...expr.replace(/'(?:[^']|'')*'/g, "''").matchAll(/\[([^\]]+)\]|\b([A-Za-z_]\w*)\b/g)]
          .map((m) => m[1] ?? m[2])
          .filter((x, i, all) => all.indexOf(x) === i && keyOf(x) !== keyOf(colName) && e.columns.has(keyOf(x)))
          .map((x) => ({ table: e.key, column: e.columns.get(keyOf(x)).name })),
        via: `named calculation in ${origin}`,
      });
    }
  }
  // Primary keys.
  for (const u of findAll(schema, 'unique')) {
    if (u['@PrimaryKey'] !== 'true') continue;
    const sel = String(u.selector?.['@xpath'] ?? '').replace(/^\.\/\//, '').replace(/^.*\//, '');
    const e = byId.get(keyOf(sel));
    if (!e) continue;
    for (const f of arr(u.field)) {
      const col = String(f['@xpath'] ?? '').replace(/^.*\//, '');
      if (col) c.column(e, e.columns.get(keyOf(col))?.name ?? col, { pk: true });
    }
  }
  // Relationships: msdata:Relationship parent (one) and child (many).
  for (const r of findAll(schema, 'Relationship')) {
    const parent = byId.get(keyOf(r['@parent'] ?? ''));
    const child = byId.get(keyOf(r['@child'] ?? ''));
    if (!parent || !child) continue;
    const pk = String(r['@parentkey'] ?? '').split(/\s+/).filter(Boolean);
    const fk = String(r['@childkey'] ?? '').split(/\s+/).filter(Boolean);
    pk.forEach((p, i) => {
      if (!fk[i]) return;
      c.relate(
        { table: child.key, column: child.columns.get(keyOf(fk[i]))?.name ?? fk[i] },
        { table: parent.key, column: parent.columns.get(keyOf(p))?.name ?? p },
        `relationship ${r['@name'] ?? ''} in ${origin}`.replace('  ', ' '),
      );
    });
  }
}

/** Where a column binding points: { table: dsv id, column }. */
const binding = (el) => {
  const s = el?.Source ?? el;
  const table = text(s?.TableID);
  const column = text(s?.ColumnID);
  return table && column ? { table, column } : null;
};

/** A table a binding names that the data source views don't have: made from its id ("dbo_DimDate" → dbo.DimDate). */
function bindingEntity(c, byId, tableId, origin) {
  const known = byId.get(keyOf(tableId));
  if (known) return known;
  const m = tableId.match(/^([A-Za-z0-9]+)_(.+)$/);
  const e = c.entity(m ? m[2] : tableId, { qualified: m ? `${m[1]}.${m[2]}` : tableId, origin });
  byId.set(keyOf(tableId), e);
  return e;
}

function readDimension(dim, c, byId, dims) {
  const name = text(dim.Name) || text(dim.ID);
  const origin = `dimension ${name}`;
  let key = null;
  for (const a of arr(dim.Attributes?.Attribute)) {
    const isKey = text(a.Usage) === 'Key';
    for (const kc of arr(a.KeyColumns?.KeyColumn)) {
      const b = binding(kc);
      if (!b) continue;
      const e = bindingEntity(c, byId, b.table, origin);
      e.origins.add(origin);
      c.column(e, e.columns.get(keyOf(b.column))?.name ?? b.column, { type: oledbType(text(kc.DataType), text(kc.DataSize)), pk: isKey });
      if (isKey && !key) key = { table: e.key, column: e.columns.get(keyOf(b.column)).name };
    }
    const nb = binding(a.NameColumn);
    if (nb) {
      const e = bindingEntity(c, byId, nb.table, origin);
      c.column(e, e.columns.get(keyOf(nb.column))?.name ?? nb.column, { type: oledbType(text(a.NameColumn?.DataType), text(a.NameColumn?.DataSize)) });
    }
  }
  dims.set(keyOf(text(dim.ID) || name), { name, key });
  dims.set(keyOf(name), { name, key });
}

function readCube(cube, c, byId, dims) {
  const name = text(cube.Name) || text(cube.ID);
  // Cube dimensions are named in the cube and point at database dimensions.
  const cubeDims = new Map(arr(cube.Dimensions?.Dimension).map((d) => [keyOf(text(d.ID)), text(d.DimensionID) || text(d.ID)]));
  for (const mg of arr(cube.MeasureGroups?.MeasureGroup)) {
    const mgName = text(mg.Name) || text(mg.ID);
    const origin = `measure group ${mgName} in cube ${name}`;
    for (const m of arr(mg.Measures?.Measure)) {
      // <Measure><Source><DataType/><Source><TableID/><ColumnID/></Source></Source>
      const b = binding(m.Source);
      const agg = text(m.AggregateFunction) || 'Sum';
      if (b) {
        const e = bindingEntity(c, byId, b.table, origin);
        e.origins.add(origin);
        c.column(e, e.columns.get(keyOf(b.column))?.name ?? b.column, { type: oledbType(text(m.Source?.DataType), text(m.Source?.DataSize)) });
      }
      c.measures.push({ table: mgName, name: text(m.Name), expression: b ? `${agg}(${b.table}.${b.column})` : agg, language: 'MDX' });
    }
    // Each dimension's granularity attribute is the fact table's key to it.
    for (const d of arr(mg.Dimensions?.Dimension)) {
      const dim = dims.get(keyOf(cubeDims.get(keyOf(text(d.CubeDimensionID))) ?? text(d.CubeDimensionID)));
      for (const a of arr(d.Attributes?.Attribute)) {
        if (text(a.Type) && text(a.Type) !== 'Granularity') continue;
        for (const kc of arr(a.KeyColumns?.KeyColumn)) {
          const b = binding(kc);
          if (!b) continue;
          const e = bindingEntity(c, byId, b.table, origin);
          const col = c.column(e, e.columns.get(keyOf(b.column))?.name ?? b.column, { type: oledbType(text(kc.DataType), text(kc.DataSize)) });
          if (dim?.key && dim.key.table !== e.key) c.relate({ table: e.key, column: col.name }, dim.key, `${dim.name} in ${origin}`);
        }
      }
    }
    // Partitions: in the cube, or in the project's <cube>.partitions file.
    for (const p of arr(mg.Partitions?.Partition)) {
      const where = `${name} / ${mgName} / ${text(p.Name) || text(p.ID)}`;
      if (c.queries.some((x) => x.where === where)) continue;
      const q = text(p.Source?.QueryDefinition);
      const tableId = text(p.Source?.TableID);
      if (q) c.queries.push({ kind: 'Partition query', where, connection: text(p.Source?.DataSourceID) || null, sql: q });
      else if (tableId) {
        const e = byId.get(keyOf(tableId));
        c.queries.push({ kind: 'Partition table', where, connection: null, table: e?.qualified ?? tableId });
      }
    }
  }
  const calcs = arr(cube.MdxScripts?.MdxScript).map((s) => findAll(s, 'Text').map(text).join('\n')).filter(Boolean);
  for (const script of calcs) {
    for (const m of script.matchAll(/CREATE\s+MEMBER\s+CURRENTCUBE\.([^\n]+?)\s+AS\s+([\s\S]*?)(?:,\s*\n?\s*(?:FORMAT_STRING|VISIBLE|NON_EMPTY_BEHAVIOR|ASSOCIATED_MEASURE_GROUP)|;)/gi)) {
      c.measures.push({ table: name, name: m[1].trim(), expression: m[2].trim(), language: 'MDX' });
    }
  }
}

/** Reads XML files together: every data source view first, then dimensions, then cubes, so files can come in any order. */
function readMultidimensional(docs, c) {
  const skipped = [];
  const byId = new Map();
  const dims = new Map();
  const models = [];
  const parts = docs.map(({ doc, file }) => {
    // A Visual Studio project file (.dwproj) only lists the others.
    if (doc.Project) {
      skipped.push(file);
      return { dsvs: [], dimensions: [], cubes: [] };
    }
    const dsvs = findAll(doc, 'DataSourceView').filter((x) => x && typeof x === 'object');
    // Database dimensions; a cube's own dimensions only point at them.
    const dimensions = findAll(doc, 'Dimension', ['Cube', 'Cubes']).filter((d) => d.Attributes);
    const cubes = findAll(doc, 'Cube').filter((x) => x.MeasureGroups || x.Dimensions);
    // Data sources: in a .ds file of a project, or inside a database.
    const sources = findAll(doc, 'DataSource').filter((ds) => ds && typeof ds === 'object' && (ds.ConnectionString !== undefined || ds.ID));
    for (const ds of sources) {
      c.connection({ name: text(ds.ID) || text(ds.Name), type: 'Analysis Services data source', ...connectionParts(text(ds.ConnectionString)) });
    }
    const db = findAll(doc, 'Database')[0] ?? null;
    if (!dsvs.length && !dimensions.length && !cubes.length && !sources.length && !db) {
      skipped.push(file);
      return { dsvs, dimensions, cubes };
    }
    // The database (a .database file in a project) names the model.
    models.push({ name: text(db?.Name) || text(dsvs[0]?.Name) || text(cubes[0]?.Name) || null, rank: db ? 0 : dsvs.length ? 1 : 2, kind: 'SSAS Multidimensional', level: text(db?.CompatibilityLevel) || null, description: text(db?.Description) || null });
    return { dsvs, dimensions, cubes };
  });
  if (!parts.some((p) => p.dsvs.length || p.dimensions.length || p.cubes.length)) {
    throw new Error(`${docs.length === 1 ? `${docs[0].file} doesn't` : "These files don't"} look like an Analysis Services model: no data source view, dimension or cube was found. For a multidimensional project, choose its folder, or its .dsv, .dim and .cube files.`);
  }
  if (skipped.length) c.notes.push(`Nothing to read in ${skipped.join(', ')}; skipped.`);
  for (const p of parts) for (const dsv of p.dsvs) readDsv(dsv, c, byId);
  for (const p of parts) for (const d of p.dimensions) readDimension(d, c, byId, dims);
  for (const p of parts) for (const cube of p.cubes) readCube(cube, c, byId, dims);
  if (!parts.some((p) => p.dsvs.length)) c.notes.push('There is no data source view, so column types come from the dimensions and cubes, and only their key, name and measure columns are known. Add the .dsv file to read every column.');
  return models.sort((a, b) => a.rank - b.rank);
}

// --- entry point ----------------------------------------------------------------

// The files of a model or project worth reading.
export const SSAS_EXTENSIONS = ['.bim', '.asdatabase', '.xmla', '.json', '.xml', '.dsv', '.dim', '.cube', '.partitions', '.ds', '.database'];
const extOf = (name) => (String(name).match(/\.[^./\\]+$/)?.[0] ?? '').toLowerCase();

/**
 * The files to read from a chosen project folder: [{ name, path }] where path is
 * the path inside the folder. Keeps model files; leaves out the build output
 * (bin/, obj/) when the project's own files are there, as it repeats them.
 */
export function projectFiles(files) {
  const keep = files.filter((f) => SSAS_EXTENSIONS.includes(extOf(f.name)) && !['.json', '.xml'].includes(extOf(f.name)));
  const built = (f) => /(^|[\\/])(bin|obj)[\\/]/i.test(f.path ?? '');
  const hasSource = keep.some((f) => !built(f) && ['.dsv', '.dim', '.cube', '.bim'].includes(extOf(f.name)));
  return hasSource ? keep.filter((f) => !built(f)) : keep;
}

/** A file's text: UTF-8, or UTF-16 when it starts with a UTF-16 byte order mark (Visual Studio can save either). */
export function decodeText(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  return new TextDecoder('utf-8').decode(b);
}

/**
 * Parses one or more Analysis Services files: [{ name, text }].
 * Returns parseDtsx()'s shape: { package, source, entities, relationships, derivations, notes }.
 */
export function parseSsas(files) {
  const list = arr(files).filter((f) => f && typeof f.text === 'string');
  if (!list.length) throw new Error('Choose an Analysis Services file to read.');
  const c = collector();
  const models = [];
  const xml = [];
  for (const f of list) {
    const body = f.text.replace(/^﻿/, '').trim();
    if (body.startsWith('{')) {
      let doc;
      try {
        doc = JSON.parse(body);
      } catch (err) {
        throw new Error(`${f.name} isn't readable JSON: ${err.message}`);
      }
      models.push(readTabular(doc, f.name, c));
    } else if (body.startsWith('<')) {
      let doc;
      try {
        doc = parser.parse(body);
      } catch (err) {
        throw new Error(`${f.name} isn't readable XML: ${err.message}`);
      }
      // A TMSL script can come wrapped in XMLA: <Statement>{ "createOrReplace": … }</Statement>.
      const tmsl = findAll(doc, 'Statement').map(text).find((s) => s.trim().startsWith('{'));
      if (tmsl) models.push(readTabular(JSON.parse(tmsl), f.name, c));
      else xml.push({ doc, file: f.name });
    } else {
      throw new Error(`${f.name} isn't an Analysis Services file: expected a .bim (JSON) or XML (.asdatabase, .xmla, .dsv, .cube, .dim, .partitions, .ds, .database).`);
    }
  }
  if (xml.length) models.push(...readMultidimensional(xml, c));
  // A table without a declared key takes a single id-like column as its key.
  for (const e of c.entities.values()) {
    if ([...e.columns.values()].some((x) => x.pk)) continue;
    const base = e.name.toLowerCase().replace(/^(dim|fact|fct)_?/, '').replace(/s$/, '');
    const keys = [...e.columns.values()].filter((x) => ['id', `${base}id`, `${base}_id`, `${base}key`, `${base}_key`].includes(x.name.toLowerCase()));
    if (keys.length === 1) Object.assign(keys[0], { pk: true, nullable: false });
  }
  if (c.measures.length) c.notes.push(`${c.measures.length} measure${c.measures.length === 1 ? '' : 's'} and calculation${c.measures.length === 1 ? '' : 's'} aren't columns, so they aren't added; they're listed under Model source.`);
  const first = models.find((m) => m.name) ?? models[0];
  if (!models.length) throw new Error('No Analysis Services model was found in these files.');
  const kinds = [...new Set(models.map((m) => m.kind))];
  return {
    package: first?.name ?? list[0].name.replace(/\.[^.]+$/, ''),
    source: {
      package: {
        name: first?.name ?? list[0].name.replace(/\.[^.]+$/, ''),
        description: first?.description ?? null,
        kind: kinds.join(' + '),
        productVersion: first?.level ? `compatibility level ${first.level}` : null,
        files: list.map((f) => f.name),
      },
      connections: c.connections,
      queries: c.queries,
      flows: [],
      variables: [],
      expressions: [],
      scripts: [],
      measures: c.measures,
    },
    entities: [...c.entities.values()].map((e) => ({ ...e, columns: [...e.columns.values()].map(({ typed, ...x }) => x), origins: [...e.origins] })),
    relationships: c.relationships,
    derivations: c.derivations,
    notes: c.notes,
  };
}
