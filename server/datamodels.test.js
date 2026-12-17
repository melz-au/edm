// Integration test for saved data models against a real Postgres.
// Runs only when ERD_TEST_PGHOST is set (see refdata.test.js).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const enabled = Boolean(process.env.ERD_TEST_PGHOST);
const REF = `refdata_models_${process.pid}`;
const BUILD = `ddl_models_${process.pid}`;
let datamodels;
let lakebase;

before(async () => {
  if (!enabled) return;
  Object.assign(process.env, {
    PGHOST: process.env.ERD_TEST_PGHOST,
    PGUSER: process.env.ERD_TEST_PGUSER ?? 'postgres',
    PGPASSWORD: process.env.ERD_TEST_PGPASSWORD ?? '',
    PGDATABASE: process.env.ERD_TEST_PGDATABASE ?? 'postgres',
    PGSSLMODE: process.env.ERD_TEST_PGSSLMODE ?? 'disable',
    ERD_REFDATA_SCHEMA: REF,
    ERD_STEWARDS: 'steward@x.com',
  });
  lakebase = await import('./lakebase.js');
  datamodels = await import('./datamodels.js');
});

after(async () => {
  if (!enabled) return;
  await lakebase.query(`DROP SCHEMA IF EXISTS ${REF} CASCADE; DROP SCHEMA IF EXISTS ${BUILD} CASCADE`);
  await lakebase.close();
});

const content = (n) => ({
  tables: Array.from({ length: n }, (_, i) => ({
    name: `proposed_${i}`,
    columns: [{ name: 'id', type: 'bigint', pk: true }],
  })),
  positions: { 'maximo.proposed_0': { x: 10, y: 20 } },
});

test('data models: create, list, save with versions, conflicts, delete', { skip: !enabled }, async () => {
  const created = await datamodels.createModel(
    { name: 'Service requests', description: 'First cut', source: 'lakebase', scope: 'maximo', content: content(1) },
    'analyst@x.com',
  );
  assert.equal(created.version, 1);
  assert.deepEqual(created.content.positions, { 'maximo.proposed_0': { x: 10, y: 20 } });

  await assert.rejects(
    datamodels.createModel({ name: 'service REQUESTS', source: 'lakebase', scope: 'maximo', content: content(0) }, 'b@x.com'),
    (err) => err.status === 409 && /already exists/.test(err.message),
  );
  // Same name in another schema is fine.
  await datamodels.createModel({ name: 'Service requests', source: 'uc', scope: 'main.ops', content: content(0) }, 'b@x.com');
  await assert.rejects(
    datamodels.createModel({ name: 'Bad', source: 'lakebase', scope: 'maximo', content: { tables: [{ name: 'x y', columns: [] }] } }, 'b@x.com'),
    (err) => err.status === 400,
  );

  // A blank model isn't tied to a schema; names are unique among blank models.
  const blank = await datamodels.createModel({ name: 'Sketch', source: 'blank', scope: 'blank', content: content(1) }, 'b@x.com');
  await assert.rejects(
    datamodels.createModel({ name: 'sketch', source: 'blank', scope: 'blank', content: content(0) }, 'b@x.com'),
    (err) => err.status === 409 && /blank model called "sketch" already exists$/.test(err.message),
  );
  await assert.rejects(datamodels.createModel({ name: 'X', source: 'nope', scope: 's', content: content(0) }, 'b@x.com'), (err) => err.status === 400);
  await datamodels.deleteModel(blank.id, 'b@x.com');

  const list = await datamodels.listModels('lakebase', 'maximo');
  assert.deepEqual(list.map((m) => [m.name, m.entity_count]), [['Service requests', 1]]);
  const all = await datamodels.listModels();
  assert.deepEqual(all.map((m) => [m.source_system, m.scope, m.name]), [
    ['lakebase', 'maximo', 'Service requests'],
    ['uc', 'main.ops', 'Service requests'],
  ], 'every model, by source and schema');

  const v2 = await datamodels.saveModel(created.id, { name: 'Service requests', content: content(2), version: 1 }, 'b@x.com');
  assert.equal(v2.version, 2);
  assert.equal(v2.updated_by, 'b@x.com');
  // A save based on version 1 now conflicts instead of overwriting b's work.
  await assert.rejects(
    datamodels.saveModel(created.id, { name: 'Service requests', content: content(3), version: 1 }, 'analyst@x.com'),
    (err) => err.status === 409 && /b@x.com saved this model \(version 2\)/.test(err.message),
  );

  const versions = await datamodels.listVersions(created.id);
  assert.deepEqual(versions.map((v) => [v.version, v.saved_by, v.entity_count]), [[2, 'b@x.com', 2], [1, 'analyst@x.com', 1]]);
  const old = await datamodels.getVersion(created.id, 1);
  assert.equal(old.content.tables.length, 1);
  assert.equal(old.description, 'First cut');

  await assert.rejects(datamodels.deleteModel(created.id, 'b@x.com'), (err) => err.status === 403);
  await datamodels.deleteModel(created.id, 'analyst@x.com');
  await assert.rejects(datamodels.getModel(created.id), (err) => err.status === 404);
  assert.deepEqual(await datamodels.listVersions(created.id), [], 'history goes with the model');
});

