import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as databricks from './databricks.js';
import * as uc from './unityCatalog.js';
import * as lakebase from './lakebase.js';
import { demoModel, inferRelationships } from './model.js';
import * as profile from './profile.js';
import * as pii from './pii.js';
import * as sample from './sample.js';
import { suggestMappings } from './mapping.js';
import * as ucpublish from './ucpublish.js';
import * as dq from './dq.js';
import * as dqstore from './dqstore.js';
import * as datamodels from './datamodels.js';
import * as refdata from './refdata.js';
import * as warehouse from './warehouse.js';
import * as ingest from './ingest.js';
import { maskChange, maskRow, piiColumns } from './maskrows.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '..', 'dist');
const port = Number(process.env.DATABRICKS_APP_PORT || process.env.PORT || 8000);

const app = express();
app.disable('x-powered-by');
// Security headers: no MIME sniffing, no framing by other sites (Databricks
// pages may still embed the app), and no full URLs leaked in Referer.
app.use((_req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy':
      "frame-ancestors 'self' https://*.databricks.com https://*.azuredatabricks.net https://*.gcp.databricks.com https://*.databricksapps.com",
    'Referrer-Policy': 'same-origin',
  });
  next();
});
// Large enough for a model with many imported SSIS packages (saved once in full, then by reference).
app.use(express.json({ limit: '50mb' }));

// Databricks Apps sets these headers for the signed-in user. Outside Databricks
// (local development) ERD_DEV_USER stands in.
const currentUser = (req) =>
  req.get('x-forwarded-email') || req.get('x-forwarded-preferred-username') || process.env.ERD_DEV_USER || 'local-user';

// By default Unity Catalog is queried as the app's service principal. Set
// ERD_USE_USER_TOKEN=true to query as the signed-in user instead; this needs
// user authorization on the app with the catalog.*:read scopes; otherwise the
// forwarded token only carries identity scopes and UC calls fail with
// "invalid scope".
const userToken = (req) =>
  process.env.ERD_USE_USER_TOKEN === 'true' ? req.get('x-forwarded-access-token') || null : null;

const wrap = (fn) => (req, res) =>
  Promise.resolve(fn(req, res)).catch((err) => {
    console.error(`[${req.method} ${req.originalUrl}]`, err);
    res.status(err.status && err.status >= 400 ? err.status : 500).json({ error: err.message });
  });

const required = (req, ...names) => {
  for (const n of names) {
    if (!req.query[n]) throw Object.assign(new Error(`Missing query parameter "${n}"`), { status: 400 });
  }
};

const withInference = (req, model) => (req.query.infer === 'true' ? inferRelationships(model) : model);

// Which identity Unity Catalog calls run as, shown in the UI and /api/health
// so a deployment can be checked without reading logs.
const ucIdentity = (req) => {
  if (userToken(req)) return 'signed-in user';
  if (process.env.DATABRICKS_CLIENT_ID && process.env.DATABRICKS_CLIENT_SECRET) return 'app service principal';
  if (process.env.DATABRICKS_TOKEN) return 'personal access token';
  return 'none';
};

app.get('/api/health', (req, res) =>
  res.json({ ok: true, ucIdentity: ucIdentity(req), useUserToken: process.env.ERD_USE_USER_TOKEN === 'true' }),
);

app.get('/api/config', wrap(async (req, res) => {
  const wh = await warehouse.resolveWarehouse();
  res.json({
    defaultSource: process.env.ERD_DEFAULT_SOURCE || (databricks.isConfigured() ? 'uc' : 'demo'),
    defaultCatalog: process.env.ERD_DEFAULT_CATALOG || null,
    defaultSchema: process.env.ERD_DEFAULT_SCHEMA || null,
    user: req.get('x-forwarded-email') || req.get('x-forwarded-preferred-username') || null,
    sources: {
      uc: {
        available: databricks.isConfigured() || Boolean(userToken(req) && databricks.getHost()),
        identity: ucIdentity(req),
      },
      lakebase: { available: lakebase.isConfigured(), ...lakebase.getConnectionInfo() },
      warehouse: { available: Boolean(wh), name: wh?.name ?? null, source: wh?.source ?? null },
      refdata: { available: lakebase.isConfigured(), schema: refdata.SCHEMA },
      ingest: {
        available: Boolean(wh) && (databricks.isConfigured() || Boolean(userToken(req) && databricks.getHost())),
        defaultCatalog: process.env.ERD_BRONZE_CATALOG || process.env.ERD_DEFAULT_CATALOG || null,
        defaultSchema: process.env.ERD_BRONZE_SCHEMA || 'bronze',
        volume: process.env.ERD_UPLOAD_VOLUME || null,
        maxMb: ingest.MAX_UPLOAD_MB,
        canCreateSchema: ingest.canCreateSchema(),
      },
      demo: { available: true },
    },
  });
}));

