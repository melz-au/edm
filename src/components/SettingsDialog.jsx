import Modal from './Modal.jsx';

/**
 * Where the diagram's tables come from (source, then catalog and schema) and
 * how the canvas behaves. Choices apply as they're made, as the old sidebar
 * pickers did: the diagram loads once a schema is chosen.
 */
export default function SettingsDialog({
  sources,
  config,
  source,
  onSource,
  catalogs,
  catalog,
  onCatalog,
  schemas,
  schema,
  onSchema,
  wheel,
  onWheel,
  lineStyles,
  lineStyle,
  onLineStyle,
  onClose,
}) {
  const ready = source === 'demo' || (source === 'uc' ? Boolean(catalog && schema) : Boolean(schema));
  return (
    <Modal
      title="Settings"
      subtitle="Where the diagram's tables come from, and how the canvas looks and moves"
      onClose={onClose}
      footer={
        <button className="btn primary" onClick={onClose}>
          {ready ? 'Done' : 'Close'}
        </button>
      }
    >
      <div className="settings">
        <section>
          <h4>Source</h4>
          <div className="segmented">
            {sources.map((s) => {
              const available = !config || config.sources[s.id]?.available;
              return (
                <button
                  key={s.id}
                  className={source === s.id ? 'active' : ''}
                  disabled={!available}
                  title={available ? undefined : `${s.label} is not configured for this app`}
                  onClick={() => onSource(s.id)}
                >
                  {s.label}
                </button>
              );
            })}
          </div>
          {source === 'demo' && <p className="muted small">A sample retail schema, for trying the app out.</p>}
        </section>

        {source === 'uc' && (
          <section>
            {config?.sources.uc.identity && <div className="conn muted">Querying as {config.sources.uc.identity}</div>}
            <label className="field">
              <span>Catalog</span>
              <select value={catalog} onChange={(e) => onCatalog(e.target.value)} autoFocus={!catalog}>
                <option value="">Select a catalog…</option>
                {catalogs.map((c) => (
                  <option key={c.name} value={c.name}>{c.name}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Schema</span>
              <select value={schema} disabled={!catalog} onChange={(e) => onSchema(e.target.value)}>
                <option value="">Select a schema…</option>
                {schemas.map((s) => (
                  <option key={s.name} value={s.name}>{s.name}</option>
                ))}
              </select>
            </label>
          </section>
        )}

        {source === 'lakebase' && (
          <section>
            {config?.sources.lakebase.host && (
              <div className="conn">
                <div>{config.sources.lakebase.database}</div>
                <div className="muted">{config.sources.lakebase.host}</div>
              </div>
            )}
            <label className="field">
              <span>Schema</span>
              <select value={schema} onChange={(e) => onSchema(e.target.value)} autoFocus={!schema}>
                <option value="">Select a schema…</option>
                {schemas.map((s) => (
                  <option key={s.name} value={s.name}>{s.name}</option>
                ))}
              </select>
            </label>
          </section>
        )}

        <section>
          <h4>Connector lines</h4>
          <div className="segmented">
            {lineStyles.map((s) => (
              <button key={s.id} className={lineStyle === s.id ? 'active' : ''} onClick={() => onLineStyle(s.id)}>
                {s.label}
              </button>
            ))}
          </div>
          <p className="muted small">
            {lineStyle === 'smoothstep'
              ? 'Right-angled lines. Hold Shift while dragging a table to straighten its lines.'
              : lineStyle === 'straight'
                ? 'Straight lines from table to table.'
                : 'Curved lines between tables.'}
          </p>
        </section>

        <section>
          <h4>Scroll wheel</h4>
          <div className="segmented">
            {[['zoom', 'Zoom'], ['pan', 'Pan']].map(([id, label]) => (
              <button key={id} className={wheel === id ? 'active' : ''} onClick={() => onWheel(id)}>
                {label}
              </button>
            ))}
          </div>
          <p className="muted small">
            {wheel === 'zoom' ? 'The wheel zooms at the pointer; drag the canvas to pan.' : 'The wheel pans; hold Ctrl or ⌘ to zoom.'}
          </p>
        </section>
      </div>
    </Modal>
  );
}
