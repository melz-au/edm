import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateDdl } from './ddl.js';
import { addIncludedTables, applyProposals, validateProposal } from './proposals.js';

const existing = (catalog, schema) => ({
  tables: [
    {
      id: [catalog, schema, 'asset'].filter(Boolean).join('.'),
      name: 'asset',
      catalog,
      schema,
      columns: [
        { name: 'assetnum', type: 'text', nullable: false, pk: true },
        { name: 'siteid', type: 'text', nullable: true, pk: false },
      ],
    },
  ],
  relationships: [],
});

const proposal = (scope) =>
  validateProposal({
    tables: [
      {
        name: 'work_task',
        columns: [
          { name: 'task_id', type: 'bigint', pk: true },
          { name: 'request_id', type: 'bigint', references: { table: `${scope}.work_request`, column: 'request_id' } },
        ],
      },
      {
        name: 'work_request',
        comment: "Customer's request",
        columns: [
          { name: 'request_id', type: 'bigint', pk: true, comment: 'Surrogate key' },
          { name: 'assetnum', type: 'text', nullable: false, references: { table: `${scope}.asset`, column: 'assetnum' } },
          { name: 'site', type: 'text', references: { table: `${scope}.asset`, column: 'siteid' } },
          { name: 'parent_id', type: 'bigint', references: { table: `${scope}.work_request`, column: 'request_id' } },
        ],
      },
    ],
  });

test('Postgres DDL for Lakebase: tables, keys, comments, then foreign keys', () => {
  const { model } = applyProposals(existing(undefined, 'maximo'), { source: 'lakebase', scope: 'maximo', proposal: proposal('maximo') });
  const sql = generateDdl(model, { source: 'lakebase', header: ['Data model: Work (version 2)'] });
  assert.match(sql, /^-- Data model: Work \(version 2\)\n-- Dialect: Postgres/);
  assert.match(
    sql,
    /CREATE TABLE IF NOT EXISTS "maximo"\."work_request" \(\n  "request_id" bigint NOT NULL,\n  "assetnum" text NOT NULL,\n  "site" text,\n  "parent_id" bigint,\n  CONSTRAINT "pk_work_request" PRIMARY KEY \("request_id"\)\n\);/,
  );
  assert.match(sql, /COMMENT ON TABLE "maximo"\."work_request" IS 'Customer''s request';/);
  assert.match(sql, /COMMENT ON COLUMN "maximo"\."work_request"\."request_id" IS 'Surrogate key';/);
  // Foreign keys come after every CREATE TABLE, so work_task can reference work_request.
  const lastCreate = sql.lastIndexOf('CREATE TABLE');
  const firstFk = sql.indexOf('ALTER TABLE');
  assert.ok(firstFk > lastCreate);
  assert.match(sql, /ALTER TABLE "maximo"\."work_task" ADD CONSTRAINT "fk_work_task_request_id" FOREIGN KEY \("request_id"\) REFERENCES "maximo"\."work_request" \("request_id"\);/);
  assert.match(sql, /\nALTER TABLE "maximo"\."work_request" ADD CONSTRAINT "fk_work_request_parent_id" FOREIGN KEY \("parent_id"\) REFERENCES "maximo"\."work_request" \("request_id"\);/);
  // siteid isn't asset's key, so that relationship can't be a foreign key.
  assert.match(sql, /-- asset\.siteid isn't asset's single-column primary key; declare one first[^\n]*\n-- ALTER TABLE "maximo"\."work_request" ADD CONSTRAINT "fk_work_request_site"/);
});

