// Proposed entities: tables designed in the app that don't exist in the source
// yet. They are kept apart from the loaded ERD and merged into it for display,
// and saved with the data model (see server/datamodels.js).
//
// Content shape (what gets saved):
//   {
//     tables: [{ name, comment, columns: [{ name, type, nullable, pk, comment,
//                                           references?: { table, column } }] }],
//     positions: { [tableId]: { x, y } },   the physical view's layout
//     levelPositions: { logical?, conceptual? }   a model level's own layout
//              ({ [tableId]: { x, y } }), once tables are arranged in that
//              level; a level without one uses the physical layout
//     relationships: [{ id, from: { table, column }, to: { table, column },
//                       fromEnd, toEnd, phrase }],      drawn on the diagram
//     foreignKeys: [{ id, from: { table, columns: [] }, to: { table, columns: [] } }]
//              foreign keys defined in the data model, on any table (existing
//              or proposed): `from` holds the key, `to` is what it references
//     columnEdits: { [tableId]: { [column]: { type?, pk? } } }
//              data types and primary key membership changed in the model for
//              columns of existing tables (a proposed entity's are in `tables`)
//     codeSets: { [tableId]: { [column]: { id, name } } }   the reference data
//              code set an attribute's values come from: `id` is the code set's
//              id in the reference data, or null for one not created yet
//     cardinality: { [relationshipId]: { fromEnd, toEnd, phrase } },
//     star: { [tableId]: { role, scd, surrogate, business, grain, identity } },
//     excluded: [tableId],   source tables of this schema left out of the model
//     included: [tableId],   source tables from other schemas added to it
//     dropped: [{ id, name, kind, ... }]   what was removed from the model and
//              can be restored: kind 'included' is a table from another schema,
//              kind 'proposed' a proposed entity, kept with its definition,
//              meta, code sets, derivations, glossary entry and position
//              (source tables of this schema are listed through `excluded`)
//     meta: { [tableId]: { name, description, owner, tags: [], notes, status } },  status: see entityStatus.js
//              name is a proposed business name for the logical and conceptual views
//     anchors: { [relationshipId]: { source?, target? } }   connection points
//              a line's ends were dragged to (React Flow handle ids)
//     groups: [{ id, name, color, members: [tableId] }]   containers drawn
//              around tables; a table is in at most one group
//     packages: [{ id, name, file, importedAt, source }]   SSIS packages imported
//              into the model, with what they contain (see dtsx.js), for reference
//     derivations: { [tableId]: { [column]: { rule, sources: [{ table, column }] } } }
//              columns whose values are computed (e.g. COALESCE(a, b)) and what from
//     glossary: { [tableId]: { entity, columns } }   business glossary entries
//              (see glossary.js)
//   }
// `star` classifies tables for star schema modelling (see star.js).
// `references.table` is a table id from the merged model (existing or
// proposed); each reference becomes a relationship. Drawn relationships and
// cardinality overrides are model annotations: they change how the diagram
// reads, never the source schema. Defined foreign keys are keys of the model:
// they mark their columns as foreign keys, take their cardinality from the
// keys like declared ones, and generated DDL declares them. An end is how many rows of that end's
// table go with one row of the other: 'one' (exactly one), 'zero-one',
// 'one-many' or 'many' (zero or many). `from` is the referencing (child) side.
//
// Used by both the browser and the server, so no browser or Node APIs here.

import { cleanGlossary, moveGlossary, renameGlossaryColumns, setGlossaryAttribute } from './glossary.js';
import { checkType } from './datatypes.js';
import { cleanStatus } from './entityStatus.js';
export const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const TYPE = /^[A-Za-z][A-Za-z0-9_ ]*(\([0-9, ]+\))?(\[\])?$/;
export const LIMITS = {
  tables: 2000, columns: 300, comment: 1000, type: 300, relationships: 5000, phrase: 100,
  included: 2000, description: 2000, notes: 5000, owner: 200, tags: 20, tag: 40, name: 100, groups: 500,
  packages: 200, packageSource: 500_000, rule: 2000, ruleSources: 20, dropped: 500,
  // Per-table settings (cardinality, star roles, notes, anchors, derivations, tables left out).
  perTable: 10_000,
};

// 'none' leaves an end unspecified: no marker is drawn there. 'arrow' draws a
// plain arrowhead instead of a cardinality, for a line that only shows direction.
export const ENDS = ['one', 'zero-one', 'one-many', 'many', 'none', 'arrow'];
export const END_LABELS = {
  one: 'exactly one', 'zero-one': 'zero or one', 'one-many': 'one or many', many: 'zero or many', none: 'unspecified',
  arrow: 'arrow',
};
const isMany = (end) => end === 'many' || end === 'one-many';
const noCardinality = (end) => end === 'none' || end === 'arrow';

/**
 * "N:1", "1:1", "1:N" or "M:N" for a from end and a to end; "?" for an end
 * without a cardinality; "directed" or "unspecified" when neither end has one.
 */
export function cardinalityText(fromEnd, toEnd) {
  if (noCardinality(fromEnd) && noCardinality(toEnd)) return fromEnd === 'arrow' || toEnd === 'arrow' ? 'directed' : 'unspecified';
  if (noCardinality(fromEnd) || noCardinality(toEnd)) {
    const side = (end) => (noCardinality(end) ? '?' : isMany(end) ? 'N' : '1');
    return `${side(fromEnd)}:${side(toEnd)}`;
  }
  if (isMany(fromEnd)) return isMany(toEnd) ? 'M:N' : 'N:1';
  return isMany(toEnd) ? '1:N' : '1:1';
}

export const emptyProposal = () => ({
  tables: [], positions: {}, levelPositions: {}, relationships: [], cardinality: {}, star: {}, excluded: [], included: [], meta: {}, anchors: {},
  groups: [], packages: [], derivations: {}, glossary: {}, dropped: [],
});

export const GROUP_COLORS = ['slate', 'blue', 'green', 'amber', 'rose', 'violet'];

/** The part of the source a data model belongs to: "main.sales", "maximo" or "demo.retail". */
export function scopeName(source, catalog, schema) {
  if (source === 'uc') return catalog && schema ? `${catalog}.${schema}` : null;
  if (source === 'lakebase') return schema || null;
  if (source === 'demo') return 'demo.retail';
  // A blank model isn't tied to a schema: it holds proposed entities only.
  if (source === 'blank') return 'blank';
  return null;
}

/** Table id for a proposed table, matching how the source names its tables. */
export function proposedTableId(scope, name) {
  return `${scope}.${name}`;
}

function scopeParts(source, scope) {
  if (source === 'blank') return {};
  if (source === 'lakebase') return { schema: scope };
  const [catalog, ...rest] = scope.split('.');
  return { catalog, schema: rest.join('.') };
}

class ProposalError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

const str = (v) => (v === undefined || v === null ? '' : String(v)).trim();

/**
 * Checks and normalises proposal content. Throws (status 400) on the first
 * problem, with a message that names the entity and column.
 */