// The app's own Lakebase store is only reached through its own endpoints.
lakebase.protectSchema(refdata.SCHEMA);

// Unity Catalog
app.get('/api/uc/catalogs', wrap(async (req, res) => {
  res.json(await uc.listCatalogs(userToken(req)));
}));

app.get('/api/uc/schemas', wrap(async (req, res) => {
  required(req, 'catalog');
  res.json(await uc.listSchemas(req.query.catalog, userToken(req)));
}));

app.get('/api/uc/erd', wrap(async (req, res) => {
  required(req, 'catalog', 'schema');
  const model = await uc.getErd(req.query.catalog, req.query.schema, userToken(req));
  res.json(withInference(req, model));
}));

// Lakebase (Postgres)
app.get('/api/lakebase/schemas', wrap(async (_req, res) => {
  res.json(await lakebase.listSchemas());
}));

app.get('/api/lakebase/erd', wrap(async (req, res) => {
  required(req, 'schema');
  res.json(withInference(req, await lakebase.getErd(req.query.schema)));
}));

// Profiling: categorical column detection
const pgRun = async (sql) => (await lakebase.query(sql)).rows;

app.get('/api/lakebase/profile', wrap(async (req, res) => {
  required(req, 'schema', 'table');
  const meta = await lakebase.tableMeta(req.query.schema, req.query.table);
  res.json(await profile.profileTable({
    dialect: 'pg',
    ref: profile.tableRef('pg', [meta.schema, meta.table]),
    columns: meta.columns,
    primaryKey: meta.primaryKey,
    run: pgRun,
  }));
}));

app.get('/api/uc/profile', wrap(async (req, res) => {
  required(req, 'catalog', 'schema', 'table');
  const { catalog, schema, table } = req.query;
  const meta = await uc.getTable(catalog, schema, table, userToken(req));
  res.json(await profile.profileTable({
    dialect: 'spark',
    ref: profile.tableRef('spark', [catalog, schema, table]),
    columns: meta.columns,
    primaryKey: meta.primaryKey,
    run: (sql) => warehouse.runSql(sql, { userToken: userToken(req) }),
  }));
}));

// Distinct values of a column, masked if the column holds personal data.
const maskedValues = (column, rows) => {
  const found = pii.assess(column, rows.slice(0, pii.VALUE_SAMPLE_PER_COLUMN).map((r) => r.v));
  return rows.map((r) => ({ value: found ? pii.mask(r.v, found.type) : r.v, count: Number(r.n), masked: Boolean(found) }));
};

const assertColumn = (meta, column) => {
  if (!meta.columns.some((c) => c.name === column)) {
    throw Object.assign(new Error(`Column ${column} not found`), { status: 404 });
  }
};

app.get('/api/lakebase/values', wrap(async (req, res) => {
  required(req, 'schema', 'table', 'column');
  const meta = await lakebase.tableMeta(req.query.schema, req.query.table);
  assertColumn(meta, req.query.column);
  const rows = await pgRun(
    profile.distinctValuesSql('pg', profile.tableRef('pg', [meta.schema, meta.table]), req.query.column),
  );
  res.json(maskedValues(req.query.column, rows));
}));

