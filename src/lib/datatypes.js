// The column data types a model can use, by where it is built:
//   - Unity Catalog (and the demo and blank models): Databricks SQL types, as
//     Delta tables store them;
//   - Lakebase: the Postgres types Lakebase supports.
// `checkType` validates what is typed and gives it in its usual spelling
// (aliases such as LONG or int8 become BIGINT or bigint).
//
// Used by both the browser and the server, so no browser or Node APIs here.

// Databricks SQL types for Delta tables (INTERVAL and VOID can't be stored in a table).
export const DATABRICKS_TYPES = [
  { name: 'BIGINT', group: 'Numeric', hint: '8-byte whole number' },
  { name: 'INT', group: 'Numeric', hint: '4-byte whole number' },
  { name: 'SMALLINT', group: 'Numeric', hint: '2-byte whole number' },
  { name: 'TINYINT', group: 'Numeric', hint: '1-byte whole number' },
  { name: 'DECIMAL', group: 'Numeric', hint: 'Exact number: precision 1–38, scale 0–precision', params: 'ps', example: 'DECIMAL(18,2)' },
  { name: 'DOUBLE', group: 'Numeric', hint: '8-byte floating point' },
  { name: 'FLOAT', group: 'Numeric', hint: '4-byte floating point' },
  { name: 'STRING', group: 'Text', hint: 'Text of any length' },
  { name: 'VARCHAR', group: 'Text', hint: 'Text with a maximum length', params: 'n', example: 'VARCHAR(255)' },
  { name: 'CHAR', group: 'Text', hint: 'Fixed-length text, padded', params: 'n', example: 'CHAR(10)' },
  { name: 'DATE', group: 'Date and time', hint: 'Year, month and day' },
  { name: 'TIMESTAMP', group: 'Date and time', hint: 'Date and time, with the session time zone' },
  { name: 'TIMESTAMP_NTZ', group: 'Date and time', hint: 'Date and time, without a time zone' },
  { name: 'BOOLEAN', group: 'Other', hint: 'True or false' },
  { name: 'BINARY', group: 'Other', hint: 'Bytes' },
  { name: 'VARIANT', group: 'Other', hint: 'Semi-structured data, such as JSON' },
  { name: 'ARRAY', group: 'Complex', hint: 'A list of values of one type', params: 'elem', example: 'ARRAY<STRING>' },
  { name: 'MAP', group: 'Complex', hint: 'Keys and values', params: 'kv', example: 'MAP<STRING, STRING>' },
  { name: 'STRUCT', group: 'Complex', hint: 'Named fields, each with its type', params: 'fields', example: 'STRUCT<name: STRING, amount: DECIMAL(18,2)>' },
];

// Postgres types for Lakebase tables.
export const LAKEBASE_TYPES = [
  { name: 'bigint', group: 'Numeric', hint: '8-byte whole number' },
  { name: 'integer', group: 'Numeric', hint: '4-byte whole number' },
  { name: 'smallint', group: 'Numeric', hint: '2-byte whole number' },
  { name: 'numeric', group: 'Numeric', hint: 'Exact number: precision 1–1000, scale 0–precision', params: 'ps', example: 'numeric(18,2)' },
  { name: 'double precision', group: 'Numeric', hint: '8-byte floating point' },
  { name: 'real', group: 'Numeric', hint: '4-byte floating point' },
  { name: 'text', group: 'Text', hint: 'Text of any length' },
  { name: 'varchar', group: 'Text', hint: 'Text with a maximum length', params: 'n', example: 'varchar(255)' },
  { name: 'char', group: 'Text', hint: 'Fixed-length text, padded', params: 'n', example: 'char(10)' },
  { name: 'date', group: 'Date and time', hint: 'Year, month and day' },
  { name: 'time', group: 'Date and time', hint: 'Time of day' },
  { name: 'timestamp', group: 'Date and time', hint: 'Date and time, without a time zone' },
  { name: 'timestamptz', group: 'Date and time', hint: 'Date and time, with a time zone' },
  { name: 'interval', group: 'Date and time', hint: 'A span of time' },
  { name: 'boolean', group: 'Other', hint: 'True or false' },
  { name: 'uuid', group: 'Other', hint: 'A universally unique identifier' },
  { name: 'bytea', group: 'Other', hint: 'Bytes' },
  { name: 'jsonb', group: 'Other', hint: 'JSON, stored parsed' },
  { name: 'json', group: 'Other', hint: 'JSON, stored as text' },
];

