import pg from 'pg';
import { getServicePrincipalToken } from './databricks.js';

// Lakebase is Postgres. When a Database resource is attached to the app,
// Databricks injects PGHOST, PGPORT, PGDATABASE, PGUSER and PGSSLMODE.
// The service principal's OAuth token is used as the password unless an
// explicit PGPASSWORD is provided (e.g. for local development).

// Keep DATE / TIMESTAMP values as Postgres prints them so editing a row
// round-trips exactly (no timezone shifts through JavaScript Date).
for (const oid of [1082, 1083, 1114, 1184, 1266]) pg.types.setTypeParser(oid, (v) => v);

let pool = null;

export function isConfigured() {
  return Boolean(process.env.PGHOST && process.env.PGUSER);
}

function getPool() {
  if (!isConfigured()) {
    throw Object.assign(
      new Error('Lakebase is not configured. Attach a Database resource to the app or set PGHOST/PGUSER.'),
      { status: 400 },
    );
  }
  if (!pool) {
    const sslmode = process.env.PGSSLMODE ?? 'require';
    pool = new pg.Pool({
      host: process.env.PGHOST,
      port: Number(process.env.PGPORT ?? 5432),
      database: process.env.PGDATABASE ?? 'databricks_postgres',
      user: process.env.PGUSER,
      // Evaluated per new connection, so refreshed OAuth tokens are picked up.
      password: async () => process.env.PGPASSWORD || (await getServicePrincipalToken()) || '',
      ssl: sslmode === 'disable' ? false : { rejectUnauthorized: sslmode === 'verify-full' },
      application_name: process.env.PGAPPNAME ?? 'edm-erd',
      max: 4,
      idleTimeoutMillis: 30_000,
      // Fail instead of hanging: the Databricks Apps gateway answers 502 when a
      // request outlives its timeout, which hides the real cause.
      connectionTimeoutMillis: 15_000,
      query_timeout: 45_000,
    });
    // An idle connection that Lakebase closes (token expiry, restart, network)
    // is reported here. Without a listener Node treats it as unhandled and the
    // whole app crashes; the pool drops the client and opens a new one later.
    pool.on('error', (err) => console.error('[lakebase] idle connection error:', err.message));
  }
  return pool;
}

export function getConnectionInfo() {
  return {
    host: process.env.PGHOST ?? null,
    database: process.env.PGDATABASE ?? 'databricks_postgres',
    user: process.env.PGUSER ?? null,
  };
}

// Schemas the API never reads through its generic table endpoints: Postgres's
// own catalogs, and the app's internal store (set by index.js), whose tables are
// only reached through their own endpoints.
const internalSchemas = new Set();
export function protectSchema(name) {
  internalSchemas.add(String(name));
}

/** Whether a schema is a Postgres system schema or one the app keeps to itself. */
export const isProtectedSchema = (schema) => {
  const s = String(schema ?? '');
  return (
    ['information_schema', 'pg_catalog', 'pg_toast'].includes(s) ||
    /^pg_(toast_)?temp_/.test(s) ||
    internalSchemas.has(s)
  );
};

/** Throws 403 for a schema the API doesn't expose (see isProtectedSchema). */
export function assertReadableSchema(schema) {
  if (isProtectedSchema(schema)) {
    throw Object.assign(new Error(`Schema ${schema} is not available`), { status: 403 });
  }
}

export async function listSchemas() {
  const { rows } = await getPool().query(`
    SELECT n.nspname AS name, obj_description(n.oid, 'pg_namespace') AS comment
    FROM pg_namespace n
    ORDER BY n.nspname`);
  return rows.filter((r) => !isProtectedSchema(r.name));
}

const COLUMNS_SQL = `
  SELECT n.nspname AS schema_name,
         c.relname AS table_name,
         c.relkind,
         obj_description(c.oid, 'pg_class') AS table_comment,
         a.attname::text AS column_name,
         format_type(a.atttypid, a.atttypmod) AS data_type,
         NOT a.attnotnull AS nullable,
         col_description(c.oid, a.attnum) AS column_comment
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
  ORDER BY c.relname, a.attnum`;

const CONSTRAINTS_SQL = `
  SELECT con.conname AS name,
         con.contype AS type,
         c.relname AS table_name,
         ARRAY(SELECT a.attname::text
               FROM unnest(con.conkey) WITH ORDINALITY k(attnum, ord)
               JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
               ORDER BY k.ord) AS columns,
         fn.nspname AS ref_schema,
         fc.relname AS ref_table,
         ARRAY(SELECT a.attname::text
               FROM unnest(con.confkey) WITH ORDINALITY k(attnum, ord)
               JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum
               ORDER BY k.ord) AS ref_columns
  FROM pg_constraint con
  JOIN pg_class c ON c.oid = con.conrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_class fc ON fc.oid = con.confrelid
  LEFT JOIN pg_namespace fn ON fn.oid = fc.relnamespace
  WHERE n.nspname = $1 AND con.contype IN ('p', 'f')`;

const RELKIND = { r: 'TABLE', p: 'TABLE', v: 'VIEW', m: 'MATERIALIZED_VIEW', f: 'FOREIGN' };

export async function getErd(schema) {
  assertReadableSchema(schema);
  const db = getPool();
  const [{ rows: columns }, { rows: constraints }] = await Promise.all([
    db.query(COLUMNS_SQL, [schema]),
    db.query(CONSTRAINTS_SQL, [schema]),
  ]);
  return buildModelFromPgRows(schema, columns, constraints);
}