test('Databricks SQL DDL for Unity Catalog: three-part names, inline comments, escaping', () => {
  const { model } = applyProposals(existing('main', 'ops'), { source: 'uc', scope: 'main.ops', proposal: proposal('main.ops') });
  const sql = generateDdl(model, { source: 'uc', ifNotExists: false });
  assert.match(sql, /Dialect: Databricks SQL/);
  assert.match(sql, /CREATE TABLE `main`\.`ops`\.`work_request` \(\n  `request_id` bigint NOT NULL COMMENT 'Surrogate key',/);
  assert.match(sql, /\)\nCOMMENT 'Customer\\'s request';/);
  assert.doesNotMatch(sql, /COMMENT ON/);
  assert.match(sql, /REFERENCES `main`\.`ops`\.`asset` \(`assetnum`\);/);
});

test('only: one entity, with references to proposals left out written as comments', () => {
  const { model } = applyProposals(existing(undefined, 'maximo'), { source: 'lakebase', scope: 'maximo', proposal: proposal('maximo') });
  const sql = generateDdl(model, { source: 'lakebase', only: ['maximo.work_task'] });
  assert.equal((sql.match(/CREATE TABLE/g) ?? []).length, 1);
  assert.match(sql, /-- work_task\.request_id → work_request\.request_id: create the proposed work_request first, then:\n-- ALTER TABLE/);
  assert.match(generateDdl(model, { source: 'lakebase', only: [] }), /No proposed entities/);
});

test('quoted identifiers are escaped and long constraint names fit Postgres', () => {
  const long = 'x'.repeat(60);
  const p = validateProposal({ tables: [{ name: long, columns: [{ name: 'id', type: 'int', pk: true }] }] });
  const { model } = applyProposals({ tables: [], relationships: [] }, { source: 'lakebase', scope: 'we"ird', proposal: p });
  const sql = generateDdl(model, { source: 'lakebase' });
  assert.match(sql, /"we""ird"\."x{60}"/);
  const name = /CONSTRAINT "([^"]+)"/.exec(sql)[1];
  assert.equal(name.length, 63);
});

test('drawn relationships are listed as comments, not keys', () => {
  const p = validateProposal({
    tables: [{ name: 'job', columns: [{ name: 'id', type: 'bigint', pk: true }] }],
    relationships: [{ id: 'drawn:a', from: { table: 'maximo.job' }, to: { table: 'maximo.asset' }, fromEnd: 'many', toEnd: 'zero-one', phrase: 'maintains' }],
  });
  const { model } = applyProposals(existing(undefined, 'maximo'), { source: 'lakebase', scope: 'maximo', proposal: p });
  const sql = generateDdl(model, { source: 'lakebase' });
  assert.match(sql, /-- Relationships drawn in the data model \(documentation, not declared as keys\):\n--   job \(zero or many\) → asset \(zero or one\): maintains/);
  assert.doesNotMatch(sql, /ALTER TABLE/);
});

test('foreign keys defined in the model are declared, on proposed and existing tables', () => {
  const base = existing(null, 'maximo');
  base.tables.push({
    id: 'maximo.workorder', name: 'workorder', schema: 'maximo',
    columns: [{ name: 'wonum', type: 'text', pk: true, nullable: false }, { name: 'assetnum', type: 'text', nullable: true }, { name: 'siteid', type: 'text', nullable: true }],
  });
  const p = validateProposal({
    ...proposal('maximo'),
    foreignKeys: [
      { id: 'fk:1', from: { table: 'maximo.workorder', columns: ['assetnum'] }, to: { table: 'maximo.asset', columns: ['assetnum'] } },
      { id: 'fk:2', from: { table: 'maximo.workorder', columns: ['siteid'] }, to: { table: 'maximo.asset', columns: ['siteid'] } },
      { id: 'fk:3', from: { table: 'maximo.work_task', columns: ['task_id'] }, to: { table: 'maximo.workorder', columns: ['wonum'] } },
    ],
  });
  const { model } = applyProposals(base, { source: 'lakebase', scope: 'maximo', proposal: p });
  const all = generateDdl(model, { source: 'lakebase' });
  assert.match(all, /-- Foreign keys defined in the data model on existing tables\nALTER TABLE "maximo"\."workorder" ADD CONSTRAINT "fk_workorder_assetnum" FOREIGN KEY \("assetnum"\) REFERENCES "maximo"\."asset" \("assetnum"\);/);
  assert.match(all, /-- asset \(siteid\) isn't asset's primary key; declare one first[^\n]*\n-- ALTER TABLE "maximo"\."workorder" ADD CONSTRAINT "fk_workorder_siteid"/);
  assert.match(all, /ALTER TABLE "maximo"\."work_task" ADD CONSTRAINT "fk_work_task_task_id" FOREIGN KEY \("task_id"\) REFERENCES "maximo"\."workorder" \("wonum"\);/);

  // One proposed entity's DDL has its own defined keys, not those of existing tables.
  const one = generateDdl(model, { source: 'lakebase', only: ['maximo.work_task'] });
  assert.match(one, /fk_work_task_task_id/);
  assert.doesNotMatch(one, /fk_workorder_assetnum/);

  // Keys alone are enough for DDL.
  const keysOnly = applyProposals(base, { source: 'lakebase', scope: 'maximo', proposal: validateProposal({ foreignKeys: p.foreignKeys.slice(0, 1) }) }).model;
  assert.match(generateDdl(keysOnly, { source: 'lakebase' }), /fk_workorder_assetnum/);
  assert.match(generateDdl(keysOnly, { source: 'lakebase', only: [] }), /No proposed entities/);
});

