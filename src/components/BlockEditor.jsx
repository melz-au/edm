import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BLOCK_TYPES, LIST_TYPES, block, matchBlockTypes, newId, parseBlocks, parseInline, serializeBlocks, shortcutOf, toggleMark } from '../lib/blocks.js';

const PLACEHOLDER = { h1: 'Heading 1', h2: 'Heading 2', h3: 'Heading 3', bullet: 'List', numbered: 'List', todo: 'To-do', quote: 'Quote', code: 'Code' };
const typeOf = (t) => BLOCK_TYPES.find((x) => x.type === t);

/** Inline Markdown shown formatted; each piece knows where it starts in the source, to place the caret. */
function Inline({ text }) {
  return parseInline(text).map((t, i) => {
    const p = { key: i, 'data-start': t.start };
    if (t.kind === 'bold') return <strong {...p}>{t.text}</strong>;
    if (t.kind === 'italic') return <em {...p}>{t.text}</em>;
    if (t.kind === 'strike') return <s {...p}>{t.text}</s>;
    if (t.kind === 'code') return <code {...p} className="be-inline-code">{t.text}</code>;
    if (t.kind === 'link') return <a {...p} href={t.href} target="_blank" rel="noopener noreferrer">{t.text}</a>;
    return <span {...p}>{t.text}</span>;
  });
}

