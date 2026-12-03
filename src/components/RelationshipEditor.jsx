import { useEffect, useRef, useState } from 'react';
import { END_LABELS, ENDS } from '../lib/proposals.js';

// How each end reads in the editor; 'none' draws no marker.
const OPTION_LABELS = { ...END_LABELS, none: 'unspecified (no marker)', arrow: 'an arrow (direction only)' };

/**
 * Edits one relationship's cardinality on the diagram, in crow's foot terms:
 * how many rows of each table go with one row of the other (or unspecified,
 * with no marker), plus optional text shown on the line in place of the
 * default label. Changes apply straight away to the unsaved data model.
 * Drawn relationships can be deleted; others can go back to what the keys
 * imply.
 */
export default function RelationshipEditor({ rel, fromLabel, toLabel, position, onChange, onClear, onResetAnchors, onClose }) {
  const [phrase, setPhrase] = useState(rel.phrase ?? '');
  useEffect(() => setPhrase(rel.phrase ?? ''), [rel.id, rel.phrase]);
  // The line text is what people most often change, so it has the focus when the editor opens.
  const textRef = useRef(null);
  useEffect(() => {
    textRef.current?.focus();
    textRef.current?.select();
  }, [rel.id]);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const current = { fromEnd: rel.childEnd, toEnd: rel.parentEnd, phrase: rel.phrase ?? null };
  const set = (patch) => onChange({ ...current, ...patch });

  const select = (value, onSelect, label) => (
    <select value={value} onChange={(e) => onSelect(e.target.value)} aria-label={label}>
      {ENDS.map((e) => (
        <option key={e} value={e}>{OPTION_LABELS[e]}</option>
      ))}
    </select>
  );

  return (
    <div className="rel-editor" style={{ left: position.x, top: position.y }} onContextMenu={(e) => e.preventDefault()}>
      <div className="rel-editor__head">
        <strong>{fromLabel}</strong> → <strong>{toLabel}</strong>
        {rel.drawn ? <span className="tag proposed">drawn</span> : rel.override && <span className="tag proposed">edited</span>}
        <button className="icon-btn" onClick={onClose} aria-label="Close">×</button>
      </div>
      {rel.via ? (
        <p className="muted small">
          This many-to-many comes from the junction table {rel.via.label}. Edit its two relationships in the logical or
          physical view.
        </p>
      ) : (
        <>
          <div className="rel-editor__line">
            Each <strong>{fromLabel}</strong> has {select(current.toEnd, (toEnd) => set({ toEnd }), `${toLabel} per ${fromLabel}`)}{' '}
            <strong>{toLabel}</strong>
          </div>
          <div className="rel-editor__line">
            Each <strong>{toLabel}</strong> has {select(current.fromEnd, (fromEnd) => set({ fromEnd }), `${fromLabel} per ${toLabel}`)}{' '}
            <strong>{fromLabel}</strong>
          </div>
          <label className="rel-editor__line">
            Line text
            <input
              ref={textRef}
              value={phrase}
              maxLength={100}
              placeholder="Replaces the text on the line, e.g. places"
              onChange={(e) => setPhrase(e.target.value)}
              onBlur={() => phrase.trim() !== (rel.phrase ?? '') && set({ phrase: phrase.trim() || null })}
              onKeyDown={(e) => e.key === 'Enter' && set({ phrase: phrase.trim() || null })}
            />
          </label>
          <div className="rel-editor__actions">
            <button
              className="btn small"
              disabled={current.fromEnd === 'none' && current.toEnd === 'none'}
              title="Draw the line without crow's foot markers at either end"
              onClick={() => set({ fromEnd: 'none', toEnd: 'none' })}
            >
              No cardinality
            </button>
            <button
              className="btn small"
              disabled={current.fromEnd === 'none' && current.toEnd === 'arrow'}
              title={`A plain arrow from ${fromLabel} to ${toLabel}, without cardinality`}
              onClick={() => set({ fromEnd: 'none', toEnd: 'arrow' })}
            >
              Arrow →
            </button>
            <button
              className="btn small"
              disabled={current.fromEnd === current.toEnd}
              title="Swap the two ends: an arrow points the other way, a crow's foot moves to the other table"
              onClick={() => set({ fromEnd: current.toEnd, toEnd: current.fromEnd })}
            >
              Reverse ⇄
            </button>
            {rel.drawn ? (
              <button className="btn small danger" onClick={onClear}>Delete relationship</button>
            ) : (
              rel.override && <button className="btn small" onClick={onClear}>Reset to keys</button>
            )}
            {onResetAnchors && (
              <button className="btn small" title="Let both ends choose the sides that face each other again" onClick={onResetAnchors}>
                Reset connection points
              </button>
            )}
            <span className="grow" />
            <button className="btn small primary" onClick={onClose}>Done</button>
          </div>
          {!rel.drawn && !rel.override && (
            <p className="muted small">Now derived from the keys. Changing it only affects this data model.</p>
          )}
        </>
      )}
    </div>
  );
}