export function validateProposal(content) {
  if (!content || typeof content !== 'object') throw new ProposalError('Model content is missing');
  const tables = Array.isArray(content.tables) ? content.tables : [];
  if (tables.length > LIMITS.tables) throw new ProposalError(`A model can hold at most ${LIMITS.tables} proposed entities`);

  const seenTables = new Set();
  const out = [];
  for (const t of tables) {
    const name = str(t?.name);
    if (!IDENT.test(name)) {
      throw new ProposalError(`"${name}" isn't a valid entity name: use letters, digits and underscores, starting with a letter`);
    }
    if (seenTables.has(name.toLowerCase())) throw new ProposalError(`There is more than one proposed entity called ${name}`);
    seenTables.add(name.toLowerCase());

    const cols = Array.isArray(t.columns) ? t.columns : [];
    if (!cols.length) throw new ProposalError(`${name} needs at least one column`);
    if (cols.length > LIMITS.columns) throw new ProposalError(`${name} has more than ${LIMITS.columns} columns`);
    const seenCols = new Set();
    const columns = cols.map((c) => {
      const cname = str(c?.name);
      if (!IDENT.test(cname)) throw new ProposalError(`${name}: "${cname}" isn't a valid column name`);
      if (seenCols.has(cname.toLowerCase())) throw new ProposalError(`${name} has more than one column called ${cname}`);
      seenCols.add(cname.toLowerCase());
      const type = str(c.type);
      // A simple type name (any dialect), or a Databricks complex type such as ARRAY<STRING>.
      if (!type || type.length > LIMITS.type || !(TYPE.test(type) || (/[<>]/.test(type) && checkType('uc', type).ok))) {
        throw new ProposalError(`${name}.${cname}: "${type}" isn't a valid data type`);
      }
      const pk = Boolean(c.pk);
      const col = {
        name: cname,
        type,
        nullable: pk ? false : c.nullable !== false,
        pk,
        comment: str(c.comment).slice(0, LIMITS.comment) || null,
      };
      if (c.references) {
        const table = str(c.references.table);
        const column = str(c.references.column);
        if (!table || !IDENT.test(column)) throw new ProposalError(`${name}.${cname} has an incomplete reference`);
        col.references = { table, column };
      }
      return col;
    });
    out.push({ name, comment: str(t.comment).slice(0, LIMITS.comment) || null, columns });
  }

  const cleanPositions = (raw) => {
    const out = {};
    for (const [id, p] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
      if (id.length <= 300 && Number.isFinite(p?.x) && Number.isFinite(p?.y)) out[id] = { x: Math.round(p.x), y: Math.round(p.y) };
    }
    return out;
  };
  const positions = cleanPositions(content.positions);
  const levelPositions = {};
  for (const level of LAYOUT_LEVELS) {
    const own = content.levelPositions?.[level];
    if (own && typeof own === 'object') levelPositions[level] = cleanPositions(own);
  }

  const ends = (e, what) => {
    const fromEnd = str(e?.fromEnd);
    const toEnd = str(e?.toEnd);
    if (!ENDS.includes(fromEnd) || !ENDS.includes(toEnd)) throw new ProposalError(`${what} has an unknown cardinality`);
    const phrase = str(e.phrase).slice(0, LIMITS.phrase) || null;
    return { fromEnd, toEnd, phrase };
  };
  const relIn = Array.isArray(content.relationships) ? content.relationships : [];
  if (relIn.length > LIMITS.relationships) throw new ProposalError(`A model can hold at most ${LIMITS.relationships} drawn relationships`);
  const seenRels = new Set();
  const relationships = relIn.map((rel) => {
    const id = str(rel?.id).slice(0, 100);
    if (!id || seenRels.has(id)) throw new ProposalError('A drawn relationship has a missing or repeated id');
    seenRels.add(id);
    const end = (side) => {
      const table = str(rel[side]?.table);
      const column = str(rel[side]?.column);
      if (!table || table.length > 300) throw new ProposalError('A drawn relationship is missing a table');
      if (column && !IDENT.test(column)) throw new ProposalError(`"${column}" isn't a valid column name`);
      return { table, column: column || null };
    };
    return { id, from: end('from'), to: end('to'), ...ends(rel, 'A drawn relationship') };
  });
  const fkIn = Array.isArray(content.foreignKeys) ? content.foreignKeys : [];
  if (fkIn.length > LIMITS.relationships) throw new ProposalError(`A model can hold at most ${LIMITS.relationships} foreign keys`);
  const foreignKeys = fkIn.map((k) => {
    const id = str(k?.id).slice(0, 100);
    if (!id || seenRels.has(id)) throw new ProposalError('A foreign key has a missing or repeated id');
    seenRels.add(id);
    const side = (s) => {
      const table = str(k[s]?.table);
      if (!table || table.length > 300) throw new ProposalError('A foreign key is missing a table');
      const columns = (Array.isArray(k[s]?.columns) ? k[s].columns : []).map(str);
      if (!columns.length || columns.length > 16) throw new ProposalError('A foreign key has between 1 and 16 columns');
      // Source tables' columns can be named anything their platform allows; DDL quotes them.
      for (const c of columns) if (!c || c.length > 200 || /[\u0000-\u001f]/.test(c)) throw new ProposalError(`"${c}" isn't a valid column name`);
      return { table, columns };
    };
    const from = side('from');
    const to = side('to');
    if (from.columns.length !== to.columns.length) throw new ProposalError('A foreign key has as many columns as the key it references');
    if (new Set(from.columns).size !== from.columns.length) throw new ProposalError('A foreign key lists a column twice');
    return { id, from, to };
  });
  const columnEdits = {};
  for (const [id, cols] of Object.entries(content.columnEdits ?? {}).slice(0, LIMITS.perTable)) {
    if (id.length > 300 || !cols || typeof cols !== 'object') continue;
    for (const [column, e] of Object.entries(cols).slice(0, LIMITS.columns)) {
      if (!column || column.length > 200 || /[\u0000-\u001f]/.test(column) || !e || typeof e !== 'object') continue;
      const out = {};
      const type = str(e.type);
      if (type) {
        if (type.length > LIMITS.type || !(TYPE.test(type) || (/[<>]/.test(type) && checkType('uc', type).ok))) {
          throw new ProposalError(`${column}: "${type}" isn't a valid data type`);
        }
        out.type = type;
      }
      if (typeof e.pk === 'boolean') out.pk = e.pk;
      if (Object.keys(out).length) (columnEdits[id] ??= {})[column] = out;
    }
  }
  const codeSets = cleanCodeSets(content.codeSets);
  const cardinality = {};
  for (const [id, e] of Object.entries(content.cardinality ?? {}).slice(0, LIMITS.perTable)) {
    if (id.length <= 300) cardinality[id] = ends(e, `Relationship ${id}`);
  }
  const star = {};
  for (const [id, a] of Object.entries(content.star ?? {}).slice(0, LIMITS.perTable)) {
    if (id.length > 300 || !a) continue;
    const role = str(a.role);
    if (!['fact', 'dimension', 'bridge'].includes(role)) continue;
    const ident = (v) => {
      const c = str(v);
      if (c && !IDENT.test(c)) throw new ProposalError(`"${c}" isn't a valid column name`);
      return c || null;
    };
    star[id] = {
      role,
      scd: role === 'dimension' && Number(a.scd) === 2 ? 2 : role === 'dimension' ? 1 : null,
      surrogate: role === 'dimension' ? ident(a.surrogate) : null,
      business: role === 'dimension' ? [...new Set((Array.isArray(a.business) ? a.business : []).map(ident).filter(Boolean))].slice(0, 20) : [],
      grain: str(a.grain).slice(0, 300) || null,
      identity: a.identity !== false,
    };
  }
  // Source tables left out of this model. Only the model changes: the table and its data stay.
  const excluded = [...new Set((Array.isArray(content.excluded) ? content.excluded : []).map(str).filter((id) => id && id.length <= 300))]
    .slice(0, LIMITS.perTable);
  const included = [...new Set((Array.isArray(content.included) ? content.included : []).map(str).filter((id) => id && id.length <= 300))];
  if (included.length > LIMITS.included) throw new ProposalError(`A model can hold at most ${LIMITS.included} tables from other schemas`);
  const meta = {};
  for (const [id, m] of Object.entries(content.meta ?? {}).slice(0, LIMITS.perTable)) {
    if (id.length <= 300) {
      const clean = cleanMeta(m);
      if (clean) meta[id] = clean;
    }
  }
  const anchors = {};
  for (const [id, a] of Object.entries(content.anchors ?? {}).slice(0, LIMITS.perTable)) {
    const handle = (v) => (typeof v === 'string' && v && v.length <= 100 ? v : undefined);
    const clean = { source: handle(a?.source), target: handle(a?.target) };
    if (id.length <= 300 && (clean.source || clean.target)) anchors[id] = JSON.parse(JSON.stringify(clean));
  }
  const groupsIn = Array.isArray(content.groups) ? content.groups : [];
  if (groupsIn.length > LIMITS.groups) throw new ProposalError(`A model can hold at most ${LIMITS.groups} groups`);
  const seenGroups = new Set();
  const grouped = new Set();
  const groups = groupsIn.map((g) => {
    const id = str(g?.id).slice(0, 50);
    if (!id || seenGroups.has(id)) throw new ProposalError('A group has a missing or repeated id');
    seenGroups.add(id);
    // A table belongs to the first group that lists it.
    const members = [...new Set((Array.isArray(g.members) ? g.members : []).map(str))]
      .filter((m) => m && m.length <= 300 && !grouped.has(m));
    members.forEach((m) => grouped.add(m));
    return {
      id,
      name: str(g.name).slice(0, LIMITS.name) || 'Group',
      color: GROUP_COLORS.includes(g.color) ? g.color : GROUP_COLORS[0],
      members,
    };
  });
  const packagesIn = Array.isArray(content.packages) ? content.packages : [];
  if (packagesIn.length > LIMITS.packages) throw new ProposalError(`A model can keep at most ${LIMITS.packages} SSIS packages`);
  const packages = packagesIn.map((pk) => {
    const name = str(pk?.name).slice(0, 200) || 'Package';
    const source = pk?.source && typeof pk.source === 'object' && !Array.isArray(pk.source) ? pk.source : null;
    if (source && JSON.stringify(source).length > LIMITS.packageSource) {
      throw new ProposalError(`The source of package ${name} is too large to keep with the model`);
    }
    return { id: str(pk?.id).slice(0, 50) || name, name, file: str(pk?.file).slice(0, 300) || null, importedAt: str(pk?.importedAt).slice(0, 40) || null, source };
  });
  const derivations = {};
  for (const [tableId, cols] of Object.entries(content.derivations ?? {}).slice(0, LIMITS.perTable)) {
    if (tableId.length > 300 || !cols || typeof cols !== 'object') continue;
    for (const [column, d] of Object.entries(cols).slice(0, LIMITS.columns)) {
      const clean = cleanDerivation(d);
      if (column.length <= 200 && clean) (derivations[tableId] ??= {})[column] = clean;
    }
  }
  const glossary = cleanGlossary(content.glossary);
  const dropped = cleanDropped(content.dropped);
  return { tables: out, positions, levelPositions, relationships, foreignKeys, columnEdits, codeSets, cardinality, star, excluded, included, meta, anchors, groups, packages, derivations, glossary, dropped };
}

