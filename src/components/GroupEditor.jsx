import { useEffect, useState } from 'react';
import { useEscape } from '../lib/escape.js';
import { GROUP_COLORS } from '../lib/proposals.js';

/** Renames, recolours or removes a group (its tables stay on the diagram). */
export default function GroupEditor({ group, position, onChange, onUngroup, onTidy, tidying, onClose }) {
  const [name, setName] = useState(group.name);
  useEffect(() => setName(group.name), [group.id, group.name]);
  useEscape(onClose);
  const commit = () => name.trim() && name.trim() !== group.name && onChange({ name: name.trim() });
  return (
    <div className="rel-editor group-editor" style={{ left: position.x, top: position.y }} onContextMenu={(e) => e.preventDefault()}>
      <div className="rel-editor__head">
        <strong>Group</strong>
        <span className="muted small">{group.members.length} table{group.members.length === 1 ? '' : 's'}</span>
        <button className="icon-btn" onClick={onClose} aria-label="Close">×</button>
      </div>
      <label className="rel-editor__line">
        Name
        <input
          value={name}
          maxLength={100}
          autoFocus
          onChange={(e) => setName(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === 'Enter' && (commit(), onClose())}
        />
      </label>
      <div className="rel-editor__line group-editor__colors" role="radiogroup" aria-label="Colour">
        {GROUP_COLORS.map((c) => (
          <button
            key={c}
            className={`swatch color-${c}${group.color === c ? ' active' : ''}`}
            role="radio"
            aria-checked={group.color === c}
            aria-label={c}
            title={c}
            onClick={() => onChange({ color: c })}
          />
        ))}
      </div>
      <div className="rel-editor__actions">
        <button className="btn small danger" onClick={onUngroup} title="Remove the container; the tables stay where they are">
          Ungroup
        </button>
        <span className="grow" />
        {onTidy && (
          <button
            className="btn small"
            onClick={() => (commit(), onTidy())}
            disabled={tidying || group.members.length < 2}
            title="Lay its tables out close together, with the fewest crossing lines and lines over tables, in the least space"
          >
            ✦ Tidy group
          </button>
        )}
        <button className="btn small primary" onClick={() => (commit(), onClose())}>Done</button>
      </div>
      <p className="muted small">Drag the group's header to move its tables. Add or take out tables in a table's details panel.</p>
    </div>
  );
}
