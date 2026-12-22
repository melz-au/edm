import { test } from 'node:test';
import { statusLabel, statusOf } from './entityStatus.js';
import assert from 'node:assert/strict';
import {
  emptyProposal,
  addForeignKey,
  drawnToForeignKey,
  removeForeignKey,
  suggestForeignKey,
  renameEntity,
  renameColumn,
  applyProposals,
  addGroup,
  deleteGroup,
  setTableGroup,
  updateGroup,
  addIncludedTables,
  addOtherTable,
  removeOtherTable,
  setMeta,
  setDerivation,
  renameDerivedColumns,
  setAnchor,
  tableScope,
  excludeTable,
  includeTable,
  retargetContent,
  cardinalityText,
  clearRelationship,
  setCardinality,
  freeSpot,
  placeNodes,
  referenceTargets,
  removeEntity,
  dropEntity,
  dropOtherTable,
  restoreDropped,
  scopeName,
  upsertEntity,
  validateProposal,
} from './proposals.js';
import { deriveView } from './modelLevels.js';

const base = {
  tables: [
    {
      id: 'maximo.asset',
      name: 'asset',
      schema: 'maximo',
      type: 'TABLE',
      columns: [
        { name: 'assetnum', type: 'text', nullable: false, pk: true, fk: false },
        { name: 'siteid', type: 'text', nullable: true, pk: false, fk: false },
      ],
    },
    { id: 'other.site', name: 'site', schema: 'other', external: true, columns: [{ name: 'siteid', type: '', pk: true }] },
  ],
  relationships: [],
};

const request = {
  name: 'service_request',
  comment: 'A customer request',
  columns: [
    { name: 'request_id', type: 'bigint', pk: true },
    { name: 'assetnum', type: 'text', nullable: false, references: { table: 'maximo.asset', column: 'assetnum' } },
    { name: 'parent_id', type: 'bigint', references: { table: 'maximo.service_request', column: 'request_id' } },
  ],
};

test('scopeName per source', () => {
  assert.equal(scopeName('blank', '', ''), 'blank', 'a blank model needs no schema');
  assert.equal(scopeName('uc', 'main', 'sales'), 'main.sales');
  assert.equal(scopeName('uc', 'main', ''), null);
  assert.equal(scopeName('lakebase', '', 'maximo'), 'maximo');
  assert.equal(scopeName('demo'), 'demo.retail');
});

test('validateProposal normalises and rejects bad input', () => {
  const v = validateProposal({ tables: [{ ...request, name: ' service_request ' }], positions: { a: { x: 1.4, y: 2 }, b: { x: 'x' } } });
  assert.equal(v.tables[0].name, 'service_request');
  assert.equal(v.tables[0].columns[0].nullable, false, 'primary keys are required');
  assert.equal(v.tables[0].columns[2].nullable, true);
  assert.deepEqual(v.positions, { a: { x: 1, y: 2 } });

  const bad = (tables, re) => assert.throws(() => validateProposal({ tables }), re);
  bad([{ name: 'bad name', columns: [{ name: 'a', type: 'int' }] }], /valid entity name/);
  bad([{ name: 'x', columns: [] }], /at least one column/);
  bad([{ name: 'x', columns: [{ name: 'a', type: 'int' }, { name: 'A', type: 'int' }] }], /more than one column called A/);
  bad([{ name: 'x', columns: [{ name: 'a', type: 'int; DROP TABLE y' }] }], /valid data type/);
  bad([{ name: 'x', columns: [{ name: 'a', type: 'int' }] }, { name: 'X', columns: [{ name: 'a', type: 'int' }] }], /more than one proposed entity/);
  for (const type of ['DECIMAL(18,2)', 'varchar(255)', 'timestamptz', 'text[]', 'double precision']) {
    assert.doesNotThrow(() => validateProposal({ tables: [{ name: 'x', columns: [{ name: 'a', type }] }] }), type);
  }
});

test('applyProposals adds entities and relationships, including self-references', () => {
  const proposal = validateProposal({ tables: [request] });
  const { model, built, broken } = applyProposals(base, { source: 'lakebase', scope: 'maximo', proposal });
  assert.deepEqual(built, []);
  assert.deepEqual(broken, []);
  const t = model.tables.find((x) => x.id === 'maximo.service_request');
  assert.equal(t.proposed, true);
  assert.equal(t.schema, 'maximo');
  assert.deepEqual(t.columns.map((c) => c.fk), [false, true, true]);
  const rels = model.relationships.filter((r) => r.proposed);
  assert.deepEqual(rels.map((r) => `${r.from.table}.${r.from.columns} → ${r.to.table}.${r.to.columns}`), [
    'maximo.service_request.assetnum → maximo.asset.assetnum',
    'maximo.service_request.parent_id → maximo.service_request.request_id',
  ]);
  // Cardinality comes from the proposed keys, like any other table.
  const view = deriveView(model, 'logical');
  assert.equal(view.relationships.find((r) => r.from.columns[0] === 'assetnum').parentEnd, 'one');
  assert.equal(view.relationships.find((r) => r.from.columns[0] === 'parent_id').parentEnd, 'zero-one');
});

test('applyProposals: unity catalog scope parts, built entities and broken references', () => {
  const proposal = validateProposal({
    tables: [
      { name: 'asset', columns: [{ name: 'assetnum', type: 'text', pk: true }] },
      { name: 'work', columns: [{ name: 'id', type: 'int', pk: true }, { name: 'x', type: 'int', references: { table: 'maximo.gone', column: 'id' } }] },
    ],
  });
  const res = applyProposals(base, { source: 'lakebase', scope: 'maximo', proposal });
  assert.deepEqual(res.built, ['asset']);
  assert.equal(res.model.tables.filter((t) => t.name === 'asset').length, 1, 'built entity is not drawn twice');
  assert.deepEqual(res.broken, ['work.x → maximo.gone.id']);

  const uc = applyProposals({ tables: [], relationships: [] }, { source: 'uc', scope: 'main.sales', proposal });
  assert.deepEqual(
    uc.model.tables.map((t) => [t.id, t.catalog, t.schema]),
    [['main.sales.asset', 'main', 'sales'], ['main.sales.work', 'main', 'sales']],
  );
});

test('a proposed entity replaces the external stub with the same id', () => {
  const proposal = validateProposal({ tables: [{ name: 'site', columns: [{ name: 'siteid', type: 'text', pk: true }] }] });
  const { model } = applyProposals(base, { source: 'lakebase', scope: 'other', proposal });
  const sites = model.tables.filter((t) => t.id === 'other.site');
  assert.equal(sites.length, 1);
  assert.equal(sites[0].proposed, true);
});

