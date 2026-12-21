import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import BlockEditor from './BlockEditor.jsx';
import TypePicker from './TypePicker.jsx';
import { FullWidthToggle, ResizeHandle, useColumnWidths, useStoredState } from './TableSizing.jsx';
import { useEscape } from '../lib/escape.js';
import { plainText } from '../lib/blocks.js';
import { entityName } from '../lib/modelLevels.js';
import { ENTITY_STATUSES, statusOf } from '../lib/entityStatus.js';
import { ATTRIBUTE_FIELDS, ATTRIBUTE_TYPES, DERIVATION_TYPES, glossaryCsv, glossaryEntry } from '../lib/glossary.js';

// Notion's option colours: an option keeps its colour wherever it shows.
const COLORS = ['gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'];
const colorOf = (v) => COLORS[[...String(v)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7) % COLORS.length];

const ICON = {
  definition: '≡',
  sourceAttribute: '↗',
  attributeType: '◇',
  derivationType: 'ƒ',
  derivationRule: '</>',
  lookupTable: '⌕',
  defaultRule: '⊙',
  notes: '✎',
  dataType: '#',
  count: '∑',
  status: '◉',
  kind: '◆',
};
const FROM = { inferred: 'inferred from the model', model: 'from the model' };
const FIELD = Object.fromEntries(ATTRIBUTE_FIELDS.map((f) => [f.key, f]));
// The fields shown as properties (the long ones are the page body).
const PROPERTY_KEYS = ['attributeType', 'derivationType', 'sourceAttribute', 'lookupTable', 'defaultRule', 'derivationRule'];
// The attributes table's columns, after the attribute itself (always shown), in
// order. Each can be shown or hidden from Properties; 'type' is the data type.
const COLUMN_KEYS = ['type', 'definition', 'attributeType', 'derivationType', 'sourceAttribute', 'lookupTable', 'defaultRule', 'derivationRule', 'notes'];
const DEFAULT_HIDDEN = ['derivationRule', 'notes'];
const WIDE = new Set(['definition', 'derivationRule', 'notes']);
const HIDDEN_KEY = 'erd.glossary.hiddenColumns';
const columnLabel = (k) => (k === 'type' ? 'Data type' : FIELD[k].label);
const columnIcon = (k) => (k === 'type' ? '#' : ICON[k]);
// Widths for columns not resized yet, once a table has been resized.
const defaultWidth = (k) => (k === 'title' ? 220 : k === 'type' ? 140 : WIDE.has(k) ? 300 : 170);
const OVERVIEW_COLUMNS = [
  ['entity', 'Entity', 240],
  ['definition', 'Business definition', 360],
  ['count', 'Attributes', 110],
  ['defined', 'Defined', 140],
];

/** The columns hidden from the attributes table: one choice for every entity, kept in this browser. */
function useHiddenColumns() {
  const [hidden, setHidden] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(HIDDEN_KEY));
      if (Array.isArray(saved)) return saved.filter((k) => COLUMN_KEYS.includes(k));
    } catch {
      // No storage (private window, blocked): the defaults.
    }
    return DEFAULT_HIDDEN;
  });
  const update = (next) => {
    setHidden(next);
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
    } catch {
      // Not kept past this visit.
    }
  };
  return [hidden, update];
}