// The removed-and-restorable list. An entry that doesn't validate is left out
// rather than failing the whole model: it only matters if someone restores it.
function cleanDropped(raw) {
  const out = [];
  const seen = new Set();
  for (const d of (Array.isArray(raw) ? raw : []).slice(-LIMITS.dropped)) {
    const id = str(d?.id);
    if (!id || id.length > 300 || seen.has(id)) continue;
    if (d.kind === 'included') {
      seen.add(id);
      out.push({ id, name: str(d.name).slice(0, 300) || id.split('.').pop(), kind: 'included' });
    } else if (d.kind === 'proposed') {
      try {
        const v = validateProposal({
          tables: [d.entity],
          meta: d.meta ? { [id]: d.meta } : {},
          codeSets: d.codeSets ? { [id]: d.codeSets } : {},
          derivations: d.derivations ? { [id]: d.derivations } : {},
          glossary: d.glossary ? { [id]: d.glossary } : {},
          positions: d.position ? { [id]: d.position } : {},
        });
        const entity = v.tables[0];
        if (!entity) continue;
        seen.add(id);
        out.push(JSON.parse(JSON.stringify({
          id, name: entity.name, kind: 'proposed', entity,
          meta: v.meta[id], codeSets: v.codeSets[id], derivations: v.derivations[id], glossary: v.glossary[id], position: v.positions[id],
        })));
      } catch {
        // skip an entry that no longer validates
      }
    }
  }
  return out;
}

/** Removes a table from another schema from the model, listing it under "Removed from model". */
export function dropOtherTable(proposal, id, name, position = null) {
  const dropped = (proposal.dropped ?? []).filter((d) => d.id !== id);
  return {
    ...removeOtherTable(proposal, id),
    ...(position && { positions: { ...proposal.positions, [id]: { ...position } } }),
    dropped: [...dropped, { id, name, kind: 'included' }].slice(-LIMITS.dropped),
  };
}

/**
 * Removes a proposed entity from the model (see removeEntity), keeping its
 * definition under "Removed from model" so it can be restored. References to it
 * from other entities are removed and don't come back.
 */
export function dropEntity(proposal, scope, name, position = null) {
  const id = proposedTableId(scope, name);
  const entity = proposal.tables.find((t) => t.name === name);
  const next = removeEntity(proposal, scope, name);
  if (!entity) return next;
  const entry = JSON.parse(JSON.stringify({
    id, name, kind: 'proposed', entity,
    meta: proposal.meta?.[id], codeSets: proposal.codeSets?.[id], derivations: proposal.derivations?.[id],
    glossary: proposal.glossary?.[id], position: position ?? proposal.positions?.[id],
  }));
  return { ...next, dropped: [...(proposal.dropped ?? []).filter((d) => d.id !== id), entry].slice(-LIMITS.dropped) };
}

/**
 * Brings back entries of `dropped` by id. Returns { proposal, skipped } where
 * skipped names proposed entities not restored because another entity has
 * taken their name since.
 */
export function restoreDropped(proposal, ids) {
  const back = new Set([ids].flat());
  let next = proposal;
  const skipped = [];
  const kept = [];
  for (const d of proposal.dropped ?? []) {
    if (!back.has(d.id)) {
      kept.push(d);
      continue;
    }
    if (d.kind === 'included') {
      next = addOtherTable(next, d.id);
    } else if (d.kind === 'proposed') {
      if (next.tables.some((t) => t.name.toLowerCase() === d.name.toLowerCase())) {
        skipped.push(d.name);
        kept.push(d);
        continue;
      }
      const put = (key, value) => (value ? { [key]: { ...(next[key] ?? {}), [d.id]: value } } : {});
      next = {
        ...next,
        tables: [...next.tables, d.entity],
        ...put('meta', d.meta), ...put('codeSets', d.codeSets), ...put('derivations', d.derivations),
        ...put('glossary', d.glossary), ...put('positions', d.position),
      };
    }
  }
  return { proposal: { ...next, dropped: kept }, skipped };
}

/** Model levels that can have a layout of their own (physical's is `positions`). */
export const LAYOUT_LEVELS = ['logical', 'conceptual'];

/** Moves (or with `to` null, drops) a table's place in every level's own layout. */
export function moveLevelPositions(levelPositions, from, to) {
  const out = {};
  for (const [level, positions] of Object.entries(levelPositions ?? {})) {
    if (!positions?.[from] || from === to) {
      out[level] = positions;
      continue;
    }
    const next = { ...positions };
    if (to) next[to] = next[from];
    delete next[from];
    out[level] = next;
  }
  return out;
}

/** A derivation trimmed to the limits; null when it has no rule. */
function cleanDerivation(d) {
  const rule = str(d?.rule).slice(0, LIMITS.rule);
  if (!rule) return null;
  const sources = (Array.isArray(d.sources) ? d.sources : [])
    .map((x) => ({ table: str(x?.table).slice(0, 300), column: str(x?.column).slice(0, 200) }))
    .filter((x) => x.table && x.column)
    .slice(0, LIMITS.ruleSources);
  return { rule, sources };
}

/** Marks a column as derived ({ rule, sources }), or not (null). */
export function setDerivation(proposal, tableId, column, derivation) {
  const derivations = { ...(proposal.derivations ?? {}) };
  const cols = { ...(derivations[tableId] ?? {}) };
  const clean = derivation ? cleanDerivation(derivation) : null;
  if (clean) cols[column] = clean;
  else delete cols[column];
  if (Object.keys(cols).length) derivations[tableId] = cols;
  else delete derivations[tableId];
  return { ...proposal, derivations };
}

/**
 * Keeps a table's derivations in step with column renames and removals made in
 * the entity editor (as renameStarColumns does for star annotations).
 */
