import { useEffect, useMemo, useState } from 'react';
import Modal from './Modal.jsx';
import { useEscape } from '../lib/escape.js';
import { ATTRIBUTE_FIELDS, ATTRIBUTE_TYPES, DERIVATION_TYPES, glossaryCsv, glossaryEntry } from '../lib/glossary.js';

const PICKS = { attributeType: ATTRIBUTE_TYPES, derivationType: DERIVATION_TYPES };
const FROM_TITLE = {
  set: 'Set in the data model',
  model: 'From the model (column comment or derivation)',
  inferred: 'Inferred from the model; write a value to set it',
};
const FROM_LABEL = { set: null, model: 'from the model', inferred: 'inferred' };

/** One value with where it came from: set values plain, others marked. */
function Value({ field, code }) {
  if (!field?.value) return <span className="muted">—</span>;
  return (
    <span className={`gl-value gl-value--${field.from}`} title={FROM_TITLE[field.from]}>
      {code ? <code>{field.value}</code> : field.value}
    </span>
  );
}

/** A text input applied when it loses focus; the inferred value is its placeholder. */
function Input({ label, field, long, pick, onSave }) {
  const own = field?.from === 'set' ? field.value ?? '' : '';
  const [draft, setDraft] = useState(own);
  useEffect(() => setDraft(own), [own]);
  const placeholder = field?.from && field.from !== 'set' ? `${field.value}  (${FROM_LABEL[field.from]})` : '';
  const listId = pick ? `gl-pick-${label.replace(/\W+/g, '-')}` : undefined;
  const props = {
    value: draft,
    placeholder,
    onChange: (e) => setDraft(e.target.value),
    onBlur: () => draft.trim() !== own.trim() && onSave(draft),
    'aria-label': label,
  };
  return (
    <>
      {long ? <textarea rows={2} {...props} /> : <input {...props} list={listId} />}
      {pick && (
        <datalist id={listId}>
          {pick.map((p) => <option key={p} value={p} />)}
        </datalist>
      )}
    </>
  );
}

