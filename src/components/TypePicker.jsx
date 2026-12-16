import { useEffect, useMemo, useRef, useState } from 'react';
import { baseOf, buildType, checkType, isDatabricks, typeCatalog } from '../lib/datatypes.js';

/** Closes when a click lands outside `ref`. */
function useOutside(ref, onOutside) {
  const cb = useRef(onOutside);
  cb.current = onOutside;
  useEffect(() => {
    const down = (e) => ref.current && !ref.current.contains(e.target) && cb.current();
    document.addEventListener('mousedown', down, true);
    return () => document.removeEventListener('mousedown', down, true);
  }, [ref]);
}

/** The parts of a parameterised type, from the current value when it is that kind, else sensible defaults. */
function partsOf(source, entry, current) {
  const pg = !isDatabricks(source);
  const cur = current && baseOf(source, current)?.name === entry.name ? checkType(source, current).type : null;
  const inner = cur?.match(/^[^<(]+[<(]([\s\S]*)[>)]/)?.[1] ?? '';
  if (entry.params === 'ps') {
    const [p, s] = inner.split(',').map((x) => x.trim());
    return { precision: p || '18', scale: s || '2' };
  }
  if (entry.params === 'n') return { length: inner || (entry.name.toLowerCase() === 'char' ? '10' : '255') };
  if (pg) return {};
  if (entry.params === 'elem') return { element: inner || 'STRING' };
  if (entry.params === 'kv') {
    // Split at the top-level comma.
    let depth = 0;
    let at = -1;
    for (let i = 0; i < inner.length; i++) {
      if ('<('.includes(inner[i])) depth++;
      else if ('>)'.includes(inner[i])) depth--;
      else if (inner[i] === ',' && depth === 0) {
        at = i;
        break;
      }
    }
    return at < 0 ? { key: 'STRING', value: 'STRING' } : { key: inner.slice(0, at).trim(), value: inner.slice(at + 1).trim() };
  }
  return { fields: inner || 'name: STRING' };
}

/**
 * Picks a column data type from the types the model's platform supports:
 * Databricks SQL types for Unity Catalog (and demo and blank models), Postgres
 * types for Lakebase. Search, or type a type (DECIMAL(10,2), ARRAY<INT>…);
 * types with sizes or element types open a small form with a preview.
 */
export default function TypePicker({ source, value, onPick, onClose, style }) {
  const catalog = typeCatalog(source);
  const pg = !isDatabricks(source);
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const [detail, setDetail] = useState(null); // { entry, parts }
  const ref = useRef(null);
  useOutside(ref, onClose);
  const current = value ? checkType(source, value) : null;
  const currentBase = value ? baseOf(source, value)?.name : null;

  const query = q.trim();
  const typed = query ? checkType(source, query) : null;
  const items = useMemo(() => {
    const ql = query.toLowerCase();
    const list = catalog.filter((t) => !ql || t.name.toLowerCase().includes(ql) || t.hint.toLowerCase().includes(ql) || t.group.toLowerCase().includes(ql));
    const out = [];
    // A typed type is offered when it has sizes or element types, or nothing in the list matches
    // (so "dec" finds DECIMAL to size, rather than DECIMAL(10,0) straight away).
    if (typed?.ok && !list.some((t) => t.name === typed.type) && (/[(<]/.test(query) || !list.length)) out.push({ use: typed.type });
    return [...out, ...list.map((t) => ({ entry: t }))];
  }, [catalog, query, typed?.ok, typed?.type]);

  const choose = (it) => {
    if (!it) return;
    if (it.use) {
      onPick(it.use);
      onClose();
    } else if (it.entry.params) setDetail({ entry: it.entry, parts: partsOf(source, it.entry, value) });
    else {
      onPick(it.entry.name);
      onClose();
    }
  };

  const keys = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setI((x) => (x + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(items.length, 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(items[i]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  if (detail) {
    const { entry, parts } = detail;
    const built = buildType(source, entry.name, parts);
    const check = checkType(source, built);
    const set = (patch) => setDetail({ entry, parts: { ...parts, ...patch } });
    const use = () => {
      if (!check.ok) return;
      onPick(check.type);
      onClose();
    };
    const onKey = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        use();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setDetail(null);
      }
    };
    const simple = catalog.filter((t) => !['elem', 'kv', 'fields'].includes(t.params)).map((t) => t.example ?? t.name);
    return (
      <div className="gp-pop tp" ref={ref} style={style} role="dialog" aria-label={`${entry.name} type`}>
        <div className="tp-detail">
          <button type="button" className="gp-ghost tp-back" onClick={() => setDetail(null)}>← {entry.name}</button>
          <div className="muted small">{entry.hint}</div>
          <datalist id="tp-simple">{simple.map((t) => <option key={t} value={t} />)}</datalist>
          {entry.params === 'ps' && (
            <div className="tp-fields">
              <label>Precision<input autoFocus type="number" min={1} max={pg ? 1000 : 38} value={parts.precision} onChange={(e) => set({ precision: e.target.value })} onKeyDown={onKey} /></label>
              <label>Scale<input type="number" min={0} value={parts.scale} onChange={(e) => set({ scale: e.target.value })} onKeyDown={onKey} /></label>
            </div>
          )}
          {entry.params === 'n' && (
            <div className="tp-fields">
              <label>Length<input autoFocus type="number" min={1} value={parts.length} onChange={(e) => set({ length: e.target.value })} onKeyDown={onKey} /></label>
            </div>
          )}
          {entry.params === 'elem' && (
            <div className="tp-fields">
              <label className="tp-wide">Element type<input autoFocus list="tp-simple" value={parts.element} onChange={(e) => set({ element: e.target.value })} onKeyDown={onKey} /></label>
            </div>
          )}
          {entry.params === 'kv' && (
            <div className="tp-fields">
              <label>Key type<input autoFocus list="tp-simple" value={parts.key} onChange={(e) => set({ key: e.target.value })} onKeyDown={onKey} /></label>
              <label>Value type<input list="tp-simple" value={parts.value} onChange={(e) => set({ value: e.target.value })} onKeyDown={onKey} /></label>
            </div>
          )}
          {entry.params === 'fields' && (
            <div className="tp-fields">
              <label className="tp-wide">
                Fields
                <textarea autoFocus rows={3} value={parts.fields} onChange={(e) => set({ fields: e.target.value })} onKeyDown={(e) => (e.key === 'Enter' && (e.metaKey || e.ctrlKey) ? (e.preventDefault(), use()) : e.key === 'Escape' ? onKey(e) : null)} placeholder="name: STRING, amount: DECIMAL(18,2)" />
              </label>
              <div className="muted small">One <code>name: TYPE</code> per field, separated by commas. ⌘/Ctrl+Enter to use.</div>
            </div>
          )}
          <div className={`tp-preview${check.ok ? '' : ' tp-preview--bad'}`} role="status">
            {check.ok ? <code>{check.type}</code> : check.error}
          </div>
          <div className="tp-actions">
            <button type="button" className="btn small" onClick={() => setDetail(null)}>Back</button>
            <button type="button" className="btn small primary" disabled={!check.ok} onClick={use}>Use {check.ok ? check.type : 'type'}</button>
          </div>
        </div>
      </div>
    );
  }

  let lastGroup = null;
  return (
    <div className="gp-pop tp gp-select" ref={ref} style={style} role="dialog" aria-label="Choose a data type">
      <div className="gp-select__head">
        <input
          autoFocus
          value={q}
          placeholder={pg ? 'Search, or type a type like numeric(10,2)…' : 'Search, or type a type like DECIMAL(10,2)…'}
          aria-label="Search data types"
          onChange={(e) => {
            setQ(e.target.value);
            setI(0);
          }}
          onKeyDown={keys}
        />
      </div>
      <div className="gp-select__list" role="listbox">
        <div className="gp-select__title">
          {pg ? 'Lakebase (Postgres) types' : 'Databricks types'}
          {value && (
            <span className="tp-current">
              {' '}· now <code>{value}</code>
              {current && !current.ok && <span className="tp-warn" title={current.error}> ⚠ not a {pg ? 'Lakebase' : 'Databricks'} type</span>}
            </span>
          )}
        </div>
        {items.map((it, k) => {
          const head = it.entry && it.entry.group !== lastGroup ? it.entry.group : null;
          if (it.entry) lastGroup = it.entry.group;
          const isCurrent = it.entry ? it.entry.name === currentBase : false;
          return (
            <div key={it.use ? `use:${it.use}` : it.entry.name}>
              {head && <div className="tp-group">{head}</div>}
              <button
                type="button"
                role="option"
                aria-selected={k === i}
                className={k === i ? 'active' : ''}
                onMouseEnter={() => setI(k)}
                onClick={() => choose(it)}
              >
                {it.use ? (
                  <>
                    <span className="muted">Use</span> <code className="tp-name">{it.use}</code>
                  </>
                ) : (
                  <>
                    <code className="tp-name">{it.entry.name}</code>
                    <span className="tp-hint">{it.entry.hint}</span>
                    {it.entry.params && <span className="tp-more" aria-hidden="true">›</span>}
                    {isCurrent && <span className="gp-check">✓</span>}
                  </>
                )}
              </button>
            </div>
          );
        })}
        {!items.length && (
          <div className="small tp-none">
            {typed && !typed.ok ? typed.error : 'No types match.'}
          </div>
        )}
      </div>
    </div>
  );
}