export function renameDerivedColumns(derivations, id, renames, remaining) {
  const cols = derivations?.[id];
  if (!cols) return derivations;
  const next = {};
  for (const [col, d] of Object.entries(cols)) {
    const name = renames[col] ?? col;
    if (remaining.has(name)) next[name] = d;
  }
  const out = { ...derivations };
  if (Object.keys(next).length) out[id] = next;
  else delete out[id];
  return out;
}

/** Moves a table's derivations, and sources that point at it, to a new id. */
function moveDerivations(derivations = {}, oldId, newId) {
  return Object.fromEntries(
    Object.entries(derivations).map(([id, cols]) => [
      id === oldId ? newId : id,
      Object.fromEntries(
        Object.entries(cols).map(([c, d]) => [c, { ...d, sources: d.sources.map((x) => (x.table === oldId ? { ...x, table: newId } : x)) }]),
      ),
    ]),
  );
}

/** A new group of tables, taking them out of any group they were in. */
export function addGroup(proposal, { id, name, color, members }) {
  const taken = new Set(members);
  const groups = (proposal.groups ?? []).map((g) => ({ ...g, members: g.members.filter((m) => !taken.has(m)) }));
  const used = new Set(groups.map((g) => g.color));
  const fresh = GROUP_COLORS.find((c) => !used.has(c)) ?? GROUP_COLORS[groups.length % GROUP_COLORS.length];
  return { ...proposal, groups: [...groups, { id, name, color: color ?? fresh, members: [...taken] }] };
}

/** Renames or recolours a group. */
export function updateGroup(proposal, id, patch) {
  return { ...proposal, groups: (proposal.groups ?? []).map((g) => (g.id === id ? { ...g, ...patch, id: g.id, members: g.members } : g)) };
}

/** Removes a group; its tables stay on the diagram. */
export function deleteGroup(proposal, id) {
  return { ...proposal, groups: (proposal.groups ?? []).filter((g) => g.id !== id) };
}

/** Puts a table in a group (null: in none). */
export function setTableGroup(proposal, tableId, groupId) {
  return {
    ...proposal,
    groups: (proposal.groups ?? []).map((g) => {
      const members = g.members.filter((m) => m !== tableId);
      return { ...g, members: g.id === groupId ? [...members, tableId] : members };
    }),
  };
}

/**
 * Pins one or both ends of a relationship line to a connection point (a React
 * Flow handle id); `null` lets that end choose its side again.
 */
export function setAnchor(proposal, relId, ends) {
  const next = { ...(proposal.anchors?.[relId] ?? {}), ...ends };
  for (const k of ['source', 'target']) if (!next[k]) delete next[k];
  const anchors = { ...(proposal.anchors ?? {}) };
  if (next.source || next.target) anchors[relId] = next;
  else delete anchors[relId];
  return { ...proposal, anchors };
}

/** An entity's model metadata, trimmed to the limits; null when it says nothing. */
export function cleanMeta(m) {
  if (!m || typeof m !== 'object') return null;
  const tags = [...new Set((Array.isArray(m.tags) ? m.tags : String(m.tags ?? '').split(','))
    .map((t) => str(t).slice(0, LIMITS.tag))
    .filter(Boolean))].slice(0, LIMITS.tags);
  const out = {
    name: str(m.name).slice(0, LIMITS.name) || null,
    description: str(m.description).slice(0, LIMITS.description) || null,
    owner: str(m.owner).slice(0, LIMITS.owner) || null,
    tags,
    notes: str(m.notes).slice(0, LIMITS.notes) || null,
    status: cleanStatus(m.status),
  };
  return out.name || out.description || out.owner || out.tags.length || out.notes || out.status ? out : null;
}

/**
 * Sets an entity's model metadata. A proposed entity's description is its
 * comment, which also goes into its DDL.
 */
export function setMeta(proposal, scope, id, patch) {
  const proposed = proposal.tables.find((t) => proposedTableId(scope, t.name) === id);
  const next = cleanMeta({ ...(proposal.meta?.[id] ?? {}), ...patch, ...(proposed && { description: null }) });
  const meta = { ...(proposal.meta ?? {}) };
  if (next) meta[id] = next;
  else delete meta[id];
  const tables = proposed && 'description' in patch
    ? proposal.tables.map((t) => (t === proposed ? { ...t, comment: str(patch.description).slice(0, LIMITS.comment) || null } : t))
    : proposal.tables;
  return { ...proposal, tables, meta };
}

/** The schema part of a table id: "main.sales" for "main.sales.orders", "maximo" for "maximo.asset". */
export const tableScope = (id) => id.slice(0, id.lastIndexOf('.'));

/** Adds a table from another schema to the model, or takes it out again. */
export function addOtherTable(proposal, id) {
  const included = proposal.included ?? [];
  return included.includes(id) ? proposal : { ...proposal, included: [...included, id] };
}

export function removeOtherTable(proposal, id) {
  return { ...proposal, included: (proposal.included ?? []).filter((x) => x !== id) };
}

/**
 * Adds the model's tables from other schemas to the loaded schema's ERD.
 * `others` maps a scope to that schema's loaded ERD. An included table takes
 * the place of the external stub drawn for it, and brings the relationships
 * between it and any table already shown. Returns { model, missing } where
 * missing lists included ids whose schema is loaded but has no such table.
 */
export function addIncludedTables(model, included = [], others = new Map()) {
  if (!model || !included.length) return { model, missing: [] };
  const ids = new Set(included);
  const found = [];
  const missing = [];
  const rels = [];
  for (const id of included) {
    const other = others.get(tableScope(id));
    if (!other) continue;
    const t = other.tables.find((x) => x.id === id && !x.external);
    if (!t) {
      missing.push(id);
      continue;
    }
    found.push({ ...t, included: true, home: tableScope(id) });
    rels.push(...other.relationships.filter((r) => r.from.table === id || r.to.table === id));
  }
  if (!found.length) return { model, missing };
  const foundIds = new Set(found.map((t) => t.id));
  const tables = [...model.tables.filter((t) => !foundIds.has(t.id)), ...found];
  const present = new Set(tables.map((t) => t.id));
  const seen = new Set(model.relationships.map((r) => r.id));
  const relationships = [...model.relationships];
  for (const r of rels) {
    if (seen.has(r.id) || !present.has(r.from.table) || !present.has(r.to.table)) continue;
    // Only between tables that are really on the diagram, not other schemas' stubs.
    if (!ids.has(r.from.table) && !ids.has(r.to.table)) continue;
    seen.add(r.id);
    relationships.push(r);
  }
  return { model: { ...model, tables, relationships }, missing };
}

/**
 * Merges proposed entities into a loaded ERD model.
 * Returns { model, built, broken }:
 *   built   names of proposed entities that now exist in the source (not drawn
 *           twice; the real table is shown instead)
 *   broken  "table.column → target" references whose target no longer exists
 */