/** Rows of label | value (editable when onSave is given). */
function Rows({ rows }) {
  return (
    <table className="gl-rows">
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <th scope="row">{r.label}</th>
            <td>
              {r.onSave ? <Input label={r.label} field={r.field} long={r.long} pick={r.pick} onSave={r.onSave} /> : <Value field={r.field} code={r.code} />}
              {r.onSave && r.field?.from && r.field.from !== 'set' && (
                <div className="gl-from small">
                  {FROM_LABEL[r.field.from] === 'inferred' ? 'Inferred' : 'From the model'} — type to set your own.
                </div>
              )}
              {r.hint && <div className="muted small">{r.hint}</div>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The attribute screen: one row per glossary field. Esc goes back to the entity. */
function AttributeScreen({ attribute, index, count, entityLabel, editable, derived, proposed, onBack, onStep, onSave }) {
  useEscape(onBack);
  const c = attribute.column;
  const rows = ATTRIBUTE_FIELDS.map((f) => ({
    key: `${c.name}:${f.key}`,
    label: f.label,
    field: attribute.fields[f.key],
    long: f.long,
    code: f.code,
    pick: PICKS[f.key],
    hint:
      f.key === 'derivationRule' && derived
        ? 'This is the column’s derivation rule (also under Derived columns).'
        : f.key === 'definition' && proposed
          ? 'Also the column’s comment in its DDL.'
          : null,
    onSave: editable ? (v) => onSave(c.name, { [f.key]: v }) : null,
  }));
  return (
    <div className="gl-screen">
      <nav className="gl-crumbs">
        <button className="link" onClick={onBack}>← {entityLabel}</button>
        <span className="grow" />
        <button className="btn small" disabled={index === 0} onClick={() => onStep(-1)} aria-label="Previous attribute">‹ Previous</button>
        <span className="muted small">{index + 1} of {count}</span>
        <button className="btn small" disabled={index === count - 1} onClick={() => onStep(1)} aria-label="Next attribute">Next ›</button>
      </nav>
      <h3 className="gl-heading">
        {c.label ?? c.name}
        {c.pk && <span className="key pk">PK</span>}
        {c.fk && <span className="key fk">FK</span>}
        <span className="muted small gl-heading__type">{c.displayType ?? c.type}{c.nullable === false ? ' · required' : ''}</span>
      </h3>
      {c.label && c.label !== c.name && <div className="muted small">Column <code>{c.name}</code></div>}
      <Rows rows={rows} />
    </div>
  );
}

/**
 * The glossary entry for an entity. The first screen shows the entity's
 * business definition, authoritative source and notes and lists its
 * attributes as links; each attribute has its own screen with a row for each
 * glossary field. Blank fields show what the model suggests. Editable when
 * `onEntityChange`/`onAttributeChange` are given.
 */
export default function GlossaryDialog({
  table,
  label,
  glossary,
  meta,
  derivations,
  relationships,
  labelOf,
  initialColumn,
  onEntityChange,
  onAttributeChange,
  onClose,
}) {
  const entry = useMemo(
    () => glossaryEntry({ table, glossary, meta, derivations, relationships, labelOf }),
    [table, glossary, meta, derivations, relationships, labelOf],
  );
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(initialColumn ?? null);
  const editable = Boolean(onAttributeChange);
  const q = query.trim().toLowerCase();
  const shown = entry.attributes.filter(
    (a) => !q || a.column.name.toLowerCase().includes(q) || (a.column.label ?? '').toLowerCase().includes(q) || a.fields.definition.value?.toLowerCase().includes(q),
  );
  const filled = entry.attributes.filter((a) => a.fields.definition.value).length;
  const index = entry.attributes.findIndex((a) => a.column.name === open);
  const opened = index >= 0 ? entry.attributes[index] : null;

  const download = () => {
    const url = URL.createObjectURL(new Blob([glossaryCsv(label, entry)], { type: 'text/csv' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `${table.name}_glossary.csv` });
    a.click();
    URL.revokeObjectURL(url);
  };

  const entityRows = [
    { key: 'definition', label: 'Business definition', field: entry.entity.definition, long: true, onSave: editable ? (v) => onEntityChange({ description: v }) : null },
    { key: 'authoritativeSource', label: 'Authoritative source', field: entry.entity.authoritativeSource, onSave: editable ? (v) => onEntityChange({ authoritativeSource: v }) : null },
    { key: 'notes', label: 'Notes', field: entry.entity.notes, long: true, onSave: editable ? (v) => onEntityChange({ notes: v }) : null },
  ];

  return (
    <Modal
      title={opened ? `Glossary: ${label} · ${opened.column.label ?? opened.column.name}` : `Glossary: ${label}`}
      subtitle={`${entry.attributes.length} attributes · ${filled} with a business definition${editable ? ' · saved with the data model; the source isn’t changed' : ''}`}
      wide
      onClose={onClose}
      footer={
        <>
          <span className="muted small">
            <span className="gl-value gl-value--inferred">Italic</span> values are inferred from the model; write one to set it.
          </span>
          <span className="grow" />
          <button className="btn" onClick={download}>Export CSV</button>
          <button className="btn primary" onClick={onClose}>Close</button>
        </>
      }
    >
      {opened ? (
        <AttributeScreen
          key={opened.column.name}
          attribute={opened}
          index={index}
          count={entry.attributes.length}
          entityLabel={label}
          editable={editable}
          derived={Object.keys(derivations ?? {}).some((k) => k.toLowerCase() === opened.column.name.toLowerCase())}
          proposed={table.proposed}
          onBack={() => setOpen(null)}
          onStep={(d) => setOpen(entry.attributes[index + d]?.column.name ?? open)}
          onSave={onAttributeChange}
        />
      ) : (
        <div className="gl-screen">
          <Rows rows={entityRows} />

          <div className="gl-toolbar">
            <h4>Attributes</h4>
            <input
              type="search"
              placeholder="Filter attributes…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Filter attributes"
            />
          </div>
          <ul className="gl-links">
            {shown.map((a) => (
              <li key={a.column.name}>
                <button className="link gl-link" onClick={() => setOpen(a.column.name)}>
                  {a.column.label ?? a.column.name}
                </button>
                {a.column.pk && <span className="key pk">PK</span>}
                {a.column.fk && <span className="key fk">FK</span>}
                <span className="muted small gl-links__type">{a.column.displayType ?? a.column.type}</span>
                {a.fields.definition.value && (
                  <span className={`small gl-links__def gl-value--${a.fields.definition.from}`}>{a.fields.definition.value}</span>
                )}
              </li>
            ))}
            {!shown.length && <li className="muted small">No attributes match "{query.trim()}".</li>}
          </ul>
        </div>
      )}
    </Modal>
  );
}