export function buildModelFromPgRows(schema, columns, constraints) {
  const tables = new Map();
  for (const r of columns) {
    const id = `${r.schema_name}.${r.table_name}`;
    if (!tables.has(id)) {
      tables.set(id, {
        id,
        name: r.table_name,
        schema: r.schema_name,
        type: RELKIND[r.relkind] ?? 'TABLE',
        comment: r.table_comment,
        columns: [],
      });
    }
    tables.get(id).columns.push({
      name: r.column_name,
      type: r.data_type,
      nullable: r.nullable,
      comment: r.column_comment,
      pk: false,
      fk: false,
    });
  }

  const relationships = [];
  for (const con of constraints) {
    const id = `${schema}.${con.table_name}`;
    const table = tables.get(id);
    if (!table) continue;
    if (con.type === 'p') {
      // Key order (1-based), for PK1, PK2 on a composite key.
      for (const col of table.columns) {
        if (con.columns.includes(col.name)) Object.assign(col, { pk: true, pkSeq: con.columns.indexOf(col.name) + 1 });
      }
      continue;
    }
    for (const col of table.columns) if (con.columns.includes(col.name)) col.fk = true;
    const refId = `${con.ref_schema}.${con.ref_table}`;
    relationships.push({
      id: `${id}:${con.name}`,
      name: con.name,
      from: { table: id, columns: con.columns },
      to: { table: refId, columns: con.ref_columns },
      inferred: false,
    });
    if (!tables.has(refId)) {
      tables.set(refId, {
        id: refId,
        name: con.ref_table,
        schema: con.ref_schema,
        type: 'EXTERNAL_REFERENCE',
        comment: 'Referenced table outside the selected schema',
        external: true,
        columns: con.ref_columns.map((n) => ({
          name: n,
          type: '',
          nullable: false,
          comment: null,
          pk: true,
          fk: false,
        })),
      });
    }
  }

  return { tables: [...tables.values()], relationships };
}

export async function close() {
  if (pool) await pool.end();
  pool = null;
}

// ---------------------------------------------------------------------------
// Shared helpers for profiling, master data editing and the refdata store.

/** Quotes a Postgres identifier. Only used on names validated against pg_catalog. */
export const ident = (name) => `"${String(name).replace(/"/g, '""')}"`;

export async function query(sql, params = []) {
  return getPool().query(sql, params);
}

/** Runs `fn(client)` inside a transaction. */
export async function transaction(fn) {
  const client = await getPool().connect();
  let broken = null;
  try {
    await client.query('BEGIN');
    // A row locked by a stuck session fails the save quickly with a clear error.
    await client.query(`SET LOCAL lock_timeout = '10s'`);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    // If even ROLLBACK fails the connection is unusable: drop it from the pool.
    await client.query('ROLLBACK').catch((e) => { broken = e; });
    if (err.code === '55P03') throw Object.assign(new Error('The model is locked by another save that has not finished. Try again in a moment.'), { status: 409 });
    throw err;
  } finally {
    client.release(broken ?? undefined);
  }
}

/**
 * Columns and primary key of one table, read from pg_catalog. Throws 404 when
 * the table doesn't exist, which also guards every identifier the API accepts.
 */
export async function tableMeta(schema, table) {
  assertReadableSchema(schema);
  const { rows } = await query(
    `SELECT a.attname::text AS name,
            format_type(a.atttypid, a.atttypmod) AS type,
            NOT a.attnotnull AS nullable,
            a.atthasdef AS has_default,
            a.attidentity <> '' OR a.attgenerated <> '' AS generated,
            COALESCE(a.attnum = ANY(pk.conkey), false) AS pk,
            EXISTS (SELECT 1 FROM pg_constraint f
                    WHERE f.conrelid = c.oid AND f.contype = 'f' AND a.attnum = ANY(f.conkey)) AS fk
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     LEFT JOIN pg_constraint pk ON pk.conrelid = c.oid AND pk.contype = 'p'
     WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
     ORDER BY a.attnum`,
    [schema, table],
  );
  if (!rows.length) {
    throw Object.assign(new Error(`Table ${schema}.${table} not found`), { status: 404 });
  }
  return { schema, table, columns: rows, primaryKey: rows.filter((r) => r.pk).map((r) => r.name) };
}

/**
 * A page of rows, optionally filtered by a case-insensitive search over the
 * columns in `searchColumns` (default: all of them).
 */
export async function listRows(schema, table, { limit = 50, offset = 0, search = '', searchColumns = null } = {}) {
  const meta = await tableMeta(schema, table);
  const from = `${ident(schema)}.${ident(table)}`;
  const params = [];
  let where = '';
  if (search) {
    const searched = meta.columns.filter((c) => !searchColumns || searchColumns.includes(c.name));
    params.push(`%${search}%`);
    where = searched.length ? `WHERE ${searched.map((c) => `${ident(c.name)}::text ILIKE $1`).join(' OR ')}` : 'WHERE false';
  }
  const order = meta.primaryKey.length ? `ORDER BY ${meta.primaryKey.map(ident).join(', ')}` : '';
  const whole = (v, fallback) => (Number.isFinite(Number(v)) ? Math.floor(Number(v)) : fallback);
  const lim = Math.min(Math.max(whole(limit, 50) || 50, 1), 500);
  const off = Math.max(whole(offset, 0), 0);
  const [{ rows }, { rows: count }] = await Promise.all([
    query(`SELECT * FROM ${from} ${where} ${order} LIMIT ${lim} OFFSET ${off}`, params),
    query(`SELECT count(*)::int AS total FROM ${from} ${where}`, params),
  ]);
  return { ...meta, rows, total: count[0].total, limit: lim, offset: off };
}