app.get('/api/uc/values', wrap(async (req, res) => {
  required(req, 'catalog', 'schema', 'table', 'column');
  const { catalog, schema, table, column } = req.query;
  const meta = await uc.getTable(catalog, schema, table, userToken(req));
  assertColumn(meta, column);
  const rows = await warehouse.runSql(
    profile.distinctValuesSql('spark', profile.tableRef('spark', [catalog, schema, table]), column),
    { userToken: userToken(req) },
  );
  res.json(maskedValues(column, rows));
}));

// Sample rows for the details panel, with personal data masked.
app.get('/api/lakebase/sample', wrap(async (req, res) => {
  required(req, 'schema', 'table');
  const meta = await lakebase.tableMeta(req.query.schema, req.query.table);
  const rows = await pgRun(`SELECT * FROM ${profile.tableRef('pg', [meta.schema, meta.table])} LIMIT ${sample.sampleLimit(req.query.limit)}`);
  res.json(sample.maskSample(meta.columns, rows));
}));

app.get('/api/uc/sample', wrap(async (req, res) => {
  required(req, 'catalog', 'schema', 'table');
  const { catalog, schema, table } = req.query;
  const meta = await uc.getTable(catalog, schema, table, userToken(req));
  const rows = await warehouse.runSql(
    `SELECT * FROM ${profile.tableRef('spark', [catalog, schema, table])} LIMIT ${sample.sampleLimit(req.query.limit)}`,
    { userToken: userToken(req) },
  );
  res.json(sample.maskSample(meta.columns, rows));
}));

app.get('/api/demo/sample', wrap(async (req, res) => {
  required(req, 'table');
  const table = demoModel().tables.find((t) => t.name === req.query.table);
  if (!table) throw Object.assign(new Error(`Table ${req.query.table} not found`), { status: 404 });
  res.json({ ...sample.maskSample(table.columns, sample.demoRows(table)), madeUp: true });
}));

// Master data rows (Lakebase only): the schemas that may be edited as master
// data. Data stewards see the real values; everyone else sees personal data
// masked, can't search inside it, and can't edit it.
app.get('/api/lakebase/rows', wrap(async (req, res) => {
  required(req, 'schema', 'table');
  const { schema, table, limit, offset, search } = req.query;
  refdata.assertMasterSchema(schema);
  if (refdata.isSteward(currentUser(req))) {
    return res.json({ ...(await lakebase.listRows(schema, table, { limit, offset, search })), masked: [] });
  }
  const meta = await lakebase.tableMeta(schema, table);
  const probe = await pgRun(`SELECT * FROM ${profile.tableRef('pg', [meta.schema, meta.table])} LIMIT ${pii.VALUE_SAMPLE_PER_COLUMN * 2}`);
  const personal = piiColumns(meta.columns.map((c) => c.name), probe);
  const searchColumns = meta.columns.map((c) => c.name).filter((n) => !personal.has(n));
  const page = await lakebase.listRows(schema, table, { limit, offset, search, searchColumns });
  res.json({ ...page, rows: page.rows.map((r) => maskRow(r, personal)), masked: [...personal.keys()] });
}));

// Reference data and change requests
app.get('/api/me', (req, res) => {
  const user = currentUser(req);
  res.json({
    user,
    isSteward: refdata.isSteward(user),
    stewardsConfigured: refdata.stewards().length > 0,
    selfApproval: process.env.ERD_ALLOW_SELF_APPROVAL === 'true',
  });
});

app.get('/api/refdata/code-sets', wrap(async (_req, res) => res.json(await refdata.listCodeSets())));

app.get('/api/refdata/code-sets/:id', wrap(async (req, res) => {
  res.json(await refdata.getCodeSet(Number(req.params.id)));
}));

app.get('/api/refdata/code-sets/:id/mappings', wrap(async (req, res) => {
  res.json(await refdata.listMappings(Number(req.params.id)));
}));

// Suggested target codes for raw source values: body { values: [string] }.
app.post('/api/refdata/code-sets/:id/suggest', wrap(async (req, res) => {
  const set = await refdata.getCodeSet(Number(req.params.id));
  const values = (req.body?.values ?? []).map(String).slice(0, 5000);
  const known = await refdata.listMappings(set.id);
  res.json(suggestMappings(values, set.values, known));
}));

