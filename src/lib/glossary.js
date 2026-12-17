// The business glossary: what each entity and attribute means, where it comes
// from and how it is filled. Saved with the data model under `glossary`:
//
//   glossary: { [tableId]: {
//     entity:  { authoritativeSource },
//     columns: { [column]: { definition, sourceAttribute, authoritativeSource,
//                            attributeType, derivationType, derivationRule,
//                            lookupTable, defaultRule, notes } } } }
//
// The entity's business definition and notes are its model metadata
// (meta.description and meta.notes), so they are written in one place only.
// A proposed entity's attribute definition is its column comment (it goes into
// the DDL too), and a derived column's rule is its derivation's rule.
//
// Long fields (definitions, notes) are Markdown, written in the glossary
// page's block editor (see blocks.js).
//
// Anything left blank is inferred from the model where it can be (see
// `glossaryEntry`), and shown as inferred.
//
// Used by both the browser and the server, so no browser or Node APIs here.

export const ATTRIBUTE_FIELDS = [
  { key: 'definition', label: 'Business definition', long: true },
  { key: 'sourceAttribute', label: 'Source system attribute' },
  { key: 'authoritativeSource', label: 'Authoritative source' },
  { key: 'attributeType', label: 'Attribute type' },
  { key: 'derivationType', label: 'Derivation type' },
  { key: 'derivationRule', label: 'Derivation rule', long: true, code: true },
  { key: 'lookupTable', label: 'Lookup table' },
  { key: 'defaultRule', label: 'Default rule' },
  { key: 'notes', label: 'Notes', long: true },
];
const KEYS = ATTRIBUTE_FIELDS.map((f) => f.key);

// ISO/IEC 11179 representation terms: what kind of value an attribute holds.
export const ATTRIBUTE_TYPES = [
  'Identifier', 'Code', 'Name', 'Text', 'Indicator',
  'Amount', 'Quantity', 'Number', 'Measure', 'Rate', 'Percent',
  'Date', 'Time', 'Date Time', 'Binary Object',
];
// Options that were renamed: values saved under the old names read as the new ones.
const RENAMED = {
  derivationType: { Direct: 'Direct Mapping', Derived: 'Derived - Filtered Subtype' },
  // Before ISO 11179 terms. A foreign key holds its parent's identifier.
  attributeType: { 'Foreign key': 'Identifier', Descriptive: 'Text', Flag: 'Indicator', 'Date/time': 'Date Time' },
};
export const DERIVATION_TYPES = ['Direct Mapping', 'Derived - Filtered Subtype', 'Lookup', 'Aggregated', 'Constant', 'System generated'];

const LIMIT = { short: 300, long: 4000, tables: 10_000, columns: 300 };
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const clip = (key, v) => str(v).slice(0, ATTRIBUTE_FIELDS.find((f) => f.key === key)?.long ? LIMIT.long : LIMIT.short) || null;