const DBX_ALIASES = {
  LONG: 'BIGINT', INTEGER: 'INT', SHORT: 'SMALLINT', BYTE: 'TINYINT', REAL: 'FLOAT', DEC: 'DECIMAL', NUMERIC: 'DECIMAL',
  BOOL: 'BOOLEAN', TIMESTAMP_LTZ: 'TIMESTAMP',
};
const PG_ALIASES = {
  int: 'integer', int4: 'integer', int8: 'bigint', int2: 'smallint', float8: 'double precision', float4: 'real', float: 'double precision',
  bool: 'boolean', decimal: 'numeric', 'character varying': 'varchar', character: 'char', 'timestamp with time zone': 'timestamptz',
  'timestamp without time zone': 'timestamp', 'time without time zone': 'time',
};

/** The types offered for a model built in `source` ('uc', 'lakebase', 'demo' or 'blank'). */
export const typeCatalog = (source) => (source === 'lakebase' ? LAKEBASE_TYPES : DATABRICKS_TYPES);
/** Whether a source's tables are Databricks (Delta) tables. */
export const isDatabricks = (source) => source !== 'lakebase';

class TypeError_ extends Error {}
const fail = (msg) => {
  throw new TypeError_(msg);
};

// --- Databricks -----------------------------------------------------------------

/** A tiny reader over a type string: identifiers, numbers and punctuation. */
function reader(src) {
  let i = 0;
  const ws = () => {
    while (i < src.length && /\s/.test(src[i])) i++;
  };
  return {
    peek() {
      ws();
      return src[i];
    },
    eat(ch) {
      ws();
      if (src[i] !== ch) return false;
      i++;
      return true;
    },
    expect(ch, what) {
      if (!this.eat(ch)) fail(`Expected ${what ?? `“${ch}”`}${this.done() ? ' at the end' : ` before “${src.slice(i, i + 12)}”`}.`);
    },
    word() {
      ws();
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
      if (!m) return null;
      i += m[0].length;
      return m[0];
    },
    quoted() {
      ws();
      if (src[i] !== '`') return null;
      const end = src.indexOf('`', i + 1);
      if (end < 0) fail('A field name in backticks isn’t closed.');
      const name = src.slice(i + 1, end);
      i = end + 1;
      return `\`${name}\``;
    },
    number(what) {
      ws();
      const m = /^\d+/.exec(src.slice(i));
      if (!m) fail(`Expected a number for ${what}.`);
      i += m[0].length;
      return Number(m[0]);
    },
    done() {
      ws();
      return i >= src.length;
    },
  };
}