app.get('/api/refdata/mappings', wrap(async (req, res) => {
  required(req, 'system', 'table');
  res.json(await refdata.mappingsForSource(req.query.system, req.query.table, req.query.column));
}));

app.get('/api/refdata/linked', wrap(async (req, res) => {
  required(req, 'system', 'table');
  res.json(await refdata.codeSetsForSource(req.query.system, req.query.table));
}));

app.get('/api/refdata/changes', wrap(async (req, res) => {
  const changes = await refdata.listChanges({ status: req.query.status, kind: req.query.kind, limit: req.query.limit });
  // Master data changes carry row values: personal data is masked for non-stewards.
  res.json(refdata.isSteward(currentUser(req)) ? changes : changes.map(maskChange));
}));

app.get('/api/refdata/pending-count', wrap(async (_req, res) => res.json({ pending: await refdata.pendingCount() })));

app.post('/api/refdata/changes', wrap(async (req, res) => {
  res.status(201).json(await refdata.proposeChange(req.body ?? {}, currentUser(req)));
}));

app.post('/api/refdata/changes/:id/review', wrap(async (req, res) => {
  res.json(await refdata.reviewChange(Number(req.params.id), req.body ?? {}, currentUser(req)));
}));

app.post('/api/refdata/changes/:id/cancel', wrap(async (req, res) => {
  res.json(await refdata.cancelChange(Number(req.params.id), currentUser(req)));
}));

// Data quality: suggest rules from a profile, store them, run them.

/** Everything needed to profile or check one table, for either source. */
async function tableContext(req, { system, catalog, schema, table }) {
  if (system === 'uc') {
    const token = userToken(req);
    const meta = await uc.getTable(catalog, schema, table, token);
    return {
      system,
      name: `${catalog}.${schema}.${table}`,
      dialect: 'spark',
      ref: dq.tableRef('spark', [catalog, schema, table]),
      columns: meta.columns,
      primaryKey: meta.primaryKey,
      exec: (sql) => warehouse.runSql(sql, { userToken: token }),
      parentRef: async (name) => {
        const [c, s2, t] = name.split('.');
        await uc.getTable(c, s2, t, token);
        return dq.tableRef('spark', [c, s2, t]);
      },
      relationships: async () => (await uc.getErd(catalog, schema, token)).relationships,
    };
  }
  if (system === 'lakebase') {
    const meta = await lakebase.tableMeta(schema, table);
    return {
      system,
      name: `${schema}.${table}`,
      dialect: 'pg',
      ref: dq.tableRef('pg', [schema, table]),
      columns: meta.columns,
      primaryKey: meta.primaryKey,
      exec: pgRun,
      parentRef: async (name) => {
        const [s2, t] = name.split('.');
        await lakebase.tableMeta(s2, t);
        return dq.tableRef('pg', [s2, t]);
      },
      relationships: async () => (await lakebase.getErd(schema)).relationships,
    };
  }
  throw Object.assign(new Error('system must be uc or lakebase'), { status: 400 });
}

const tableParams = (src) => ({ system: src.system, catalog: src.catalog, schema: src.schema, table: src.table });

app.get('/api/dq/suggest', wrap(async (req, res) => {
  required(req, 'system', 'schema', 'table');
  const ctx = await tableContext(req, tableParams(req.query));
  const prof = await profile.profileTable({
    dialect: ctx.dialect, ref: ctx.ref, columns: ctx.columns, primaryKey: ctx.primaryKey, run: ctx.exec,
  });
  const relationships = (await ctx.relationships()).filter((r) => r.from.table === ctx.name);
  const [linked, mapped, existing] = await Promise.all([
    refdata.codeSetsForSource(req.query.system, ctx.name),
    refdata.mappingsForSource(req.query.system, ctx.name),
    dqstore.listRules(req.query.system, ctx.name),
  ]);
  const codeSets = [
    ...mapped.map((m) => ({ column: m.source_column, codeSetId: m.code_set_id, name: m.code_set_name, from: 'mapping' })),
    ...linked.map((l) => ({ column: l.source_column, codeSetId: l.id, name: l.name, from: 'code_set' })),
  ];
  const existingKeys = new Set(existing.map((r) => `${r.column_name}|${r.rule_type}`));
  const suggestions = dq
    .suggestRules({ table: { id: ctx.name, columns: ctx.columns }, profile: prof, relationships, codeSets })
    .map((s) => ({ ...s, exists: existingKeys.has(`${s.column}|${s.rule_type}`) }));
  res.json({ table: ctx.name, sampled: prof.sampled, suggestions });
}));