/** Notion's Properties menu: choose which columns the table shows. */
function ColumnMenu({ hidden, onChange }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEscape(() => setOpen(false), open);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => {
      if (!ref.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  const shownCount = COLUMN_KEYS.length - hidden.length;
  const toggle = (k) => onChange(hidden.includes(k) ? hidden.filter((h) => h !== k) : [...hidden, k]);
  return (
    <div className="gp-cols" ref={ref}>
      <button
        type="button"
        className="gp-chip"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
        title="Choose the columns the table shows"
      >
        ☰ Properties{hidden.length ? ` · ${hidden.length} hidden` : ''}
      </button>
      {open && (
        <div className="gp-pop gp-cols__menu" role="dialog" aria-label="Columns shown in the table">
          <div className="gp-cols__head">
            <span className="small muted">Shown in table · {shownCount + 1} of {COLUMN_KEYS.length + 1}</span>
            <span className="grow" />
            {hidden.length ? (
              <button type="button" className="gp-ghost small" onClick={() => onChange([])}>Show all</button>
            ) : (
              <button type="button" className="gp-ghost small" onClick={() => onChange(COLUMN_KEYS)}>Hide all</button>
            )}
          </div>
          <ul className="gp-cols__list">
            <li className="gp-cols__item gp-cols__item--fixed" title="The attribute is always shown">
              <span className="gp-th-icon">Aa</span>
              <span className="grow">Attribute</span>
              <span className="gp-switch gp-switch--on gp-switch--locked" aria-hidden="true" />
            </li>
            {COLUMN_KEYS.map((k) => {
              const on = !hidden.includes(k);
              return (
                <li key={k}>
                  <button type="button" className="gp-cols__item" role="switch" aria-checked={on} onClick={() => toggle(k)}>
                    <span className="gp-th-icon">{columnIcon(k)}</span>
                    <span className="grow">{columnLabel(k)}</span>
                    <span className={`gp-switch${on ? ' gp-switch--on' : ''}`} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

function Tag({ value }) {
  return <span className={`gp-tag gp-tag--${colorOf(value)}`}>{value}</span>;
}

/** A value as it reads: set values plain (selects as coloured tags), others muted with where they came from. */
function Shown({ field, kind, empty = 'Empty' }) {
  if (!field?.value) return <span className="gp-empty">{empty}</span>;
  const inferred = field.from && field.from !== 'set';
  const text = kind === 'long' ? plainText(field.value) : field.value;
  return (
    <span className={inferred ? 'gp-inferred' : undefined} title={inferred ? `${FROM[field.from]} — set your own to replace it` : undefined}>
      {kind === 'select' ? <Tag value={field.value} /> : kind === 'code' ? <code className="gp-code">{text}</code> : kind === 'type' || kind === 'name' ? <code className="gp-code gp-code--type">{text}</code> : text}
    </span>
  );
}

/** Closes when a click lands outside `ref`. */
function useOutside(ref, onOutside, active) {
  const cb = useRef(onOutside);
  cb.current = onOutside;
  useEffect(() => {
    if (!active) return undefined;
    const down = (e) => ref.current && !ref.current.contains(e.target) && cb.current();
    document.addEventListener('mousedown', down, true);
    return () => document.removeEventListener('mousedown', down, true);
  }, [active, ref]);
}

/** Notion's select: search the options, pick one, create one or clear. */
function SelectMenu({ options, field, onPick, onClose, style }) {
  const [q, setQ] = useState('');
  const [i, setI] = useState(0);
  const ref = useRef(null);
  useOutside(ref, onClose, true);
  const own = field?.from === 'set' ? field.value : null;
  const suggestion = field?.value && field.from !== 'set' ? field.value : null;
  const query = q.trim();
  const shown = options.filter((o) => o.toLowerCase().includes(query.toLowerCase()));
  const items = [
    ...shown.map((o) => ({ value: o })),
    ...(query && !options.some((o) => o.toLowerCase() === query.toLowerCase()) ? [{ value: query, create: true }] : []),
  ];
  const pick = (v) => {
    onPick(v);
    onClose();
  };
  return (
    <div className="gp-pop gp-select" ref={ref} role="dialog" aria-label="Choose an option" style={style}>
      <div className="gp-select__head">
        {own && (
          <span className="gp-select__current">
            <Tag value={own} />
            <button type="button" className="gp-x" aria-label={`Clear ${own}`} onClick={() => pick('')}>×</button>
          </span>
        )}
        <input
          autoFocus
          value={q}
          placeholder={own ? '' : 'Search for an option…'}
          aria-label="Search for an option"
          onChange={(e) => {
            setQ(e.target.value);
            setI(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setI((x) => (x + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(items.length, 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (items[i]) pick(items[i].value);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            } else if (e.key === 'Backspace' && !q && own) pick('');
          }}
        />
      </div>
      <div className="gp-select__list" role="listbox">
        <div className="gp-select__title">{query ? 'Select an option or create one' : 'Select an option'}</div>
        {suggestion && !query && (
          <div className="gp-select__suggest small">Suggested: <span className="gp-inferred">{suggestion}</span> ({FROM[field.from]})</div>
        )}
        {items.map((it, k) => (
          <button
            key={`${it.create ? '+' : ''}${it.value}`}
            type="button"
            role="option"
            aria-selected={k === i}
            className={k === i ? 'active' : ''}
            onMouseEnter={() => setI(k)}
            onClick={() => pick(it.value)}
          >
            {it.create && <span className="muted">Create</span>}
            <Tag value={it.value} />
            {it.value === own && <span className="gp-check">✓</span>}
          </button>
        ))}
        {!items.length && <div className="muted small gp-select__none">No options</div>}
      </div>
    </div>
  );
}

/** Grows a textarea with its text. */
function useGrow(ref, value) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${el.scrollHeight}px`;
  }, [ref, value]);
}

/** A text editor that opens over the value, Notion-style: Enter saves, Shift+Enter a new line (long text), Esc cancels. */
function TextMenu({ field, kind, label, onSave, onClose, style }) {
  const own = field?.from === 'set' ? field.value ?? '' : '';
  const [draft, setDraft] = useState(own);
  const ref = useRef(null);
  const box = useRef(null);
  const done = useRef(false);
  useGrow(ref, draft);
  const save = () => {
    if (done.current) return;
    done.current = true;
    if (draft.trim() !== own.trim()) onSave(draft);
    onClose();
  };
  useOutside(box, save, true);
  useEffect(() => {
    const el = ref.current;
    el?.focus({ preventScroll: true });
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);
  return (
    <div className={`gp-pop gp-text${kind === 'code' ? ' gp-text--code' : ''}`} ref={box} style={style}>
      <textarea
        ref={ref}
        rows={1}
        value={draft}
        aria-label={label}
        placeholder={field?.value && field.from !== 'set' ? `${field.value}  (${FROM[field.from]})` : 'Empty'}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          const multi = kind === 'code' || kind === 'long';
          if (e.key === 'Enter' && (!multi ? true : !e.shiftKey && kind !== 'code') && !e.nativeEvent.isComposing) {
            e.preventDefault();
            save();
          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            save();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            done.current = true;
            onClose();
          } else if (e.key === 'Tab') {
            e.preventDefault();
            save();
          }
        }}
      />
      {kind === 'code' && <div className="gp-text__hint small">⌘/Ctrl+Enter to save · Esc to cancel</div>}
    </div>
  );
}

/** A value you click to edit in place, as in a Notion property or table cell. */
function Editable({ field, kind = 'text', options, label, onSave, readOnly, empty, className = '', source }) {
  const [open, setOpen] = useState(null); // where the editor opens: fixed to the value, so tables that scroll don't clip it
  const btn = useRef(null);
  const show = () => {
    const r = btn.current.getBoundingClientRect();
    const tall = kind === 'select' ? 340 : kind === 'type' ? 420 : 160;
    const below = window.innerHeight - r.top > tall;
    const width = Math.max(r.width, kind === 'select' ? 300 : kind === 'type' ? 360 : 320);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    // minWidth: .gp-pop's 100% would mean the whole window once it is fixed.
    const box = { position: 'fixed', left, width, minWidth: 0 };
    setOpen(below ? { ...box, top: r.top } : { ...box, bottom: window.innerHeight - r.bottom, top: 'auto' });
  };
  // A scrolled page moves the value away from its editor: close it (text is saved).
  useEffect(() => {
    if (!open) return undefined;
    const onScroll = (e) => {
      if (e.target instanceof Element && e.target.closest('.gp-pop')) return;
      setOpen(null);
    };
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [open]);
  if (readOnly || !onSave) {
    return (
      <div className={`gp-value gp-value--readonly ${className}`}>
        <Shown field={field} kind={kind} empty={empty} />
      </div>
    );
  }
  return (
    <div className={`gp-value ${className}${open ? ' gp-value--open' : ''}`}>
      <button type="button" ref={btn} className="gp-value__btn" aria-label={`Edit ${label}`} onClick={show}>
        <Shown field={field} kind={kind} empty={empty} />
      </button>
      {open &&
        (kind === 'type' ? (
          <TypePicker source={source} value={field?.value} onPick={onSave} onClose={() => setOpen(null)} style={open} />
        ) : kind === 'select' ? (
          <SelectMenu options={options ?? []} field={field} onPick={onSave} onClose={() => setOpen(null)} style={open} />
        ) : (
          <TextMenu field={field} kind={kind} label={label} onSave={onSave} onClose={() => setOpen(null)} style={open} />
        ))}
    </div>
  );
}

/**
 * The page title, renamed in place as in Notion: click, type, Enter (or click
 * away) to keep it, Esc to put it back. `onRename` may throw to refuse a name.
 */
function Title({ value, placeholder, onRename, hint, peek = false }) {
  const H = peek ? 'h2' : 'h1';
  const cls = `gp-title${peek ? ' gp-title--peek' : ''}`;
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState(null);
  const ref = useRef(null);
  useEffect(() => {
    setDraft(null);
    setError(null);
  }, [value]);
  useLayoutEffect(() => {
    if (draft == null || !ref.current) return;
    ref.current.style.height = '0px';
    ref.current.style.height = `${ref.current.scrollHeight}px`;
  }, [draft]);
  if (!onRename) return <H className={cls} title={hint ?? undefined}>{value}</H>;
  const keep = () => {
    const next = (draft ?? value).trim();
    if (next === value) {
      setDraft(null);
      return;
    }
    try {
      onRename(next);
      setDraft(null);
      setError(null);
    } catch (err) {
      setError(err.message);
      ref.current?.focus();
    }
  };
  return (
    <>
      {draft == null ? (
        <H className={`${cls} gp-title--edit`} title={hint ?? 'Click to rename'}>
          <button type="button" className="gp-title__btn" onClick={() => setDraft(value)}>{value}</button>
        </H>
      ) : (
        <H className={cls}>
          <textarea
            ref={ref}
            autoFocus
            rows={1}
            className="gp-title__input"
            value={draft}
            placeholder={placeholder}
            aria-label="Name"
            aria-invalid={Boolean(error)}
            onFocus={(e) => e.target.select()}
            onChange={(e) => {
              setDraft(e.target.value.replace(/\n/g, ''));
              setError(null);
            }}
            onBlur={keep}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                keep();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setDraft(null);
                setError(null);
              }
            }}
          />
        </H>
      )}
      {error && <div className="gp-title__error small" role="alert">{error}</div>}
    </>
  );
}

/** A table or column name as a property: edited in place, with the refusal shown under it. */
function RenameValue({ value, readOnly, onRename, label = 'Table name' }) {
  const [error, setError] = useState(null);
  useEffect(() => setError(null), [value]);
  return (
    <>
      <Editable
        field={{ value, from: 'set' }}
        kind="name"
        label={label}
        readOnly={readOnly}
        onSave={(v) => {
          try {
            if (v.trim() && v.trim() !== value) onRename(v.trim());
            setError(null);
          } catch (err) {
            setError(err.message);
          }
        }}
      />
      {error && <div className="gp-title__error small" role="alert">{error}</div>}
    </>
  );
}

/** A property row: icon and name, then the value. */
/** An entity's review status: a coloured pill that opens a menu of the four statuses. */
function StatusValue({ status, readOnly, onPick }) {
  const [open, setOpen] = useState(false);
  const [i, setI] = useState(0);
  const ref = useRef(null);
  useOutside(ref, () => setOpen(false), open);
  const current = ENTITY_STATUSES.find((x) => x.id === status) ?? ENTITY_STATUSES[0];
  const pill = (x) => (
    <span className={`gp-status ${x.id}`}>
      <span className={`status-dot ${x.id}`} aria-hidden="true" />
      {x.label}
    </span>
  );
  if (readOnly) return <div className="gp-value gp-value--readonly" title={current.hint}>{pill(current)}</div>;
  const choose = (x) => {
    setOpen(false);
    if (x.id !== current.id) onPick(x.id);
  };
  return (
    <div className={`gp-value gp-status-value${open ? ' gp-value--open' : ''}`} ref={ref}>
      <button
        type="button"
        className="gp-value__btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Status: ${current.label}. Change status`}
        title={current.hint}
        onClick={() => {
          setI(ENTITY_STATUSES.indexOf(current));
          setOpen((o) => !o);
        }}
      >
        {pill(current)}
      </button>
      {open && (
        <div className="gp-pop gp-select gp-status-menu" role="listbox" aria-label="Status">
          <div
            className="gp-select__list"
            tabIndex={-1}
            ref={(el) => el?.focus()}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setI((x) => (x + (e.key === 'ArrowDown' ? 1 : -1) + ENTITY_STATUSES.length) % ENTITY_STATUSES.length);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                choose(ENTITY_STATUSES[i]);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setOpen(false);
              }
            }}
          >
            {ENTITY_STATUSES.map((x, j) => (
              <button
                key={x.id}
                type="button"
                role="option"
                aria-selected={x.id === current.id}
                className={j === i ? 'active' : undefined}
                onMouseEnter={() => setI(j)}
                onClick={() => choose(x)}
              >
                {pill(x)}
                <span className="gp-status-menu__hint">{x.hint}</span>
                {x.id === current.id && <span className="gp-status-menu__check" aria-hidden="true">✓</span>}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Property({ icon, label, hint, children }) {
  return (
    <div className="gp-prop">
      <div className="gp-prop__name" title={hint ?? undefined}>
        <span className="gp-prop__icon" aria-hidden="true">{icon}</span>
        {label}
      </div>
      <div className="gp-prop__value">{children}</div>
    </div>
  );
}

const kindOf = (key) => (key === 'attributeType' || key === 'derivationType' || key === 'lookupTable' ? 'select' : key === 'derivationRule' ? 'code' : FIELD[key]?.long ? 'long' : 'text');

/** A page body section edited as blocks (the business definition, the notes). */
function Body({ title, field, readOnly, onSave, hint }) {
  const inferred = field?.value && field.from !== 'set' ? field.value : null;
  return (
    <section className="gp-body">
      <h3 className="gp-body__title">{title}</h3>
      <BlockEditor
        key={readOnly ? 'ro' : 'rw'}
        value={field?.from === 'set' ? field.value : ''}
        label={title}
        readOnly={readOnly}
        onChange={onSave}
        emptyHint={
          inferred ? (
            <span>
              <span className="gp-inferred">{plainText(inferred)}</span>
              <span className="gp-from"> · {FROM[field.from]}{readOnly ? '' : ' — click to write your own'}</span>
            </span>
          ) : readOnly ? (
            <span className="gp-empty">Nothing written yet.</span>
          ) : (
            <span className="gp-empty">Click to write, or type '/' for headings, lists, to-dos and code…</span>
          )
        }
      />
      {hint && <div className="gp-hint small">{hint}</div>}
    </section>
  );
}

/** The side peek with one attribute's page. */
function AttributePeek({ entityLabel, entityName, attribute, index, count, readOnly, derived, proposed, options, source, onTypeChange, onRename, physical, onClose, onStep, onSave }) {
  useEscape(onClose);
  const c = attribute.column;
  const f = attribute.fields;
  const ref = useRef(null);
  useEffect(() => ref.current?.focus(), [c.name]);
  return (
    <aside className="gp-peek" aria-label={`Attribute ${c.label ?? c.name}`} ref={ref} tabIndex={-1}>
      <div className="gp-peek__bar">
        <button type="button" className="gp-icon-btn" onClick={onClose} title="Close (Esc)" aria-label="Close">⇥</button>
        <button type="button" className="gp-icon-btn" disabled={index === 0} onClick={() => onStep(-1)} aria-label="Previous attribute" title="Previous attribute">↑</button>
        <button type="button" className="gp-icon-btn" disabled={index === count - 1} onClick={() => onStep(1)} aria-label="Next attribute" title="Next attribute">↓</button>
        <span className="gp-crumbs small">
          {entityLabel} <span className="muted">/</span> {c.label ?? c.name}
        </span>
        <span className="grow" />
        <span className="muted small">{index + 1} of {count}</span>
      </div>
      <div className="gp-peek__page">
        <div className="gp-page__icon" aria-hidden="true">{c.pk ? '🔑' : c.fk ? '🔗' : '▤'}</div>
        {/* In the physical view the title is the column's name, and renames it. */}
        <Title
          peek
          value={c.label ?? c.name}
          onRename={onRename && physical && (c.label ?? c.name) === c.name ? (v) => onRename(c.name, v) : null}
          hint={onRename ? 'Click to rename the attribute' : 'A column of a table already in the schema keeps its name'}
        />
        {c.label && c.label !== c.name && <div className="muted small gp-subtitle">Column <code>{c.name}</code> of {entityName}</div>}
        <div className="gp-props">
          <Property
            icon="Aa"
            label="Column name"
            hint={onRename ? 'The column’s name in the DDL. Renaming keeps its keys, links, derivations and glossary entry.' : 'A column of a table already in the schema keeps its name.'}
          >
            <RenameValue value={c.name} label="Column name" readOnly={!onRename} onRename={(v) => onRename(c.name, v)} />
          </Property>
          <Property
            icon={ICON.dataType}
            label="Data type"
            hint={onTypeChange ? (proposed ? `A ${source === 'lakebase' ? 'Lakebase (Postgres)' : 'Databricks'} type; it goes into the entity’s DDL.` : 'Changed in this data model (and its DDL); the source isn’t changed.') : 'Data types of tables from another schema are changed in their source.'}
          >
            <div className="gp-typeprop">
              <Editable
                field={{ value: onTypeChange ? c.type : c.displayType ?? c.type, from: 'set' }}
                kind="type"
                label="Data type"
                source={source}
                readOnly={!onTypeChange}
                onSave={onTypeChange ? (t) => onTypeChange(c.name, t) : null}
              />
              {c.pk && <span className="key pk">PK</span>}
              {c.fk && <span className="key fk">FK</span>}
              {c.nullable === false && <span className="muted small"> required</span>}
            </div>
          </Property>
          {PROPERTY_KEYS.map((k) => (
            <Property
              key={k}
              icon={ICON[k]}
              label={FIELD[k].label}
              hint={k === 'derivationRule' && derived ? 'The column’s derivation rule (also under Derived columns on the diagram).' : null}
            >
              <Editable
                field={f[k]}
                kind={kindOf(k)}
                options={options[k]}
                label={FIELD[k].label}
                readOnly={readOnly}
                onSave={(v) => onSave(c.name, { [k]: v })}
              />
            </Property>
          ))}
        </div>
        <Body
          title="Business definition"
          field={f.definition}
          readOnly={readOnly}
          onSave={(v) => onSave(c.name, { definition: v })}
          hint={proposed ? 'Also the column’s comment in its DDL.' : null}
        />
        <Body title="Notes" field={f.notes} readOnly={readOnly} onSave={(v) => onSave(c.name, { notes: v })} />
      </div>
    </aside>
  );
}

/** Percent of attributes with a business definition (set or from the model). */
const coverage = (entry) => {
  const n = entry.attributes.length;
  const d = entry.attributes.filter((a) => a.fields.definition.value).length;
  return { n, d, pct: n ? Math.round((d / n) * 100) : 0 };
};

function Progress({ entry }) {
  const { n, d, pct } = coverage(entry);
  return (
    <span className="gp-progress" title={`${d} of ${n} attributes have a business definition`}>
      <span className="gp-progress__bar"><span style={{ width: `${pct}%` }} /></span>
      <span className="gp-progress__pct">{pct}%</span>
    </span>
  );
}

const download = (name, text) => {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
};

/**
 * The business glossary as its own screen, edited like Notion: a sidebar of
 * entities, an overview, and a page per entity with its properties, its
 * definition and notes as blocks, and its attributes as a table you edit in
 * place. An attribute opens in a side peek with its own page.
 *
 *   tables        the tables on the diagram (as shown: labels in logical mode)
 *   at            { id, column } — the entity and attribute open (null: overview)
 *   editableOf    table -> null when editable, else why it is read-only
 */
export default function GlossaryPage({
  tables,
  glossary,
  metaOf,
  derivationsOf,
  relationships,
  labelOf,
  editableOf,
  at,
  onNavigate,
  onEntityChange,
  onAttributeChange,
  onFillCells,
  onShowOnDiagram,
  source,
  onTypeChange,
  physical = true,
  onRename,
  onRenameColumn,
}) {
  const [query, setQuery] = useState('');
  const [attrQuery, setAttrQuery] = useState('');
  const [missingOnly, setMissingOnly] = useState(false);
  const [tip, setTip] = useState(null); // { text, x, y } for the status dot being hovered
  const [fill, setFill] = useState(null); // { key, from, to } while a fill handle is dragged
  const [filled, setFilled] = useState(null); // { table, key, count, value, undo } after a fill, for Undo
  useEffect(() => {
    if (!filled) return undefined;
    const t = setTimeout(() => setFilled(null), 10000);
    return () => clearTimeout(t);
  }, [filled]);
  const [hiddenColumns, setHiddenColumns] = useHiddenColumns();
  // Full width and column widths: one choice for every entity, kept in this browser.
  const [fullWidth, setFullWidth] = useStoredState('erd.glossary.fullWidth', false, (v) => typeof v === 'boolean');
  const attrSizing = useColumnWidths('erd.glossary.attributeWidths');
  const overviewSizing = useColumnWidths('erd.glossary.overviewWidths');
  const columns = COLUMN_KEYS.filter((k) => !hiddenColumns.includes(k));
  const entries = useMemo(() => {
    const m = new Map();
    for (const t of tables) m.set(t.id, glossaryEntry({ table: t, glossary, meta: metaOf(t), derivations: derivationsOf(t.id), relationships, labelOf }));
    return m;
  }, [tables, glossary, metaOf, derivationsOf, relationships, labelOf]);
  const sorted = useMemo(() => [...tables].sort((a, b) => (a.label ?? a.name).localeCompare(b.label ?? b.name)), [tables]);
  const q = query.trim().toLowerCase();
  const listed = sorted.filter((t) => !q || (t.label ?? t.name).toLowerCase().includes(q) || t.name.toLowerCase().includes(q));
  const table = at?.id ? tables.find((t) => t.id === at.id) : null;
  const entry = table ? entries.get(table.id) : null;
  const options = useMemo(
    () => ({ attributeType: ATTRIBUTE_TYPES, derivationType: DERIVATION_TYPES, lookupTable: sorted.map((t) => t.label ?? t.name) }),
    [sorted],
  );
  const mainRef = useRef(null);
  useEffect(() => {
    mainRef.current?.scrollTo?.({ top: 0 });
    setAttrQuery('');
  }, [table?.id]);

  const sidebar = (
    <aside className="gp-side">
      <div className="gp-side__head">Glossary</div>
      <button type="button" className={`gp-side__item${!table ? ' active' : ''}`} onClick={() => onNavigate({ id: null, column: null })}>
        <span className="gp-side__icon">◫</span> Overview
      </button>
      <input
        type="search"
        className="gp-side__search"
        placeholder="Search entities…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label="Search entities"
      />
      <div className="gp-side__label">Entities · {tables.length}</div>
      <nav className="gp-side__list" aria-label="Entities">
        {listed.map((t) => {
          // Tables from other schemas have no status in this model.
          const status = t.external ? null : ENTITY_STATUSES.find((x) => x.id === statusOf(metaOf(t)));
          const statusText = status && `${status.label}: ${status.hint}`;
          return (
          <button
            key={t.id}
            type="button"
            className={`gp-side__item${table?.id === t.id ? ' active' : ''}`}
            onClick={() => onNavigate({ id: t.id, column: null })}
            title={status ? `${t.id}\nStatus: ${status.label}` : t.id}
            aria-label={`${t.label ?? t.name}${status ? `, ${status.label}` : ''}`}
          >
            <span className="gp-side__icon">{t.proposed ? '✦' : '▦'}</span>
            {status && (
              <span
                className={`status-dot gp-side__status ${status.id}`}
                aria-hidden="true"
                onMouseEnter={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setTip({ text: statusText, x: r.left + r.width / 2, y: r.bottom + 6 });
                }}
                onMouseLeave={() => setTip(null)}
              />
            )}
            <span className="gp-side__name">{t.label ?? t.name}</span>
            <Progress entry={entries.get(t.id)} />
          </button>
          );
        })}
        {!listed.length && <div className="muted small gp-side__none">No entities match.</div>}
      </nav>
      {tip && (
        <div className="gp-tip" role="tooltip" style={{ left: tip.x, top: tip.y }}>
          {tip.text}
        </div>
      )}
    </aside>
  );

  if (!tables.length) {
    return (
      <div className="gp">
        {sidebar}
        <main className="gp-main">
          <div className={`gp-page${fullWidth ? ' gp-page--full' : ''}`}>
            <h1 className="gp-title">Glossary</h1>
            <p className="muted">There are no entities on the diagram yet. Choose a schema, open a data model or propose entities, and their glossary shows here.</p>
          </div>
        </main>
      </div>
    );
  }

  if (!table) {
    const all = [...entries.values()];
    const attrs = all.reduce((s, e) => s + e.attributes.length, 0);
    const defined = all.reduce((s, e) => s + coverage(e).d, 0);
    return (
      <div className="gp">
        {sidebar}
        <main className="gp-main" ref={mainRef}>
          <div className="gp-topbar">
            <span className="gp-crumbs">
              <span className="gp-crumb gp-crumb--here">Glossary</span>
            </span>
            <span className="grow" />
            <FullWidthToggle on={fullWidth} onChange={setFullWidth} />
          </div>
          <div className={`gp-page gp-page--wide${fullWidth ? ' gp-page--full' : ''}`}>
            <div className="gp-page__icon" aria-hidden="true">📖</div>
            <h1 className="gp-title">Glossary</h1>
            <p className="gp-lead">
              What every entity and attribute means, where it comes from and how it is filled. {tables.length} entities, {attrs} attributes,{' '}
              {defined} with a business definition. Click an entity to open its page.
            </p>
            {overviewSizing.sized && (
              <div className="gp-db__tools">
                <span className="grow" />
                <button type="button" className="gp-ghost small" onClick={overviewSizing.reset}>Reset column widths</button>
              </div>
            )}
            <div className="gp-db">
              <table
                className={`gp-table gp-table--sizable${overviewSizing.sized ? ' gp-table--sized' : ''}`}
                ref={overviewSizing.tableRef}
                style={overviewSizing.tableStyle(OVERVIEW_COLUMNS.map(([k, , w]) => [k, w]))}
              >
                <colgroup>
                  {OVERVIEW_COLUMNS.map(([k, , w]) => <col key={k} style={overviewSizing.colStyle(k, w)} />)}
                </colgroup>
                <thead>
                  <tr>
                    {OVERVIEW_COLUMNS.map(([k, text]) => (
                      <th key={k} data-col={k} className={k === 'count' ? 'gp-num' : undefined}>
                        {text}
                        <ResizeHandle sizing={overviewSizing} col={k} label={text} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((t) => {
                    const e = entries.get(t.id);
                    return (
                      <tr key={t.id} className="gp-row--link" onClick={() => onNavigate({ id: t.id, column: null })}>
                        <td className="gp-cell--title">
                          <button type="button" className="gp-rowlink" onClick={(ev) => { ev.stopPropagation(); onNavigate({ id: t.id, column: null }); }}>
                            {t.proposed ? '✦ ' : ''}{t.label ?? t.name}
                          </button>
                        </td>
                        <td className="gp-cell--clip"><Shown field={e.entity.definition} kind="long" empty="—" /></td>
                        <td className="gp-num">{e.attributes.length}</td>
                        <td><Progress entry={e} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </main>
      </div>
    );
  }

  const label = table.label ?? table.name;
  const readOnlyWhy = editableOf(table);
  const readOnly = Boolean(readOnlyWhy);
  const { n, d } = coverage(entry);
  const aq = attrQuery.trim().toLowerCase();
  const rows = entry.attributes.filter(
    (a) =>
      (!missingOnly || !a.fields.definition.value) &&
      (!aq || a.column.name.toLowerCase().includes(aq) || (a.column.label ?? '').toLowerCase().includes(aq) || (a.fields.definition.value ?? '').toLowerCase().includes(aq)),
  );
  const peekIndex = at.column ? entry.attributes.findIndex((a) => a.column.name === at.column) : -1;
  const peek = peekIndex >= 0 ? entry.attributes[peekIndex] : null;
  const derivations = derivationsOf(table.id) ?? {};
  const saveAttr = (column, patch) => onAttributeChange(table.id, column, patch);
  // Data types are the model's own only for proposed entities; schema tables are changed in the source.
  const saveType = !readOnly && !table.external && onTypeChange ? (column, type) => onTypeChange(table.id, column, type) : null;
  const saveName = !readOnly && table.proposed && onRenameColumn ? (column, name) => onRenameColumn(table.id, column, name) : null;

  // Drag to fill (as in Coda): a cell's handle, dragged up or down the column,
  // copies its value into the cells it passes over.
  const canFill = (k) => Boolean(onFillCells) && (k === 'type' ? Boolean(saveType) : !readOnly);
  const cellValue = (a, k) => (k === 'type' ? a.column.type : a.fields[k]?.value ?? '');
  const startFill = (e, k, i) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget;
    handle.setPointerCapture?.(e.pointerId);
    let to = i;
    setFill({ key: k, from: i, to });
    const move = (ev) => {
      const row = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('tr[data-fill-row]');
      if (row) {
        to = Number(row.dataset.fillRow);
        setFill({ key: k, from: i, to });
      }
      // Near the top or bottom of the page, scroll it so the fill can go on.
      const box = mainRef.current?.getBoundingClientRect();
      if (box && ev.clientY > box.bottom - 40) mainRef.current.scrollBy(0, 18);
      else if (box && ev.clientY < box.top + 60) mainRef.current.scrollBy(0, -18);
    };
    const done = (apply) => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', esc, true);
      setFill(null);
      if (!apply || to === i) return;
      const value = cellValue(rows[i], k);
      const targets = rows.slice(Math.min(i, to), Math.max(i, to) + 1).filter((_, j) => j + Math.min(i, to) !== i);
      // What Undo puts back: set values, or nothing so the inferred value shows again.
      const undo = targets.map((a) => ({
        column: a.column.name,
        value: k === 'type' ? a.column.type : a.fields[k]?.from === 'set' ? a.fields[k].value : '',
      }));
      onFillCells(table.id, k, targets.map((a) => ({ column: a.column.name, value })));
      setFilled({ table: table.id, key: k, count: targets.length, value, undo });
    };
    const up = () => done(true);
    const cancel = () => done(false);
    const esc = (ev) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        done(false);
      }
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', esc, true);
  };
  const fillClass = (k, i) => {
    if (!fill || fill.key !== k) return '';
    const lo = Math.min(fill.from, fill.to);
    const hi = Math.max(fill.from, fill.to);
    if (i < lo || i > hi) return '';
    return ` gp-fill-range${i === fill.from ? ' gp-fill-src' : ''}${i === lo ? ' gp-fill-top' : ''}${i === hi ? ' gp-fill-bottom' : ''}`;
  };
  const fillHandle = (k, i, name) =>
    canFill(k) && (
      <span
        className="gp-fill"
        role="presentation"
        title="Drag up or down to copy this value into other rows"
        aria-label={`Fill from ${name}`}
        onPointerDown={(e) => startFill(e, k, i)}
      />
    );

  return (
    <div className={`gp${peek ? ' gp--peek' : ''}`}>
      {sidebar}
      <main className="gp-main" ref={mainRef}>
        <div className="gp-topbar">
          <span className="gp-crumbs">
            <button type="button" className="gp-crumb" onClick={() => onNavigate({ id: null, column: null })}>Glossary</button>
            <span className="muted">/</span>
            <span className="gp-crumb gp-crumb--here">{label}</span>
          </span>
          <span className="grow" />
          {readOnly && <span className="gp-badge" title={readOnlyWhy}>🔒 Read-only</span>}
          <button type="button" className="gp-ghost" onClick={() => onShowOnDiagram(table.id)}>Show on diagram</button>
          <button type="button" className="gp-ghost" onClick={() => download(`${table.name}_glossary.csv`, glossaryCsv(label, entry))}>Export CSV</button>
          <FullWidthToggle on={fullWidth} onChange={setFullWidth} />
        </div>
        <div className={`gp-page gp-page--wide gp-head${fullWidth ? ' gp-page--full' : ''}`}>
          <div className="gp-page__icon" aria-hidden="true">{table.proposed ? '✦' : '▦'}</div>
          {(() => {
            // The title renames what it shows: the table (a proposed entity's) in the physical
            // view, the business name in the logical and conceptual views.
            const businessName = metaOf(table)?.name ?? '';
            if (readOnly) return <Title value={label} />;
            if (!physical) {
              return (
                <Title
                  value={label}
                  placeholder={entityName(table.name)}
                  hint={`Click to change the business name (table ${table.name})`}
                  onRename={(v) => onEntityChange(table.id, { name: v === entityName(table.name) && !businessName ? null : v || null })}
                />
              );
            }
            if (table.proposed && onRename) return <Title value={table.name} hint="Click to rename the entity" onRename={(v) => onRename(table.id, v)} />;
            return <Title value={label} hint="A schema table keeps its name; give it a business name below" />;
          })()}
          <div className="muted small gp-subtitle">
            <code>{table.id}</code>
            {table.proposed && <span className="tag">proposed</span>}
          </div>
          {readOnly && <div className="gp-callout small"><span aria-hidden="true">🔒</span> {readOnlyWhy}</div>}

          <div className="gp-props">
            <Property
              icon="Aa"
              label="Table name"
              hint={table.proposed ? 'The entity’s name in its DDL. Renaming keeps its keys, links, glossary and notes.' : 'A table already in the schema keeps its name.'}
            >
              <RenameValue
                value={table.name}
                readOnly={readOnly || !table.proposed || !onRename}
                onRename={(v) => onRename(table.id, v)}
              />
            </Property>
            <Property icon="✎" label="Business name" hint="The entity’s name in the logical and conceptual views">
              <Editable
                field={metaOf(table)?.name ? { value: metaOf(table).name, from: 'set' } : { value: entityName(table.name), from: 'inferred' }}
                label="Business name"
                readOnly={readOnly}
                onSave={(v) => onEntityChange(table.id, { name: v.trim() || null })}
              />
            </Property>
            {!table.external && (
              <Property icon={ICON.status} label="Status" hint="Where the entity stands in review. It shows on the diagram and in the list on the left.">
                <StatusValue status={statusOf(metaOf(table))} readOnly={readOnly} onPick={(status) => onEntityChange(table.id, { status })} />
              </Property>
            )}
            <Property icon={ICON.count} label="Attributes">
              <div className="gp-value gp-value--readonly">{n}</div>
            </Property>
            <Property icon={ICON.definition} label="Defined">
              <div className="gp-value gp-value--readonly">
                <Progress entry={entry} /> <span className="muted small">{d} of {n} attributes</span>
              </div>
            </Property>
          </div>

          <Body
            title="Business definition"
            field={entry.entity.definition}
            readOnly={readOnly}
            onSave={(v) => onEntityChange(table.id, { description: v })}
            hint={table.proposed ? 'Also the table’s comment in its DDL.' : null}
          />
          <Body title="Notes" field={entry.entity.notes} readOnly={readOnly} onSave={(v) => onEntityChange(table.id, { notes: v })} />
        </div>

        <div className={`gp-page gp-page--wide gp-attrs${fullWidth ? ' gp-page--full' : ''}`}>
          <div className="gp-db__head">
            <h2 className="gp-db__title">Attributes</h2>
            <span className="gp-db__view">▤ Table</span>
            <span className="grow" />
            <ColumnMenu hidden={hiddenColumns} onChange={setHiddenColumns} />
            {attrSizing.sized && (
              <button type="button" className="gp-ghost small" onClick={attrSizing.reset} title="Let the columns size themselves again">
                Reset widths
              </button>
            )}
            <button
              type="button"
              className={`gp-chip${missingOnly ? ' active' : ''}`}
              aria-pressed={missingOnly}
              onClick={() => setMissingOnly((v) => !v)}
            >
              No definition{missingOnly ? ` · ${n - d}` : ''}
            </button>
            <input
              type="search"
              className="gp-db__search"
              placeholder="Search attributes…"
              value={attrQuery}
              onChange={(e) => setAttrQuery(e.target.value)}
              aria-label="Search attributes"
            />
          </div>
          <div className="gp-db">
            <table
              className={`gp-table gp-table--edit gp-table--sizable${attrSizing.sized ? ' gp-table--sized' : ''}${fill ? ' gp-table--filling' : ''}`}
              ref={attrSizing.tableRef}
              style={attrSizing.tableStyle(['title', ...columns].map((k) => [k, defaultWidth(k)]))}
            >
              <colgroup>
                {['title', ...columns].map((k) => <col key={k} style={attrSizing.colStyle(k, defaultWidth(k))} />)}
              </colgroup>
              <thead>
                <tr>
                  <th className="gp-col--title" data-col="title">
                    <span className="gp-th-icon">Aa</span>Attribute
                    <ResizeHandle sizing={attrSizing} col="title" label="Attribute" />
                  </th>
                  {columns.map((k) => (
                    <th key={k} data-col={k} className={WIDE.has(k) ? 'gp-col--wide' : undefined}>
                      <span className="gp-th-icon">{columnIcon(k)}</span>
                      {columnLabel(k)}
                      <ResizeHandle sizing={attrSizing} col={k} label={columnLabel(k)} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((a, i) => {
                  const c = a.column;
                  return (
                    <tr key={c.name} data-fill-row={i} className={peek?.column.name === c.name ? 'gp-row--open' : undefined}>
                      <td className="gp-col--title">
                        <div className="gp-titlecell">
                          <button type="button" className="gp-rowlink" onClick={() => onNavigate({ id: table.id, column: c.name })}>
                            {c.label ?? c.name}
                          </button>
                          {c.pk && <span className="key pk">PK</span>}
                          {c.fk && <span className="key fk">FK</span>}
                          {c.codeSet && <span className="key cs" title={`Values from the code set ${c.codeSet.name}`}>CS</span>}
                          <button type="button" className="gp-open" onClick={() => onNavigate({ id: table.id, column: c.name })} aria-label={`Open ${c.label ?? c.name}`}>
                            ⤢ Open
                          </button>
                        </div>
                      </td>
                      {columns.map((k) => k === 'type' ? (
                        <td key={k} className={`gp-fillable${fillClass(k, i)}`.trim()}>
                          <Editable
                            field={{ value: saveType ? c.type : c.displayType ?? c.type, from: 'set' }}
                            kind="type"
                            label={`Data type of ${c.label ?? c.name}`}
                            source={source}
                            readOnly={!saveType}
                            className="gp-cell"
                            onSave={saveType ? (t) => saveType(c.name, t) : null}
                          />
                          {fillHandle(k, i, c.label ?? c.name)}
                        </td>
                      ) : (
                        <td key={k} className={`gp-fillable${WIDE.has(k) ? ' gp-col--wide' : ''}${fillClass(k, i)}`}>
                          <Editable
                            field={a.fields[k]}
                            kind={kindOf(k)}
                            options={options[k]}
                            label={`${FIELD[k].label} of ${c.label ?? c.name}`}
                            readOnly={readOnly}
                            empty=""
                            className="gp-cell"
                            onSave={(v) => saveAttr(c.name, { [k]: v })}
                          />
                          {fillHandle(k, i, c.label ?? c.name)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
                {!rows.length && (
                  <tr>
                    <td colSpan={columns.length + 1} className="muted small gp-none">
                      {missingOnly && !aq ? 'Every attribute has a business definition.' : 'No attributes match.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="gp-db__foot small muted">
            {rows.length} of {n} attributes · <span className="gp-inferred">Grey italic</span> values are inferred from the model; click one to set your own.
            {onFillCells && !readOnly && <> Drag a cell's corner dot up or down to fill other rows.</>}
          </div>
          {filled?.table === table.id && (
            <div className="gp-filled" role="status">
              Filled {filled.count} {filled.count === 1 ? 'cell' : 'cells'} of {columnLabel(filled.key)} with{' '}
              {filled.value ? <strong>{String(filled.value).length > 40 ? `${String(filled.value).slice(0, 40)}…` : filled.value}</strong> : 'nothing'}
              <button
                type="button"
                className="gp-ghost small"
                onClick={() => {
                  onFillCells(filled.table, filled.key, filled.undo);
                  setFilled(null);
                }}
              >
                Undo
              </button>
              <button type="button" className="gp-ghost small" aria-label="Dismiss" onClick={() => setFilled(null)}>×</button>
            </div>
          )}
        </div>
      </main>
      {peek && (
        <AttributePeek
          key={peek.column.name}
          entityLabel={label}
          entityName={table.name}
          attribute={peek}
          index={peekIndex}
          count={entry.attributes.length}
          readOnly={readOnly}
          derived={Object.keys(derivations).some((k) => k.toLowerCase() === peek.column.name.toLowerCase())}
          proposed={table.proposed}
          options={options}
          onClose={() => onNavigate({ id: table.id, column: null })}
          onStep={(dir) => onNavigate({ id: table.id, column: entry.attributes[peekIndex + dir]?.column.name ?? at.column })}
          onSave={saveAttr}
          source={source}
          onTypeChange={saveType}
          onRename={saveName}
          physical={physical}
        />
      )}
    </div>
  );
}
