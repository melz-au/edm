import { useEffect, useRef, useState } from 'react';
import { useEscape } from '../lib/escape.js';

/**
 * A button that opens a menu of actions. `items` is a list of
 *   { id, label, onClick, disabled?, title?, hint?, danger?, hidden? }
 * with { heading: 'Text' } starting a section. Arrow keys move between
 * actions, Enter runs one, Esc or a click elsewhere closes the menu.
 */
export default function ActionsMenu({ label = 'Actions', items }) {
  const [open, setOpen] = useState(false);
  // Fixed to the button's place, so a scrolling sidebar doesn't clip the menu.
  const [at, setAt] = useState(null);
  const toggle = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAt({ left: r.left, top: r.bottom + 4, maxHeight: window.innerHeight - r.bottom - 16 });
    setOpen((v) => !v);
  };
  const ref = useRef(null);
  const listRef = useRef(null);
  useEscape(() => setOpen(false), open);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => {
      if (!ref.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    // The first action takes the focus, so the keys work straight away.
    listRef.current?.querySelector('button:not(:disabled)')?.focus();
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  const shown = items.filter((i) => !i.hidden);
  // No heading without an action under it.
  const visible = shown.filter((item, n) => !item.heading || (shown[n + 1] && !shown[n + 1].heading));

  const onKeyDown = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const buttons = [...listRef.current.querySelectorAll('button:not(:disabled)')];
    const at = buttons.indexOf(document.activeElement);
    const next =
      e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : (at + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  return (
    <div className="actions-menu" ref={ref}>
      <button
        type="button"
        className="btn small primary actions-menu__button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
      >
        {label} <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="actions-menu__list" role="menu" ref={listRef} onKeyDown={onKeyDown} style={at ?? undefined}>
          {visible.map((item, n) =>
            item.heading ? (
              <div key={`h${n}`} className="actions-menu__heading" role="presentation">
                {item.heading}
              </div>
            ) : (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className={`actions-menu__item${item.danger ? ' danger' : ''}`}
                disabled={item.disabled}
                title={item.title}
                onClick={() => {
                  setOpen(false);
                  item.onClick();
                }}
              >
                <span>{item.label}</span>
                {item.hint && <span className="actions-menu__hint">{item.hint}</span>}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
