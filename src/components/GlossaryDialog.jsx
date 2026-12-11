import { useEffect, useMemo, useState } from 'react';
import Modal from './Modal.jsx';
import { ATTRIBUTE_FIELDS, ATTRIBUTE_TYPES, DERIVATION_TYPES, glossaryCsv, glossaryEntry } from '../lib/glossary.js';

const PICKS = { attributeType: ATTRIBUTE_TYPES, derivationType: DERIVATION_TYPES };
const FROM_TITLE = {
  set: 'Set in the data model',
  model: 'From the model (column comment or derivation)',
  inferred: 'Inferred from the model; write a value to set it',
};

/** One value with where it came from: set values plain, others marked. */
function Value({ field, code }) {
  if (!field?.value) return <span className="muted">—</span>;
  const text = code ? <code>{field.value}</code> : field.value;
  return (
    <span className={`gl-value gl-value--${field.from}`} title={FROM_TITLE[field.from]}>
      {text}
    </span>
  );
}

/** A text field applied when it loses focus; the inferred value is its placeholder. */
function Field({ label, field, long, pick, disabled, hint, onSave }) {
  const own = field?.from === 'set' ? field.value ?? '' : '';
  const [draft, setDraft] = useState(own);
  useEffect(() => setDraft(own), [own]);
  const placeholder = field?.from && field.from !== 'set' ? `${field.value}  (${field.from === 'model' ? 'from the model' : 'inferred'})` : '';
  const props = {
    value: draft,
    placeholder,
    disabled,
    onChange: (e) => setDraft(e.target.value),
    onBlur: () => draft.trim() !== own.trim() && onSave(draft),
    'aria-label': label,
  };
  const listId = pick ? `gl-pick-${label.replace(/\W+/g, '-')}` : undefined;
  return (
    <label className="field">
      <span>{label}</span>
      {long ? <textarea rows={2} {...props} /> : <input {...props} list={listId} />}
      {pick && (
        <datalist id={listId}>
          {pick.map((p) => <option key={p} value={p} />)}
        </datalist>
      )}
      {hint && <span className="muted small">{hint}</span>}
    </label>
  );
}

/**
 * The glossary entry for an entity: its business definition, authoritative
 * source and notes, and for every attribute its definition, source system
 * attribute, authoritative source, attribute type, derivation type and rule,
 * lookup table, default rule and notes. Blank fields show what the model
 * suggests. Editable when `onEntityChange`/`onAttributeChange` are given.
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
    (a) => !q || a.column.name.toLowerCase().includes(q) || Object.values(a.fields).some((f) => f.value?.toLowerCase().includes(q)),
  );
  const filled = entry.attributes.filter((a) => a.fields.definition.value).length;

  const download = () => {
    const url = URL.createObjectURL(new Blob([glossaryCsv(label, entry)], { type: 'text/csv' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `${table.name}_glossary.csv` });
    a.click();
    URL.revokeObjectURL(url);
  };

  const opened = entry.attributes.find((a) => a.column.name === open);

  return (
    <Modal
      title={`Glossary: ${label}`}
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
      <section className="gl-entity">
        {editable ? (
          <div className="gl-entity__fields">
            <Field label="Business definition" long field={entry.entity.definition} onSave={(v) => onEntityChange({ description: v })} />
            <Field label="Authoritative source" field={entry.entity.authoritativeSource} onSave={(v) => onEntityChange({ authoritativeSource: v })} />
            <Field label="Notes" long field={entry.entity.notes} onSave={(v) => onEntityChange({ notes: v })} />
          </div>
        ) : (
          <dl className="gl-dl">
            <dt>Business definition</dt><dd><Value field={entry.entity.definition} /></dd>
            <dt>Authoritative source</dt><dd><Value field={entry.entity.authoritativeSource} /></dd>
            <dt>Notes</dt><dd><Value field={entry.entity.notes} /></dd>
          </dl>
        )}
      </section>

      <div className="gl-toolbar">
        <strong>Attributes</strong>
        <input
          type="search"
          placeholder="Filter attributes…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Filter attributes"
        />
        <span className="muted small">Click an attribute to {editable ? 'edit' : 'see'} its entry.</span>
      </div>

      <div className="gl-grid-wrap">
        <table className="grid compact gl-grid">
          <thead>
            <tr>
              <th>Attribute</th>
              <th>Type</th>
              {ATTRIBUTE_FIELDS.map((f) => <th key={f.key}>{f.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {shown.map((a) => (
              <tr
                key={a.column.name}
                className={a.column.name === open ? 'selected' : ''}
                onClick={() => setOpen(a.column.name === open ? null : a.column.name)}
              >
                <td>
                  <strong>{a.column.label ?? a.column.name}</strong>
                  {a.column.pk && <span className="key pk">PK</span>}
                  {a.column.fk && <span className="key fk">FK</span>}
                </td>
                <td className="type">{a.column.displayType ?? a.column.type}</td>
                {ATTRIBUTE_FIELDS.map((f) => (
                  <td key={f.key} className={f.long ? 'gl-long' : ''}>
                    <Value field={a.fields[f.key]} code={f.code} />
                  </td>
                ))}
              </tr>
            ))}
            {!shown.length && (
              <tr>
                <td colSpan={ATTRIBUTE_FIELDS.length + 2} className="muted small">No attributes match "{query.trim()}".</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {opened && (
        <section className="gl-detail" aria-label={`Glossary entry for ${opened.column.name}`}>
          <div className="gl-detail__head">
            <strong>{opened.column.label ?? opened.column.name}</strong>
            <span className="muted small">{opened.column.displayType ?? opened.column.type}</span>
            <span className="grow" />
            <button className="link" onClick={() => setOpen(null)}>Close entry</button>
          </div>
          {editable ? (
            <div className="gl-detail__fields">
              {ATTRIBUTE_FIELDS.map((f) => (
                <Field
                  key={`${opened.column.name}:${f.key}`}
                  label={f.label}
                  long={f.long}
                  pick={PICKS[f.key]}
                  field={opened.fields[f.key]}
                  hint={
                    f.key === 'derivationRule' && derivations?.[opened.column.name]
                      ? 'This is the column’s derivation rule (also under Derived columns).'
                      : f.key === 'definition' && table.proposed
                        ? 'Also the column’s comment in its DDL.'
                        : null
                  }
                  onSave={(v) => onAttributeChange(opened.column.name, { [f.key]: v })}
                />
              ))}
            </div>
          ) : (
            <dl className="gl-dl">
              {ATTRIBUTE_FIELDS.map((f) => (
                <FragmentRow key={f.key} label={f.label}>
                  <Value field={opened.fields[f.key]} code={f.code} />
                </FragmentRow>
              ))}
            </dl>
          )}
        </section>
      )}
    </Modal>
  );
}

const FragmentRow = ({ label, children }) => (
  <>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </>
);