app.get('/api/dq/rules', wrap(async (req, res) => {
  required(req, 'system', 'table');
  res.json(await dqstore.listRules(req.query.system, req.query.table));
}));

app.post('/api/dq/rules', wrap(async (req, res) => {
  const { system, table, rules } = req.body ?? {};
  if (!system || !table || !Array.isArray(rules)) {
    throw Object.assign(new Error('system, table and rules are required'), { status: 400 });
  }
  res.status(201).json(await dqstore.addRules(system, table, rules, currentUser(req)));
}));

app.delete('/api/dq/rules/:id', wrap(async (req, res) => {
  await dqstore.deleteRule(Number(req.params.id));
  res.json({ ok: true });
}));

app.post('/api/dq/run', wrap(async (req, res) => {
  const ctx = await tableContext(req, tableParams(req.body ?? {}));
  res.json(await dqstore.runRules({ system: req.body.system, table: ctx.name, ...ctx }));
}));

app.get('/api/dq/summary', wrap(async (req, res) => {
  required(req, 'system', 'prefix');
  res.json(await dqstore.summary(req.query.system, req.query.prefix));
}));

// Saved data models (proposed entities and diagram positions per schema)
const modelId = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) throw Object.assign(new Error('Unknown model'), { status: 404 });
  return id;
};

// With source and scope: that schema's models. Without either: every model.
app.get('/api/models', wrap(async (req, res) => {
  if (req.query.source || req.query.scope) required(req, 'source', 'scope');
  res.json(await datamodels.listModels(req.query.source, req.query.scope));
}));

app.get('/api/models/:id', wrap(async (req, res) => res.json(await datamodels.getModel(modelId(req)))));

app.post('/api/models', wrap(async (req, res) => {
  res.status(201).json(await datamodels.createModel(req.body ?? {}, currentUser(req)));
}));

app.put('/api/models/:id', wrap(async (req, res) => {
  res.json(await datamodels.saveModel(modelId(req), req.body ?? {}, currentUser(req)));
}));

// Renames a model (name and description only): no new version.
app.patch('/api/models/:id', wrap(async (req, res) => {
  res.json(await datamodels.renameModel(modelId(req), req.body ?? {}, currentUser(req)));
}));

app.delete('/api/models/:id', wrap(async (req, res) => {
  await datamodels.deleteModel(modelId(req), currentUser(req));
  res.json({ ok: true });
}));

app.get('/api/models/:id/versions', wrap(async (req, res) => res.json(await datamodels.listVersions(modelId(req)))));

app.get('/api/models/:id/versions/:version', wrap(async (req, res) => {
  res.json(await datamodels.getVersion(modelId(req), Number(req.params.version)));
}));

// Publishing reference data to Unity Catalog
app.get('/api/refdata/publish', wrap(async (_req, res) => {
  const wh = await warehouse.resolveWarehouse();
  res.json({
    settings: await refdata.getPublishSettings(),
    warehouse: wh ? { name: wh.name, source: wh.source } : null,
    running: ucpublish.isRunning(),
    runs: await refdata.listPublishRuns(10),
  });
}));

app.put('/api/refdata/publish/settings', wrap(async (req, res) => {
  res.json(await refdata.setPublishSettings(req.body ?? {}, currentUser(req)));
}));

app.post('/api/refdata/publish', wrap(async (req, res) => {
  const user = currentUser(req);
  if (!refdata.isSteward(user)) throw Object.assign(new Error('Only data stewards can publish'), { status: 403 });
  res.json(await ucpublish.publish({ trigger: 'manual', user }));
}));

