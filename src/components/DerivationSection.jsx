import { useState } from 'react';

const parseSources = (text, resolve) =>
  text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const i = s.lastIndexOf('.');
      return i > 0 ? { table: resolve(s.slice(0, i)), column: s.slice(i + 1) } : null;
    })
    .filter(Boolean);

/**
 * Derived columns of a table: how each is computed (e.g. COALESCE(a, b)) and
 * which columns it reads. Saved with the data model; the source isn't changed.
 */
export default function DerivationSection({ table, derivations = {}, tableLabel, resolveTable, onSelect, onChange, onFocus }) {
  const [editing, setEditing] = useState(null); // { column, rule, sources, isNew }
  const entries = Object.entries(derivations);
  const free = table.columns.filter((c) => !derivations[c.name]);
  const label = (c) => table.columns.find((x) => x.name === c)?.label ?? c;
  const sourcesText = (d) => (d?.sources ?? []).map((s) => `${tableLabel(s.table)}.${s.column}`).join(', ');

  const save = () => {
    if (!editing.column || !editing.rule.trim()) return;
    onChange(editing.column, { rule: editing.rule.trim(), sources: parseSources(editing.sources, resolveTable) });
    setEditing(null);
  };

  return (
    <div className="derivations">
      <h4>Derived columns</h4>
      {!entries.length && !editing && <p className="muted small">None. A derived column is computed from others, e.g. COALESCE(mobile, home).</p>}
      {entries.map(([column, d]) =>
        editing?.column === column && !editing.isNew ? null : (
          <div key={column} className="derivation">
            <div className="derivation__head">
              <span className="key derived" title="Derived column">ƒx</span>
              <strong>{label(column)}</strong>
              <span className="grow" />
              {onFocus && (
                <button className="link small" onClick={() => onFocus(column)} title="Dim everything but this column's derivation chain">
                  Focus lineage
                </button>
              )}
              <button className="link small" onClick={() => setEditing({ column, rule: d.rule, sources: sourcesText(d), isNew: false })}>Edit</button>
              <button className="link small danger" onClick={() => onChange(column, null)}>Remove</button>
            </div>
            <pre className="pkg-code derivation__rule">{d.rule}</pre>
            {d.sources.length > 0 && (
              <div className="small muted">
                From{' '}
                {d.sources.map((s, i) => (
                  <span key={`${s.table}.${s.column}`}>
                    {i > 0 && ', '}
                    <button className="link" onClick={() => onSelect(s.table)}>{tableLabel(s.table)}</button>.{s.column}
                  </span>
                ))}
              </div>
            )}
          </div>
        ),
      )}
      {editing ? (
        <div className="derivation derivation--edit">
          {editing.isNew ? (
            <label className="field">
              <span>Column</span>
              <select value={editing.column} onChange={(e) => setEditing({ ...editing, column: e.target.value })}>
                <option value="">Choose a column…</option>
                {free.map((c) => <option key={c.name} value={c.name}>{c.label ?? c.name}</option>)}
              </select>
            </label>
          ) : (
            <div className="small"><span className="key derived">ƒx</span> <strong>{label(editing.column)}</strong></div>
          )}
          <label className="field">
            <span>Rule</span>
            <textarea rows={2} value={editing.rule} placeholder="e.g. COALESCE(customer.mobile_phone, customer.home_phone)" onChange={(e) => setEditing({ ...editing, rule: e.target.value })} />
          </label>
          <label className="field">
            <span>Source columns</span>
            <input value={editing.sources} placeholder="table.column, table.column" onChange={(e) => setEditing({ ...editing, sources: e.target.value })} />
          </label>
          <div className="derivation__actions">
            <button className="btn small" onClick={() => setEditing(null)}>Cancel</button>
            <button className="btn small primary" disabled={!editing.column || !editing.rule.trim()} onClick={save}>Save</button>
          </div>
        </div>
      ) : (
        free.length > 0 && (
          <button className="btn small" onClick={() => setEditing({ column: '', rule: '', sources: '', isNew: true })}>+ Mark a column as derived</button>
        )
      )}
    </div>
  );
}
