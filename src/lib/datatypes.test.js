import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseOf, buildType, checkType, typeCatalog } from './datatypes.js';

const ok = (source, text) => {
  const r = checkType(source, text);
  assert.ok(r.ok, `${text}: ${r.error}`);
  return r.type;
};
const bad = (source, text) => {
  const r = checkType(source, text);
  assert.equal(r.ok, false, `${text} should be rejected`);
  return r.error;
};

test('Databricks types: names, aliases and parameters', () => {
  assert.equal(ok('uc', 'string'), 'STRING');
  assert.equal(ok('uc', 'long'), 'BIGINT');
  assert.equal(ok('demo', 'Integer'), 'INT');
  assert.equal(ok('uc', 'timestamp_ntz'), 'TIMESTAMP_NTZ');
  assert.equal(ok('uc', 'decimal'), 'DECIMAL(10,0)');
  assert.equal(ok('uc', 'numeric( 18 , 2 )'), 'DECIMAL(18,2)');
  assert.equal(ok('uc', 'varchar(255)'), 'VARCHAR(255)');
  assert.equal(ok('uc', 'variant'), 'VARIANT');
  assert.equal(ok('blank', 'array<int>'), 'ARRAY<INT>');
  assert.equal(ok('uc', 'map<string,array<decimal(5,2)>>'), 'MAP<STRING, ARRAY<DECIMAL(5,2)>>');
  assert.equal(ok('uc', 'struct<name:string, `unit price`: double, tags array<string>>'), 'STRUCT<name: STRING, `unit price`: DOUBLE, tags: ARRAY<STRING>>');
  assert.match(bad('uc', 'NVARCHAR(50)'), /isn’t a Databricks data type/);
  assert.match(bad('uc', 'DATETIME'), /isn’t a Databricks data type/);
  assert.match(bad('uc', 'uuid'), /isn’t a Databricks data type/);
  assert.match(bad('uc', 'INTERVAL'), /can’t be stored/);
  assert.match(bad('uc', 'DECIMAL(40,2)'), /1 to 38/);
  assert.match(bad('uc', 'DECIMAL(5,6)'), /scale/);
  assert.match(bad('uc', 'VARCHAR'), /length/);
  assert.match(bad('uc', 'INT(11)'), /doesn’t take a size/);
  assert.match(bad('uc', 'ARRAY<STRING'), /Expected “>”/);
  assert.match(bad('uc', 'MAP<MAP<INT,INT>, INT>'), /key can’t be a MAP/);
  assert.match(bad('uc', 'STRUCT<a: INT, A: INT>'), /more than one field/);
  assert.match(bad('uc', 'STRING STRING'), /Unexpected text/);
  assert.match(bad('uc', ''), /Choose a data type/);
});

test('Lakebase types are Postgres types', () => {
  assert.equal(ok('lakebase', 'int8'), 'bigint');
  assert.equal(ok('lakebase', 'INT'), 'integer');
  assert.equal(ok('lakebase', 'character varying(40)'), 'varchar(40)');
  assert.equal(ok('lakebase', 'timestamp with time zone'), 'timestamptz');
  assert.equal(ok('lakebase', 'double precision'), 'double precision');
  assert.equal(ok('lakebase', 'decimal(12,3)'), 'numeric(12,3)');
  assert.equal(ok('lakebase', 'text[]'), 'text[]');
  assert.equal(ok('lakebase', 'timestamp(3)'), 'timestamp(3)');
  assert.match(bad('lakebase', 'STRING'), /isn’t a Lakebase/);
  assert.match(bad('lakebase', 'integer(4)'), /doesn’t take a size/);
});

test('catalogs, building and the base of a type', () => {
  assert.ok(typeCatalog('uc').some((t) => t.name === 'TIMESTAMP_NTZ'));
  assert.ok(!typeCatalog('uc').some((t) => ['INTERVAL', 'VOID', 'uuid'].includes(t.name)));
  assert.ok(typeCatalog('lakebase').some((t) => t.name === 'jsonb'));
  assert.equal(buildType('uc', 'DECIMAL', { precision: 12, scale: 4 }), 'DECIMAL(12,4)');
  assert.equal(buildType('uc', 'MAP', { key: 'STRING', value: 'INT' }), 'MAP<STRING, INT>');
  assert.equal(buildType('lakebase', 'varchar', { length: 30 }), 'varchar(30)');
  assert.equal(baseOf('uc', 'decimal(5,1)').name, 'DECIMAL');
  assert.equal(baseOf('uc', 'array<int>').name, 'ARRAY');
  assert.equal(baseOf('lakebase', 'numeric(5,1)').name, 'numeric');
  assert.equal(baseOf('uc', 'nonsense'), null);
  // Every catalog example is valid as written.
  for (const source of ['uc', 'lakebase']) for (const t of typeCatalog(source)) assert.equal(ok(source, t.example ?? t.name), t.example ?? t.name);
});
