import { useEffect, useState } from 'react';
import Modal from './Modal.jsx';
import { api } from '../lib/api.js';

/**
 * Every saved data model, by source and schema (the schema on screen first),
 * with a search box. Choosing one opens it; its schema comes with it.
 *   sourceLabel(id), available(id): how to name a source and whether it's connected.
 */
export default function OpenModelDialog({ current, scopeKey, sourceLabel, available, onOpen, onClose }) {
  const [models, setModels] = useState(null);
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');
  useEffect(() => {
    api.allModels().then(setModels).catch((err) => setError(err.message));
  }, []);
  const q = query.trim().toLowerCase();
  const matches = (models ?? []).filter(
    (m) => !q || m.name.toLowerCase().includes(q) || (m.description ?? '').toLowerCase().includes(q) || m.scope.toLowerCase().includes(q),
  );
  const keys = [...new Set(matches.map((m) => `${m.source_system}|${m.scope}`))].sort((a, b) => (a === scopeKey ? -1 : b === scopeKey ? 1 : 0));
  return (
    <Modal title="Open a data model" subtitle="Saved models of every schema; the schema opens with the model" onClose={onClose} wide>
      <input
        type="search"
        className="open-model__search"
        placeholder="Search models…"
        value={query}
        autoFocus
        onChange={(e) => setQuery(e.target.value)}
        aria-label="Search models"
      />
      {error && <div className="error inline">{error}</div>}
      {!models && !error && <p className="muted">Loading…</p>}
      {models && !matches.length && <p className="muted">{models.length ? 'No models match.' : 'No saved data models yet. Use Actions → Save as… to save one.'}</p>}
      {keys.map((key) => {
        const [src, sc] = key.split('|');
        return (
          <section key={key} className="open-model__group">
            <h4>
              {src === 'blank' ? 'Blank models' : `${sourceLabel(src)} · ${sc}`}
              {key === scopeKey && <span className="tag">this schema</span>}
            </h4>
            <ul>
              {matches
                .filter((m) => `${m.source_system}|${m.scope}` === key)
                .map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      className={`open-model__item${m.id === current ? ' current' : ''}`}
                      disabled={!available(src)}
                      title={available(src) ? undefined : `${sourceLabel(src)} isn't connected to this app`}
                      onClick={() => onOpen(m.id)}
                    >
                      <span className="open-model__name">
                        {m.name}
                        {m.id === current && <span className="tag">open</span>}
                      </span>
                      {m.description && <span className="muted small">{m.description}</span>}
                      <span className="muted small">
                        {m.entity_count} proposed · v{m.version} · {m.updated_by}
                      </span>
                    </button>
                  </li>
                ))}
            </ul>
          </section>
        );
      })}
    </Modal>
  );
}
