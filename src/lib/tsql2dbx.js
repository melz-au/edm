// Converts T-SQL (SQL Server) to Databricks SQL by rules, and rebuilds an SSIS
// package's SQL and data flows as a Unity Catalog script.
//
// The rules cover the common, mechanical differences. Each conversion reports
// what it changed, and anything it can't safely convert is left as it was and
// reported for review instead of guessed at. String literals and comments are
// never touched.
//
// Used in the browser; no browser or Node APIs here.
import { dialectType, safeName, sqlType } from './dtsx.js';

// --- masking ------------------------------------------------------------------

/** Replaces string literals and comments with placeholders so rules can't touch them. */
function mask(sql) {
  const saved = [];
  const text = sql.replace(/N?'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?\*\//g, (m) => {
    saved.push(m);
    return `\u0001${saved.length - 1}\u0002`;
  });
  return { text, saved };
}
const PH = String.raw`\u0001\d+\u0002`;
const isStringPh = (saved, ph) => /^N?'/.test(saved[Number(ph.slice(1, -1))] ?? '');

// --- helpers --------------------------------------------------------------------

const NAME = String.raw`(?:\[[^\]]+\]|"[^"]+"|\x60[^\x60]+\x60|[A-Za-z_#@][\w$#@]*)`;
const QNAME = String.raw`${NAME}(?:\s*\.\s*${NAME}){0,3}`;
const unquote = (p) => p.trim().replace(/^[[\x22\x60]|[\]\x22\x60]$/g, '');
const tick = (p) => `\x60${String(p).replace(/\x60/g, '')}\x60`;
const splitName = (q) => q.split(/\s*\.\s*(?![^[]*\])/).map(unquote).filter(Boolean);

function matchParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

