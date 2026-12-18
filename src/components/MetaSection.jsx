import { useEffect, useState } from 'react';
import { entityName } from '../lib/modelLevels.js';
import { ENTITY_STATUSES, statusOf } from '../lib/entityStatus.js';

const asText = (meta) => ({
  name: meta?.name ?? '',
  description: meta?.description ?? '',
  owner: meta?.owner ?? '',
  tags: (meta?.tags ?? []).join(', '),
  notes: meta?.notes ?? '',
});

/**
 * What the data model says about an entity: description, owner, tags and
 * notes. Saved with the data model, never written to the source. Each field
 * is applied when it loses focus.
 */
export default function MetaSection({ table, meta, onChange }) {
  const [draft, setDraft] = useState(() => asText(meta));
  useEffect(() => setDraft(asText(meta)), [meta]);
  const field = (key) => ({
    value: draft[key],
    onChange: (e) => setDraft((d) => ({ ...d, [key]: e.target.value })),
    onBlur: () => {
      if (draft[key] !== asText(meta)[key]) onChange({ [key]: key === 'tags' ? draft.tags.split(',') : draft[key] });
    },
  });
  return (
    <div className="meta-section">
      <h4>Status</h4>
      <div className="segmented entity-status" role="radiogroup" aria-label="Status">
        {ENTITY_STATUSES.map((s) => (
          <button
            key={s.id}
            type="button"
            role="radio"
            aria-checked={statusOf(meta) === s.id}
            className={`${s.id}${statusOf(meta) === s.id ? ' active' : ''}`}
            title={s.hint}
            onClick={() => statusOf(meta) !== s.id && onChange({ status: s.id })}
          >
            {s.label}
          </button>
        ))}
      </div>
      <h4>Description and notes</h4>
      <label className="field">
        <span>Business name</span>
        <input
          placeholder={entityName(table.name)}
          title="Shown in the logical and conceptual views in place of the generated name"
          {...field('name')}
        />
      </label>
      <label className="field">
        <span>Description</span>
        <textarea
          rows={2}
          placeholder={table.proposed ? 'What this entity holds (also its DDL comment)' : 'What this entity means in the model'}
          {...field('description')}
        />
      </label>
      {table.comment && !table.proposed && <div className="muted small">The source says: {table.comment}</div>}
      <div className="meta-section__row">
        <label className="field">
          <span>Owner</span>
          <input placeholder="Team or person" {...field('owner')} />
        </label>
        <label className="field">
          <span>Tags</span>
          <input placeholder="e.g. master, gold" {...field('tags')} />
        </label>
      </div>
      <label className="field">
        <span>Notes</span>
        <textarea rows={3} placeholder="Decisions, open questions, sources…" {...field('notes')} />
      </label>
      <div className="muted small">Saved with the data model; the source isn't changed.</div>
    </div>
  );
}
