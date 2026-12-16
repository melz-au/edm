import { useState } from 'react';
import { packageSqlScript } from '../lib/dtsx.js';
import DatabricksConversion from './DatabricksConversion.jsx';

const copy = async (text, done) => {
  try {
    await navigator.clipboard.writeText(text);
    done('Copied');
  } catch {
    done('Copy failed');
  }
};

function CopyButton({ text }) {
  const [label, setLabel] = useState('Copy');
  return (
    <button
      className="btn small"
      onClick={() => copy(text, (l) => {
        setLabel(l);
        setTimeout(() => setLabel('Copy'), 1500);
      })}
    >
      {label}
    </button>
  );
}

const Section = ({ title, count, children }) => (
  <details className="pkg-section" open={count > 0}>
    <summary>
      {title} <span className="muted">({count})</span>
    </summary>
    {count ? children : <p className="muted small">None in this package.</p>}
  </details>
);

/**
 * Everything readable in an SSIS package: connections, the SQL it runs (with
 * where and against which connection), variables, property expressions and
 * script code. `source` is parseDtsx(...).source.
 */
export default function PackageSource({ source, fileName, ucDefaults, focus }) {
  const [mode, setMode] = useState('original');
  // Traced from a table: show only the queries that touch it, until "Show all".
  const [onlyFocus, setOnlyFocus] = useState(Boolean(focus?.queries?.length));
  const queries = source.queries ?? [];
  const focused = new Set(focus?.queries ?? []);
  const roleOf = new Map((focus?.uses ?? []).map((u) => [u.query, u.role]));
  const shown = queries.map((q, i) => [q, i]).filter(([, i]) => !onlyFocus || focused.has(i));
  const download = () => {
    const url = URL.createObjectURL(new Blob([packageSqlScript(source)], { type: 'text/plain' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `${(source.package?.name ?? fileName ?? 'package').replace(/[^\w.-]+/g, '_')}.sql` });
    a.click();
    URL.revokeObjectURL(url);
  };
  const conn = new Map((source.connections ?? []).map((c) => [c.name, c]));
  const p = source.package ?? {};

  return (
    <div className="pkg-source">
      <div className="pkg-source__head">
        <div>
          <strong>{p.name ?? fileName ?? 'Package'}</strong>
          {p.description && <div className="muted small">{p.description}</div>}
          <div className="muted small">
            {[
              p.creator && `Created by ${p.creator}`,
              p.created,
              p.kind ? [p.kind, p.productVersion].filter(Boolean).join(', ') : p.productVersion && `SSIS ${p.productVersion}`,
              p.files?.length > 1 && `from ${p.files.join(', ')}`,
              p.protection && `Protection: ${p.protection}`,
            ].filter(Boolean).join(' · ')}
          </div>
        </div>
        <button className="btn small" disabled={!queries.some((q) => q.sql)} onClick={download}>Download all as .sql</button>
      </div>
      <div className="segmented pkg-mode" role="tablist" aria-label="Show">
        <button className={mode === 'original' ? 'active' : ''} onClick={() => setMode('original')}>Original (T-SQL)</button>
        <button className={mode === 'databricks' ? 'active' : ''} disabled={p.encryptedAll || !queries.length} onClick={() => setMode('databricks')}>
          Databricks SQL
        </button>
      </div>
      {mode === 'databricks' ? (
        <DatabricksConversion source={source} defaults={ucDefaults ?? {}} fileName={fileName} />
      ) : (
      <>
      {p.encryptedAll && (
        <div className="error inline">This package is encrypted as a whole, so nothing in it can be read. Save it with another protection level in Visual Studio to see its source.</div>
      )}

      {focus?.queries?.length > 0 && (
        <div className="pkg-focus small">
          <strong>{focus.name}</strong> is used in {focus.queries.length} {focus.queries.length === 1 ? 'place' : 'places'} in this package
          {onlyFocus ? ' (other queries are hidden).' : ', highlighted below.'}{' '}
          <button className="link" onClick={() => setOnlyFocus((v) => !v)}>
            {onlyFocus ? `Show all ${queries.length} queries` : `Show only these`}
          </button>
        </div>
      )}

      <Section title="Queries and tables" count={shown.length}>
        {shown.map(([q, i]) => {
          const c = conn.get(q.connection);
          return (
            <div key={i} className={`pkg-query${focused.has(i) ? ' pkg-query--focus' : ''}`}>
              <div className="pkg-query__head">
                {roleOf.has(i) && <span className={`tag pkg-role pkg-role--${roleOf.get(i).replace(' ', '-')}`}>{focus.name} · {roleOf.get(i)}</span>}
                <span className="tag">{q.kind}</span>
                <span>{q.where}</span>
                <span className="muted small">
                  · connection {q.connection ? <strong>{q.connection}</strong> : 'not set'}
                  {c && (c.server || c.database) ? ` (${[c.server, c.database].filter(Boolean).join(' / ')})` : ''}
                </span>
                <span className="grow" />
                {q.sql && <CopyButton text={q.sql} />}
              </div>
              {q.variable && (
                <div className="muted small">
                  From variable <code>{q.variable}</code>
                  {q.variableExpression && <> , set by the expression <code>{q.variableExpression}</code></>}
                </div>
              )}
              {q.note && <div className="muted small">{q.note}</div>}
              {q.sql ? <pre className="pkg-code">{q.sql}</pre> : q.table && <div className="small">Table <code>{q.table}</code></div>}
              {q.expression && (
                <div className="pkg-expression small">
                  At run time this is replaced by the expression:
                  <pre className="pkg-code">{q.expression}</pre>
                </div>
              )}
            </div>
          );
        })}
      </Section>

      <Section title="Connections" count={source.connections?.length ?? 0}>
        <table className="grid compact pkg-table">
          <thead><tr><th>Name</th><th>Type</th><th>Server</th><th>Database</th><th>Provider / file</th></tr></thead>
          <tbody>
            {(source.connections ?? []).map((c) => (
              <tr key={c.name} title={c.connectionString ?? c.file ?? ''}>
                <td><strong>{c.name}</strong></td>
                <td>{c.type}</td>
                <td>{c.server ?? '—'}</td>
                <td>{c.database ?? '—'}</td>
                <td>{c.file ?? c.provider ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">Hover a connection for its connection string; passwords are masked.</p>
      </Section>

      {source.measures && (
        <Section title="Measures and calculations" count={source.measures.length}>
          <p className="muted small">
            Measures are calculated when the model is queried, so they aren't columns and aren't added to the data model. Their {[...new Set(source.measures.map((m) => m.language))].join(' and ')} is kept here to rewrite as SQL views or queries.
          </p>
          {source.measures.map((m, i) => (
            <div key={i} className="pkg-query">
              <div className="pkg-query__head">
                <span className="tag">{m.language}</span>
                <span><strong>{m.name}</strong> in {m.table}</span>
                {m.format && <span className="muted small">· format {m.format}</span>}
                <span className="grow" />
                <CopyButton text={m.expression} />
              </div>
              <pre className="pkg-code">{m.expression}</pre>
            </div>
          ))}
        </Section>
      )}

      {!p.kind && (
      <>
      <Section title="Variables" count={source.variables?.length ?? 0}>
        <table className="grid compact pkg-table">
          <thead><tr><th>Name</th><th>Scope</th><th>Value</th><th>Expression</th></tr></thead>
          <tbody>
            {(source.variables ?? []).map((v) => (
              <tr key={`${v.scope}|${v.name}`}>
                <td><code>{v.name}</code></td>
                <td>{v.scope}</td>
                <td className="pkg-wrap">{v.value || '—'}</td>
                <td className="pkg-wrap">{v.expression ? <code>{v.expression}</code> : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="Property expressions" count={source.expressions?.length ?? 0}>
        {(source.expressions ?? []).map((x, i) => (
          <div key={i} className="pkg-query">
            <div className="pkg-query__head">
              <span>"{x.where}"</span>
              <code>{x.property}</code>
              <span className="grow" />
              <CopyButton text={x.expression} />
            </div>
            <pre className="pkg-code">{x.expression}</pre>
          </div>
        ))}
      </Section>

      <Section title="Scripts" count={source.scripts?.length ?? 0}>
        {(source.scripts ?? []).map((x, i) => (
          <div key={i} className="pkg-query">
            <div className="pkg-query__head">
              <span className="tag">{x.kind}</span>
              <span>{x.where}</span>
              {x.language && <span className="muted small">· {x.language}</span>}
            </div>
            {x.files?.length ? (
              x.files.map((f) => (
                <details key={f.name} className="pkg-file">
                  <summary>
                    <code>{f.name}</code> <CopyButton text={f.code} />
                  </summary>
                  <pre className="pkg-code">{f.code}</pre>
                </details>
              ))
            ) : (
              <div className="muted small">Only compiled code is stored for this script (older packages), so its source can't be shown.</div>
            )}
          </div>
        ))}
      </Section>
      </>
      )}
      </>
      )}
    </div>
  );
}