/** One attribute's entry, trimmed; null when it says nothing. */
export function cleanAttribute(a) {
  if (!a || typeof a !== 'object') return null;
  const out = {};
  for (const k of KEYS) {
    let v = clip(k, a[k]);
    if (RENAMED[k] && Object.hasOwn(RENAMED[k], v)) v = RENAMED[k][v];
    if (v) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

/** The whole glossary, trimmed to the limits (for validateProposal). */
export function cleanGlossary(glossary) {
  const out = {};
  for (const [id, g] of Object.entries(glossary && typeof glossary === 'object' ? glossary : {}).slice(0, LIMIT.tables)) {
    if (typeof id !== 'string' || id.length > 300 || !g || typeof g !== 'object') continue;
    const entity = { authoritativeSource: clip('authoritativeSource', g.entity?.authoritativeSource) };
    const columns = {};
    for (const [col, a] of Object.entries(g.columns && typeof g.columns === 'object' ? g.columns : {}).slice(0, LIMIT.columns)) {
      const clean = col.length <= 200 && cleanAttribute(a);
      if (clean) columns[col] = clean;
    }
    const hasEntity = Boolean(entity.authoritativeSource);
    if (hasEntity || Object.keys(columns).length) out[id] = { ...(hasEntity && { entity }), ...(Object.keys(columns).length && { columns }) };
  }
  return out;
}

const withTable = (glossary, id, next) => {
  const out = { ...(glossary ?? {}) };
  const hasEntity = Boolean(next.entity?.authoritativeSource);
  const hasColumns = next.columns && Object.keys(next.columns).length;
  if (hasEntity || hasColumns) out[id] = { ...(hasEntity && { entity: next.entity }), ...(hasColumns && { columns: next.columns }) };
  else delete out[id];
  return out;
};

/** Sets the entity-level glossary fields kept in the glossary (authoritativeSource). */
export function setGlossaryEntity(glossary, id, patch) {
  const cur = glossary?.[id] ?? {};
  const entity = { authoritativeSource: clip('authoritativeSource', { ...cur.entity, ...patch }.authoritativeSource) };
  return withTable(glossary, id, { ...cur, entity });
}

/** Sets glossary fields for one attribute (fields set to '' or null are cleared). */
export function setGlossaryAttribute(glossary, id, column, patch) {
  const cur = glossary?.[id] ?? {};
  const columns = { ...(cur.columns ?? {}) };
  const next = cleanAttribute({ ...(columns[column] ?? {}), ...patch });
  if (next) columns[column] = next;
  else delete columns[column];
  return withTable(glossary, id, { ...cur, columns });
}

/** Keeps the glossary in step with column renames and removals made in the entity editor. */
export function renameGlossaryColumns(glossary, id, renames, remaining) {
  const cols = glossary?.[id]?.columns;
  if (!cols) return glossary;
  const columns = {};
  for (const [c, a] of Object.entries(cols)) {
    const name = renames[c] ?? c;
    if (remaining.has(name)) columns[name] = a;
  }
  return withTable(glossary, id, { ...glossary[id], columns });
}

/** Moves a table's glossary entry to a new id (an entity renamed); null `to` drops it. */
export function moveGlossary(glossary, from, to) {
  if (!glossary?.[from] || from === to) return glossary;
  const out = { ...glossary };
  if (to) out[to] = out[from];
  delete out[from];
  return out;
}

// --- inference -----------------------------------------------------------------

const baseType = (type) => String(type ?? '').toLowerCase();

/**
 * The ISO 11179 representation term a column looks like, from its type, name
 * and keys. Names are read by their last word (the class word: _id, _code,
 * _amt, …), as naming standards use it.
 */
export function inferAttributeType(column) {
  const t = baseType(column.type);
  const n = String(column.name ?? '').toLowerCase();
  const last = (re) => new RegExp(`(^|_)(${re})$`).test(n);
  const numeric = /int|dec|num|float|double|real|money|serial/.test(t);
  if (/bool|bit\b/.test(t) || /^(is|has|can|was)_/.test(n) || last('flag|flg|ind|indicator|yn')) return 'Indicator';
  if (/timestamp|datetime/.test(t)) return 'Date Time';
  if (/^date/.test(t)) return 'Date';
  if (/^time|interval/.test(t)) return 'Time';
  if (last('code|cd|type|status|class|subclass|category|cat')) return 'Code';
  if (column.pk || column.fk || column.references || /uuid/.test(t) || last('id|key|uuid|guid|sk')) return 'Identifier';
  if (/binary|bytea|blob|image/.test(t)) return 'Binary Object';
  if (last('name|nm|title|label')) return 'Name';
  if (last('pct|percent|percentage')) return 'Percent';
  if (last('rate|ratio')) return 'Rate';
  if (numeric && last('amount|amt|cost|price|total|balance|fee|value|val|revenue|sales')) return 'Amount';
  if (numeric && last('qty|quantity|count|cnt|units')) return 'Quantity';
  if (last('number|num|no|nbr')) return 'Number';
  if (/dec|numeric|money|float|double|real/.test(t)) return 'Measure';
  if (numeric) return 'Number';
  return 'Text';
}

/**
 * A table's glossary entry: every attribute with each field's value and where
 * it came from ('set' when written in the glossary, 'model' when it comes from
 * the model elsewhere — a column comment or a derivation — or 'inferred').
 *
 *   table:         the table as shown (columns with name, type, pk, fk, comment)
 *   glossary:      the model's glossary
 *   meta:          the entity's model metadata
 *   derivations:   { [column]: { rule, sources } } for this table
 *   relationships: the model's relationships (for lookup tables)
 *   labelOf:       table id -> name to show
 *
 * Returns { entity: { definition, authoritativeSource, notes }, attributes:
 *   [{ column, fields: { [key]: { value, from } } }] }
 */
export function glossaryEntry({ table, glossary, meta, derivations = {}, relationships = [], labelOf = (id) => id }) {
  const g = glossary?.[table.id] ?? {};
  const scope = table.id.includes('.') ? table.id.slice(0, table.id.lastIndexOf('.')) : null;
  const entitySource = g.entity?.authoritativeSource
    ? { value: g.entity.authoritativeSource, from: 'set' }
    : scope && !table.proposed
      ? { value: scope, from: 'inferred' }
      : { value: null, from: null };
  const entity = {
    definition: meta?.description ? { value: meta.description, from: 'set' } : table.comment ? { value: table.comment, from: 'model' } : { value: null, from: null },
    authoritativeSource: entitySource,
    notes: meta?.notes ? { value: meta.notes, from: 'set' } : { value: null, from: null },
  };

  const lookups = new Map();
  for (const r of relationships) {
    if (r.from?.table !== table.id || r.to?.table === table.id) continue;
    for (const c of r.from.columns ?? []) if (!lookups.has(c)) lookups.set(c, r.to.table);
  }

  const attributes = table.columns.map((c) => {
    const set = g.columns?.[c.name] ?? {};
    const d = Object.entries(derivations).find(([k]) => k.toLowerCase() === c.name.toLowerCase())?.[1];
    const lookup = c.references?.table ?? lookups.get(c.name);
    const inferred = {
      definition: c.comment ? { value: c.comment, from: 'model' } : null,
      sourceAttribute: d?.sources?.length ? { value: d.sources.map((s) => `${labelOf(s.table)}.${s.column}`).join(', '), from: 'model' } : null,
      authoritativeSource: entitySource.value ? { value: entitySource.value, from: 'inferred' } : null,
      attributeType: { value: inferAttributeType(c), from: 'inferred' },
      derivationType: { value: d ? 'Derived - Filtered Subtype' : lookup ? 'Lookup' : 'Direct Mapping', from: 'inferred' },
      derivationRule: d?.rule ? { value: d.rule, from: 'model' } : null,
      lookupTable: lookup ? { value: labelOf(lookup), from: 'inferred' } : null,
      defaultRule: null,
      notes: null,
    };
    const fields = {};
    for (const k of KEYS) {
      // A derived column's rule is its derivation's; a proposed column's definition is its comment.
      if (k === 'derivationRule' && d?.rule) fields[k] = { value: d.rule, from: 'set' };
      else if (k === 'definition' && table.proposed && c.comment) fields[k] = { value: c.comment, from: 'set' };
      else if (set[k]) fields[k] = { value: set[k], from: 'set' };
      else fields[k] = inferred[k] ?? { value: null, from: null };
    }
    return { column: c, fields };
  });
  return { entity, attributes };
}

const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** A glossary entry as CSV: one row per attribute, entity fields repeated. */
export function glossaryCsv(entityName, entry) {
  const head = ['Entity', 'Entity definition', 'Attribute', 'Data type', ...ATTRIBUTE_FIELDS.map((f) => f.label)];
  const rows = entry.attributes.map((a) => [
    entityName,
    entry.entity.definition.value,
    a.column.name,
    a.column.displayType ?? a.column.type,
    ...ATTRIBUTE_FIELDS.map((f) => a.fields[f.key].value),
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}