test('upsertEntity renames references and positions; removeEntity clears them', () => {
  let p = validateProposal({ tables: [request], positions: { 'maximo.service_request': { x: 5, y: 6 } } });
  p = upsertEntity(p, 'maximo', { name: 'work_item', columns: [{ name: 'id', type: 'int', pk: true }] });
  p = upsertEntity(
    p,
    'maximo',
    { ...p.tables[0], name: 'request' },
    'service_request',
  );
  assert.deepEqual(p.tables.map((t) => t.name), ['request', 'work_item']);
  assert.equal(p.tables[0].columns[2].references.table, 'maximo.request', 'self-reference follows the rename');
  assert.deepEqual(p.positions, { 'maximo.request': { x: 5, y: 6 } });

  p = upsertEntity(p, 'maximo', {
    name: 'work_item',
    columns: [{ name: 'id', type: 'int', pk: true }, { name: 'request_id', type: 'bigint', references: { table: 'maximo.request', column: 'request_id' } }],
  }, 'work_item');
  const removed = removeEntity(p, 'maximo', 'request');
  assert.deepEqual(removed.tables.map((t) => t.name), ['work_item']);
  assert.equal(removed.tables[0].columns[1].references, undefined);
  assert.deepEqual(removed.positions, {});
  const built = removeEntity(p, 'maximo', 'request', { keepReferences: true });
  assert.equal(built.tables[0].columns[1].references.table, 'maximo.request');
});

test('referenceTargets offers primary keys, or every column when a table has none', () => {
  const model = {
    tables: [
      ...base.tables,
      { id: 'maximo.log', name: 'log', columns: [{ name: 'a', type: 'int' }, { name: 'b', type: 'int' }] },
    ],
  };
  assert.deepEqual(
    referenceTargets(model, 'maximo.asset').map((t) => `${t.table}.${t.column}`),
    ['other.site.siteid', 'maximo.log.a', 'maximo.log.b'],
  );
});

test('placeNodes keeps known positions and puts the rest below them', () => {
  const nodes = [
    { id: 'a', position: { x: 0, y: 0 } },
    { id: 'b', position: { x: 300, y: 50 } },
    { id: 'c', position: { x: 600, y: 80 } },
  ];
  const placed = placeNodes(nodes, { a: { x: 10, y: 20 } });
  assert.deepEqual(placed[0].position, { x: 10, y: 20 });
  assert.deepEqual(placed[1].position, { x: 10, y: 420 });
  assert.deepEqual(placed[2].position, { x: 310, y: 450 });
  assert.equal(placeNodes(nodes, {}), nodes);
});

test('freeSpot finds the nearest gap clear of other tables', () => {
  const size = { width: 100, height: 100 };
  assert.deepEqual(freeSpot([], { x: 0, y: 0 }, size), { x: 0, y: 0 });
  const rects = [{ x: -50, y: -50, width: 200, height: 200 }];
  const spot = freeSpot(rects, { x: 0, y: 0 }, size);
  const r = rects[0];
  const clear = spot.x + 100 + 40 <= r.x || r.x + r.width + 40 <= spot.x || spot.y + 100 + 40 <= r.y || r.y + r.height + 40 <= spot.y;
  assert.ok(clear, JSON.stringify(spot));
  assert.ok(Math.hypot(spot.x, spot.y) <= 200, 'stays close to the preferred spot');
});

test('cardinalityText reads both ends', () => {
  assert.equal(cardinalityText('many', 'one'), 'N:1');
  assert.equal(cardinalityText('one-many', 'zero-one'), 'N:1');
  assert.equal(cardinalityText('zero-one', 'one'), '1:1');
  assert.equal(cardinalityText('one', 'many'), '1:N');
  assert.equal(cardinalityText('many', 'one-many'), 'M:N');
  assert.equal(cardinalityText('none', 'none'), 'unspecified');
  assert.equal(cardinalityText('many', 'none'), 'N:?');
  assert.equal(cardinalityText('none', 'zero-one'), '?:1');
  assert.equal(cardinalityText('none', 'arrow'), 'directed');
  assert.equal(cardinalityText('arrow', 'one'), '?:1');
  assert.deepEqual(
    validateProposal({ cardinality: { r1: { fromEnd: 'none', toEnd: 'none', phrase: 'is linked to' } } }).cardinality.r1,
    { fromEnd: 'none', toEnd: 'none', phrase: 'is linked to' },
  );
});

test('drawn relationships and cardinality overrides validate and apply', () => {
  const p = validateProposal({
    tables: [request],
    relationships: [
      { id: 'drawn:a', from: { table: 'maximo.service_request' }, to: { table: 'maximo.asset', column: 'assetnum' }, fromEnd: 'one-many', toEnd: 'zero-one', phrase: ' is raised for ' },
      { id: 'drawn:b', from: { table: 'maximo.gone' }, to: { table: 'maximo.asset' }, fromEnd: 'many', toEnd: 'one' },
    ],
    cardinality: { 'maximo.service_request:proposed:assetnum': { fromEnd: 'one', toEnd: 'one' } },
  });
  assert.equal(p.relationships[0].phrase, 'is raised for');
  assert.throws(() => validateProposal({ relationships: [{ id: 'x', from: { table: 'a' }, to: { table: 'b' }, fromEnd: 'lots', toEnd: 'one' }] }), /unknown cardinality/);
  assert.throws(() => validateProposal({ relationships: [{ id: 'x', from: { table: 'a' }, to: { table: 'b' }, fromEnd: 'one', toEnd: 'one' }, { id: 'x', from: { table: 'a' }, to: { table: 'b' }, fromEnd: 'one', toEnd: 'one' }] }), /repeated id/);

  const { model, broken } = applyProposals(base, { source: 'lakebase', scope: 'maximo', proposal: p });
  assert.deepEqual(broken, ['maximo.gone → asset (drawn)']);
  const drawn = model.relationships.find((r) => r.id === 'drawn:a');
  assert.deepEqual([drawn.from.columns, drawn.to.columns, drawn.drawn, drawn.override], [[], ['assetnum'], true, { fromEnd: 'one-many', toEnd: 'zero-one' }]);

  const view = deriveView(model, 'logical');
  const fk = view.relationships.find((r) => r.id === 'maximo.service_request:proposed:assetnum');
  assert.deepEqual([fk.childEnd, fk.parentEnd, fk.cardinality], ['one', 'one', '1:1'], 'override wins over the keys');
  const d = view.relationships.find((r) => r.id === 'drawn:a');
  assert.deepEqual([d.childEnd, d.parentEnd, d.cardinality], ['one-many', 'zero-one', 'N:1']);
  assert.equal(d.label, 'Service Request is raised for Asset (N:1)');
  // Without an override the keys decide (NOT NULL FK → exactly one).
  const keys = deriveView(applyProposals(base, { source: 'lakebase', scope: 'maximo', proposal: { ...p, cardinality: {} } }).model, 'logical');
  assert.equal(keys.relationships.find((r) => r.id === fk.id).parentEnd, 'one');
});

test('setCardinality and clearRelationship for drawn and derived relationships', () => {
  let p = validateProposal({
    tables: [request],
    relationships: [{ id: 'drawn:a', from: { table: 'maximo.service_request' }, to: { table: 'maximo.asset' }, fromEnd: 'many', toEnd: 'one' }],
  });
  p = setCardinality(p, { id: 'drawn:a', drawn: true }, { fromEnd: 'zero-one', toEnd: 'one-many', phrase: 'covers' });
  assert.deepEqual(p.relationships[0], { id: 'drawn:a', from: { table: 'maximo.service_request', column: null }, to: { table: 'maximo.asset', column: null }, fromEnd: 'zero-one', toEnd: 'one-many', phrase: 'covers' });
  p = setCardinality(p, { id: 'maximo.x:fk' }, { fromEnd: 'one', toEnd: 'one' });
  assert.deepEqual(p.cardinality, { 'maximo.x:fk': { fromEnd: 'one', toEnd: 'one', phrase: null } });
  assert.deepEqual(clearRelationship(p, { id: 'maximo.x:fk' }).cardinality, {});
  assert.deepEqual(clearRelationship(p, { id: 'drawn:a', drawn: true }).relationships, []);
  assert.doesNotThrow(() => validateProposal(p), 'edited content still validates');
});