export function applyProposals(model, { source, scope, proposal }) {
  const empty = !proposal?.tables?.length && !proposal?.relationships?.length && !Object.keys(proposal?.cardinality ?? {}).length
    && !proposal?.excluded?.length && !proposal?.foreignKeys?.length && !Object.keys(proposal?.columnEdits ?? {}).length
    && !Object.keys(proposal?.codeSets ?? {}).length;
  if (!model || !scope || empty) return { model, built: [], broken: [], removed: [] };
  const { model: kept, removed } = excludeTables(model, proposal.excluded);
  model = withColumnEdits(kept, proposal.columnEdits);
  const existing = new Set(model.tables.filter((t) => !t.external).map((t) => t.id));
  const built = [];
  const added = [];
  for (const t of proposal.tables ?? []) {
    const id = proposedTableId(scope, t.name);
    if (existing.has(id)) {
      built.push(t.name);
      continue;
    }
    added.push({
      id,
      name: t.name,
      ...scopeParts(source, scope),
      type: 'PROPOSED',
      comment: t.comment,
      proposed: true,
      columns: t.columns.map((c) => ({
        name: c.name,
        type: c.type,
        nullable: c.nullable,
        comment: c.comment ?? null,
        pk: c.pk,
        fk: Boolean(c.references),
        references: c.references,
      })),
    });
  }

  // Drop external stubs that a proposed entity now stands in for.
  const addedIds = new Set(added.map((t) => t.id));
  let tables = [...model.tables.filter((t) => !addedIds.has(t.id)), ...added];
  const columnsOf = new Map(tables.map((t) => [t.id, new Set(t.columns.map((c) => c.name))]));

  const broken = [];
  const removedIds = new Set(removed.map((t) => t.id));
  const relationships = [...model.relationships];
  for (const t of added) {
    for (const c of t.columns) {
      if (!c.references) continue;
      const { table, column } = c.references;
      if (removedIds.has(table)) continue;
      if (!columnsOf.get(table)?.has(column)) {
        broken.push(`${t.name}.${c.name} → ${table}.${column}`);
        continue;
      }
      relationships.push({
        id: `${t.id}:proposed:${c.name}`,
        name: `fk_${t.name}_${c.name}`,
        from: { table: t.id, columns: [c.name] },
        to: { table, columns: [column] },
        inferred: false,
        proposed: true,
      });
    }
  }

  // Relationships drawn on the diagram. A column that has gone is dropped, so
  // the relationship stays between the tables.
  const label = (id) => tables.find((t) => t.id === id)?.name ?? id;
  for (const d of proposal.relationships ?? []) {
    if (removedIds.has(d.from.table) || removedIds.has(d.to.table)) continue;
    if (!columnsOf.has(d.from.table) || !columnsOf.has(d.to.table)) {
      broken.push(`${label(d.from.table)} → ${label(d.to.table)} (drawn)`);
      continue;
    }
    const cols = (side) => (side.column && columnsOf.get(side.table).has(side.column) ? [side.column] : []);
    relationships.push({
      id: d.id,
      name: d.phrase ?? `${label(d.from.table)} → ${label(d.to.table)}`,
      from: { table: d.from.table, columns: cols(d.from) },
      to: { table: d.to.table, columns: cols(d.to) },
      inferred: false,
      drawn: true,
      override: { fromEnd: d.fromEnd, toEnd: d.toEnd },
      phrase: d.phrase,
    });
  }

  // Foreign keys defined in the model. One the source already declares is left
  // to the source; one that inference guessed is replaced by the defined key.
  const fkColumns = new Map();
  const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  for (const k of proposal.foreignKeys ?? []) {
    if (removedIds.has(k.from.table) || removedIds.has(k.to.table)) continue;
    const has = (side) => columnsOf.has(side.table) && side.columns.every((c) => columnsOf.get(side.table).has(c));
    if (!has(k.from) || !has(k.to)) {
      broken.push(`${label(k.from.table)} (${k.from.columns.join(', ')}) → ${label(k.to.table)} (${k.to.columns.join(', ')})`);
      continue;
    }
    const same = relationships.findIndex(
      (r) => !r.drawn && r.from.table === k.from.table && r.to.table === k.to.table && sameList(r.from.columns, k.from.columns),
    );
    if (same >= 0 && !relationships[same].inferred) continue;
    if (same >= 0) relationships.splice(same, 1);
    relationships.push({
      id: k.id,
      name: `fk_${label(k.from.table)}_${k.from.columns.join('_')}`,
      from: { table: k.from.table, columns: [...k.from.columns] },
      to: { table: k.to.table, columns: [...k.to.columns] },
      inferred: false,
      defined: true,
    });
    if (!fkColumns.has(k.from.table)) fkColumns.set(k.from.table, new Set());
    k.from.columns.forEach((c) => fkColumns.get(k.from.table).add(c));
  }
  // Code sets linked to attributes.
  const links = proposal.codeSets ?? {};
  if (Object.keys(links).length) {
    tables = tables.map((t) =>
      links[t.id] ? { ...t, columns: t.columns.map((c) => (links[t.id][c.name] ? { ...c, codeSet: links[t.id][c.name] } : c)) } : t,
    );
  }
  if (fkColumns.size) {
    tables = tables.map((t) =>
      fkColumns.has(t.id) ? { ...t, columns: t.columns.map((c) => (fkColumns.get(t.id).has(c.name) ? { ...c, fk: true } : c)) } : t,
    );
  }

  // Cardinality set on the diagram wins over what the keys imply.
  const overrides = proposal.cardinality ?? {};
  const withOverrides = relationships.map((rel) =>
    overrides[rel.id]
      ? { ...rel, override: { fromEnd: overrides[rel.id].fromEnd, toEnd: overrides[rel.id].toEnd }, phrase: overrides[rel.id].phrase }
      : rel,
  );
  return { model: { ...model, tables, relationships: withOverrides }, built, broken, removed };
}

/** Code set links, trimmed: { [tableId]: { [column]: { id: number | null, name } } }. */
function cleanCodeSets(input) {
  const out = {};
  for (const [id, cols] of Object.entries(input && typeof input === 'object' ? input : {}).slice(0, LIMITS.perTable)) {
    if (id.length > 300 || !cols || typeof cols !== 'object') continue;
    for (const [column, link] of Object.entries(cols).slice(0, LIMITS.columns)) {
      if (!column || column.length > 200 || /[\u0000-\u001f]/.test(column) || !link || typeof link !== 'object') continue;
      const name = str(link.name).slice(0, 200);
      if (!name) continue;
      const n = Number(link.id);
      (out[id] ??= {})[column] = { id: Number.isInteger(n) && n > 0 ? n : null, name };
    }
  }
  return out;
}

/**
 * Links an attribute to a reference data code set ({ id, name }; id null for
 * one not created yet), or unlinks it (null).
 */
export function setCodeSetLink(proposal, tableId, column, link) {
  const codeSets = { ...(proposal.codeSets ?? {}) };
  const cols = { ...(codeSets[tableId] ?? {}) };
  const name = str(link?.name);
  if (name) cols[column] = { id: link.id ?? null, name };
  else delete cols[column];
  if (Object.keys(cols).length) codeSets[tableId] = cols;
  else delete codeSets[tableId];
  return { ...proposal, codeSets: cleanCodeSets(codeSets) };
}

/**
 * Applies data types and primary keys changed in the model to existing
 * tables. A changed column keeps what the source says in `sourceType` or
 * `sourcePk`, so it can be shown and undone.
 */
function withColumnEdits(model, edits = {}) {
  if (!Object.keys(edits ?? {}).length) return model;
  const tables = model.tables.map((t) => {
    const e = edits[t.id];
    if (!e || t.proposed) return t;
    return {
      ...t,
      columns: t.columns.map((c) => {
        const x = e[c.name];
        if (!x) return c;
        const out = { ...c };
        if (x.type && x.type.toLowerCase() !== String(c.type).toLowerCase()) Object.assign(out, { type: x.type, displayType: undefined, sourceType: c.type });
        if (typeof x.pk === 'boolean' && x.pk !== Boolean(c.pk)) Object.assign(out, { pk: x.pk, sourcePk: Boolean(c.pk) });
        return out;
      }),
    };
  });
  return { ...model, tables };
}

/**
 * Changes a column's data type (`{ type }`) or whether it is part of the
 * primary key (`{ pk }`). A proposed entity's column changes in the entity
 * itself; an existing table's is recorded in `columnEdits`, and setting it
 * back to what the source says clears the edit. `table` is the table as shown
 * (from applyProposals). A bad type throws.
 */
