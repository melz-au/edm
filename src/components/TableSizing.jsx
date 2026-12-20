import { useRef, useState } from 'react';

/** A value kept in this browser's storage; falls back to `initial` when storage is unavailable. */
export function useStoredState(key, initial, valid = () => true) {
  const [value, setValue] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      if (saved !== null && valid(saved)) return saved;
    } catch {
      // No storage (private window, blocked): the default.
    }
    return initial;
  });
  const update = (next) => {
    setValue((prev) => {
      const v = typeof next === 'function' ? next(prev) : next;
      try {
        localStorage.setItem(key, JSON.stringify(v));
      } catch {
        // Not kept past this visit.
      }
      return v;
    });
  };
  return [value, update];
}

const isWidths = (w) => w && typeof w === 'object' && !Array.isArray(w) && Object.values(w).every((v) => Number.isFinite(v));
export const MIN_COLUMN_WIDTH = 60;
const MAX_COLUMN_WIDTH = 1600;

/**
 * Column widths for a table, by column key, kept in this browser. Empty means
 * the browser sizes the columns itself; once one is resized, every shown
 * column gets a width (the current ones are measured first, so nothing jumps)
 * and the table switches to a fixed layout.
 *
 *   const sizing = useColumnWidths('erd.glossary.attrWidths');
 *   const cols = [['name', 220], ['type', 140]];   // shown columns, with a width for any not sized yet
 *   <table ref={sizing.tableRef} style={sizing.tableStyle(cols)}>
 *     <colgroup>{cols.map(([k, w]) => <col key={k} style={sizing.colStyle(k, w)} />)}</colgroup>
 *     <th data-col="name">… <ResizeHandle sizing={sizing} col="name" label="Attribute" /></th>
 *
 * A sized table is exactly as wide as its columns (it may leave space on the
 * right, or scroll sideways), so dragging an edge moves only that edge.
 */
export function useColumnWidths(storageKey) {
  const [widths, setWidths] = useStoredState(storageKey, {}, isWidths);
  const tableRef = useRef(null);
  const sized = Object.keys(widths).length > 0;

  /** The widths of every shown column as drawn now, by key. */
  const measure = () => {
    const out = {};
    for (const th of tableRef.current?.querySelectorAll('thead th[data-col]') ?? []) {
      out[th.dataset.col] = Math.round(th.getBoundingClientRect().width);
    }
    return out;
  };
  const clamp = (w) => Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(w)));

  return {
    tableRef,
    sized,
    widths,
    tableStyle: (cols) =>
      sized ? { tableLayout: 'fixed', width: cols.reduce((sum, [k, fallback]) => sum + (widths[k] ?? fallback), 0) } : undefined,
    /** A column's width; `fallback` for a column shown after the others were sized. */
    colStyle: (key, fallback) => (sized ? { width: widths[key] ?? fallback } : undefined),
    /** Starts a resize: freezes every column at its drawn width and returns the column's. */
    start(key) {
      const now = { ...measure(), ...widths };
      setWidths(now);
      return now[key] ?? MIN_COLUMN_WIDTH;
    },
    set(key, width) {
      setWidths((w) => ({ ...w, [key]: clamp(width) }));
    },
    reset() {
      setWidths({});
    },
  };
}

/**
 * The grip on a header cell's right edge: drag to resize the column, arrow
 * keys to nudge it, double-click to let the browser size every column again.
 */
export function ResizeHandle({ sizing, col, label }) {
  const onPointerDown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startWidth = sizing.start(col);
    const handle = e.currentTarget;
    handle.setPointerCapture?.(e.pointerId);
    document.body.classList.add('col-resizing');
    const move = (ev) => sizing.set(col, startWidth + ev.clientX - startX);
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      document.body.classList.remove('col-resizing');
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };
  const onKeyDown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const width = sizing.widths[col] ?? sizing.start(col);
    sizing.set(col, width + (e.key === 'ArrowRight' ? 16 : -16));
  };
  return (
    <span
      className="col-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label}`}
      aria-valuenow={sizing.widths[col]}
      tabIndex={0}
      title="Drag to resize · double-click to reset all column widths"
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.stopPropagation();
        sizing.reset();
      }}
    />
  );
}

/** The page's Full width switch, for a top bar. */
export function FullWidthToggle({ on, onChange }) {
  return (
    <button
      type="button"
      className="gp-ghost gp-fullwidth"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      title={on ? 'Back to the reading width' : 'Let the page use all the width next to the sidebar'}
    >
      Full width
      <span className={`gp-switch${on ? ' gp-switch--on' : ''}`} aria-hidden="true" />
    </button>
  );
}