test('renaming or removing an entity carries its drawn relationships and overrides', () => {
  let p = validateProposal({
    tables: [request],
    relationships: [{ id: 'drawn:a', from: { table: 'maximo.asset' }, to: { table: 'maximo.service_request' }, fromEnd: 'many', toEnd: 'one' }],
    cardinality: { 'maximo.service_request:proposed:assetnum': { fromEnd: 'one', toEnd: 'one' } },
  });
  p = upsertEntity(p, 'maximo', { ...p.tables[0], name: 'job' }, 'service_request');
  assert.equal(p.relationships[0].to.table, 'maximo.job');
  assert.deepEqual(Object.keys(p.cardinality), ['maximo.job:proposed:assetnum']);
  const removed = removeEntity(p, 'maximo', 'job');
  assert.deepEqual([removed.relationships, removed.cardinality], [[], {}]);
  const built = removeEntity(p, 'maximo', 'job', { keepReferences: true });
  assert.equal(built.relationships.length, 1, 'a built entity keeps its drawn relationships');
});

test('retargetContent moves a model between schemas', () => {
  const content = {
    tables: [{ name: 'job', columns: [{ name: 'a', type: 'int', references: { table: 'water_star.dim_date', column: 'date_sk' } }] }],
    positions: { 'water_star.dim_date': { x: 1, y: 2 }, 'other.t': { x: 0, y: 0 } },
    relationships: [{ id: 'drawn:1', from: { table: 'water_star.job' }, to: { table: 'water_star.dim_date' }, fromEnd: 'many', toEnd: 'one' }],
    cardinality: { 'water_star.fact:fk_x': { fromEnd: 'one', toEnd: 'one' } },
    star: { 'water_star.dim_date': { role: 'dimension' }, 'water_star_old.x': { role: 'fact' } },
  };
  const moved = retargetContent(content, 'water_star', 'main.water_star');
  assert.equal(moved.tables[0].columns[0].references.table, 'main.water_star.dim_date');
  assert.deepEqual(Object.keys(moved.positions), ['main.water_star.dim_date', 'other.t']);
  assert.deepEqual([moved.relationships[0].from.table, moved.relationships[0].to.table], ['main.water_star.job', 'main.water_star.dim_date']);
  assert.deepEqual(Object.keys(moved.cardinality), ['main.water_star.fact:fk_x']);
  assert.deepEqual(Object.keys(moved.star), ['main.water_star.dim_date', 'water_star_old.x'], 'only whole-scope prefixes move');
  assert.equal(retargetContent(content, 'water_star', 'water_star'), content);
});

test('excluded source tables leave the model, with their links, and come back as they were', () => {
  const model = {
    tables: [
      ...base.tables,
      { id: 'maximo.workorder', name: 'workorder', schema: 'maximo', columns: [{ name: 'wonum', type: 'text', pk: true }, { name: 'assetnum', type: 'text' }] },
    ],
    relationships: [
      { id: 'maximo.asset:fk_site', from: { table: 'maximo.asset', columns: ['siteid'] }, to: { table: 'other.site', columns: ['siteid'] } },
      { id: 'maximo.workorder:fk_asset', from: { table: 'maximo.workorder', columns: ['assetnum'] }, to: { table: 'maximo.asset', columns: ['assetnum'] } },
    ],
  };
  let proposal = {
    ...validateProposal({ tables: [request] }),
    positions: { 'maximo.asset': { x: 5, y: 6 } },
    star: { 'maximo.asset': { role: 'dimension', surrogate: 'assetnum' } },
    relationships: [{ id: 'd1', from: { table: 'maximo.workorder' }, to: { table: 'maximo.asset' }, fromEnd: 'many', toEnd: 'one' }],
  };
  proposal = excludeTable(proposal, 'maximo.asset');
  assert.deepEqual(excludeTable(proposal, 'maximo.asset').excluded, ['maximo.asset'], 'no duplicates');

  const { model: out, removed, broken } = applyProposals(model, { source: 'lakebase', scope: 'maximo', proposal });
  assert.deepEqual(removed, [{ id: 'maximo.asset', name: 'asset' }]);
  assert.deepEqual(out.tables.map((t) => t.id), ['maximo.workorder', 'maximo.service_request'], 'its external parent goes too');
  assert.ok(out.relationships.every((r) => r.from.table !== 'maximo.asset' && r.to.table !== 'maximo.asset'));
  assert.deepEqual(broken, [], 'links to a removed table are not reported as broken');
  assert.deepEqual(validateProposal(proposal).excluded, ['maximo.asset'], 'saved with the model');
  assert.deepEqual(retargetContent(proposal, 'maximo', 'main.maximo').excluded, ['main.maximo.asset']);

  const back = includeTable(proposal, ['maximo.asset']);
  assert.deepEqual(back.excluded, []);
  assert.deepEqual(back.positions, proposal.positions, 'layout kept for when it comes back');
  assert.equal(back.star['maximo.asset'].role, 'dimension');
  assert.equal(applyProposals(model, { source: 'lakebase', scope: 'maximo', proposal: back }).model.tables.length, 4);

  const onlyExcluded = applyProposals(model, { source: 'lakebase', scope: 'maximo', proposal: { ...validateProposal({}), excluded: ['maximo.workorder'] } });
  assert.deepEqual(onlyExcluded.removed.map((t) => t.name), ['workorder'], 'works with no proposed entities');
});