export function setColumnEdit(proposal, { scope, source, table, column, patch }) {
  const col = table.columns.find((c) => c.name === column);
  if (!col) throw new ProposalError(`${table.name} has no column called ${column}`);
  let type;
  if (patch.type !== undefined) {
    const checked = checkType(source, patch.type);
    if (!checked.ok) throw new ProposalError(checked.error);
    type = checked.type;
  }
  if (table.proposed) {
    let next = type !== undefined ? setColumnType(proposal, scope, source, table.id, column, type) : proposal;
    if (typeof patch.pk === 'boolean') {
      const tables = next.tables.map((t) =>
        proposedTableId(scope, t.name) === table.id
          ? { ...t, columns: t.columns.map((c) => (c.name === column ? { ...c, pk: patch.pk, nullable: patch.pk ? false : c.nullable } : c)) }
          : t,
      );
      next = validateProposal({ ...next, tables });
    }
    return next;
  }
  if (table.external) throw new ProposalError(`${table.name} is in another schema; add it to the model to change it.`);
  const edits = { ...(proposal.columnEdits ?? {}) };
  const forTable = { ...(edits[table.id] ?? {}) };
  const edit = { ...(forTable[column] ?? {}) };
  if (type !== undefined) {
    // The same type in another case is no change (bigint, BIGINT).
    if (type.toLowerCase() === (col.sourceType ?? col.type).toLowerCase()) delete edit.type;
    else edit.type = type;
  }
  if (typeof patch.pk === 'boolean') {
    const original = col.sourcePk ?? Boolean(col.pk);
    if (patch.pk === original) delete edit.pk;
    else edit.pk = patch.pk;
  }
  if (Object.keys(edit).length) forTable[column] = edit;
  else delete forTable[column];
  if (Object.keys(forTable).length) edits[table.id] = forTable;
  else delete edits[table.id];
  return { ...proposal, columnEdits: edits };
}

/**
 * Leaves the excluded source tables out of a loaded model, with their
 * relationships and any external table that only they referenced.
 * Returns { model, removed: [{ id, name }] } for the tables that were there.
 */
function excludeTables(model, excluded = []) {
  const ids = new Set(excluded);
  const removed = model.tables.filter((t) => ids.has(t.id) && !t.external).map((t) => ({ id: t.id, name: t.name }));
  if (!removed.length) return { model, removed };
  const gone = new Set(removed.map((t) => t.id));
  const relationships = model.relationships.filter((r) => !gone.has(r.from.table) && !gone.has(r.to.table));
  const linked = new Set(relationships.flatMap((r) => [r.from.table, r.to.table]));
  const tables = model.tables.filter((t) => !gone.has(t.id) && (!t.external || linked.has(t.id)));
  return { model: { ...model, tables, relationships }, removed };
}

/**
 * Leaves a source table out of the model, or puts it back. Its layout, star
 * annotation, cardinality and drawn relationships are kept, so putting it back
 * restores it as it was.
 */
export function excludeTable(proposal, id) {
  const excluded = proposal.excluded ?? [];
  return excluded.includes(id) ? proposal : { ...proposal, excluded: [...excluded, id] };
}

export function includeTable(proposal, ids) {
  const back = new Set([ids].flat());
  return { ...proposal, excluded: (proposal.excluded ?? []).filter((id) => !back.has(id)) };
}

/** Sets the cardinality (and phrase) of a relationship: a drawn one in place, any other as an override. */
export function setCardinality(proposal, rel, { fromEnd, toEnd, phrase = null }) {
  if (rel.drawn) {
    return {
      ...proposal,
      relationships: proposal.relationships.map((d) => (d.id === rel.id ? { ...d, fromEnd, toEnd, phrase } : d)),
    };
  }
  return { ...proposal, cardinality: { ...proposal.cardinality, [rel.id]: { fromEnd, toEnd, phrase } } };
}

/** Removes a drawn relationship, or an override so the keys decide again. */
export function clearRelationship(proposal, rel) {
  if (rel.drawn) {
    return { ...setAnchor(proposal, rel.id, { source: null, target: null }), relationships: proposal.relationships.filter((d) => d.id !== rel.id) };
  }
  const cardinality = { ...proposal.cardinality };
  delete cardinality[rel.id];
  return { ...proposal, cardinality };
}

/** Adds a foreign key defined in the model: { id, from: { table, columns }, to: { table, columns } }. */
export function addForeignKey(proposal, key) {
  return { ...proposal, foreignKeys: [...(proposal.foreignKeys ?? []), key] };
}

/** Removes a defined foreign key, with its cardinality override and pinned connection points. */
export function removeForeignKey(proposal, id) {
  const cardinality = { ...(proposal.cardinality ?? {}) };
  delete cardinality[id];
  return { ...setAnchor(proposal, id, { source: null, target: null }), cardinality, foreignKeys: (proposal.foreignKeys ?? []).filter((k) => k.id !== id) };
}

/**
 * Turns a relationship drawn between two tables into a foreign key. Its pinned
 * connection points carry over, and so does its line text (with the ends it
 * was drawn with); otherwise the keys decide the cardinality.
 */
export function drawnToForeignKey(proposal, drawnId, key) {
  const drawn = (proposal.relationships ?? []).find((d) => d.id === drawnId);
  const anchors = { ...(proposal.anchors ?? {}) };
  if (anchors[drawnId]) anchors[key.id] = anchors[drawnId];
  delete anchors[drawnId];
  const cardinality = { ...(proposal.cardinality ?? {}) };
  if (drawn?.phrase) {
    // Drawn from the referenced table, the ends swap with the direction.
    const reversed = drawn.from.table !== key.from.table;
    cardinality[key.id] = { fromEnd: reversed ? drawn.toEnd : drawn.fromEnd, toEnd: reversed ? drawn.fromEnd : drawn.toEnd, phrase: drawn.phrase };
  }
  return {
    ...proposal,
    anchors,
    cardinality,
    relationships: (proposal.relationships ?? []).filter((d) => d.id !== drawnId),
    foreignKeys: [...(proposal.foreignKeys ?? []), key],
  };
}

/** Keeps defined foreign keys in step with column renames made in the entity editor. */
export function renameForeignKeyColumns(foreignKeys, id, renames) {
  if (!foreignKeys?.length) return foreignKeys;
  const side = (s) => (s.table === id ? { ...s, columns: s.columns.map((c) => renames[c] ?? c) } : s);
  return foreignKeys.map((k) => ({ ...k, from: side(k.from), to: side(k.to) }));
}

/**
 * The columns a new foreign key from `child` to `parent` would pair up: the
 * parent's primary key (or `parentColumns` when it has none, or to pick
 * others), each with the child column that looks like it holds it: the same
 * name, then <parent>_<column>, then <singular parent>_id for an id key.
 * Returns [{ parent, child }] with child null where nothing matches.
 */
export function suggestForeignKey(child, parent, parentColumns = null) {
  const keys = parentColumns ?? parent.columns.filter((c) => c.pk).map((c) => c.name);
  const names = new Map(child.columns.map((c) => [c.name.toLowerCase(), c.name]));
  const singular = parent.name.toLowerCase().replace(/ies$/, 'y').replace(/(ss|x|ch|sh)es$/, '$1').replace(/s$/, '');
  const used = new Set();
  return keys.map((k) => {
    const lk = k.toLowerCase();
    const candidates = [
      `${singular}_${lk}`, `${parent.name.toLowerCase()}_${lk}`,
      ...(lk === 'id' ? [`${singular}id`] : []),
      ...(child.id !== parent.id ? [lk] : []),
    ];
    const hit = candidates.map((n) => names.get(n)).find((n) => n && !used.has(n)) ?? null;
    if (hit) used.add(hit);
    return { parent: k, child: hit };
  });
}

/** Columns another entity can reference: primary keys, or every column when a table has none. */
export function referenceTargets(model, excludeId) {
  const out = [];
  for (const t of model?.tables ?? []) {
    if (t.id === excludeId) continue;
    const pk = t.columns.filter((c) => c.pk);
    for (const c of pk.length ? pk : t.columns) {
      out.push({ table: t.id, tableName: t.name, column: c.name, type: c.type, proposed: Boolean(t.proposed), home: t.included || t.external ? tableScope(t.id) : null });
    }
  }
  return out;
}

/**
 * Removes a proposed entity and every reference to it from other proposed
 * entities. `keepReferences` is for an entity that has since been built: the
 * real table now answers those references.
 */
