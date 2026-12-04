import { useState } from 'react';
import { api } from '../lib/api.js';

/**
 * The first rows of a table, fetched when asked for. Columns that look like
 * personal data arrive masked from the server and are marked here.
 */
export default function SampleSection({ source, table, labelOf }) {
  const [state, setState] = useState(null); // { loading } | { data } | { error }
  // A different table starts with nothing loaded.
  const [shownFor, setShownFor] = useState(table.id);
  if (shownFor !== table.id) {
    setShownFor(table.id);
    setState(null);
  }

  const load = async () => {
    setState({ loading: true });
    try {
      setState({ data: await api.sample(source, table) });
    } catch (err) {
      setState({ error: err.message });
    }
  };

  const data = state?.data;
  return (
    <div className="sample-section">
      <h4>
        Sample data
        {data && <span className="muted"> · {data.rows.length} row{data.rows.length === 1 ? '' : 's'}</span>}
      </h4>
      {!state && <button className="btn small" onClick={load}>Show sample rows</button>}
      {state?.loading && <p className="muted small">Loading…</p>}
      {state?.error && (
        <div className="error inline">
          {state.error} <button className="link" onClick={load}>Try again</button>
        </div>
      )}
      {data && (
        <>
          {data.madeUp && <p className="muted small">The demo schema has no data: these rows are made up to show the layout.</p>}
          {data.columns.some((c) => c.masked) && (
            <p className="muted small">Columns marked <span className="key pii">PII</span> look like personal data and are masked.</p>
          )}
          {data.rows.length === 0 ? (
            <p className="muted small">The table is empty.</p>
          ) : (
            <div className="sample-section__scroll">
              <table className="sample-section__table">
                <thead>
                  <tr>
                    {data.columns.map((c) => (
                      <th key={c.name} title={c.masked ? `Masked: looks like ${c.pii}` : c.name}>
                        {labelOf(c.name)}
                        {c.masked && <span className="key pii">PII</span>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((row, i) => (
                    <tr key={i}>
                      {row.map((v, j) => (
                        <td key={j} className={v === null ? 'null' : undefined} title={v === null ? 'NULL' : String(v)}>
                          {v === null ? 'NULL' : String(v)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <button className="link small" onClick={load}>Refresh</button>
        </>
      )}
    </div>
  );
}