test('tables from other schemas join the diagram with their relationships', () => {
  assert.equal(tableScope('main.sales.orders'), 'main.sales');
  assert.equal(tableScope('maximo.asset'), 'maximo');
  const home = {
    tables: [
      { id: 'maximo.asset', name: 'asset', columns: [{ name: 'assetnum', pk: true }, { name: 'siteid' }] },
      { id: 'ref.site', name: 'site', external: true, columns: [{ name: 'siteid', pk: true }] },
    ],
    relationships: [{ id: 'maximo.asset:fk_site', from: { table: 'maximo.asset', columns: ['siteid'] }, to: { table: 'ref.site', columns: ['siteid'] } }],
  };
  const ref = {
    tables: [
      { id: 'ref.site', name: 'site', schema: 'ref', columns: [{ name: 'siteid', pk: true }, { name: 'region_id' }] },
      { id: 'ref.region', name: 'region', schema: 'ref', columns: [{ name: 'region_id', pk: true }] },
      { id: 'ref.country', name: 'country', schema: 'ref', columns: [{ name: 'code', pk: true }] },
    ],
    relationships: [
      { id: 'ref.site:fk_region', from: { table: 'ref.site', columns: ['region_id'] }, to: { table: 'ref.region', columns: ['region_id'] } },
      { id: 'ref.region:fk_country', from: { table: 'ref.region', columns: ['x'] }, to: { table: 'ref.country', columns: ['code'] } },
    ],
  };
  let p = addOtherTable(addOtherTable(validateProposal({}), 'ref.site'), 'ref.region');
  assert.deepEqual(addOtherTable(p, 'ref.site').included, ['ref.site', 'ref.region']);
  const { model, missing } = addIncludedTables(home, [...p.included, 'ref.gone'], new Map([['ref', ref]]));
  assert.deepEqual(missing, ['ref.gone']);
  assert.deepEqual(model.tables.map((t) => t.id), ['maximo.asset', 'ref.site', 'ref.region'], 'the stub is replaced by the real table');
  assert.equal(model.tables[1].included, true);
  assert.equal(model.tables[1].columns.length, 2);
  assert.deepEqual(model.relationships.map((r) => r.id), ['maximo.asset:fk_site', 'ref.site:fk_region'], 'not to tables left out');
  assert.equal(addIncludedTables(home, p.included, new Map()).model, home, 'schema not loaded yet: unchanged');

  p = removeOtherTable(p, 'ref.site');
  assert.deepEqual(p.included, ['ref.region']);
  assert.deepEqual(validateProposal({ included: ['ref.region', 'ref.region', ''] }).included, ['ref.region']);
});

test('entity metadata is cleaned, saved, follows renames and goes with removed proposals', () => {
  let p = validateProposal({ tables: [request] });
  p = setMeta(p, 'maximo', 'maximo.asset', { description: '  Physical assets ', owner: 'Asset team', tags: 'gold, master,gold,', notes: 'From Maximo' });
  assert.deepEqual(p.meta['maximo.asset'], { name: null, description: 'Physical assets', owner: 'Asset team', tags: ['gold', 'master'], notes: 'From Maximo', status: null });
  p = setMeta(p, 'maximo', 'maximo.asset', { notes: '' });
  assert.equal(p.meta['maximo.asset'].notes, null);
  p = setMeta(p, 'maximo', 'maximo.asset', { description: '', owner: '', tags: [] });
  assert.equal(p.meta['maximo.asset'], undefined, 'nothing left: removed');

  // A proposed entity's description is its comment (and so its DDL comment).
  p = setMeta(p, 'maximo', 'maximo.service_request', { description: 'Raised by customers', notes: 'Agreed in workshop 2' });
  assert.equal(p.tables[0].comment, 'Raised by customers');
  assert.deepEqual(p.meta['maximo.service_request'], { name: null, description: null, owner: null, tags: [], notes: 'Agreed in workshop 2', status: null });
  assert.equal(setMeta(p, 'maximo', 'maximo.asset', { name: ' Network asset ' }).meta['maximo.asset'].name, 'Network asset');
  assert.deepEqual(validateProposal(p).meta, p.meta);

  const renamed = upsertEntity(p, 'maximo', { ...p.tables[0], name: 'customer_request' }, 'service_request');
  assert.equal(renamed.meta['maximo.customer_request'].notes, 'Agreed in workshop 2');
  assert.equal(renamed.meta['maximo.service_request'], undefined);
  assert.equal(removeEntity(renamed, 'maximo', 'customer_request').meta['maximo.customer_request'], undefined);
  assert.deepEqual(Object.keys(retargetContent(p, 'maximo', 'main.maximo').meta), ['main.maximo.service_request']);
  assert.throws(() => validateProposal({ meta: {}, included: Array.from({ length: 2001 }, (_, i) => `x.t${i}`) }), /at most 2000/);
});

test('anchors pin a line end to a connection point and follow renames', () => {
  let p = validateProposal({ tables: [request] });
  p = setAnchor(p, 'maximo.service_request:proposed:assetnum', { target: '__table-top' });
  p = setAnchor(p, 'maximo.service_request:proposed:assetnum', { source: 'assetnum-in' });
  assert.deepEqual(p.anchors['maximo.service_request:proposed:assetnum'], { source: 'assetnum-in', target: '__table-top' });
  assert.deepEqual(validateProposal({ ...p, anchors: { ...p.anchors, bad: { source: 5 }, x: {} } }).anchors, p.anchors);
  const renamed = upsertEntity(p, 'maximo', { ...p.tables[0], name: 'customer_request' }, 'service_request');
  assert.deepEqual(Object.keys(renamed.anchors), ['maximo.customer_request:proposed:assetnum']);
  assert.deepEqual(setAnchor(p, 'maximo.service_request:proposed:assetnum', { source: null, target: null }).anchors, {});
  const drawn = { ...validateProposal({ relationships: [{ id: 'd1', from: { table: 'a.x' }, to: { table: 'a.y' }, fromEnd: 'none', toEnd: 'arrow' }] }) };
  assert.equal(drawn.relationships[0].toEnd, 'arrow');
  const withAnchor = setAnchor(drawn, 'd1', { source: '__table-top' });
  assert.deepEqual(clearRelationship(withAnchor, { id: 'd1', drawn: true }).anchors, {}, 'deleting a drawn line drops its anchor');
});

test('groups hold tables, one group each, and follow renames and removals', () => {
  let p = validateProposal({ tables: [request] });
  p = addGroup(p, { id: 'g1', name: 'Assets', members: ['maximo.asset', 'maximo.service_request'] });
  p = addGroup(p, { id: 'g2', name: 'Work', members: ['maximo.workorder', 'maximo.asset'] });
  assert.deepEqual(p.groups.map((g) => [g.id, g.color, g.members]), [
    ['g1', 'slate', ['maximo.service_request']],
    ['g2', 'blue', ['maximo.workorder', 'maximo.asset']],
  ], 'a table moves to its new group; each group gets an unused colour');
  p = setTableGroup(p, 'maximo.asset', 'g1');
  assert.deepEqual(p.groups.map((g) => g.members), [['maximo.service_request', 'maximo.asset'], ['maximo.workorder']]);
  p = updateGroup(p, 'g1', { name: 'Asset register', color: 'green', members: [] });
  assert.deepEqual([p.groups[0].name, p.groups[0].color, p.groups[0].members.length], ['Asset register', 'green', 2], 'members are not replaced');

  const renamed = upsertEntity(p, 'maximo', { ...p.tables[0], name: 'customer_request' }, 'service_request');
  assert.deepEqual(renamed.groups[0].members, ['maximo.customer_request', 'maximo.asset']);
  assert.deepEqual(removeEntity(renamed, 'maximo', 'customer_request').groups[0].members, ['maximo.asset']);
  assert.deepEqual(retargetContent(p, 'maximo', 'main.maximo').groups[1].members, ['main.maximo.workorder']);

  const saved = validateProposal({ ...p, groups: [...p.groups, { id: 'g3', name: '', color: 'pink', members: ['maximo.asset', 'x.y'] }] });
  assert.deepEqual(saved.groups[2], { id: 'g3', name: 'Group', color: 'slate', members: ['x.y'] }, 'first group listing a table keeps it');
  assert.throws(() => validateProposal({ groups: [{ id: 'a' }, { id: 'a' }] }), /repeated id/);
  assert.deepEqual(deleteGroup(p, 'g1').groups.map((g) => g.id), ['g2']);
});