function dbxType(r, depth = 0) {
  if (depth > 8) fail('The type is nested too deeply.');
  const raw = r.word();
  if (!raw) fail('Expected a data type.');
  const upper = raw.toUpperCase();
  const name = DBX_ALIASES[upper] ?? upper;
  if (name === 'INTERVAL') fail('INTERVAL can’t be stored in a Databricks table.');
  if (name === 'VOID') fail('VOID can’t be stored in a Databricks table.');
  if (!DATABRICKS_TYPES.some((t) => t.name === name)) fail(`${raw} isn’t a Databricks data type.`);
  if (name === 'DECIMAL') {
    if (!r.eat('(')) return 'DECIMAL(10,0)';
    const p = r.number('the precision');
    const s = r.eat(',') ? r.number('the scale') : 0;
    r.expect(')');
    if (p < 1 || p > 38) fail('DECIMAL precision must be from 1 to 38.');
    if (s > p) fail('DECIMAL scale can’t be more than its precision.');
    return `DECIMAL(${p},${s})`;
  }
  if (name === 'VARCHAR' || name === 'CHAR') {
    r.expect('(', `a length, as in ${name}(255)`);
    const n = r.number('the length');
    r.expect(')');
    if (n < 1) fail(`${name} length must be at least 1.`);
    return `${name}(${n})`;
  }
  if (name === 'ARRAY') {
    r.expect('<', 'the element type, as in ARRAY<STRING>');
    const elem = dbxType(r, depth + 1);
    r.expect('>');
    return `ARRAY<${elem}>`;
  }
  if (name === 'MAP') {
    r.expect('<', 'the key and value types, as in MAP<STRING, INT>');
    const key = dbxType(r, depth + 1);
    if (key.startsWith('MAP<')) fail('A MAP’s key can’t be a MAP.');
    r.expect(',', 'a comma between the key and value types');
    const value = dbxType(r, depth + 1);
    r.expect('>');
    return `MAP<${key}, ${value}>`;
  }
  if (name === 'STRUCT') {
    r.expect('<', 'fields, as in STRUCT<name: STRING>');
    const fields = [];
    const seen = new Set();
    if (r.peek() !== '>') {
      do {
        const f = r.quoted() ?? r.word();
        if (!f) fail('Expected a field name.');
        const key = f.replace(/`/g, '').toLowerCase();
        if (seen.has(key)) fail(`STRUCT has more than one field called ${f}.`);
        seen.add(key);
        r.eat(':');
        fields.push(`${f}: ${dbxType(r, depth + 1)}`);
      } while (r.eat(','));
    }
    r.expect('>');
    return `STRUCT<${fields.join(', ')}>`;
  }
  if (r.peek() === '(') fail(`${name} doesn’t take a size.`);
  return name;
}

// --- Postgres (Lakebase) ----------------------------------------------------------

function pgType(src) {
  let s = src.trim().replace(/\s+/g, ' ').toLowerCase();
  let array = '';
  while (s.endsWith('[]')) {
    array += '[]';
    s = s.slice(0, -2).trim();
  }
  const m = /^([a-z][a-z0-9_ ]*?)\s*(?:\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\))?(?: (with(?:out)? time zone))?$/.exec(s);
  if (!m) fail(`${src.trim()} isn’t a type Lakebase (Postgres) accepts.`);
  let base = m[1].trim();
  if (m[4]) base = `${base} ${m[4]}`;
  base = PG_ALIASES[base] ?? base;
  const t = LAKEBASE_TYPES.find((x) => x.name === base);
  if (!t) fail(`${m[1].trim()} isn’t a Lakebase (Postgres) data type.`);
  const a = m[2] != null ? Number(m[2]) : null;
  const b = m[3] != null ? Number(m[3]) : null;
  if (t.params === 'ps') {
    if (a == null) return `numeric${array}`;
    if (a < 1 || a > 1000) fail('numeric precision must be from 1 to 1000.');
    if ((b ?? 0) > a) fail('numeric scale can’t be more than its precision.');
    return `numeric(${a},${b ?? 0})${array}`;
  }
  if (t.params === 'n') {
    if (a == null) return `${base}${array}`;
    if (a < 1) fail(`${base} length must be at least 1.`);
    return `${base}(${a})${array}`;
  }
  if (a != null && !['time', 'timestamp', 'timestamptz', 'interval'].includes(base)) fail(`${base} doesn’t take a size.`);
  return `${base}${a != null ? `(${a})` : ''}${array}`;
}

/**
 * Checks a data type for a model built in `source`. Returns { ok: true, type }
 * with the type in its usual spelling, or { ok: false, error }.
 */
export function checkType(source, text) {
  const src = String(text ?? '').trim();
  if (!src) return { ok: false, error: 'Choose a data type.' };
  if (src.length > 500) return { ok: false, error: 'The data type is too long.' };
  try {
    if (!isDatabricks(source)) return { ok: true, type: pgType(src) };
    const r = reader(src);
    const type = dbxType(r);
    if (!r.done()) fail(`Unexpected text after ${type}.`);
    return { ok: true, type };
  } catch (err) {
    if (err instanceof TypeError_) return { ok: false, error: err.message };
    throw err;
  }
}

/** Builds a parameterised type from its parts (for the type picker). */
export function buildType(source, name, { precision, scale, length, element, key, value, fields } = {}) {
  const pg = !isDatabricks(source);
  const t = typeCatalog(source).find((x) => x.name === name);
  if (!t?.params) return name;
  if (t.params === 'ps') return `${name}(${precision},${scale})`;
  if (t.params === 'n') return `${name}(${length})`;
  if (pg) return name;
  if (t.params === 'elem') return `ARRAY<${element}>`;
  if (t.params === 'kv') return `MAP<${key}, ${value}>`;
  return `STRUCT<${fields}>`;
}

/** The catalog entry a type is made from (DECIMAL for DECIMAL(18,2), ARRAY for ARRAY<INT>…), or null. */
export function baseOf(source, type) {
  const checked = checkType(source, type);
  if (!checked.ok) return null;
  const head = isDatabricks(source) ? checked.type.match(/^[A-Z_]+/)[0] : checked.type.replace(/\[\]$/g, '').replace(/\(.*$/, '');
  return typeCatalog(source).find((t) => t.name === head) ?? null;
}