// Auto-publish after approved reference data changes, when enabled.
const PUBLISHED_KINDS = new Set(['code_set', 'code_value', 'code_mapping']);
refdata.onApplied(async (change) => {
  if (!PUBLISHED_KINDS.has(change.kind)) return;
  const settings = await refdata.getPublishSettings();
  if (!settings.auto || !ucpublish.validTarget(settings.target)) return;
  await ucpublish.publish({ trigger: `auto after #${change.id}`, user: change.reviewed_by ?? 'system' });
});

app.get('/api/refdata/audit', wrap(async (req, res) => {
  const entries = await refdata.auditLog({ limit: req.query.limit });
  res.json(refdata.isSteward(currentUser(req)) ? entries : entries.map(maskChange));
}));

// CSV upload into bronze Unity Catalog tables
const ucSql = (req) => (sql) => warehouse.runSql(sql, { userToken: userToken(req) });

const existingTable = async (req, catalog, schema, table) => {
  try {
    return await uc.getTable(catalog, schema, table, userToken(req));
  } catch (err) {
    if (ingest.isNotFound(err)) return null;
    throw err;
  }
};

app.get('/api/ingest/table', wrap(async (req, res) => {
  required(req, 'catalog', 'schema', 'table');
  const t = await existingTable(req, req.query.catalog, req.query.schema, req.query.table);
  res.json(t ? { exists: true, columns: t.columns.map((c) => c.name) } : { exists: false });
}));

app.post('/api/ingest/schema', wrap(async (req, res) => {
  const { catalog, schema } = req.body ?? {};
  res.status(201).json(await ingest.createSchema({ catalog, schema, user: currentUser(req), runSql: ucSql(req) }));
}));

app.put(
  '/api/ingest/upload',
  express.raw({ type: () => true, limit: `${ingest.MAX_UPLOAD_MB}mb` }),
  wrap(async (req, res) => {
    required(req, 'catalog', 'schema', 'fileName');
    res.status(201).json(await ingest.storeUpload({
      catalog: req.query.catalog,
      schema: req.query.schema,
      fileName: req.query.fileName,
      body: Buffer.isBuffer(req.body) ? req.body : null,
      runSql: ucSql(req),
      userToken: userToken(req),
    }));
  }),
);

app.post('/api/ingest/load', wrap(async (req, res) => {
  const { catalog, schema, table } = req.body ?? {};
  ingest.validateLoad(req.body);
  const existing = await existingTable(req, catalog, schema, table);
  res.json(await ingest.loadUpload(req.body, { user: currentUser(req), existing, runSql: ucSql(req) }));
}));

// Demo
app.get('/api/demo/erd', (req, res) => res.json(withInference(req, demoModel())));

app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

// Body parser failures (e.g. an upload over the size limit) as JSON.
app.use('/api', (err, _req, res, _next) => {
  const tooLarge = err.type === 'entity.too.large';
  res.status(err.status || 500).json({
    error: tooLarge ? `The file is larger than the ${ingest.MAX_UPLOAD_MB} MB upload limit.` : err.message,
  });
});

// Frontend
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir, { index: false, maxAge: '1h' }));
  app.get('*', (_req, res) => res.sendFile(path.join(distDir, 'index.html')));
} else {
  app.get('/', (_req, res) =>
    res.type('text').send('Frontend not built. Run `npm run build`, or `npm run dev` for development.'),
  );
}

const server = app.listen(port, () => {
  console.log(`ERD app listening on http://localhost:${port}`);
  console.log(
    `Unity Catalog auth: ${process.env.ERD_USE_USER_TOKEN === 'true' ? 'signed-in user token (ERD_USE_USER_TOKEN=true)' : 'app service principal'}`,
  );
});

const shutdown = async () => {
  server.close();
  await lakebase.close().catch(() => {});
  process.exit(0);
};
// Log instead of crashing on a stray rejected promise: a crash restarts the app
// and every request in the meantime gets a 502 from the Databricks gateway.
process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
