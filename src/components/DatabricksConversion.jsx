import { useEffect, useMemo, useState } from 'react';
import { safeName } from '../lib/dtsx.js';
import { buildUcScript, defaultTargets } from '../lib/tsql2dbx.js';

const STORE = 'erd.ssisTargets';
const load = (key) => {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? '{}')[key] ?? null;
  } catch {
    return null;
  }
};
const store = (key, value) => {
  try {
    const all = JSON.parse(localStorage.getItem(STORE) ?? '{}');
    localStorage.setItem(STORE, JSON.stringify({ ...all, [key]: value }));
  } catch {
    // Storage may be unavailable; the settings still apply now.
  }
};

function CopyButton({ text, label = 'Copy' }) {
  const [state, setState] = useState(label);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('Copied');
    } catch {
      setState('Copy failed');
    }
    setTimeout(() => setState(label), 1500);
  };
  return <button className="btn small" onClick={copy}>{state}</button>;
}

/**
 * The package's SQL converted to Databricks SQL by built-in rules, and rebuilt
 * as a Unity Catalog script: views for source and lookup queries, the Execute
 * SQL statements, and an INSERT per destination. Where each connection lands
 * in Unity Catalog is chosen here (and remembered per package in this browser).
 */
export default function DatabricksConversion({ source, defaults = {}, fileName }) {
  const pkgName = source.package?.name ?? fileName ?? 'package';
  const saved = load(pkgName);
  const [targets, setTargets] = useState(() => ({ ...defaultTargets(source, defaults), ...(saved?.targets ?? {}) }));
  // Views go beside what the package loads: the catalog of a destination's connection.
  const [viewsAt, setViewsAt] = useState(() => {
    if (saved?.viewsAt) return saved.viewsAt;
    const t = defaultTargets(source, defaults);
    const writer = (source.flows ?? []).flatMap((f) => f.destinations).find((d) => d.connection)?.connection;
    return { catalog: defaults.catalog ?? t[writer]?.catalog ?? Object.values(t)[0]?.catalog ?? 'main', schema: `ssis_${safeName(pkgName).toLowerCase()}` };
  });
  useEffect(() => store(pkgName, { targets, viewsAt }), [pkgName, targets, viewsAt]);

  const { script, items } = useMemo(() => buildUcScript(source, { targets, viewsAt }), [source, targets, viewsAt]);
  const changes = items.reduce((n, i) => n + i.changes.reduce((m, c) => m + c.count, 0), 0);
  // REVIEW lines and inline REVIEW comments (not the header that explains them).
  const reviews = (script.match(/^-- REVIEW:|\/\* REVIEW/gm) ?? []).length;
  const setTarget = (name, patch) => setTargets((t) => ({ ...t, [name]: { ...(t[name] ?? {}), ...patch } }));
  const download = () => {
    const url = URL.createObjectURL(new Blob([script], { type: 'text/plain' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `${safeName(pkgName)}_databricks.sql` });
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="dbx">
      <p className="muted small">
        Converted by built-in rules. Nothing is run: copy or download the script, review it, then run it in the Databricks SQL
        editor or a notebook. Lines marked <code>REVIEW</code> need a person.
      </p>

      <h4>Where tables land in Unity Catalog</h4>
      <table className="grid compact pkg-table dbx-targets">
        <thead><tr><th>Connection</th><th>Database</th><th>Catalog</th><th>Schema</th></tr></thead>
        <tbody>
          {(source.connections ?? []).map((c) => (
            <tr key={c.name}>
              <td><strong>{c.name}</strong></td>
              <td>{c.database ?? c.file ?? '—'}</td>
              <td><input value={targets[c.name]?.catalog ?? ''} onChange={(e) => setTarget(c.name, { catalog: e.target.value.trim() })} aria-label={`Catalog for ${c.name}`} /></td>
              <td>
                <input
                  value={targets[c.name]?.schema ?? ''}
                  placeholder="the table's own schema (e.g. dbo)"
                  onChange={(e) => setTarget(c.name, { schema: e.target.value.trim() })}
                  aria-label={`Schema for ${c.name}`}
                />
              </td>
            </tr>
          ))}
          <tr>
            <td colSpan={2}><strong>New views</strong> <span className="muted">(source and lookup queries)</span></td>
            <td><input value={viewsAt.catalog ?? ''} onChange={(e) => setViewsAt((v) => ({ ...v, catalog: e.target.value.trim() }))} aria-label="Catalog for the views" /></td>
            <td><input value={viewsAt.schema ?? ''} onChange={(e) => setViewsAt((v) => ({ ...v, schema: e.target.value.trim() }))} aria-label="Schema for the views" /></td>
          </tr>
        </tbody>
      </table>
      <p className="muted small">
        A source connection mapped to a catalog of its own, with the schema left blank, matches a Lakehouse Federation catalog for that
        database (for example <code>maximo.dbo.workorder</code>), so the views read it where it is.
      </p>

      <div className="dbx-summary">
        <span><strong>{items.length}</strong> statement{items.length === 1 ? '' : 's'} converted</span>
        <span><strong>{changes}</strong> change{changes === 1 ? '' : 's'}</span>
        <span className={reviews ? 'dbx-review-count' : ''}><strong>{reviews}</strong> to review</span>
        <span className="grow" />
        <CopyButton text={script} label="Copy script" />
        <button className="btn small primary" onClick={download}>Download .sql</button>
      </div>

      <details className="pkg-section" open>
        <summary>Unity Catalog script</summary>
        <pre className="pkg-code dbx-script">{script}</pre>
      </details>

      <details className="pkg-section" open>
        <summary>Statement by statement <span className="muted">({items.length})</span></summary>
        {items.map((it, i) => (
          <div key={i} className="pkg-query">
            <div className="pkg-query__head">
              <span className="tag">{it.kind}</span>
              <span>{it.where}</span>
              {it.view && <span className="muted small">→ view <code>{it.view}</code></span>}
              <span className="grow" />
              <CopyButton text={it.sql} />
            </div>
            {it.review.length > 0 && (
              <ul className="dbx-review">
                {it.review.map((r) => <li key={r.rule + r.detail}>{r.detail}</li>)}
              </ul>
            )}
            <pre className="pkg-code">{it.sql}</pre>
            <details className="dbx-detail">
              <summary className="small">{it.changes.length ? `${it.changes.reduce((n, c) => n + c.count, 0)} changes` : 'No changes'} · original T-SQL</summary>
              {it.changes.length > 0 && (
                <ul className="small dbx-changes">
                  {it.changes.map((c) => (
                    <li key={c.rule + c.detail}>
                      {c.rule}
                      {c.detail && <span className="muted"> · {c.detail}</span>}
                      {c.count > 1 && <span className="muted"> ×{c.count}</span>}
                    </li>
                  ))}
                </ul>
              )}
              <pre className="pkg-code">{it.original}</pre>
            </details>
          </div>
        ))}
      </details>
    </div>
  );
}