export function removeEntity(proposal, scope, name, { keepReferences = false } = {}) {
  const id = proposedTableId(scope, name);
  const tables = proposal.tables
    .filter((t) => t.name !== name)
    .map((t) =>
      keepReferences
        ? t
        : { ...t, columns: t.columns.map((c) => (c.references?.table === id ? { ...c, references: undefined } : c)) },
    );
  const positions = { ...proposal.positions };
  delete positions[id];
  const levelPositions = moveLevelPositions(proposal.levelPositions, id, null);
  const relationships = (proposal.relationships ?? []).filter(
    (d) => keepReferences || (d.from.table !== id && d.to.table !== id),
  );
  const foreignKeys = (proposal.foreignKeys ?? []).filter(
    (k) => keepReferences || (k.from.table !== id && k.to.table !== id),
  );
  const cardinality = Object.fromEntries(
    Object.entries(proposal.cardinality ?? {}).filter(([relId]) => keepReferences || !relId.startsWith(`${id}:proposed:`)),
  );
  const star = { ...(proposal.star ?? {}) };
  if (!keepReferences) delete star[id];
  const meta = { ...(proposal.meta ?? {}) };
  if (!keepReferences) delete meta[id];
  const groups = keepReferences ? proposal.groups : (proposal.groups ?? []).map((g) => ({ ...g, members: g.members.filter((m) => m !== id) }));
  const derivations = { ...(proposal.derivations ?? {}) };
  if (!keepReferences) delete derivations[id];
  const codeSets = { ...(proposal.codeSets ?? {}) };
  if (!keepReferences) delete codeSets[id];
  const glossary = keepReferences ? proposal.glossary : moveGlossary(proposal.glossary, id, null);
  return { ...proposal, tables, positions, levelPositions, relationships, foreignKeys, cardinality, star, meta, groups, derivations, codeSets, glossary };
}

/** Adds or replaces (by its previous name) a proposed entity, renaming references to it. */
export function upsertEntity(proposal, scope, entity, previousName = null) {
  const oldId = previousName && proposedTableId(scope, previousName);
  const newId = proposedTableId(scope, entity.name);
  const renamed = oldId && oldId !== newId;
  const retarget = (t) =>
    renamed
      ? { ...t, columns: t.columns.map((c) => (c.references?.table === oldId ? { ...c, references: { ...c.references, table: newId } } : c)) }
      : t;
  const tables = proposal.tables.map(retarget);
  const i = previousName ? tables.findIndex((t) => t.name === previousName) : -1;
  const next = retarget(entity);
  if (i >= 0) tables[i] = next;
  else tables.push(next);
  const positions = { ...proposal.positions };
  if (renamed && positions[oldId]) {
    positions[newId] = positions[oldId];
    delete positions[oldId];
  }
  const levelPositions = renamed ? moveLevelPositions(proposal.levelPositions, oldId, newId) : proposal.levelPositions;
  // Drawn relationships and overrides on its own foreign keys follow the rename.
  const moveEnd = (e) => (renamed && e.table === oldId ? { ...e, table: newId } : e);
  const relationships = (proposal.relationships ?? []).map((d) => ({ ...d, from: moveEnd(d.from), to: moveEnd(d.to) }));
  const foreignKeys = (proposal.foreignKeys ?? []).map((k) => ({ ...k, from: moveEnd(k.from), to: moveEnd(k.to) }));
  const moveRelId = (relId) => (renamed && relId.startsWith(`${oldId}:proposed:`) ? `${newId}${relId.slice(oldId.length)}` : relId);
  const cardinality = Object.fromEntries(Object.entries(proposal.cardinality ?? {}).map(([relId, e]) => [moveRelId(relId), e]));
  const anchors = Object.fromEntries(Object.entries(proposal.anchors ?? {}).map(([relId, a]) => [moveRelId(relId), a]));
  const star = { ...(proposal.star ?? {}) };
  if (renamed && star[oldId]) {
    star[newId] = star[oldId];
    delete star[oldId];
  }
  const meta = { ...(proposal.meta ?? {}) };
  if (renamed && meta[oldId]) {
    meta[newId] = meta[oldId];
    delete meta[oldId];
  }
  const groups = (proposal.groups ?? []).map((g) => (renamed ? { ...g, members: g.members.map((m) => (m === oldId ? newId : m)) } : g));
  const derivations = renamed ? moveDerivations(proposal.derivations, oldId, newId) : proposal.derivations;
  const codeSets = { ...(proposal.codeSets ?? {}) };
  if (renamed && codeSets[oldId]) {
    codeSets[newId] = codeSets[oldId];
    delete codeSets[oldId];
  }
  const glossary = renamed ? moveGlossary(proposal.glossary, oldId, newId) : proposal.glossary;
  return { ...proposal, tables, positions, levelPositions, relationships, foreignKeys, cardinality, star, meta, anchors, groups, derivations, codeSets, glossary };
}

/**
 * Keeps a table's star annotation in step with column renames and removals
 * made in the entity editor. `renames` maps old column names to new ones;
 * `remaining` is the set of column names the table now has.
 */
export function renameStarColumns(star, id, renames, remaining) {
  const a = star?.[id];
  if (!a) return star;
  const map = (c) => renames[c] ?? c;
  const keep = (c) => c && remaining.has(map(c));
  return {
    ...star,
    [id]: {
      ...a,
      surrogate: keep(a.surrogate) ? map(a.surrogate) : null,
      business: (a.business ?? []).filter(keep).map(map),
    },
  };
}

/**
 * Applies saved or current positions to freshly laid-out nodes. Nodes without
 * a known position keep their auto-layout spot, shifted below the positioned
 * ones so they don't overlap them.
 */
export function placeNodes(nodes, known) {
  const has = (n) => known && known[n.id];
  const placed = nodes.filter(has);
  if (!placed.length) return nodes;
  const bottom = Math.max(...placed.map((n) => known[n.id].y)) + 400;
  const left = Math.min(...placed.map((n) => known[n.id].x));
  const rest = nodes.filter((n) => !has(n));
  const restTop = rest.length ? Math.min(...rest.map((n) => n.position.y)) : 0;
  const restLeft = rest.length ? Math.min(...rest.map((n) => n.position.x)) : 0;
  return nodes.map((n) =>
    has(n)
      ? { ...n, position: { x: known[n.id].x, y: known[n.id].y } }
      : { ...n, position: { x: left + n.position.x - restLeft, y: bottom + n.position.y - restTop } },
  );
}

/**
 * The free spot nearest `preferred` (a top-left corner) for a box of `size`,
 * clear of `rects` ({ x, y, width, height }) by `gap`. Searches a grid
 * outwards from the preferred spot, then falls back to the right of everything.
 */
export function freeSpot(rects, preferred, size, { gap = 40, step = 40, radius = 4000 } = {}) {
  const clear = (x, y) =>
    rects.every(
      (r) =>
        x + size.width + gap <= r.x || r.x + r.width + gap <= x || y + size.height + gap <= r.y || r.y + r.height + gap <= y,
    );
  const candidates = [];
  for (let dx = -radius; dx <= radius; dx += step) {
    for (let dy = -radius; dy <= radius; dy += step) candidates.push([dx, dy, dx * dx + dy * dy]);
  }
  candidates.sort((a, b) => a[2] - b[2]);
  for (const [dx, dy] of candidates) {
    if (clear(preferred.x + dx, preferred.y + dy)) return { x: preferred.x + dx, y: preferred.y + dy };
  }
  const right = Math.max(...rects.map((r) => r.x + r.width), preferred.x);
  return { x: right + gap, y: preferred.y };
}

/**
 * Moves model content saved for one schema onto another, e.g. a model exported
 * from Lakebase "water_star" imported for Unity Catalog "main.water_star": every
 * table id (in positions, references, drawn relationships, cardinality and star
 * annotations) that starts with `fromScope.` is moved to `toScope.`.
 */