test('imported SSIS packages are kept with the model, within limits', () => {
  const p = validateProposal({ packages: [{ id: 'a', name: 'Load', file: 'Load.dtsx', importedAt: '2026-12-06', source: { queries: [{ sql: 'select 1' }] } }] });
  assert.deepEqual(p.packages[0], { id: 'a', name: 'Load', file: 'Load.dtsx', importedAt: '2026-12-06', source: { queries: [{ sql: 'select 1' }] } });
  assert.deepEqual(validateProposal({}).packages, []);
  assert.throws(() => validateProposal({ packages: [{ name: 'Big', source: { sql: 'x'.repeat(600_000) } }] }), /too large/);
});

test('derived columns: set, cleaned, follow renames and removals', () => {
  let p = validateProposal({ tables: [request] });
  p = setDerivation(p, 'maximo.service_request', 'assetnum', { rule: ' upper(asset.code) ', sources: [{ table: 'maximo.asset', column: 'code' }, { table: '', column: 'x' }] });
  assert.deepEqual(p.derivations, { 'maximo.service_request': { assetnum: { rule: 'upper(asset.code)', sources: [{ table: 'maximo.asset', column: 'code' }] } } });
  assert.deepEqual(validateProposal(p).derivations, p.derivations);
  assert.deepEqual(setDerivation(p, 'maximo.service_request', 'assetnum', null).derivations, {});
  assert.deepEqual(setDerivation(p, 'maximo.service_request', 'x', { rule: '' }).derivations, p.derivations, 'no rule, no derivation');

  const renamed = upsertEntity(p, 'maximo', { ...p.tables[0], name: 'customer_request' }, 'service_request');
  assert.deepEqual(Object.keys(renamed.derivations), ['maximo.customer_request']);
  assert.deepEqual(removeEntity(renamed, 'maximo', 'customer_request').derivations, {});
  assert.deepEqual(renameDerivedColumns(p.derivations, 'maximo.service_request', { assetnum: 'asset_no' }, new Set(['asset_no'])), {
    'maximo.service_request': { asset_no: p.derivations['maximo.service_request'].assetnum },
  });
  assert.deepEqual(renameDerivedColumns(p.derivations, 'maximo.service_request', {}, new Set()), {}, 'a removed column loses its derivation');
  const moved = retargetContent(p, 'maximo', 'main.maximo');
  assert.deepEqual(moved.derivations['main.maximo.service_request'].assetnum.sources, [{ table: 'main.maximo.asset', column: 'code' }]);
});

test('many imported packages fit: 21 copies of the sample package', async () => {
  const fs = await import('node:fs');
  const { applyDtsxProposal, parseDtsx, proposeFromDtsx } = await import('./dtsx.js');
  const xml = fs.readFileSync(new URL('../../sample-data/ssis/LoadWorkOrders.dtsx', import.meta.url), 'utf8');
  let p = emptyProposal();
  for (let i = 1; i <= 21; i++) {
    const parsed = parseDtsx(xml.replace('DTS:ObjectName="LoadWorkOrders"', `DTS:ObjectName="Load${i}"`));
    const review = proposeFromDtsx(parsed, { source: 'uc', scope: 'blank', model: { tables: [] }, proposal: p });
    const next = applyDtsxProposal(p, 'blank', review, { entities: new Set(review.entities.map((e) => e.key)), relationships: new Set(review.relationships.map((r) => r.key)) });
    p = validateProposal({ ...next, packages: [...next.packages, { id: `p${i}`, name: parsed.package, source: parsed.source }] });
  }
  assert.equal(p.packages.length, 21);
});

test('setColumnType changes a proposed column to a checked type', async () => {
  const { setColumnType } = await import('./proposals.js');
  const base = upsertEntity(emptyProposal(), 'main.sales', { name: 'orders', comment: null, columns: [{ name: 'id', type: 'BIGINT', pk: true }, { name: 'tags', type: 'STRING' }] });
  const next = setColumnType(base, 'main.sales', 'uc', 'main.sales.orders', 'tags', 'array<string>');
  assert.equal(next.tables[0].columns[1].type, 'ARRAY<STRING>');
  assert.equal(setColumnType(base, 'main.sales', 'uc', 'main.sales.orders', 'id', 'long').tables[0].columns[0].type, 'BIGINT');
  assert.throws(() => setColumnType(base, 'main.sales', 'uc', 'main.sales.orders', 'tags', 'NVARCHAR(20)'), /isn’t a Databricks data type/);
  assert.throws(() => setColumnType(base, 'main.sales', 'uc', 'main.sales.other', 'tags', 'INT'), /Only a proposed entity/);
  assert.equal(setColumnType(base, 'maximo', 'lakebase', 'maximo.orders', 'tags', 'character varying(20)').tables[0].columns[1].type, 'varchar(20)');
});