test('auto-saves bump the version but share one history row per person', { skip: !enabled }, async () => {
  const m = await datamodels.createModel({ name: 'Auto', source: 'lakebase', scope: 'maximo', content: content(1) }, 'a@x.com');
  const save = (version, n, user, autosave = true) =>
    datamodels.saveModel(m.id, { name: 'Auto', content: content(n), version, autosave }, user);
  const v2 = await save(1, 2, 'a@x.com');
  const v3 = await save(2, 3, 'a@x.com');
  const v4 = await save(3, 4, 'A@x.com');
  assert.deepEqual([v2.version, v3.version, v4.version], [2, 3, 4], 'each save still moves the version on');
  let versions = await datamodels.listVersions(m.id);
  assert.deepEqual(versions.map((v) => [v.version, v.autosaved, v.entity_count]), [[4, true, 4], [1, false, 1]]);
  // A stale auto-save still conflicts.
  await assert.rejects(save(3, 9, 'a@x.com'), (err) => err.status === 409);
  // Someone else's auto-save, or a manual save, starts a new history row.
  await save(4, 5, 'b@x.com');
  await save(5, 6, 'b@x.com', false);
  await save(6, 7, 'b@x.com');
  versions = await datamodels.listVersions(m.id);
  assert.deepEqual(versions.map((v) => [v.version, v.saved_by, v.autosaved]), [
    [7, 'b@x.com', true], [6, 'b@x.com', false], [5, 'b@x.com', true], [4, 'A@x.com', true], [1, 'a@x.com', false],
  ]);
  assert.equal((await datamodels.getVersion(m.id, 4)).content.tables.length, 4);
  await datamodels.deleteModel(m.id, 'a@x.com');
});

test('generated Postgres DDL runs and creates the keys and comments', { skip: !enabled }, async () => {
  const { applyProposals, validateProposal } = await import('../src/lib/proposals.js');
  const { generateDdl } = await import('../src/lib/ddl.js');
  await lakebase.query(`CREATE SCHEMA ${BUILD}; CREATE TABLE ${BUILD}.asset (assetnum text PRIMARY KEY, siteid text)`);
  const erd = await lakebase.getErd(BUILD);
  const proposal = validateProposal({
    tables: [
      {
        name: 'work_task',
        columns: [
          { name: 'task_id', type: 'bigint', pk: true },
          { name: 'request_id', type: 'bigint', nullable: false, references: { table: `${BUILD}.work_request`, column: 'request_id' } },
        ],
      },
      {
        name: 'work_request',
        comment: "Customer's request",
        columns: [
          { name: 'request_id', type: 'bigint', pk: true },
          { name: 'assetnum', type: 'text', nullable: false, references: { table: `${BUILD}.asset`, column: 'assetnum' }, comment: 'Asset to work on' },
          { name: 'site', type: 'text', references: { table: `${BUILD}.asset`, column: 'siteid' } },
          { name: 'parent_id', type: 'bigint', references: { table: `${BUILD}.work_request`, column: 'request_id' } },
          { name: 'raised_at', type: 'timestamptz', nullable: false },
          { name: 'cost', type: 'numeric(18,2)' },
        ],
      },
    ],
  });
  const { model } = applyProposals(erd, { source: 'lakebase', scope: BUILD, proposal });
  await lakebase.query(generateDdl(model, { source: 'lakebase' }));

  // The schema now reads back as the proposal: keys, foreign keys and comments.
  const built = await lakebase.getErd(BUILD);
  const request = built.tables.find((t) => t.name === 'work_request');
  assert.deepEqual(
    request.columns.map((c) => [c.name, c.type, c.nullable, c.pk]),
    [
      ['request_id', 'bigint', false, true],
      ['assetnum', 'text', false, false],
      ['site', 'text', true, false],
      ['parent_id', 'bigint', true, false],
      ['raised_at', 'timestamp with time zone', false, false],
      ['cost', 'numeric(18,2)', true, false],
    ],
  );
  assert.equal(request.comment, "Customer's request");
  assert.equal(request.columns[1].comment, 'Asset to work on');
  assert.deepEqual(
    built.relationships.map((r) => `${r.from.table}.${r.from.columns} → ${r.to.table}.${r.to.columns}`).sort(),
    [
      `${BUILD}.work_request.assetnum → ${BUILD}.asset.assetnum`,
      `${BUILD}.work_request.parent_id → ${BUILD}.work_request.request_id`,
      `${BUILD}.work_task.request_id → ${BUILD}.work_request.request_id`,
    ],
  );
  // Once built, the proposals show as built rather than proposed.
  assert.deepEqual(applyProposals(built, { source: 'lakebase', scope: BUILD, proposal }).built, ['work_task', 'work_request']);
});