export function retargetContent(content, fromScope, toScope) {
  if (!fromScope || !toScope || fromScope === toScope) return content;
  const move = (id) => (typeof id === 'string' && id.startsWith(`${fromScope}.`) ? `${toScope}.${id.slice(fromScope.length + 1)}` : id);
  const moveKeys = (obj) => Object.fromEntries(Object.entries(obj ?? {}).map(([k, v]) => [move(k), v]));
  return {
    ...content,
    tables: (content.tables ?? []).map((t) => ({
      ...t,
      columns: (t.columns ?? []).map((c) => (c.references ? { ...c, references: { ...c.references, table: move(c.references.table) } } : c)),
    })),
    positions: moveKeys(content.positions),
    levelPositions: Object.fromEntries(Object.entries(content.levelPositions ?? {}).map(([level, pos]) => [level, moveKeys(pos)])),
    relationships: (content.relationships ?? []).map((r) => ({ ...r, from: { ...r.from, table: move(r.from?.table) }, to: { ...r.to, table: move(r.to?.table) } })),
    foreignKeys: (content.foreignKeys ?? []).map((k) => ({ ...k, from: { ...k.from, table: move(k.from?.table) }, to: { ...k.to, table: move(k.to?.table) } })),
    columnEdits: moveKeys(content.columnEdits),
    codeSets: moveKeys(content.codeSets),
    cardinality: moveKeys(content.cardinality),
    star: moveKeys(content.star),
    excluded: (content.excluded ?? []).map(move),
    included: (content.included ?? []).map(move),
    dropped: (content.dropped ?? []).map((d) => ({ ...d, id: move(d.id) })),
    meta: moveKeys(content.meta),
    glossary: moveKeys(content.glossary),
    anchors: moveKeys(content.anchors),
    groups: (content.groups ?? []).map((g) => ({ ...g, members: (g.members ?? []).map(move) })),
    derivations: Object.fromEntries(
      Object.entries(content.derivations ?? {}).map(([id, cols]) => [
        move(id),
        Object.fromEntries(Object.entries(cols ?? {}).map(([c, d]) => [c, { ...d, sources: (d?.sources ?? []).map((x) => ({ ...x, table: move(x.table) })) }])),
      ]),
    ),
  };
}

/**
 * Sets glossary fields for one attribute. A proposed entity's attribute
 * definition is its column comment (also in its DDL), and a derived column's
 * rule is its derivation's rule, so those are written there; the rest go to
 * the glossary.
 */
/**
 * Renames a proposed entity: everything kept against it (positions, keys,
 * drawn relationships, metadata, glossary, derivations…) follows the new name.
 * `taken` is the other table names in the schema, which it can't take.
 */
export function renameEntity(proposal, scope, id, name, taken = []) {
  const n = str(name);
  const table = proposal.tables.find((t) => proposedTableId(scope, t.name) === id);
  if (!table) throw new ProposalError('Only a proposed entity can be renamed; give a table from the schema a business name instead.');
  if (!IDENT.test(n)) throw new ProposalError(`"${n}" isn't a valid entity name: use letters, digits and underscores, starting with a letter`);
  if (n === table.name) return proposal;
  if (n.length > LIMITS.name * 2) throw new ProposalError('The name is too long.');
  const clash = taken.find((t) => t.toLowerCase() === n.toLowerCase() && t.toLowerCase() !== table.name.toLowerCase());
  if (clash) throw new ProposalError(`A table called ${clash} already exists in this schema.`);
  return validateProposal(upsertEntity(proposal, scope, { ...table, name: n }, table.name));
}

/**
 * Renames a proposed entity's column and everything that points at it: other
 * tables' foreign keys (proposed and defined), drawn relationships, the line's cardinality and
 * connection points, star schema keys, derivations (its own and those it is a
 * source of) and its glossary entry. A bad or taken name throws.
 */
export function renameColumn(proposal, scope, tableId, column, name) {
  const n = str(name);
  const table = proposal.tables.find((t) => proposedTableId(scope, t.name) === tableId);
  if (!table) throw new ProposalError('Only a proposed entity’s attributes can be renamed; columns of a table from the schema keep their names.');
  if (!table.columns.some((c) => c.name === column)) throw new ProposalError(`${table.name} has no column called ${column}`);
  if (!IDENT.test(n)) throw new ProposalError(`"${n}" isn't a valid column name: use letters, digits and underscores, starting with a letter`);
  if (n === column) return proposal;
  if (n.length > LIMITS.name * 2) throw new ProposalError('The name is too long.');
  const clash = table.columns.find((c) => c.name !== column && c.name.toLowerCase() === n.toLowerCase());
  if (clash) throw new ProposalError(`${table.name} already has a column called ${clash.name}.`);

  const isIt = (e) => e?.table === tableId && e.column === column;
  const tables = proposal.tables.map((t) => ({
    ...t,
    columns: t.columns.map((c) => {
      const own = t === table && c.name === column ? { ...c, name: n } : c;
      return isIt(own.references) ? { ...own, references: { ...own.references, column: n } } : own;
    }),
  }));
  const moveEnd = (e) => (isIt(e) ? { ...e, column: n } : e);
  const relationships = (proposal.relationships ?? []).map((d) => ({ ...d, from: moveEnd(d.from), to: moveEnd(d.to) }));
  // A foreign key's line is named after its column.
  const oldRel = `${tableId}:proposed:${column}`;
  const moveRel = (o) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k === oldRel ? `${tableId}:proposed:${n}` : k, v]));
  const renames = { [column]: n };
  const remaining = new Set(table.columns.map((c) => (c.name === column ? n : c.name)));
  const derivations = Object.fromEntries(
    Object.entries(renameDerivedColumns(proposal.derivations, tableId, renames, remaining) ?? {}).map(([id, cols]) => [
      id,
      Object.fromEntries(Object.entries(cols).map(([c, d]) => [c, { ...d, sources: (d.sources ?? []).map(moveEnd) }])),
    ]),
  );
  return validateProposal({
    ...proposal,
    tables,
    relationships,
    foreignKeys: renameForeignKeyColumns(proposal.foreignKeys, tableId, renames),
    codeSets: renameDerivedColumns(proposal.codeSets, tableId, renames, remaining),
    cardinality: moveRel(proposal.cardinality),
    anchors: moveRel(proposal.anchors),
    star: renameStarColumns(proposal.star, tableId, renames, remaining),
    derivations,
    glossary: renameGlossaryColumns(proposal.glossary, tableId, renames, remaining),
  });
}

/**
 * Changes a proposed entity's column type. The type is checked for where the
 * model is built (`source`) and kept in its usual spelling; a bad type throws.
 */
export function setColumnType(proposal, scope, source, tableId, column, type) {
  const checked = checkType(source, type);
  if (!checked.ok) throw new ProposalError(checked.error);
  const table = proposal.tables.find((t) => proposedTableId(scope, t.name) === tableId);
  if (!table) throw new ProposalError('Only a proposed entity’s data types can be changed here.');
  if (!table.columns.some((c) => c.name === column)) throw new ProposalError(`${table.name} has no column called ${column}`);
  const tables = proposal.tables.map((t) => (t === table ? { ...t, columns: t.columns.map((c) => (c.name === column ? { ...c, type: checked.type } : c)) } : t));
  return validateProposal({ ...proposal, tables });
}

export function setAttributeGlossary(proposal, scope, tableId, column, patch) {
  let next = proposal;
  const rest = { ...patch };
  const proposed = proposal.tables.find((t) => proposedTableId(scope, t.name) === tableId);
  if (proposed && 'definition' in rest && proposed.columns.some((c) => c.name === column)) {
    const comment = str(rest.definition).slice(0, LIMITS.comment) || null;
    next = { ...next, tables: next.tables.map((t) => (t === proposed ? { ...t, columns: t.columns.map((c) => (c.name === column ? { ...c, comment } : c)) } : t)) };
    rest.definition = null;
  }
  const derivation = next.derivations?.[tableId]?.[column];
  if (derivation && 'derivationRule' in rest) {
    // A derivation needs a rule: clearing the field leaves the derivation as it is.
    if (str(rest.derivationRule)) next = setDerivation(next, tableId, column, { ...derivation, rule: rest.derivationRule });
    rest.derivationRule = null;
  }
  return { ...next, glossary: setGlossaryAttribute(next.glossary, tableId, column, rest) };
}