function splitTop(s, sep = ',') {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === sep && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Rewrites every call NAME(args); inner calls first. `fn(args)` returns the replacement, or null to keep it. */
function rewriteCalls(text, name, fn) {
  const re = new RegExp(String.raw`(?<![\w.$#@])${name}\s*\(`, 'gi');
  const starts = [...text.matchAll(re)].map((m) => ({ index: m.index, open: m.index + m[0].length - 1 }));
  for (let k = starts.length - 1; k >= 0; k--) {
    const { index, open } = starts[k];
    const close = matchParen(text, open);
    if (close < 0) continue;
    const args = splitTop(text.slice(open + 1, close)).map((a) => a.trim());
    const out = fn(args, text.slice(index, close + 1));
    if (out === null || out === undefined) continue;
    text = text.slice(0, index) + out + text.slice(close + 1);
  }
  return text;
}

const DATE_PARTS = {
  year: 'YEAR', yy: 'YEAR', yyyy: 'YEAR', quarter: 'QUARTER', qq: 'QUARTER', q: 'QUARTER',
  month: 'MONTH', mm: 'MONTH', m: 'MONTH', dayofyear: 'DAYOFYEAR', dy: 'DAYOFYEAR', y: 'DAYOFYEAR',
  day: 'DAY', dd: 'DAY', d: 'DAY', week: 'WEEK', wk: 'WEEK', ww: 'WEEK', weekday: 'DAYOFWEEK', dw: 'DAYOFWEEK',
  hour: 'HOUR', hh: 'HOUR', minute: 'MINUTE', mi: 'MINUTE', n: 'MINUTE', second: 'SECOND', ss: 'SECOND', s: 'SECOND',
  millisecond: 'MILLISECOND', ms: 'MILLISECOND', microsecond: 'MICROSECOND', mcs: 'MICROSECOND',
};
// SQL Server CONVERT styles for dates, as Databricks datetime patterns.
const DATE_STYLES = {
  1: 'MM/dd/yy', 101: 'MM/dd/yyyy', 3: 'dd/MM/yy', 103: 'dd/MM/yyyy', 4: 'dd.MM.yy', 104: 'dd.MM.yyyy',
  10: 'MM-dd-yy', 110: 'MM-dd-yyyy', 11: 'yy/MM/dd', 111: 'yyyy/MM/dd', 12: 'yyMMdd', 112: 'yyyyMMdd',
  8: 'HH:mm:ss', 108: 'HH:mm:ss', 23: 'yyyy-MM-dd', 20: 'yyyy-MM-dd HH:mm:ss', 120: 'yyyy-MM-dd HH:mm:ss',
  21: 'yyyy-MM-dd HH:mm:ss.SSS', 121: 'yyyy-MM-dd HH:mm:ss.SSS', 126: "yyyy-MM-dd'T'HH:mm:ss.SSS",
};
const KNOWN_TYPES = /^(tinyint|smallint|int|integer|bigint|decimal|numeric|money|smallmoney|float|real|double|bit|boolean|bool|char|nchar|varchar|nvarchar|text|ntext|string|xml|sysname|date|time|datetime|datetime2|smalldatetime|datetimeoffset|timestamp|uniqueidentifier|binary|varbinary|image)$/i;

/** A SQL Server type as a Databricks type, e.g. nvarchar(50) -> STRING, decimal(18,2) -> DECIMAL(18,2). */
export function databricksType(name, args = []) {
  return dialectType(sqlType(name, args), 'uc');
}

// --- statements -------------------------------------------------------------------

/** Statements at the top level, split on semicolons and GO lines. */
function statements(text) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') depth--;
    else if (text[i] === ';' && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out.flatMap((s) => s.split(/^\s*GO\s*$/im)).filter((s) => s.trim());
}

/**
 * Converts T-SQL to Databricks SQL. `mapTable(parts)` returns the Unity Catalog
 * name for a table ([database?, schema?, table] without quotes), or null to
 * leave it. Returns { sql, changes, review }: changes and review items are
 * { rule, detail } (changes de-duplicated with a count).
 */
export function translateTsql(sql, { mapTable = () => null } = {}) {
  const changeList = new Map();
  const review = [];
  const change = (rule, detail = '') => {
    const key = `${rule}|${detail}`;
    const c = changeList.get(key) ?? { rule, detail, count: 0 };
    c.count++;
    changeList.set(key, c);
  };
  const flag = (rule, detail) => {
    if (!review.some((r) => r.rule === rule && r.detail === detail)) review.push({ rule, detail });
  };

  const { text: masked, saved } = mask(String(sql ?? ''));
  let t = masked;

  // Batch and session statements.
  t = t.replace(/^\s*GO\s*$/gim, () => (change('Removed GO batch separators'), ''));
  t = t.replace(/\bSET\s+(NOCOUNT|ANSI_NULLS|QUOTED_IDENTIFIER|ANSI_WARNINGS|ARITHABORT|XACT_ABORT)\s+(ON|OFF)\s*;?/gi, (m) => (change('Removed SQL Server session settings', m.trim()), ''));

  // IF OBJECT_ID(...) IS [NOT] NULL CREATE / DROP
  t = t.replace(new RegExp(String.raw`\bIF\s+OBJECT_ID\s*\(\s*${PH}\s*(?:,\s*${PH}\s*)?\)\s+IS\s+NULL\s+CREATE\s+TABLE\b`, 'gi'), () => (change('IF OBJECT_ID(...) IS NULL CREATE TABLE → CREATE TABLE IF NOT EXISTS'), 'CREATE TABLE IF NOT EXISTS'));
  t = t.replace(new RegExp(String.raw`\bIF\s+OBJECT_ID\s*\(\s*${PH}\s*(?:,\s*${PH}\s*)?\)\s+IS\s+NOT\s+NULL\s+DROP\s+TABLE\b`, 'gi'), () => (change('IF OBJECT_ID(...) IS NOT NULL DROP TABLE → DROP TABLE IF EXISTS'), 'DROP TABLE IF EXISTS'));
  t = t.replace(/\bDROP\s+TABLE\s+IF\s+EXISTS\s+IF\s+EXISTS\b/gi, 'DROP TABLE IF EXISTS');
  if (/\bIF\s+(NOT\s+)?EXISTS\s*\(/i.test(t)) flag('IF EXISTS (...) block', 'Conditional logic around a statement: use CREATE ... IF NOT EXISTS / DROP ... IF EXISTS, or SQL scripting (BEGIN ... END).');
  if (/\bIF\s+OBJECT_ID\b/i.test(t)) flag('IF OBJECT_ID', 'An IF OBJECT_ID(...) test that isn\'t around CREATE TABLE or DROP TABLE: rewrite it by hand.');

  // Common table expression names aren't tables.
  const ctes = new Set();
  for (const m of t.matchAll(new RegExp(String.raw`(?:\bWITH|,)\s*(${NAME})\s*(?:\([^)]*\))?\s+AS\s*\(`, 'gi'))) ctes.add(unquote(m[1]).toLowerCase());

  // Table names.
  const kw = String.raw`\b(FROM|JOIN|INTO|UPDATE|USING|REFERENCES|TABLE(?:\s+IF\s+(?:NOT\s+)?EXISTS)?)(\s+)(${QNAME})`;
  t = t.replace(new RegExp(kw, 'gi'), (m, k, sp, q) => {
    if (/^\s*\(/.test(q)) return m;
    const parts = splitName(q);
    if (!parts.length || /^[#@]/.test(parts[parts.length - 1])) return m;
    if (parts.length === 1 && ctes.has(parts[0].toLowerCase())) return m;
    if (/^(SELECT|VALUES|EXISTS|NOT)$/i.test(parts[0])) return m;
    const mapped = mapTable(parts);
    if (!mapped) return m;
    change('Mapped table names to Unity Catalog', `${parts.join('.')} → ${mapped}`);
    return `${k}${sp}${mapped}`;
  });

  // Quoted identifiers.
  t = t.replace(/\[([^\]\n]+)\]/g, (m, n) => (change('[identifier] → `identifier`'), tick(n)));
  t = t.replace(/"([^"\n]+)"/g, (m, n) => (change('"identifier" → `identifier`'), tick(n)));

  // Table and query hints.
  t = t.replace(/\bWITH\s*\(\s*(?:NOLOCK|READUNCOMMITTED|READCOMMITTED|ROWLOCK|UPDLOCK|HOLDLOCK|TABLOCKX?|NOWAIT|READPAST|PAGLOCK|XLOCK|SERIALIZABLE|REPEATABLEREAD|INDEX\s*\([^)]*\))(?:\s*,\s*(?:NOLOCK|READUNCOMMITTED|ROWLOCK|UPDLOCK|HOLDLOCK|TABLOCKX?|NOWAIT|READPAST|PAGLOCK|XLOCK|INDEX\s*\([^)]*\)))*\s*\)/gi, (m) => (change('Removed table hints', m.replace(/\s+/g, ' ')), ''));
  t = t.replace(/\(\s*NOLOCK\s*\)/gi, () => (change('Removed table hints', '(NOLOCK)'), ''));
  t = rewriteCalls(t, 'OPTION', (args, all) => (change('Removed query hints', all.replace(/\s+/g, ' ')), ''));

  // Functions.
  const simple = [
    ['GETDATE', 'current_timestamp()'], ['SYSDATETIME', 'current_timestamp()'],
    ['GETUTCDATE', 'current_timestamp()'], ['SYSUTCDATETIME', 'current_timestamp()'], ['NEWID', 'uuid()'],
  ];
  for (const [fn, to] of simple) {
    t = rewriteCalls(t, fn, (args) => (args.join('').trim() ? null : (change(`${fn}() → ${to}`), to)));
    if (/UTC/.test(fn) && new RegExp(String.raw`\b${fn}\b`, 'i').test(masked)) flag('UTC time', `${fn}() became current_timestamp(), which is in the session time zone; use to_utc_timestamp(current_timestamp(), current_timezone()) if UTC matters.`);
  }
  const rename = [['ISNULL', 'coalesce'], ['LEN', 'length'], ['DATALENGTH', 'octet_length'], ['IIF', 'if'], ['TRY_CONVERT', null], ['CEILING', 'ceil'], ['REPLICATE', 'repeat']];
  for (const [fn, to] of rename) {
    if (!to) continue;
    t = rewriteCalls(t, fn, (args) => (change(`${fn}() → ${to}()`), `${to}(${args.join(', ')})`));
  }
  t = rewriteCalls(t, 'SPACE', (args) => (change('SPACE(n) → repeat(\' \', n)'), `repeat(' ', ${args[0]})`));
  t = rewriteCalls(t, 'EOMONTH', (args) => {
    if (args.length > 1) return (flag('EOMONTH offset', 'EOMONTH(date, months): use last_day(add_months(date, months)).'), null);
    change('EOMONTH() → last_day()');
    return `last_day(${args[0]})`;
  });
  const part = (p) => DATE_PARTS[unquote(p).toLowerCase()] ?? null;
  for (const fn of ['DATEADD', 'DATEDIFF']) {
    t = rewriteCalls(t, fn, (args) => {
      const p = part(args[0] ?? '');
      if (!p || args.length !== 3) return (flag(fn, `${fn} with an unusual date part or arguments: check it.`), null);
      change(`${fn}(part, ...) → ${fn.toLowerCase()}(PART, ...)`);
      return `${fn.toLowerCase()}(${p}, ${args[1]}, ${args[2]})`;
    });
  }
  t = rewriteCalls(t, 'DATEPART', (args) => {
    const p = part(args[0] ?? '');
    if (!p) return null;
    change('DATEPART(part, x) → date_part(\'PART\', x)');
    return `date_part('${p}', ${args[1]})`;
  });
  if (/\bDATENAME\s*\(/i.test(t)) flag('DATENAME', "DATENAME(): use date_format(x, 'MMMM') for months or 'EEEE' for weekdays.");

  // CAST / CONVERT / TRY_CONVERT types.
  const castType = (raw) => {
    const m = /^([A-Za-z_]\w*)\s*(?:\(\s*([^)]*)\))?$/.exec(raw.trim());
    if (!m) return null;
    if (!KNOWN_TYPES.test(m[1])) return null;
    const args = (m[2] ?? '').split(',').map((x) => x.trim()).filter((x) => /^\d+$/.test(x));
    if (/^max$/i.test((m[2] ?? '').trim())) return databricksType(m[1]);
    return databricksType(m[1], args);
  };
  for (const fn of ['CAST', 'TRY_CAST']) {
    t = rewriteCalls(t, fn, (args) => {
      const inner = args.join(', ');
      const m = /^([\s\S]*)\s+AS\s+([\s\S]+)$/i.exec(inner);
      if (!m) return null;
      const to = castType(m[2]);
      if (!to || to.toUpperCase() === m[2].trim().toUpperCase()) return null;
      change('Mapped data types in CAST', `${m[2].trim()} → ${to}`);
      return `${fn.toLowerCase()}(${m[1].trim()} AS ${to})`;
    });
  }
  for (const [fn, out] of [['CONVERT', 'cast'], ['TRY_CONVERT', 'try_cast']]) {
    t = rewriteCalls(t, fn, (args) => {
      if (args.length < 2) return null;
      const typ = args[0];
      const to = castType(typ);
      if (!to) return (flag(fn, `${fn} to ${typ}: check the type.`), null);
      const style = args[2] ? Number(args[2]) : null;
      if (style !== null) {
        const fmt = DATE_STYLES[style];
        if (!fmt) return (flag(`${fn} style ${args[2]}`, `${fn}(${typ}, ..., ${args[2]}): style ${args[2]} has no automatic equivalent.`), null);
        if (to === 'STRING') {
          change(`${fn}(varchar, date, style) → date_format(date, 'pattern')`, `style ${style} → '${fmt}'`);
          return `date_format(${args[1]}, '${fmt}')`;
        }
        if (to === 'DATE' || to === 'TIMESTAMP') {
          change(`${fn}(date, string, style) → to_date/to_timestamp(string, 'pattern')`, `style ${style} → '${fmt}'`);
          return `${to === 'DATE' ? 'to_date' : 'to_timestamp'}(${args[1]}, '${fmt}')`;
        }
      }
      change(`${fn}(type, x) → ${out}(x AS type)`, `${typ} → ${to}`);
      return `${out}(${args[1]} AS ${to})`;
    });
  }

  // TOP n → LIMIT n (only at the top level of a statement).
  const parts = statements(t);
  if (parts.length) {
    let rebuilt = t;
    for (const st of parts) {
      const m = /\bSELECT(\s+DISTINCT)?\s+TOP\s*(\(\s*(\d+)\s*\)|(\d+))(\s+PERCENT|\s+WITH\s+TIES)?/i.exec(st);
      if (!m) continue;
      const before = st.slice(0, m.index);
      const depth = (before.match(/\(/g) ?? []).length - (before.match(/\)/g) ?? []).length;
      if (m[5] || depth > 0 || /\bUNION\b/i.test(st)) {
        flag('TOP', `SELECT TOP ${m[3] ?? m[4]}${m[5] ?? ''} ${depth > 0 ? 'in a subquery' : ''}: rewrite with LIMIT (or a window function) by hand.`.replace(/\s+:/, ':'));
        continue;
      }
      const n = m[3] ?? m[4];
      const fixed = `${st.slice(0, m.index)}SELECT${m[1] ?? ''}${st.slice(m.index + m[0].length).replace(/\s*$/, '')}\nLIMIT ${n}`;
      rebuilt = rebuilt.replace(st, fixed);
      change('TOP n → LIMIT n');
    }
    t = rebuilt;
  }

  // String concatenation next to a literal.
  t = t.replace(new RegExp(String.raw`(${PH})\s*\+(?!=)`, 'g'), (m, ph) => (isStringPh(saved, ph) ? (change("'text' + x → 'text' || x"), `${ph} ||`) : m));
  t = t.replace(new RegExp(String.raw`(?<![+=<>!])\+\s*(${PH})`, 'g'), (m, ph) => (isStringPh(saved, ph) ? (change("'text' + x → 'text' || x"), `|| ${ph}`) : m));

  // Variables and parameters.
  if (/@@\w+|\bSCOPE_IDENTITY\s*\(/i.test(t)) flag('System functions', '@@ROWCOUNT, @@IDENTITY, SCOPE_IDENTITY() and similar have no equivalent; rewrite that logic.');
  if (/\bDECLARE\s+@|\bSET\s+@|\bSELECT\s+@\w+\s*=/i.test(t)) {
    flag('Variables', 'T-SQL variables (DECLARE @x / SET @x): use DECLARE VARIABLE / SET VAR or SQL scripting in Databricks SQL.');
  } else {
    t = t.replace(/(?<![@\w])@(\w+)/g, (m, n) => (change('@parameter → :parameter (a named parameter marker)', `@${n}`), `:${n}`));
  }

  // CREATE TABLE bodies.
  t = convertCreateTables(t, change, flag);

  // Things that need a person.
  const checks = [
    [/\bUPDATE\b[^;]*?\bSET\b[^;]*?\bFROM\b/i, 'UPDATE ... FROM', 'UPDATE with a FROM/JOIN: rewrite it as MERGE INTO ... USING ... WHEN MATCHED THEN UPDATE.'],
    [/\bDELETE\b[^;]*?\bFROM\b[^;]*?\bJOIN\b/i, 'DELETE ... JOIN', 'DELETE with a JOIN: rewrite it as MERGE INTO ... WHEN MATCHED THEN DELETE, or DELETE ... WHERE EXISTS (...).'],
    [/\b(CROSS|OUTER)\s+APPLY\b/i, 'APPLY', 'CROSS/OUTER APPLY: use a LATERAL subquery (or a join).'],
    [/(?<![\w`])#{1,2}\w+/, 'Temporary tables', '#temp tables: use temporary views (CREATE TEMPORARY VIEW) or CTEs.'],
    [/\bEXEC(UTE)?\b/i, 'Stored procedures', 'EXEC: the procedure body isn\'t in the package; convert the procedure itself, or replace the call.'],
    [/\b(BEGIN\s+TRAN(SACTION)?|COMMIT(\s+TRAN(SACTION)?)?|ROLLBACK)\b/i, 'Transactions', 'Explicit transactions: each statement on a Delta table is atomic on its own; multi-statement transactions need another approach.'],
    [/\bOUTPUT\s+(INSERTED|DELETED)\b/i, 'OUTPUT clause', 'OUTPUT INSERTED/DELETED has no equivalent; use the table history or a separate query.'],
    [/\bCURSOR\b/i, 'Cursors', 'Cursors: rewrite as set-based SQL.'],
    [/\bWHILE\b/i, 'Loops', 'WHILE loops: rewrite as set-based SQL, or use SQL scripting.'],
    [/\b(PIVOT|UNPIVOT)\b/i, 'PIVOT', 'PIVOT/UNPIVOT syntax differs in Databricks SQL: check it.'],
    [/\bFOR\s+(XML|JSON)\b/i, 'FOR XML / JSON', 'FOR XML / FOR JSON: use to_json / collect_list instead.'],
    [/\b(STUFF|FORMAT|PARSE|TRY_PARSE|STRING_AGG|CHOOSE)\s*\(/i, 'Functions', 'STUFF, FORMAT, PARSE, STRING_AGG or CHOOSE: check the equivalent (overlay, format_string/date_format, cast, array_join(collect_list(...)), element_at).'],
    [/\bMERGE\b/i, 'MERGE', 'MERGE: Delta supports it; check any WHEN NOT MATCHED BY SOURCE clause and that the target is a Delta table.'],
    [/\bSELECT\b[^;]*?\bINTO\b/i, 'SELECT INTO', 'SELECT ... INTO: use CREATE TABLE ... AS SELECT.'],
    [/\+/, 'Concatenation', "A '+' that may join strings: in Databricks SQL use || or concat() for text; '+' only adds numbers."],
  ];
  for (const [re, rule, detail] of checks) {
    if (rule === 'Concatenation' && !/\b(?:CHAR|VARCHAR|NVARCHAR|STRING)\b|\|\|/i.test(t)) continue;
    if (re.test(t)) flag(rule, detail);
  }

  // Spaces left behind by removed hints (indentation and literals stay as they are).
  t = t.replace(/(\S)[ \t]{2,}(?=\S)/g, '$1 ');

  // Unmask, dropping N'' prefixes.
  let out = t.replace(/\u0001(\d+)\u0002/g, (m, i) => {
    const s = saved[Number(i)];
    if (/^N'/.test(s)) {
      change("N'text' → 'text'");
      return s.slice(1);
    }
    return s;
  });
  out = out.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  return { sql: out, changes: [...changeList.values()], review };
}

/** CREATE TABLE bodies: types, IDENTITY, keys and SQL Server-only options. */
function convertCreateTables(t, change, flag) {
  const re = new RegExp(String.raw`\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QNAME})\s*\(`, 'gi');
  let m;
  let out = '';
  let last = 0;
  while ((m = re.exec(t))) {
    const open = m.index + m[0].length - 1;
    const close = matchParen(t, open);
    if (close < 0) break;
    const table = splitName(m[1]).pop();
    const items = splitTop(t.slice(open + 1, close)).map((x) => x.trim()).filter(Boolean);
    const columns = [];
    const constraints = [];
    const pkCols = new Set();
    for (let item of items) {
      item = item.replace(/\b(NON)?CLUSTERED\b\s*/gi, () => (change('Removed CLUSTERED / NONCLUSTERED'), ''));
      const named = /^CONSTRAINT\s+(\S+)\s+/i.exec(item);
      const body = named ? item.slice(named[0].length) : item;
      if (/^PRIMARY\s+KEY\b/i.test(body)) {
        const cols = /\(([^)]*)\)/.exec(body)?.[1] ?? '';
        cols.split(',').map((c) => unquote(c.replace(/\s+(ASC|DESC)\s*$/i, ''))).filter(Boolean).forEach((c) => pkCols.add(c.toLowerCase()));
        constraints.push(`${named ? `CONSTRAINT ${named[1]} ` : ''}PRIMARY KEY (${cols.split(',').map((c) => c.replace(/\s+(ASC|DESC)\s*$/i, '').trim()).join(', ')})`);
        continue;
      }
      if (/^FOREIGN\s+KEY\b/i.test(body)) {
        if (/\bON\s+(DELETE|UPDATE)\b/i.test(body)) flag('ON DELETE / ON UPDATE', 'Foreign key actions (ON DELETE/UPDATE CASCADE) aren\'t supported: keys in Unity Catalog are informational.');
        constraints.push(`${named ? `CONSTRAINT ${named[1]} ` : ''}${body.replace(/\s+ON\s+(DELETE|UPDATE)\s+(CASCADE|SET\s+NULL|SET\s+DEFAULT|NO\s+ACTION)/gi, '')}`);
        continue;
      }
      if (/^(UNIQUE|CHECK|INDEX)\b/i.test(body)) {
        flag(body.split(/\s|\(/)[0].toUpperCase(), `${body.split(/\s|\(/)[0].toUpperCase()} constraints and indexes aren't kept: Unity Catalog has primary/foreign keys (informational) and CHECK via ALTER TABLE ... ADD CONSTRAINT.`);
        change(`Removed ${body.split(/\s|\(/)[0].toUpperCase()} from CREATE TABLE`);
        continue;
      }
      // A column: name type[(args)] rest
      const col = new RegExp(String.raw`^(${NAME})\s+([A-Za-z_][\w]*)\s*(?:\(\s*([^)]*)\))?([\s\S]*)$`).exec(item);
      if (!col) {
        columns.push(item);
        continue;
      }
      const name = col[1];
      let rest = col[4] ?? '';
      const args = (col[3] ?? '').split(',').map((x) => x.trim()).filter((x) => /^\d+$/.test(x));
      if (!KNOWN_TYPES.test(col[2])) flag('Unknown type', `Column ${unquote(name)} has type ${col[2]}, which wasn't mapped: check it.`);
      let type = KNOWN_TYPES.test(col[2]) ? databricksType(col[2], args) : col[2];
      if (type.toUpperCase() !== `${col[2]}${col[3] ? `(${col[3]})` : ''}`.toUpperCase()) change('Mapped data types in CREATE TABLE', `${col[2]}${col[3] ? `(${col[3]})` : ''} → ${type}`);
      let identity = '';
      rest = rest.replace(/\bIDENTITY\s*(\(\s*\d+\s*,\s*\d+\s*\))?/i, () => {
        if (type !== 'BIGINT') change('IDENTITY → BIGINT GENERATED ALWAYS AS IDENTITY', `${unquote(name)} widened from ${type} to BIGINT`);
        else change('IDENTITY → BIGINT GENERATED ALWAYS AS IDENTITY');
        type = 'BIGINT';
        identity = ' GENERATED ALWAYS AS IDENTITY';
        return '';
      });
      const ref = new RegExp(String.raw`\b(?:CONSTRAINT\s+\S+\s+)?(?:FOREIGN\s+KEY\s+)?REFERENCES\s+(\S+?)\s*\(\s*([^)]+?)\s*\)`, 'i').exec(rest);
      if (ref) {
        rest = rest.replace(ref[0], '');
        constraints.push(`CONSTRAINT ${tick(`fk_${safeName(table)}_${safeName(unquote(name))}`.toLowerCase())} FOREIGN KEY (${name}) REFERENCES ${ref[1]} (${ref[2]})`);
        change('Inline REFERENCES → table-level FOREIGN KEY constraint');
      }
      if (/\bPRIMARY\s+KEY\b/i.test(rest)) {
        rest = rest.replace(/\bPRIMARY\s+KEY\b/i, '');
        pkCols.add(unquote(name).toLowerCase());
        constraints.unshift(`CONSTRAINT ${tick(`pk_${safeName(table)}`.toLowerCase())} PRIMARY KEY (${name})`);
        change('Inline PRIMARY KEY → table-level constraint');
      }
      if (/\bDEFAULT\b/i.test(rest)) flag('Column defaults', 'DEFAULT values need the table property delta.feature.allowColumnDefaults = \'supported\' (TBLPROPERTIES).');
      if (/\bCHECK\s*\(/i.test(rest)) {
        rest = rest.replace(/\bCHECK\s*\((?:[^()]|\([^()]*\))*\)/gi, '');
        flag('CHECK', 'Inline CHECK constraints were removed: add them with ALTER TABLE ... ADD CONSTRAINT ... CHECK (...).');
      }
      rest = rest.replace(/\bCOLLATE\s+\w+/gi, () => (change('Removed COLLATE'), '')).replace(/\b(ROWGUIDCOL|SPARSE)\b/gi, '');
      const notNull = /\bNOT\s+NULL\b/i.test(rest);
      rest = rest.replace(/\bNOT\s+NULL\b/gi, '').replace(/\bNULL\b/gi, () => (change('Removed NULL (columns are nullable by default)'), ''));
      columns.push({ name, type, identity, notNull, rest: rest.replace(/\s+/g, ' ').trim() });
    }
    const lines = columns.map((c) => {
      if (typeof c === 'string') return c;
      const notNull = c.notNull || pkCols.has(unquote(c.name).toLowerCase()) || c.identity;
      if (!c.notNull && notNull && !c.identity) change('Primary key columns made NOT NULL (Unity Catalog requires it)');
      return `${c.name} ${c.type}${c.identity}${notNull ? ' NOT NULL' : ''}${c.rest ? ` ${c.rest}` : ''}`;
    });
    const tail = t.slice(close + 1).match(/^\s*(ON\s+(?:`[^`]*`|\w+)(?:\s*\([^)]*\))?\s*)?(TEXTIMAGE_ON\s+(?:`[^`]*`|\w+)\s*)?(WITH\s*\([^)]*\)\s*)?/i)?.[0] ?? '';
    if (tail.trim()) change('Removed filegroup and storage options', tail.trim().replace(/\s+/g, ' '));
    // The primary key first, then foreign keys in the order they were met.
    const isPk = (c) => /\bPRIMARY\s+KEY\b/i.test(c);
    const ordered = [...constraints.filter(isPk), ...constraints.filter((c) => !isPk(c))];
    out += t.slice(last, open + 1) + `\n  ${[...lines, ...ordered].join(',\n  ')}\n)`;
    last = close + 1 + tail.length;
    re.lastIndex = last;
  }
  return out + t.slice(last);
}

// --- Unity Catalog script -------------------------------------------------------------

const lower = (s) => String(s).toLowerCase();

/**
 * Maps tables read or written through a connection to Unity Catalog.
 * `targets` is { [connection name]: { catalog, schema } }; an empty schema keeps
 * the table's own schema (e.g. dbo), which matches a Lakehouse Federation catalog.
 */
export function tableMapper(targets, connection) {
  const target = targets?.[connection] ?? targets?.['*'] ?? {};
  return (parts) => {
    const name = parts[parts.length - 1];
    const ownSchema = parts.length >= 2 ? parts[parts.length - 2] : 'dbo';
    const schema = target.schema || ownSchema;
    const catalog = target.catalog;
    return [catalog, schema, name].filter(Boolean).map((p) => tick(lower(p))).join('.');
  };
}

/** Default targets: each connection maps to a catalog named after it (as Lakehouse Federation would). */
export function defaultTargets(source, { catalog = null, schema = null } = {}) {
  const writers = new Set((source.flows ?? []).flatMap((f) => f.destinations.map((d) => d.connection)).filter(Boolean));
  const out = {};
  for (const c of source.connections ?? []) {
    out[c.name] = writers.has(c.name) && catalog ? { catalog, schema: schema ?? '' } : { catalog: lower(safeName(c.name)), schema: '' };
  }
  return out;
}

const viewName = (flow, component, used) => {
  let n = lower(safeName(`v_${component}`));
  if (used.has(n)) n = lower(safeName(`v_${flow}_${component}`));
  used.add(n);
  return n;
};

/**
 * Rebuilds a package's SQL for Unity Catalog. `targets` maps connections (see
 * tableMapper); `viewsAt` is { catalog, schema } for the views made from source
 * and lookup queries. Returns { script, items } where each item is one query
 * converted: { kind, where, connection, original, sql, changes, review }.
 */
export function buildUcScript(source, { targets = {}, viewsAt = {}, now = new Date() } = {}) {
  const at = (name) => [viewsAt.catalog, viewsAt.schema, name].filter(Boolean).map(tick).join('.');
  const convert = (sql, connection) => translateTsql(sql, { mapTable: tableMapper(targets, connection) });
  const items = [];
  const out = [
    `-- Databricks SQL for Unity Catalog, converted from SSIS package ${source.package?.name ?? ''} by ERD Explorer on ${now.toISOString().slice(0, 10)}.`,
    '-- Converted by rules: review every statement before running it. Lines starting "-- REVIEW:" need a person.',
    '-- Where the package\'s connections are mapped:',
    ...(source.connections ?? []).map((c) => {
      const t = targets[c.name] ?? {};
      return `--   ${c.name}${c.database ? ` (${c.database})` : ''} → ${[t.catalog, t.schema || "<the table's own schema>"].filter(Boolean).join('.')}`;
    }),
    `-- Views made from source and lookup queries go in ${[viewsAt.catalog, viewsAt.schema].filter(Boolean).join('.') || 'the current schema'}.`,
    '',
  ];
  const reviewLines = (r) => r.map((x) => `-- REVIEW: ${x.detail}`);

  // Execute SQL tasks, in package order.
  const execs = (source.queries ?? []).filter((q) => q.kind === 'Execute SQL');
  if (execs.length) out.push('-- ===== Execute SQL tasks', '');
  for (const q of execs) {
    out.push(`-- ${q.where} (connection ${q.connection ?? 'not set'})`);
    if (!q.sql) {
      out.push(`-- ${q.note ?? 'No statement to convert.'}`, '');
      continue;
    }
    const r = convert(q.sql, q.connection);
    if (!q.connection) r.review.push({ rule: 'Connection', detail: 'No connection is set, so table names keep only their schema; add the catalog.' });
    if (q.expression) r.review.unshift({ rule: 'Expression', detail: 'At run time an SSIS expression replaces this statement; rebuild that logic (e.g. with parameters).' });
    items.push({ ...q, original: q.sql, ...r });
    out.push(...reviewLines(r.review), `${r.sql.replace(/;\s*$/, '')};`, '');
  }

  // Data flows: a view per source and lookup, and an INSERT per destination.
  const used = new Set();
  for (const flow of source.flows ?? []) {
    out.push(`-- ===== Data flow "${flow.task}"`, '');
    const views = new Map();
    for (const s of [...flow.sources, ...flow.lookups]) {
      const isLookup = flow.lookups.includes(s);
      const sql = s.sql ?? (s.table ? `SELECT * FROM ${s.table}` : null);
      const where = `"${s.name}" in data flow "${flow.task}"`;
      if (!sql) {
        out.push(`-- REVIEW: ${isLookup ? 'lookup' : 'source'} ${where} has no SQL or table to convert.`, '');
        continue;
      }
      const r = convert(sql, s.connection);
      if (!s.connection) r.review.push({ rule: 'Connection', detail: 'No connection is set, so table names keep only their schema; add the catalog.' });
      const v = viewName(flow.task, s.name, used);
      views.set(s.name, v);
      const q = (source.queries ?? []).find((x) => x.where === where);
      if (q?.expression) r.review.unshift({ rule: 'Expression', detail: 'At run time an SSIS expression replaces this query; rebuild that logic (e.g. with parameters or a WHERE on the view).' });
      items.push({ kind: isLookup ? 'Lookup query' : 'Source query', where, connection: s.connection, original: sql, ...r, view: at(v), expression: q?.expression ?? null });
      out.push(`-- ${isLookup ? 'Lookup' : 'Source'} ${where} (connection ${s.connection ?? 'not set'})`);
      out.push(...reviewLines(r.review), `CREATE OR REPLACE VIEW ${at(v)} AS`, `${r.sql.replace(/;\s*$/, '')};`, '');
    }
    if (flow.others.length) out.push(`-- REVIEW: this data flow also has ${flow.others.map((o) => `"${o}"`).join(', ')}, which change data between source and destination; check the columns marked REVIEW below.`, '');
    for (const d of flow.destinations) {
      const target = d.table ? tableMapper(targets, d.connection)(splitName(d.table)) : null;
      out.push(`-- Destination "${d.name}" in data flow "${flow.task}" (connection ${d.connection ?? 'not set'})`);
      if (!target) {
        out.push('-- REVIEW: the destination table is set at run time; fill it in below.', '');
        continue;
      }
      // The base source is the one most destination columns come from.
      const counts = new Map();
      for (const c of d.columns) if (c.from?.role === 'source') counts.set(c.from.component, (counts.get(c.from.component) ?? 0) + 1);
      const base = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? flow.sources[0]?.name;
      if (flow.sources.length > 1) out.push('-- REVIEW: this data flow has more than one source; the query below uses one of them. Union or join the others as the package does.');
      const alias = new Map([[base, 's']]);
      const joins = [];
      flow.lookups.forEach((l, i) => {
        if (!views.has(l.name)) return;
        const a = `l${i + 1}`;
        alias.set(l.name, a);
        const on = l.joins.map((j) => (j.from && alias.has(j.from.component) ? `${a}.${tick(j.refColumn)} = ${alias.get(j.from.component)}.${tick(j.from.column)}` : null));
        if (on.some((x) => !x)) out.push(`-- REVIEW: lookup "${l.name}" joins on a column this script couldn't trace; complete its ON clause.`);
        joins.push(`LEFT JOIN ${at(views.get(l.name))} AS ${a} ON ${on.filter(Boolean).join(' AND ') || 'TRUE /* REVIEW */'}`);
      });
      const select = d.columns.map((c) => {
        const col = tick(c.name);
        if (c.from && alias.has(c.from.component)) return `  ${alias.get(c.from.component)}.${tick(c.from.column)} AS ${col}`;
        const why = c.from?.role === 'other'
          ? `from "${c.from.component}"${c.from.expression ? `: ${c.from.expression}` : ''}`
          : 'its source couldn\'t be traced';
        return `  NULL AS ${col} /* REVIEW: ${why.replace(/\*\//g, '* /')} */`;
      });
      if (views.has(base)) {
        out.push(
          '-- SSIS Lookups fail (or redirect) rows without a match; LEFT JOIN keeps them, with NULL keys.',
          `INSERT INTO ${target} (${d.columns.map((c) => tick(c.name)).join(', ')})`,
          'SELECT',
          select.join(',\n'),
          `FROM ${at(views.get(base))} AS s`,
          ...joins,
        );
        out[out.length - 1] += ';';
      } else {
        out.push(`-- REVIEW: no source view to read for this destination; write the INSERT INTO ${target} by hand.`);
      }
      out.push('');
    }
  }
  return { script: out.join('\n').replace(/\n{3,}/g, '\n\n'), items };
}
