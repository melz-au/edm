import { useState } from 'react';

const norm = (s) => String(s ?? '').trim().toLowerCase();

/**
 * The reference data code sets a table's attributes take their values from.
 * Links are kept in the data model: to a code set in the reference data, or,
 * by name, to one that hasn't been created yet. Code sets created from a
 * source column (in the reference data) are listed too.
 *
 *   sets          code sets in the reference data ([{ id, name }]), or null
 *                 when reference data isn't available
 *   sourceLinks   code sets created from this table's columns ([{ id, name, source_column }])
 *   onLink(column, { id, name } | null)
 *   onOpen(id)    shows a code set on the Reference data page
 */
export default function CodeSetSection({ table, sets, sourceLinks = [], onLink, onOpen }) {
  const [form, setForm] = useState(null); // { column, name }
  const linked = table.columns.filter((c) => c.codeSet);
  const fromSource = sourceLinks.filter((l) => !table.columns.find((c) => c.name === l.source_column)?.codeSet);
  const known = (name) => (sets ?? []).find((s) => norm(s.name) === norm(name));
  const label = (column) => {
    const c = table.columns.find((x) => x.name === column);
    return c?.label && c.label !== c.name ? `${c.label} (${c.name})` : column;
  };
  // A planned link whose code set now exists in the reference data.
  const resolved = (link) => (link.id === null ? known(link.name) : (sets ?? []).find((s) => s.id === link.id)) ?? null;

  const save = () => {
    const name = form.name.trim();
    if (!form.column || !name) return;
    const set = known(name);
    onLink(form.column, set ? { id: set.id, name: set.name } : { id: null, name });
    setForm(null);
  };

  return (
    <div className="codesets">
      <h4>Reference data</h4>
      {!linked.length && !fromSource.length && !form && (
        <p className="muted small">No code sets. Link an attribute to the code set its values come from, e.g. status → Order status.</p>
      )}
      {(linked.length > 0 || fromSource.length > 0) && (
        <ul className="codesets__list">
          {linked.map((c) => {
            const set = resolved(c.codeSet);
            return (
              <li key={c.name}>
                <span className="key cs">CS</span>
                <code title={c.name}>{label(c.name)}</code> →{' '}
                {set && onOpen ? (
                  <button className="link" onClick={() => onOpen(set.id)} title="Open the code set on the Reference data page">
                    {set.name}
                  </button>
                ) : (
                  <span>{c.codeSet.name}</span>
                )}
                {!set && (
                  <span className="tag" title={sets ? 'There is no code set with this name in the reference data yet' : 'Reference data isn’t available here, so the link is by name'}>
                    {sets ? 'not created yet' : 'by name'}
                  </span>
                )}
                <span className="grow" />
                <button className="link small danger" onClick={() => onLink(c.name, null)} title="Unlink the code set from this attribute">
                  Remove
                </button>
              </li>
            );
          })}
          {fromSource.map((l) => (
            <li key={`src-${l.id}`}>
              <span className="key cs">CS</span>
              <code>{label(l.source_column)}</code> →{' '}
              {onOpen ? <button className="link" onClick={() => onOpen(l.id)}>{l.name}</button> : l.name}
              <span className="tag ok" title="The code set was created from this column in the reference data">created from it</span>
              <span className="grow" />
              <button className="link small" onClick={() => onLink(l.source_column, { id: l.id, name: l.name })} title="Keep the link in this data model too">
                Link
              </button>
            </li>
          ))}
        </ul>
      )}
      {form ? (
        <div className="codesets__form" onKeyDown={(e) => e.key === 'Enter' && e.target.tagName === 'INPUT' && save()}>
          <label>
            <span>Attribute</span>
            <select value={form.column} onChange={(e) => setForm({ ...form, column: e.target.value })} aria-label="Attribute">
              <option value="">Choose…</option>
              {table.columns.map((c) => (
                <option key={c.name} value={c.name}>{label(c.name)}{c.codeSet ? ` (now ${c.codeSet.name})` : ''}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Code set</span>
            <input
              list="codeset-names"
              value={form.name}
              placeholder={sets?.length ? 'Search or type a name…' : 'Name of the code set'}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              aria-label="Code set"
              autoFocus={Boolean(form.column)}
            />
            <datalist id="codeset-names">
              {(sets ?? []).map((s) => <option key={s.id} value={s.name} />)}
            </datalist>
          </label>
          {form.name.trim() && !known(form.name) && (
            <p className="muted small">
              {sets ? 'No code set has this name yet: it is linked by name, and shown as not created yet until one does.' : 'Linked by name.'}
            </p>
          )}
          <div className="codesets__actions">
            <button className="btn small" onClick={() => setForm(null)}>Cancel</button>
            <button className="btn small primary" disabled={!form.column || !form.name.trim()} onClick={save}>Link code set</button>
          </div>
        </div>
      ) : (
        <button className="btn small" onClick={() => setForm({ column: '', name: '' })}>+ Link a code set</button>
      )}
    </div>
  );
}