test('renameEntity moves what is kept against the entity', async () => {
  const { renameEntity, setMeta } = await import('./proposals.js');
  let p = upsertEntity(emptyProposal(), 'main.s', { name: 'customer', comment: null, columns: [{ name: 'id', type: 'BIGINT', pk: true }] });
  p = upsertEntity(p, 'main.s', { name: 'orders', comment: null, columns: [{ name: 'id', type: 'BIGINT', pk: true }, { name: 'customer_id', type: 'BIGINT', references: { table: 'main.s.customer', column: 'id' } }] });
  p = setMeta(p, 'main.s', 'main.s.customer', { notes: 'kept' });
  p = { ...p, glossary: { 'main.s.customer': { columns: { id: { definition: 'The key' } } } }, positions: { 'main.s.customer': { x: 1, y: 2 } } };
  const next = renameEntity(p, 'main.s', 'main.s.customer', 'client', ['orders', 'customer']);
  assert.deepEqual(next.tables.map((t) => t.name), ['client', 'orders']);
  assert.equal(next.tables[1].columns[1].references.table, 'main.s.client');
  assert.equal(next.meta['main.s.client'].notes, 'kept');
  assert.equal(next.glossary['main.s.client'].columns.id.definition, 'The key');
  assert.deepEqual(next.positions['main.s.client'], { x: 1, y: 2 });
  assert.throws(() => renameEntity(p, 'main.s', 'main.s.customer', 'orders', ['orders', 'customer']), /already exists/);
  assert.throws(() => renameEntity(p, 'main.s', 'main.s.customer', '2bad', []), /isn't a valid entity name/);
  assert.throws(() => renameEntity(p, 'main.s', 'main.s.other', 'x', []), /Only a proposed entity/);
  assert.equal(renameEntity(p, 'main.s', 'main.s.customer', 'customer', []), p);
});

test('renameColumn carries a column rename to everything that points at it', async () => {
  const { renameColumn, setDerivation } = await import('./proposals.js');
  const s = 'main.s';
  let p = upsertEntity(emptyProposal(), s, { name: 'customer', comment: null, columns: [{ name: 'id', type: 'BIGINT', pk: true }, { name: 'full_name', type: 'STRING' }] });
  p = upsertEntity(p, s, { name: 'orders', comment: null, columns: [{ name: 'id', type: 'BIGINT', pk: true }, { name: 'customer_id', type: 'BIGINT', references: { table: 'main.s.customer', column: 'id' } }] });
  p = setDerivation(p, 'main.s.customer', 'full_name', { rule: 'UPPER(id)', sources: [{ table: 'main.s.customer', column: 'id' }] });
  p = validateProposal({
    ...p,
    relationships: [{ id: 'r1', from: { table: 'main.s.orders', column: 'id' }, to: { table: 'main.s.customer', column: 'id' }, fromEnd: 'many', toEnd: 'one' }],
    cardinality: { 'main.s.orders:proposed:customer_id': { fromEnd: 'many', toEnd: 'one' } },
    anchors: { 'main.s.orders:proposed:customer_id': { source: 'r-out' } },
    star: { 'main.s.customer': { role: 'dimension', surrogate: 'id', business: ['id'] } },
    glossary: { 'main.s.customer': { columns: { id: { definition: 'The key' } } } },
  });

  let next = renameColumn(p, s, 'main.s.customer', 'id', 'customer_key');
  const customer = next.tables.find((t) => t.name === 'customer');
  assert.deepEqual(customer.columns.map((c) => c.name), ['customer_key', 'full_name']);
  assert.deepEqual(next.tables.find((t) => t.name === 'orders').columns[1].references, { table: 'main.s.customer', column: 'customer_key' });
  assert.deepEqual(next.relationships[0].to, { table: 'main.s.customer', column: 'customer_key' });
  assert.equal(next.relationships[0].from.column, 'id', 'another table’s column of the same name is left alone');
  assert.deepEqual(next.derivations['main.s.customer'].full_name.sources, [{ table: 'main.s.customer', column: 'customer_key' }]);
  assert.equal(next.star['main.s.customer'].surrogate, 'customer_key');
  assert.deepEqual(next.star['main.s.customer'].business, ['customer_key']);
  assert.equal(next.glossary['main.s.customer'].columns.customer_key.definition, 'The key');
  assert.equal(next.glossary['main.s.customer'].columns.id, undefined);

  // A foreign key's line keeps its cardinality and connection point.
  next = renameColumn(p, s, 'main.s.orders', 'customer_id', 'client_id');
  assert.deepEqual(Object.keys(next.cardinality), ['main.s.orders:proposed:client_id']);
  assert.deepEqual(Object.keys(next.anchors), ['main.s.orders:proposed:client_id']);

  next = renameColumn(p, s, 'main.s.customer', 'full_name', 'display_name');
  assert.ok(next.derivations['main.s.customer'].display_name);

  assert.throws(() => renameColumn(p, s, 'main.s.customer', 'id', 'FULL_NAME'), /already has a column called full_name/);
  assert.throws(() => renameColumn(p, s, 'main.s.customer', 'id', '1x'), /isn't a valid column name/);
  assert.throws(() => renameColumn(p, s, 'main.s.other', 'id', 'x'), /Only a proposed entity/);
  assert.throws(() => renameColumn(p, s, 'main.s.customer', 'nope', 'x'), /has no column called nope/);
  assert.equal(renameColumn(p, s, 'main.s.customer', 'id', 'id'), p);
});

test('levels keep their own layouts through cleaning, renames, removals and retargeting', async () => {
  const { removeEntity, retargetContent } = await import('./proposals.js');
  const s = 'main.s';
  let p = validateProposal({
    tables: [{ name: 'customer', columns: [{ name: 'id', type: 'BIGINT', pk: true }] }],
    positions: { 'main.s.customer': { x: 1, y: 2 } },
    levelPositions: { logical: { 'main.s.customer': { x: 10.6, y: 20 }, bad: { x: 'x' } }, conceptual: null, nonsense: { a: { x: 1, y: 1 } } },
  });
  assert.deepEqual(p.levelPositions, { logical: { 'main.s.customer': { x: 11, y: 20 } } });
  assert.deepEqual(validateProposal({ tables: [] }).levelPositions, {});
  p = upsertEntity(p, s, { ...p.tables[0], name: 'client' }, 'customer');
  assert.deepEqual(p.levelPositions, { logical: { 'main.s.client': { x: 11, y: 20 } } });
  assert.deepEqual(retargetContent(p, 'main.s', 'main.t').levelPositions, { logical: { 'main.t.client': { x: 11, y: 20 } } });
  assert.deepEqual(removeEntity(p, s, 'client').levelPositions, { logical: {} });
});

test('entity status: stored in meta, draft is the default, unknown values dropped', () => {
  let p = validateProposal({ tables: [request] });
  assert.equal(statusOf(p.meta['maximo.asset']), 'draft', 'no status: In Draft');
  p = setMeta(p, 'maximo', 'maximo.asset', { status: 'review' });
  assert.equal(p.meta['maximo.asset'].status, 'review');
  assert.equal(statusOf(p.meta['maximo.asset']), 'review');
  p = setMeta(p, 'maximo', 'maximo.asset', { status: 'approved' });
  // Survives a save and reload.
  p = validateProposal(JSON.parse(JSON.stringify(p)));
  assert.equal(statusOf(p.meta['maximo.asset']), 'approved');
  p = setMeta(p, 'maximo', 'maximo.asset', { status: 'remove' });
  assert.equal(statusLabel(statusOf(p.meta['maximo.asset'])), 'To be Removed');
  // Back to draft with nothing else said: no metadata left.
  p = setMeta(p, 'maximo', 'maximo.asset', { status: 'draft' });
  assert.equal(p.meta['maximo.asset'], undefined);
  // Junk is ignored.
  p = validateProposal({ tables: [request], meta: { 'maximo.asset': { status: 'shipped', notes: 'x' } } });
  assert.equal(p.meta['maximo.asset'].status, null);
  assert.equal(statusOf(p.meta['maximo.asset']), 'draft');
});

test('foreign keys defined in the model: validated, applied with keys, replacing inferred ones, and kept in step', () => {
  const model = {
    tables: [
      { id: 's.customers', name: 'customers', columns: [{ name: 'id', type: 'bigint', pk: true, nullable: false }] },
      {
        id: 's.orders', name: 'orders', columns: [
          { name: 'id', type: 'bigint', pk: true, nullable: false },
          { name: 'customer_id', type: 'bigint', nullable: false },
          { name: 'ship_to', type: 'bigint', nullable: true },
        ],
      },
    ],
    relationships: [{ id: 'inf', name: 'x', from: { table: 's.orders', columns: ['customer_id'] }, to: { table: 's.customers', columns: ['id'] }, inferred: true }],
  };
  assert.throws(() => validateProposal({ foreignKeys: [{ id: 'k', from: { table: 's.orders', columns: ['a', 'b'] }, to: { table: 's.customers', columns: ['id'] } }] }), /as many columns/);
  assert.throws(() => validateProposal({ foreignKeys: [{ id: 'k', from: { table: 's.orders', columns: [] }, to: { table: 's.customers', columns: [] } }] }), /between 1 and 16/);
  assert.throws(() => validateProposal({
    relationships: [{ id: 'k', from: { table: 'a' }, to: { table: 'b' }, fromEnd: 'one', toEnd: 'one' }],
    foreignKeys: [{ id: 'k', from: { table: 'a', columns: ['x'] }, to: { table: 'b', columns: ['y'] } }],
  }), /repeated id/);

  let p = validateProposal({});
  p = addForeignKey(p, { id: 'fk:1', from: { table: 's.orders', columns: ['customer_id'] }, to: { table: 's.customers', columns: ['id'] } });
  p = addForeignKey(p, { id: 'fk:2', from: { table: 's.orders', columns: ['ship_to'] }, to: { table: 's.customers', columns: ['id'] } });
  p = addForeignKey(p, { id: 'fk:3', from: { table: 's.orders', columns: ['gone'] }, to: { table: 's.customers', columns: ['id'] } });
  p = validateProposal(p);
  const { model: m, broken } = applyProposals(model, { source: 'uc', scope: 's', proposal: p });
  assert.deepEqual(broken, ['orders (gone) → customers (id)']);
  assert.equal(m.relationships.some((r) => r.id === 'inf'), false, 'the defined key replaces the inferred one');
  assert.deepEqual(m.relationships.filter((r) => r.defined).map((r) => r.id), ['fk:1', 'fk:2']);
  const orders = m.tables.find((t) => t.id === 's.orders');
  assert.deepEqual(orders.columns.filter((c) => c.fk).map((c) => c.name), ['customer_id', 'ship_to']);
  const view = deriveView(m, 'logical');
  assert.equal(view.relationships.find((r) => r.id === 'fk:1').parentEnd, 'one', 'NOT NULL → exactly one');
  assert.equal(view.relationships.find((r) => r.id === 'fk:2').parentEnd, 'zero-one', 'nullable → optional');

  // A key the source already declares is left to the source.
  const declared = { ...model, relationships: [{ ...model.relationships[0], id: 'src', inferred: false }] };
  const again = applyProposals(declared, { source: 'uc', scope: 's', proposal: p }).model;
  assert.deepEqual(again.relationships.filter((r) => r.from.columns[0] === 'customer_id').map((r) => r.id), ['src']);

  // Removing it takes its cardinality and connection points too.
  p = setAnchor(setCardinality(p, { id: 'fk:2' }, { fromEnd: 'one', toEnd: 'one' }), 'fk:2', { source: 'h' });
  p = removeForeignKey(p, 'fk:2');
  assert.deepEqual([p.foreignKeys.map((k) => k.id), p.cardinality['fk:2'], p.anchors['fk:2']], [['fk:1', 'fk:3'], undefined, undefined]);
});

test('a drawn line becomes a foreign key, keeping its connection points and line text', () => {
  let p = validateProposal({
    relationships: [{ id: 'drawn:x', from: { table: 's.customers' }, to: { table: 's.orders' }, fromEnd: 'one', toEnd: 'many', phrase: 'places' }],
    anchors: { 'drawn:x': { source: 'top' } },
  });
  // Drawn from the referenced table: the key goes the other way, and the ends swap with it.
  p = drawnToForeignKey(p, 'drawn:x', { id: 'fk:9', from: { table: 's.orders', columns: ['customer_id'] }, to: { table: 's.customers', columns: ['id'] } });
  assert.deepEqual(p.relationships, []);
  assert.deepEqual(p.anchors, { 'fk:9': { source: 'top' } });
  assert.deepEqual(p.cardinality['fk:9'], { fromEnd: 'many', toEnd: 'one', phrase: 'places' });
  assert.equal(validateProposal(p).foreignKeys.length, 1);
});

test('defined foreign keys follow entity and column renames, removals and retargeting', () => {
  const scope = 's';
  let p = validateProposal({
    tables: [{ name: 'lead', columns: [{ name: 'id', type: 'bigint', pk: true }, { name: 'cust', type: 'bigint' }] }],
    foreignKeys: [
      { id: 'fk:1', from: { table: 's.lead', columns: ['cust'] }, to: { table: 's.customers', columns: ['id'] } },
      { id: 'fk:2', from: { table: 's.orders', columns: ['lead_id'] }, to: { table: 's.lead', columns: ['id'] } },
    ],
  });
  p = renameEntity(p, scope, 's.lead', 'prospect');
  assert.deepEqual(p.foreignKeys.map((k) => [k.from.table, k.to.table]), [['s.prospect', 's.customers'], ['s.orders', 's.prospect']]);
  p = renameColumn(p, scope, 's.prospect', 'cust', 'customer_id');
  assert.deepEqual(p.foreignKeys[0].from.columns, ['customer_id']);
  assert.deepEqual(retargetContent(p, 's', 't').foreignKeys.map((k) => k.from.table), ['t.prospect', 't.orders']);
  assert.deepEqual(removeEntity(p, scope, 'prospect').foreignKeys, []);
});

test('suggestForeignKey pairs the parent key with likely columns', () => {
  const customers = { id: 'customers', name: 'customers', columns: [{ name: 'id', pk: true }] };
  const orders = { id: 'orders', name: 'orders', columns: [{ name: 'id', pk: true }, { name: 'customer_id' }] };
  assert.deepEqual(suggestForeignKey(orders, customers), [{ parent: 'id', child: 'customer_id' }]);
  const region = { id: 'r', name: 'regions', columns: [{ name: 'country', pk: true }, { name: 'code', pk: true }] };
  const store = { id: 'st', name: 'stores', columns: [{ name: 'country' }, { name: 'region_code' }] };
  assert.deepEqual(suggestForeignKey(store, region), [{ parent: 'country', child: 'country' }, { parent: 'code', child: 'region_code' }]);
  assert.deepEqual(suggestForeignKey(store, customers), [{ parent: 'id', child: null }]);
});

test('data types and primary keys changed in the model: existing tables keep the source in sourceType/sourcePk', async () => {
  const { setColumnEdit } = await import('./proposals.js');
  const model = {
    tables: [
      { id: 's.customers', name: 'customers', columns: [{ name: 'id', type: 'INT', pk: true, nullable: false }, { name: 'email', type: 'STRING', nullable: true }] },
      { id: 's.orders', name: 'orders', columns: [{ name: 'id', type: 'BIGINT', pk: false, nullable: false }, { name: 'customer_id', type: 'INT', nullable: false }] },
    ],
    relationships: [{ id: 'r', name: 'x', from: { table: 's.orders', columns: ['customer_id'] }, to: { table: 's.customers', columns: ['id'] }, inferred: false }],
  };
  const shown = (p, id) => applyProposals(model, { source: 'uc', scope: 's', proposal: p }).model.tables.find((t) => t.id === id);
  let p = validateProposal({});
  p = setColumnEdit(p, { scope: 's', source: 'uc', table: shown(p, 's.customers'), column: 'id', patch: { type: 'bigint' } });
  p = setColumnEdit(p, { scope: 's', source: 'uc', table: shown(p, 's.orders'), column: 'id', patch: { pk: true } });
  assert.deepEqual(p.columnEdits, { 's.customers': { id: { type: 'BIGINT' } }, 's.orders': { id: { pk: true } } }, 'types are kept in their usual spelling');
  p = validateProposal(p);
  const c = shown(p, 's.customers').columns[0];
  assert.deepEqual([c.type, c.sourceType], ['BIGINT', 'INT']);
  const o = shown(p, 's.orders').columns[0];
  assert.deepEqual([o.pk, o.sourcePk], [true, false]);
  // Setting a type back to what the source says clears the edit.
  p = setColumnEdit(p, { scope: 's', source: 'uc', table: shown(p, 's.customers'), column: 'id', patch: { type: 'INT' } });
  assert.deepEqual(Object.keys(p.columnEdits), ['s.orders']);
  p = setColumnEdit(p, { scope: 's', source: 'uc', table: shown(p, 's.customers'), column: 'email', patch: { type: 'string' } });
  assert.deepEqual(Object.keys(p.columnEdits), ['s.orders'], 'the same type in another case is no change');
  assert.throws(() => setColumnEdit(p, { scope: 's', source: 'uc', table: shown(p, 's.orders'), column: 'id', patch: { type: 'nonsense type' } }));
  assert.throws(() => validateProposal({ columnEdits: { 's.x': { a: { type: 'drop table x;' } } } }), /valid data type/);
  assert.deepEqual(retargetContent(p, 's', 't').columnEdits, { 't.orders': { id: { pk: true } } });

  // A proposed entity's column changes in the entity.
  let q = validateProposal({ tables: [{ name: 'lead', columns: [{ name: 'id', type: 'BIGINT', pk: true }, { name: 'code', type: 'STRING', nullable: true }] }] });
  const lead = () => applyProposals(model, { source: 'uc', scope: 's', proposal: q }).model.tables.find((t) => t.id === 's.lead');
  q = setColumnEdit(q, { scope: 's', source: 'uc', table: lead(), column: 'code', patch: { pk: true } });
  q = setColumnEdit(q, { scope: 's', source: 'uc', table: lead(), column: 'code', patch: { type: 'varchar(10)' } });
  assert.deepEqual(q.tables[0].columns[1], { ...q.tables[0].columns[1], pk: true, nullable: false, type: 'VARCHAR(10)' });
  assert.deepEqual(q.columnEdits ?? {}, {}, 'nothing recorded against existing tables');
});

test('code sets linked to attributes: cleaned, applied, and kept in step with renames and removals', async () => {
  const { setCodeSetLink, renameColumn: rc, renameEntity: re } = await import('./proposals.js');
  const model = { tables: [{ id: 's.orders', name: 'orders', columns: [{ name: 'id', type: 'INT', pk: true }, { name: 'status', type: 'STRING' }] }], relationships: [] };
  let p = validateProposal({});
  p = setCodeSetLink(p, 's.orders', 'status', { id: 7, name: 'Order status' });
  p = setCodeSetLink(p, 's.orders', 'id', { id: null, name: ' Planned ' });
  assert.deepEqual(validateProposal(p).codeSets, { 's.orders': { status: { id: 7, name: 'Order status' }, id: { id: null, name: 'Planned' } } });
  assert.deepEqual(validateProposal({ codeSets: { 's.x': { a: { id: 'nope', name: 'X' }, b: { id: 3, name: '' } } } }).codeSets, { 's.x': { a: { id: null, name: 'X' } } });
  const shown = applyProposals(model, { source: 'uc', scope: 's', proposal: p }).model.tables[0];
  assert.deepEqual(shown.columns.map((c) => c.codeSet?.name ?? null), ['Planned', 'Order status']);
  p = setCodeSetLink(p, 's.orders', 'id', null);
  assert.deepEqual(Object.keys(p.codeSets['s.orders']), ['status']);
  assert.deepEqual(retargetContent(p, 's', 't').codeSets, { 't.orders': { status: { id: 7, name: 'Order status' } } });

  // A proposed entity's links follow its renames and go with it.
  let q = validateProposal({ tables: [{ name: 'lead', columns: [{ name: 'id', type: 'BIGINT', pk: true }, { name: 'stage', type: 'STRING' }] }] });
  q = setCodeSetLink(q, 's.lead', 'stage', { id: 2, name: 'Lead stage' });
  q = rc(q, 's', 's.lead', 'stage', 'stage_code');
  q = re(q, 's', 's.lead', 'prospect');
  assert.deepEqual(q.codeSets, { 's.prospect': { stage_code: { id: 2, name: 'Lead stage' } } });
  assert.deepEqual(removeEntity(q, 's', 'prospect').codeSets, {});
});

test('dropEntity lists a removed proposed entity and restoreDropped brings it back', () => {
  const entity = { name: 'request', comment: null, columns: [{ name: 'id', type: 'bigint', nullable: false, pk: true, comment: null }] };
  let p = validateProposal({ tables: [entity], meta: { 'maximo.request': { owner: 'Ops', tags: [] } }, positions: { 'maximo.request': { x: 5, y: 6 } } });
  p = dropEntity(p, 'maximo', 'request', { x: 10, y: 20 });
  assert.equal(p.tables.length, 0);
  assert.equal(p.meta['maximo.request'], undefined);
  assert.deepEqual(p.dropped.map((d) => [d.id, d.kind]), [['maximo.request', 'proposed']]);
  // survives a save and reload
  p = validateProposal(JSON.parse(JSON.stringify(p)));
  assert.equal(p.dropped[0].entity.columns[0].name, 'id');
  assert.deepEqual(p.dropped[0].position, { x: 10, y: 20 });
  const { proposal: back, skipped } = restoreDropped(p, 'maximo.request');
  assert.deepEqual(skipped, []);
  assert.equal(back.tables[0].name, 'request');
  assert.equal(back.meta['maximo.request'].owner, 'Ops');
  assert.deepEqual(back.dropped, []);
});

test('restoreDropped skips a proposed entity whose name has been taken', () => {
  const entity = { name: 'request', columns: [{ name: 'id', type: 'bigint', pk: true }] };
  let p = dropEntity(validateProposal({ tables: [entity] }), 'maximo', 'request');
  p = { ...p, tables: [validateProposal({ tables: [entity] }).tables[0]] };
  const { proposal: back, skipped } = restoreDropped(p, 'maximo.request');
  assert.deepEqual(skipped, ['request']);
  assert.equal(back.tables.length, 1);
  assert.equal(back.dropped.length, 1);
});

test('dropOtherTable lists a removed table from another schema; restoring includes it again', () => {
  let p = validateProposal({ tables: [], included: ['main.hr.staff', 'main.hr.roles'] });
  p = dropOtherTable(p, 'main.hr.staff', 'staff', { x: 1, y: 2 });
  assert.deepEqual(p.included, ['main.hr.roles']);
  assert.deepEqual(p.positions['main.hr.staff'], { x: 1, y: 2 });
  p = validateProposal(JSON.parse(JSON.stringify(p)));
  assert.deepEqual(p.dropped, [{ id: 'main.hr.staff', name: 'staff', kind: 'included' }]);
  const { proposal: back } = restoreDropped(p, ['main.hr.staff']);
  assert.deepEqual(back.included, ['main.hr.roles', 'main.hr.staff']);
  assert.deepEqual(back.dropped, []);
});

test('validateProposal leaves out dropped entries that do not validate', () => {
  const p = validateProposal({ tables: [], dropped: [{ id: 'x.bad', kind: 'proposed', entity: { name: '1bad', columns: [] } }, { kind: 'included' }, { id: 'a.b.c', kind: 'other' }] });
  assert.deepEqual(p.dropped, []);
});