/** A textarea that grows with its text. */
function Grow({ inputRef, ...props }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${el.scrollHeight}px`;
  });
  return (
    <textarea
      ref={(el) => {
        ref.current = el;
        inputRef?.(el);
      }}
      rows={1}
      spellCheck
      {...props}
    />
  );
}

/** Where in the source a click on formatted text landed. */
function caretFromClick(viewEl, text) {
  const sel = typeof window !== 'undefined' ? window.getSelection() : null;
  const node = sel?.anchorNode;
  if (!node || !viewEl?.contains(node)) return text.length;
  const el = node.nodeType === 3 ? node.parentElement : node;
  const start = el?.closest?.('[data-start]')?.getAttribute('data-start');
  if (start == null) return text.length;
  return Math.min(text.length, Number(start) + (node.nodeType === 3 ? sel.anchorOffset : 0));
}

/**
 * A Notion-style block editor over a Markdown string. Click anywhere to type;
 * "/" opens the block menu; Markdown shortcuts ("# ", "- ", "1. ", "[] ", "> ",
 * "```", "---") turn a block into another kind; Enter starts a new block,
 * Shift+Enter a new line; Backspace at the start of a block turns it back into
 * text or joins it to the one above; ⌘/Ctrl+B, I, E and Shift+X format the
 * selection. Blocks can be dragged by their ⋮⋮ handle, which also has a menu.
 * Changes are saved (onChange with the Markdown) when the editor loses focus.
 */
export default function BlockEditor({ value, onChange, readOnly = false, placeholder = 'Empty', emptyHint = null, label, className = '' }) {
  const [blocks, setBlocks] = useState(() => parseBlocks(value));
  const [active, setActive] = useState(null); // id of the block being typed in
  const [menu, setMenu] = useState(null); // slash menu: { id, start, query, index }
  const [handleMenu, setHandleMenu] = useState(null); // ⋮⋮ menu: { id, turnInto }
  const [drag, setDrag] = useState(null); // { id, over, after }
  const rootRef = useRef(null);
  const inputs = useRef(new Map());
  const views = useRef(new Map());
  const focusNext = useRef(null);
  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const dirty = useRef(false);

  // Take in outside changes while nobody is typing here.
  useEffect(() => {
    if (active || dirty.current) return;
    if (serializeBlocks(blocksRef.current) !== String(value ?? '').trim()) setBlocks(parseBlocks(value));
  }, [value, active]);

  const commit = (next = blocksRef.current) => {
    dirty.current = false;
    const md = serializeBlocks(next);
    if (md !== String(valueRef.current ?? '').trim()) onChangeRef.current?.(md);
  };
  // Unsaved typing is kept if the editor goes away (another page opened).
  useEffect(() => () => dirty.current && commit(), []);

  useLayoutEffect(() => {
    const f = focusNext.current;
    if (!f) return;
    const el = inputs.current.get(f.id);
    if (!el) return;
    focusNext.current = null;
    el.focus();
    const at = Math.min(f.caret ?? el.value.length, el.value.length);
    el.setSelectionRange(f.selEnd != null ? f.caret : at, f.selEnd ?? at);
  });

  const focus = (id, caret, selEnd) => {
    focusNext.current = { id, caret, selEnd };
    setActive(id);
  };
  /** Replaces the blocks; `save` writes them out now (for changes made without typing). */
  const update = (next, { save = false } = {}) => {
    const list = next.length ? next : [block('p')];
    blocksRef.current = list;
    setBlocks(list);
    if (save) commit(list);
    else dirty.current = true;
  };
  const patch = (id, change) => blocksRef.current.map((b) => (b.id === id ? { ...b, ...change } : b));
  const index = (id) => blocksRef.current.findIndex((b) => b.id === id);
  const insertAfter = (id, ...add) => {
    const i = index(id);
    const list = [...blocksRef.current];
    list.splice(i + 1, 0, ...add);
    return list;
  };

  if (readOnly) {
    const empty = blocks.length === 1 && blocks[0].type === 'p' && !blocks[0].text;
    return (
      <div className={`be be--readonly ${className}`} aria-label={label}>
        {empty ? <div className="be-empty">{emptyHint ?? placeholder}</div> : blocks.map((b, i) => <BlockView key={b.id} b={b} n={numberOf(blocks, i)} readOnly />)}
      </div>
    );
  }

  // --- slash menu ---
  const choices = menu ? matchBlockTypes(menu.query) : [];
  const choose = (t) => {
    const b = blocksRef.current.find((x) => x.id === menu.id);
    const el = inputs.current.get(menu.id);
    const caret = el ? el.selectionStart : b.text.length;
    const rest = b.text.slice(0, menu.start) + b.text.slice(Math.max(caret, menu.start + 1 + menu.query.length));
    setMenu(null);
    turnInto(b.id, t.type, rest);
  };
  /** Turns a block into another kind (or adds one after it when it has text and a divider is wanted). */
  const turnInto = (id, type, text) => {
    const b = blocksRef.current.find((x) => x.id === id);
    const keep = text ?? b.text;
    if (type === 'divider') {
      const after = block('p');
      if (keep.trim()) update(insertAfter(id, block('divider'), after).map((x) => (x.id === id ? { ...x, text: keep } : x)));
      else update(insertAfter(id, after).map((x) => (x.id === id ? { id, type: 'divider', text: '' } : x)));
      focus(after.id, 0);
      return;
    }
    if (text != null && keep.trim() && b.type !== type && text !== b.text) {
      // Text left on the block: the new kind goes below it, as in Notion.
      const nb = block(type);
      update(insertAfter(id, nb).map((x) => (x.id === id ? { ...x, text: keep } : x)));
      focus(nb.id, 0);
      return;
    }
    update(patch(id, { type, text: keep, ...(type === 'todo' && { checked: Boolean(b.checked) }) }));
    focus(id, keep.length);
  };

  // --- typing ---
  const onInput = (b, e) => {
    const text = e.target.value;
    const caret = e.target.selectionStart;
    // Markdown shortcuts at the start of a text block.
    if (b.type === 'p' && text !== b.text) {
      const s = shortcutOf(text);
      if (s && text.length > b.text.length) {
        if (s.type === 'divider') {
          const after = block('p');
          update(insertAfter(b.id, after).map((x) => (x.id === b.id ? { id: b.id, type: 'divider', text: '' } : x)));
          focus(after.id, 0);
        } else {
          update(patch(b.id, { type: s.type, text: s.text, ...(s.type === 'todo' && { checked: Boolean(s.checked) }) }));
          focus(b.id, 0);
        }
        setMenu(null);
        return;
      }
    }
    // "/" at the start or after a space opens the block menu.
    if (b.type !== 'code' && text.length === b.text.length + 1 && text[caret - 1] === '/' && (caret === 1 || /\s/.test(text[caret - 2]))) {
      setMenu({ id: b.id, start: caret - 1, query: '', index: 0 });
    } else if (menu?.id === b.id) {
      const q = text.slice(menu.start + 1, caret);
      if (text[menu.start] !== '/' || caret <= menu.start || /\n/.test(q) || !matchBlockTypes(q).length) setMenu(null);
      else setMenu({ ...menu, query: q, index: 0 });
    }
    update(patch(b.id, { text }));
  };

  const onKeyDown = (b, e) => {
    const el = e.currentTarget;
    const { selectionStart: s, selectionEnd: en, value: text } = el;
    const i = index(b.id);
    const list = blocksRef.current;
    const mod = e.metaKey || e.ctrlKey;

    if (menu?.id === b.id) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const d = e.key === 'ArrowDown' ? 1 : -1;
        setMenu({ ...menu, index: (menu.index + d + choices.length) % choices.length });
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        if (choices[menu.index]) choose(choices[menu.index]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenu(null);
        return;
      }
    }
    if (mod && !e.altKey) {
      const mark = { b: '**', i: '*', e: '`' }[e.key.toLowerCase()] ?? (e.shiftKey && ['x', 's'].includes(e.key.toLowerCase()) ? '~~' : null);
      if (mark && b.type !== 'code') {
        e.preventDefault();
        const r = toggleMark(text, s, en, mark);
        update(patch(b.id, { text: r.text }));
        focus(b.id, r.from, r.to);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const nb = block('p');
        update(insertAfter(b.id, nb));
        focus(nb.id, 0);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && b.type !== 'code') {
      e.preventDefault();
      if (LIST_TYPES.has(b.type) && !text) {
        update(patch(b.id, { type: 'p' }));
        return;
      }
      if (s === 0 && en === 0 && text) {
        // At the start: a new empty block above, as in Notion.
        const nb = block(LIST_TYPES.has(b.type) ? b.type : 'p');
        const next = [...list];
        next.splice(i, 0, nb);
        update(next);
        focus(b.id, 0);
        return;
      }
      const nb = block(LIST_TYPES.has(b.type) ? b.type : 'p', text.slice(en));
      update(insertAfter(b.id, nb).map((x) => (x.id === b.id ? { ...x, text: text.slice(0, s) } : x)));
      focus(nb.id, 0);
      return;
    }
    if (e.key === 'Backspace' && s === 0 && en === 0) {
      if (b.type !== 'p' && !(b.type === 'code' && text)) {
        e.preventDefault();
        update(patch(b.id, { type: 'p' }));
        focus(b.id, 0);
        return;
      }
      if (i > 0 && b.type === 'p') {
        e.preventDefault();
        const prev = list[i - 1];
        if (prev.type === 'divider') {
          update(list.filter((x) => x.id !== prev.id));
          focus(b.id, 0);
          return;
        }
        update(list.filter((x) => x.id !== b.id).map((x) => (x.id === prev.id ? { ...x, text: x.text + text } : x)));
        focus(prev.id, prev.text.length);
        return;
      }
    }
    if (e.key === 'Delete' && s === text.length && en === s && i < list.length - 1) {
      e.preventDefault();
      const next = list[i + 1];
      if (next.type === 'divider') update(list.filter((x) => x.id !== next.id));
      else update(list.filter((x) => x.id !== next.id).map((x) => (x.id === b.id ? { ...x, text: x.text + next.text } : x)));
      focus(b.id, s);
      return;
    }
    if ((e.key === 'ArrowUp' && !text.slice(0, s).includes('\n')) || (e.key === 'ArrowLeft' && s === 0 && en === 0)) {
      const prev = [...list.slice(0, i)].reverse().find((x) => x.type !== 'divider');
      if (prev) {
        e.preventDefault();
        focus(prev.id, e.key === 'ArrowLeft' ? prev.text.length : Math.min(s, prev.text.length));
      }
      return;
    }
    if ((e.key === 'ArrowDown' && !text.slice(en).includes('\n')) || (e.key === 'ArrowRight' && s === text.length && en === s)) {
      const next = list.slice(i + 1).find((x) => x.type !== 'divider');
      if (next) {
        e.preventDefault();
        focus(next.id, e.key === 'ArrowRight' ? 0 : Math.min(s, next.text.length));
      } else if (b.type === 'code' && e.key === 'ArrowDown') {
        // Out of a code block at the end: a text block after it.
        e.preventDefault();
        const nb = block('p');
        update(insertAfter(b.id, nb));
        focus(nb.id, 0);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      el.blur();
    }
  };

  const onPaste = (b, e) => {
    const pasted = e.clipboardData.getData('text/plain');
    if (b.type === 'code' || !pasted.includes('\n')) return;
    e.preventDefault();
    const el = e.currentTarget;
    const before = b.text.slice(0, el.selectionStart);
    const after = b.text.slice(el.selectionEnd);
    const parts = parseBlocks(pasted);
    const [first, ...rest] = parts;
    const last = rest.length ? rest[rest.length - 1] : null;
    let next = patch(b.id, { text: before + (first.type === 'divider' ? '' : first.text) });
    if (last) {
      const caret = last.text.length;
      last.text += after;
      const i = next.findIndex((x) => x.id === b.id);
      next = [...next.slice(0, i + 1), ...rest, ...next.slice(i + 1)];
      update(next);
      focus(last.id, caret);
    } else {
      update(next.map((x) => (x.id === b.id ? { ...x, text: x.text + after } : x)));
      focus(b.id, before.length + first.text.length);
    }
  };

  // --- leaving ---
  const onBlur = (e) => {
    if (rootRef.current?.contains(e.relatedTarget)) return;
    // Moving between blocks swaps an input for another; only leave when focus really went elsewhere.
    setTimeout(() => {
      if (rootRef.current && rootRef.current.contains(document.activeElement)) return;
      leave();
    }, 0);
  };
  const leave = () => {
    setActive(null);
    setMenu(null);
    setHandleMenu(null);
    // Empty blocks typed at the end aren't kept.
    let list = blocksRef.current;
    while (list.length > 1 && list[list.length - 1].type === 'p' && !list[list.length - 1].text) list = list.slice(0, -1);
    if (list !== blocksRef.current) update(list);
    commit(list);
  };

  // --- block menu and dragging ---
  const act = (id, what, type) => {
    const list = blocksRef.current;
    const i = index(id);
    setHandleMenu(null);
    if (what === 'delete') update(list.filter((x) => x.id !== id), { save: true });
    else if (what === 'duplicate') update(insertAfter(id, { ...list[i], id: newId() }), { save: true });
    else if (what === 'up' && i > 0) update([...list.slice(0, i - 1), list[i], list[i - 1], ...list.slice(i + 1)], { save: true });
    else if (what === 'down' && i < list.length - 1) update([...list.slice(0, i), list[i + 1], list[i], ...list.slice(i + 2)], { save: true });
    else if (what === 'turn') {
      if (type === 'divider') update(patch(id, { type: 'divider', text: '' }), { save: true });
      else update(patch(id, { type, ...(type === 'todo' && { checked: false }) }), { save: true });
    }
  };
  const addBelow = (id) => {
    const nb = block('p', '/');
    update(insertAfter(id, nb));
    focus(nb.id, 1);
    setMenu({ id: nb.id, start: 0, query: '', index: 0 });
  };
  const drop = () => {
    if (!drag?.over || drag.over === drag.id) return setDrag(null);
    const list = blocksRef.current.filter((x) => x.id !== drag.id);
    const moving = blocksRef.current.find((x) => x.id === drag.id);
    const at = list.findIndex((x) => x.id === drag.over) + (drag.after ? 1 : 0);
    setDrag(null);
    update([...list.slice(0, at), moving, ...list.slice(at)], { save: true });
  };

  const onlyEmpty = blocks.length === 1 && blocks[0].type === 'p' && !blocks[0].text && !active;

  return (
    <div
      ref={rootRef}
      className={`be ${className}`}
      aria-label={label}
      onBlur={onBlur}
      onMouseDown={(e) => {
        // A click on the editor's empty space types at the end.
        if (e.target !== rootRef.current) return;
        e.preventDefault();
        const last = blocksRef.current[blocksRef.current.length - 1];
        if (last.type === 'divider' || (last.type !== 'p' && last.text)) {
          const nb = block('p');
          update([...blocksRef.current, nb]);
          focus(nb.id, 0);
        } else focus(last.id, last.text.length);
      }}
    >
      {onlyEmpty ? (
        <div className="be-empty" role="button" tabIndex={0} onFocus={() => focus(blocks[0].id, 0)} onClick={() => focus(blocks[0].id, 0)}>
          {emptyHint ?? placeholder}
        </div>
      ) : (
        blocks.map((b, i) => {
          const isActive = active === b.id && b.type !== 'divider';
          const dropHere = drag?.over === b.id && drag.over !== drag.id;
          return (
            <div
              key={b.id}
              className={`be-row be-row--${b.type}${dropHere ? (drag.after ? ' be-row--drop-after' : ' be-row--drop-before') : ''}${drag?.id === b.id ? ' be-row--dragging' : ''}`}
              onDragOver={(e) => {
                if (!drag) return;
                e.preventDefault();
                const r = e.currentTarget.getBoundingClientRect();
                const after = e.clientY > r.top + r.height / 2;
                if (drag.over !== b.id || drag.after !== after) setDrag({ ...drag, over: b.id, after });
              }}
              onDrop={(e) => {
                e.preventDefault();
                drop();
              }}
            >
              <div className="be-gutter">
                <button type="button" className="be-add" title="Add a block below" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => addBelow(b.id)}>+</button>
                <button
                  type="button"
                  className="be-handle"
                  title="Drag to move; click for options"
                  aria-label={`Block options: ${typeOf(b.type)?.label}`}
                  draggable
                  tabIndex={-1}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', b.text);
                    setDrag({ id: b.id, over: null, after: false });
                  }}
                  onDragEnd={() => setDrag(null)}
                  onClick={() => setHandleMenu(handleMenu?.id === b.id ? null : { id: b.id, turnInto: false })}
                >
                  ⋮⋮
                </button>
                {handleMenu?.id === b.id && (
                  <div className="be-menu be-menu--handle" role="menu" onMouseDown={(e) => e.preventDefault()}>
                    {handleMenu.turnInto ? (
                      <>
                        <div className="be-menu__title">Turn into</div>
                        {BLOCK_TYPES.map((t) => (
                          <button key={t.type} type="button" role="menuitem" className={t.type === b.type ? 'active' : ''} onClick={() => act(b.id, 'turn', t.type)}>
                            <span className="be-menu__icon">{t.icon}</span>{t.label}
                          </button>
                        ))}
                      </>
                    ) : (
                      <>
                        <button type="button" role="menuitem" onClick={() => setHandleMenu({ id: b.id, turnInto: true })}><span className="be-menu__icon">↻</span>Turn into…</button>
                        <button type="button" role="menuitem" onClick={() => act(b.id, 'duplicate')}><span className="be-menu__icon">⧉</span>Duplicate</button>
                        <button type="button" role="menuitem" disabled={i === 0} onClick={() => act(b.id, 'up')}><span className="be-menu__icon">↑</span>Move up</button>
                        <button type="button" role="menuitem" disabled={i === blocks.length - 1} onClick={() => act(b.id, 'down')}><span className="be-menu__icon">↓</span>Move down</button>
                        <button type="button" role="menuitem" className="danger" onClick={() => act(b.id, 'delete')}><span className="be-menu__icon">🗑</span>Delete</button>
                      </>
                    )}
                  </div>
                )}
              </div>
              <div className="be-block">
                {b.type === 'todo' && (
                  <input
                    type="checkbox"
                    className="be-check"
                    checked={Boolean(b.checked)}
                    aria-label={`Done: ${b.text || 'to-do'}`}
                    onChange={() => update(patch(b.id, { checked: !b.checked }), { save: !active })}
                  />
                )}
                {b.type === 'bullet' && <span className="be-marker">•</span>}
                {b.type === 'numbered' && <span className="be-marker">{numberOf(blocks, i)}.</span>}
                {isActive ? (
                  <Grow
                    inputRef={(el) => (el ? inputs.current.set(b.id, el) : inputs.current.delete(b.id))}
                    className={`be-input be-text--${b.type}${b.checked ? ' be-text--done' : ''}`}
                    value={b.text}
                    placeholder={blocks.length === 1 && b.type === 'p' ? "Type '/' for commands" : PLACEHOLDER[b.type] ?? ''}
                    aria-label={`${label ?? 'Text'}: ${typeOf(b.type)?.label}`}
                    onChange={(e) => onInput(b, e)}
                    onKeyDown={(e) => onKeyDown(b, e)}
                    onPaste={(e) => onPaste(b, e)}
                    onSelect={(e) => {
                      // The caret left the "/…" being typed: close the menu.
                      if (menu?.id === b.id && e.currentTarget.selectionStart <= menu.start) setMenu(null);
                    }}
                  />
                ) : (
                  <BlockView
                    b={b}
                    n={numberOf(blocks, i)}
                    viewRef={(el) => (el ? views.current.set(b.id, el) : views.current.delete(b.id))}
                    onActivate={(e) => {
                      if (b.type === 'divider') return;
                      if (e.target.closest('a')) return;
                      focus(b.id, caretFromClick(views.current.get(b.id), b.text));
                    }}
                  />
                )}
                {menu?.id === b.id && isActive && (
                  <div className="be-menu be-menu--slash" role="listbox" aria-label="Turn into" onMouseDown={(e) => e.preventDefault()}>
                    <div className="be-menu__title">{menu.query ? `Blocks matching “${menu.query}”` : 'Basic blocks'}</div>
                    {choices.map((t, k) => (
                      <button
                        key={t.type}
                        type="button"
                        role="option"
                        aria-selected={k === menu.index}
                        className={k === menu.index ? 'active' : ''}
                        onMouseEnter={() => setMenu({ ...menu, index: k })}
                        onClick={() => choose(t)}
                      >
                        <span className="be-menu__icon">{t.icon}</span>
                        <span>
                          {t.label}
                          <span className="be-menu__hint">{t.hint}</span>
                        </span>
                        {t.shortcut && <kbd>{t.shortcut}</kbd>}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

/** The number a numbered-list block shows: its place in its run. */
function numberOf(blocks, i) {
  if (blocks[i].type !== 'numbered') return null;
  let n = 1;
  for (let k = i - 1; k >= 0 && blocks[k].type === 'numbered'; k--) n++;
  return n;
}

/** A block as it reads when nobody is typing in it. */
function BlockView({ b, n, viewRef, onActivate, readOnly }) {
  if (b.type === 'divider') return <hr className="be-divider" />;
  const cls = `be-view be-text--${b.type}${b.checked ? ' be-text--done' : ''}`;
  const body = b.type === 'code' ? b.text : <Inline text={b.text} />;
  if (readOnly) {
    if (b.type === 'code') return <pre className={cls}>{b.text}</pre>;
    return (
      <div className={cls}>
        {b.type === 'todo' && <input type="checkbox" className="be-check" checked={Boolean(b.checked)} disabled readOnly />}
        {b.type === 'bullet' && <span className="be-marker">•</span>}
        {b.type === 'numbered' && <span className="be-marker">{n}.</span>}
        {b.text ? body : '\u00a0'}
      </div>
    );
  }
  return (
    <div ref={viewRef} className={cls} onClick={onActivate}>
      {b.text ? body : <span className="be-ph">{'\u00a0'}</span>}
    </div>
  );
}