test('types and primary keys changed on existing tables are altered in the DDL', () => {
  const base = existing('main', 'maximo');
  const p = validateProposal({ columnEdits: { 'main.maximo.asset': { siteid: { type: 'VARCHAR(20)', pk: true } } } });
  const { model } = applyProposals(base, { source: 'uc', scope: 'main.maximo', proposal: p });
  const sql = generateDdl(model, { source: 'uc' });
  assert.match(sql, /-- Changes to existing tables made in the data model/);
  assert.match(sql, /ALTER TABLE `main`\.`maximo`\.`asset` ALTER COLUMN `siteid` TYPE VARCHAR\(20\);/);
  assert.match(sql, /DROP PRIMARY KEY IF EXISTS;\nALTER TABLE `main`\.`maximo`\.`asset` ALTER COLUMN `siteid` SET NOT NULL;\nALTER TABLE `main`\.`maximo`\.`asset` ADD CONSTRAINT `pk_asset` PRIMARY KEY \(`assetnum`, `siteid`\);/);
  const pg = generateDdl(applyProposals(existing(null, 'maximo'), { source: 'lakebase', scope: 'maximo', proposal: validateProposal({ columnEdits: { 'maximo.asset': { siteid: { type: 'varchar(20)' } } } }) }).model, { source: 'lakebase' });
  assert.match(pg, /ALTER TABLE "maximo"\."asset" ALTER COLUMN "siteid" TYPE varchar\(20\) USING "siteid"::varchar\(20\); -- was text/);
  assert.match(generateDdl(model, { source: 'uc', only: [] }), /No proposed entities/);
});

test('a proposed entity referencing a Unity Catalog table from another schema', () => {
  const other = { tables: [{ id: 'finance.gl.account', name: 'account', catalog: 'finance', schema: 'gl', columns: [{ name: 'account_id', type: 'BIGINT', pk: true }] }], relationships: [] };
  const p = validateProposal({
    tables: [{ name: 'budget', columns: [{ name: 'budget_id', type: 'BIGINT', pk: true }, { name: 'account_id', type: 'BIGINT', references: { table: 'finance.gl.account', column: 'account_id' } }] }],
    included: ['finance.gl.account'],
  });
  const withOther = addIncludedTables({ tables: [], relationships: [] }, p.included, new Map([['finance.gl', other]])).model;
  const { model, broken } = applyProposals(withOther, { source: 'blank', scope: 'blank', proposal: p });
  assert.deepEqual(broken, []);
  assert.ok(model.relationships.some((r) => r.from.table === 'blank.budget' && r.to.table === 'finance.gl.account'));
  const sql = generateDdl(model, { source: 'uc' });
  assert.match(sql, /REFERENCES `finance`\.`gl`\.`account` \(`account_id`\)/);
  // Postgres can't reference a Unity Catalog table.
  const pg = generateDdl(applyProposals(withOther, { source: 'lakebase', scope: 'maximo', proposal: p }).model, { source: 'lakebase' });
  assert.match(pg, /-- budget\.account_id → finance\.gl\.account\.account_id: a Unity Catalog table/);
  assert.doesNotMatch(pg, /REFERENCES "finance"/);
});