test('generated star schema DDL runs: identity surrogate keys, business keys, fact keys', { skip: !enabled }, async () => {
  const { applyProposals, validateProposal } = await import('../src/lib/proposals.js');
  const { generateDdl } = await import('../src/lib/ddl.js');
  const STAR = `${BUILD}_star`;
  const col = (name, type, extra = {}) => ({ name, type, nullable: true, pk: false, ...extra });
  const proposal = validateProposal({
    tables: [
      {
        name: 'dim_customer',
        columns: [
          col('customer_sk', 'bigint', { pk: true }),
          col('customer_id', 'text', { nullable: false }),
          col('effective_from', 'timestamptz', { nullable: false }),
          col('effective_to', 'timestamptz'),
          col('is_current', 'boolean', { nullable: false }),
        ],
      },
      {
        name: 'fact_sales',
        columns: [
          col('customer_sk', 'bigint', { nullable: false, references: { table: `${STAR}.dim_customer`, column: 'customer_sk' } }),
          col('amount', 'numeric(18,2)'),
        ],
      },
    ],
    star: {
      [`${STAR}.dim_customer`]: { role: 'dimension', scd: 2, surrogate: 'customer_sk', business: ['customer_id'] },
      [`${STAR}.fact_sales`]: { role: 'fact', grain: 'One row per sale' },
    },
  });
  const { model } = applyProposals({ tables: [], relationships: [] }, { source: 'lakebase', scope: STAR, proposal });
  try {
    await lakebase.query(`CREATE SCHEMA ${STAR}`);
    await lakebase.query(generateDdl(model, { source: 'lakebase', star: proposal.star }));
    // The surrogate key is generated; two versions of one customer are allowed, a duplicate version is not.
    const { rows } = await lakebase.query(
      `INSERT INTO ${STAR}.dim_customer (customer_id, effective_from, is_current)
       VALUES ('C1', '2024-01-01', false), ('C1', '2025-01-01', true) RETURNING customer_sk`,
    );
    assert.deepEqual(rows.map((r) => Number(r.customer_sk)), [1, 2]);
    await assert.rejects(
      lakebase.query(`INSERT INTO ${STAR}.dim_customer (customer_id, effective_from, is_current) VALUES ('C1', '2025-01-01', true)`),
      /uq_dim_customer_business_key/,
    );
    await assert.rejects(lakebase.query(`INSERT INTO ${STAR}.dim_customer (customer_sk, customer_id, effective_from, is_current) VALUES (9, 'C2', now(), true)`), /non-DEFAULT value/);
    await lakebase.query(`INSERT INTO ${STAR}.fact_sales VALUES (2, 10.5)`);
    await assert.rejects(lakebase.query(`INSERT INTO ${STAR}.fact_sales VALUES (99, 1)`), /foreign key/);
    const { rows: [c] } = await lakebase.query(`SELECT obj_description('${STAR}.fact_sales'::regclass) AS comment`);
    assert.equal(c.comment, 'Grain: One row per sale');
  } finally {
    await lakebase.query(`DROP SCHEMA IF EXISTS ${STAR} CASCADE`);
  }
});

test('renaming a model changes only its name and description', { skip: !enabled }, async () => {
  const m = await datamodels.createModel({ name: 'Before', description: 'Kept', source: 'lakebase', scope: 'maximo', content: content(1) }, 'a@x.com');
  await datamodels.createModel({ name: 'Taken', source: 'lakebase', scope: 'maximo', content: content(0) }, 'a@x.com');
  // Someone saves after this person opened version 1.
  await datamodels.saveModel(m.id, { name: 'Before', description: 'Kept', content: content(2), version: 1 }, 'b@x.com');

  const renamed = await datamodels.renameModel(m.id, { name: '  After  ' }, 'a@x.com');
  assert.equal(renamed.name, 'After');
  assert.equal(renamed.description, 'Kept', 'a description left out stays');
  assert.equal(renamed.version, 2, 'no new version, and no conflict with the later save');
  assert.equal(renamed.updated_by, 'a@x.com');
  const stored = await datamodels.getModel(m.id);
  assert.equal(stored.content.tables.length, 2, 'the content is untouched');
  assert.deepEqual((await datamodels.listVersions(m.id)).map((v) => v.version), [2, 1], 'no history row');

  assert.equal((await datamodels.renameModel(m.id, { name: 'After', description: '' }, 'a@x.com')).description, null);
  await assert.rejects(datamodels.renameModel(m.id, { name: 'taken' }, 'a@x.com'), (err) => err.status === 409 && /already exists/.test(err.message));
  await assert.rejects(datamodels.renameModel(m.id, { name: '  ' }, 'a@x.com'), (err) => err.status === 400);
  await assert.rejects(datamodels.renameModel(999999, { name: 'X' }, 'a@x.com'), (err) => err.status === 404);
  // The next save still checks against the version it opened.
  await assert.rejects(
    datamodels.saveModel(m.id, { name: 'After', content: content(3), version: 1 }, 'a@x.com'),
    (err) => err.status === 409,
  );
});
