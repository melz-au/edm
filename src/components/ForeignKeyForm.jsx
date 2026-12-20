import { useMemo, useState } from 'react';
import { suggestForeignKey } from '../lib/proposals.js';

export const newForeignKeyId = () => `fk:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// Types compared without their size or precision: varchar(20) and varchar(50) can hold each other's keys.
const baseType = (t) => String(t ?? '').toLowerCase().replace(/\(.*$/, '').trim();
const colLabel = (c) => (c.label && c.label !== c.name ? `${c.name} (${c.label})` : c.name);

/**
 * Defines a foreign key: which columns of the table that holds it point at
 * which key columns of the table it references. The referenced columns are
 * that table's primary key, or a column picked when it has none; each is
 * paired with a column of the holding table, guessed from the names.
 *
 *   tables    every table on the diagram ({ id, name, label, columns, external })
 *   childId   the table that holds the key; with `pair`, either of the two
 *   parentId  the table it references (fixed when given)
 *   pair      [aId, bId] for a line between two tables: the key goes in either
 *   column    a column of the holding table to use for the (first) key column
 *   onSave({ from: { table, columns }, to: { table, columns } })
 */
export default function ForeignKeyForm({ tables, childId, parentId = null, pair = null, column = null, onSave, onCancel }) {
  const byId = useMemo(() => new Map(tables.map((t) => [t.id, t])), [tables]);
  const [holder, setHolder] = useState(childId);
  const [target, setTarget] = useState(parentId ?? (pair ? pair.find((id) => id !== childId) ?? childId : ''));
  const [picked, setPicked] = useState(''); // the referenced column when the target has no primary key
  const child = byId.get(holder);
  const parent = byId.get(target);
  const pk = parent ? parent.columns.filter((c) => c.pk).map((c) => c.name) : [];
  const keyCols = pk.length ? pk : picked ? [picked] : [];

  // The holding table's column for each referenced column, starting from a guess by name.
  const guess = useMemo(
    () => (child && parent && keyCols.length ? suggestForeignKey(child, parent, keyCols) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [holder, target, keyCols.join('|')],
  );
  const [chosen, setChosen] = useState({});
  const pairKey = `${holder}|${target}`;
  const columnFor = (k) =>
    chosen[pairKey]?.[k] ?? (column && holder === childId && k === keyCols[0] ? column : guess.find((g) => g.parent === k)?.child) ?? '';
  const choose = (k, v) => setChosen((c) => ({ ...c, [pairKey]: { ...(c[pairKey] ?? {}), [k]: v } }));

  const pairs = keyCols.map((k) => ({ parent: k, child: columnFor(k) }));
  const complete = pairs.length > 0 && pairs.every((p) => p.child);
  const repeated = new Set(pairs.map((p) => p.child)).size !== pairs.length;
  const typeOf = (t, name) => t?.columns.find((c) => c.name === name)?.type;

  const swap = () => {
    const [a, b] = [target, holder];
    setHolder(a);
    setTarget(b);
    setPicked('');
  };

  const save = () => {
    if (!complete || repeated) return;
    onSave({ from: { table: holder, columns: pairs.map((p) => p.child) }, to: { table: target, columns: pairs.map((p) => p.parent) } });
  };

  const sorted = [...tables].filter((t) => t.columns.length).sort((a, b) => (a.label ?? a.name).localeCompare(b.label ?? b.name));
  const name = (t) => t?.label ?? t?.name ?? '';

  return (
    <div className="fk-form" onKeyDown={(e) => e.key === 'Enter' && e.target.tagName !== 'BUTTON' && save()}>
      <div className="fk-form__line">
        <strong>{name(child)}</strong>
        <span className="muted">references</span>
        {pair || parentId ? (
          <strong>{name(parent)}</strong>
        ) : (
          <select
            value={target}
            onChange={(e) => {
              setTarget(e.target.value);
              setPicked('');
            }}
            aria-label="Referenced table"
          >
            <option value="">Choose a table…</option>
            {sorted.map((t) => (
              <option key={t.id} value={t.id}>
                {name(t)}
                {t.id === holder ? ' (itself)' : t.external ? ` (${t.schema ?? 'other schema'})` : ''}
              </option>
            ))}
          </select>
        )}
        {pair && pair[0] !== pair[1] && (
          <button type="button" className="link small" onClick={swap} title="Put the foreign key in the other table">
            Swap ⇄
          </button>
        )}
      </div>

      {parent && !pk.length && (
        <label className="fk-form__line">
          <span className="muted small">{name(parent)} has no primary key. Referenced column</span>
          <select value={picked} onChange={(e) => setPicked(e.target.value)} aria-label="Referenced column">
            <option value="">Choose…</option>
            {parent.columns.map((c) => (
              <option key={c.name} value={c.name}>{colLabel(c)}</option>
            ))}
          </select>
        </label>
      )}

      {pairs.length > 0 && (
        <table className="fk-form__pairs">
          <thead>
            <tr>
              <th>{name(child)}</th>
              <th />
              <th>{name(parent)}</th>
            </tr>
          </thead>
          <tbody>
            {pairs.map((p) => {
              const a = baseType(typeOf(child, p.child));
              const b = baseType(typeOf(parent, p.parent));
              return (
                <tr key={p.parent}>
                  <td>
                    <select value={p.child} onChange={(e) => choose(p.parent, e.target.value)} aria-label={`Column holding ${p.parent}`}>
                      <option value="">Choose a column…</option>
                      {child.columns.map((c) => (
                        <option key={c.name} value={c.name}>{colLabel(c)}</option>
                      ))}
                    </select>
                    {p.child && a && b && a !== b && (
                      <div className="fk-form__warn small" title="The key can still be defined">
                        ⚠ {typeOf(child, p.child)} holds {typeOf(parent, p.parent)}?
                      </div>
                    )}
                  </td>
                  <td className="muted">→</td>
                  <td><code>{p.parent}</code></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {repeated && <div className="fk-form__warn small">Use a different column for each key column.</div>}

      <div className="fk-form__actions">
        <button type="button" className="btn small" onClick={onCancel}>Cancel</button>
        <button type="button" className="btn small primary" disabled={!complete || repeated} onClick={save}>
          Add foreign key
        </button>
      </div>
    </div>
  );
}
