// The block model behind the glossary's Notion-style editor. Text is kept as
// plain Markdown (so it still reads well in CSV exports, column comments and
// the DDL) and edited as a list of blocks:
//
//   { id, type, text, checked? }
//   type: p | h1 | h2 | h3 | bullet | numbered | todo | quote | code | divider
//
// One block per line, except code blocks (``` fences) and soft line breaks
// inside a block (a line ending in two spaces, as in Markdown).
//
// Used in the browser and in tests; no browser APIs here.

export const BLOCK_TYPES = [
  { type: 'p', label: 'Text', hint: 'Plain text', icon: 'Aa', keys: ['text', 'paragraph', 'plain'] },
  { type: 'h1', label: 'Heading 1', hint: 'Big section heading', icon: 'H1', shortcut: '#', keys: ['heading', 'title', 'h1'] },
  { type: 'h2', label: 'Heading 2', hint: 'Medium section heading', icon: 'H2', shortcut: '##', keys: ['heading', 'subtitle', 'h2'] },
  { type: 'h3', label: 'Heading 3', hint: 'Small section heading', icon: 'H3', shortcut: '###', keys: ['heading', 'h3'] },
  { type: 'bullet', label: 'Bulleted list', hint: 'A simple bulleted list', icon: '•', shortcut: '-', keys: ['bullet', 'list', 'unordered'] },
  { type: 'numbered', label: 'Numbered list', hint: 'A list with numbering', icon: '1.', shortcut: '1.', keys: ['numbered', 'list', 'ordered'] },
  { type: 'todo', label: 'To-do list', hint: 'Track tasks with a to-do list', icon: '☐', shortcut: '[]', keys: ['todo', 'task', 'checkbox'] },
  { type: 'quote', label: 'Quote', hint: 'Capture a quote', icon: '❝', shortcut: '>', keys: ['quote', 'blockquote'] },
  { type: 'code', label: 'Code', hint: 'SQL, DAX or any rule', icon: '</>', shortcut: '```', keys: ['code', 'sql', 'rule', 'snippet'] },
  { type: 'divider', label: 'Divider', hint: 'Visually divide blocks', icon: '—', shortcut: '---', keys: ['divider', 'line', 'separator', 'hr'] },
];
export const LIST_TYPES = new Set(['bullet', 'numbered', 'todo']);

let seq = 0;
export const newId = () => `b${Date.now().toString(36)}${(seq++).toString(36)}`;
export const block = (type = 'p', text = '', extra = {}) => ({ id: newId(), type, text, ...(type === 'todo' && { checked: false }), ...extra });

const LINE = [
  [/^###\s+(.*)$/, 'h3'],
  [/^##\s+(.*)$/, 'h2'],
  [/^#\s+(.*)$/, 'h1'],
  [/^[-*]\s+\[([ xX])\]\s?(.*)$/, 'todo'],
  [/^[-*]\s+(.*)$/, 'bullet'],
  [/^\d+[.)]\s+(.*)$/, 'numbered'],
  [/^>\s?(.*)$/, 'quote'],
];

/** Markdown (or plain text) into blocks. Always at least one block. */
export function parseBlocks(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^```\s*([\w+-]*)\s*$/);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) body.push(lines[i++]);
      out.push(block('code', body.join('\n'), fence[1] ? { lang: fence[1] } : {}));
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      out.push(block('divider'));
      continue;
    }
    // A soft break: the previous block's line ended in two spaces.
    const prev = out[out.length - 1];
    if (prev && prev.soft) {
      prev.text += `\n${line.replace(/ {2}$/, '')}`;
      prev.soft = / {2}$/.test(line);
      continue;
    }
    let made = null;
    for (const [re, type] of LINE) {
      const m = line.match(re);
      if (!m) continue;
      made = type === 'todo' ? block('todo', m[2], { checked: m[1].toLowerCase() === 'x' }) : block(type, m[1]);
      break;
    }
    made ??= block('p', line);
    made.soft = / {2}$/.test(made.text);
    made.text = made.text.replace(/ {2}$/, '');
    out.push(made);
  }
  for (const b of out) delete b.soft;
  // Blank lines at the ends say nothing.
  while (out.length > 1 && out[out.length - 1].type === 'p' && !out[out.length - 1].text) out.pop();
  while (out.length > 1 && out[0].type === 'p' && !out[0].text) out.shift();
  return out.length ? out : [block('p')];
}

const soft = (text) => text.replace(/\n/g, '  \n');

/** Blocks back to Markdown. */
export function serializeBlocks(blocks) {
  const out = [];
  let n = 0;
  for (const b of blocks) {
    n = b.type === 'numbered' ? n + 1 : 0;
    switch (b.type) {
      case 'h1': out.push(`# ${soft(b.text)}`); break;
      case 'h2': out.push(`## ${soft(b.text)}`); break;
      case 'h3': out.push(`### ${soft(b.text)}`); break;
      case 'bullet': out.push(`- ${soft(b.text)}`); break;
      case 'numbered': out.push(`${n}. ${soft(b.text)}`); break;
      case 'todo': out.push(`- [${b.checked ? 'x' : ' '}] ${soft(b.text)}`); break;
      case 'quote': out.push(`> ${soft(b.text)}`); break;
      case 'code': out.push(`\`\`\`${b.lang ?? ''}`, b.text, '```'); break;
      case 'divider': out.push('---'); break;
      default: out.push(soft(b.text));
    }
  }
  return out.join('\n').replace(/^\n+|\s+$/g, '');
}

/**
 * A Markdown shortcut typed at the start of a text block ("# ", "- ", "1. ",
 * "[] ", "> ", "```", "---"): { type, text, checked? }, or null.
 */
export function shortcutOf(text) {
  if (/^(-{3}|\*{3})$/.test(text)) return { type: 'divider', text: '' };
  if (/^```$/.test(text)) return { type: 'code', text: '' };
  const m = text.match(/^(#{1,3}|[-*+]|1[.)]|\[ ?\]|\[x\]|>)\s([\s\S]*)$/i);
  if (!m) return null;
  const k = m[1].toLowerCase();
  if (k.startsWith('#')) return { type: `h${k.length}`, text: m[2] };
  if (['-', '*', '+'].includes(k)) return { type: 'bullet', text: m[2] };
  if (k.startsWith('1')) return { type: 'numbered', text: m[2] };
  if (k.startsWith('[')) return { type: 'todo', text: m[2], checked: k === '[x]' };
  return { type: 'quote', text: m[2] };
}

/** The slash-menu entries matching what was typed after "/". */
export function matchBlockTypes(query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return BLOCK_TYPES;
  return BLOCK_TYPES.filter((t) => t.label.toLowerCase().includes(q) || t.keys.some((k) => k.startsWith(q)) || t.type === q);
}

// --- inline formatting ------------------------------------------------------------

const INLINE = /(\*\*([^*\n]+?)\*\*)|(~~([^~\n]+?)~~)|(`([^`\n]+?)`)|(\[([^\]\n]+)\]\((https?:\/\/[^)\s]+|mailto:[^)\s]+)\))|(\*([^*\n]+?)\*)|(_([^_\n]+?)_)/g;

/**
 * Inline Markdown (**bold**, *italic* or _italic_, ~~strike~~, `code`,
 * [text](https://…)) as tokens: [{ kind, text, start, href? }], where `start` is
 * where the token's text begins in the source (to put the caret where a click
 * landed).
 */
export function parseInline(text) {
  const src = String(text ?? '');
  const out = [];
  let at = 0;
  for (const m of src.matchAll(INLINE)) {
    if (m.index > at) out.push({ kind: 'text', text: src.slice(at, m.index), start: at });
    if (m[1]) out.push({ kind: 'bold', text: m[2], start: m.index + 2 });
    else if (m[3]) out.push({ kind: 'strike', text: m[4], start: m.index + 2 });
    else if (m[5]) out.push({ kind: 'code', text: m[6], start: m.index + 1 });
    else if (m[7]) out.push({ kind: 'link', text: m[8], href: m[9], start: m.index + 1 });
    else if (m[10]) out.push({ kind: 'italic', text: m[11], start: m.index + 1 });
    else out.push({ kind: 'italic', text: m[13], start: m.index + 1 });
    at = m.index + m[0].length;
  }
  if (at < src.length) out.push({ kind: 'text', text: src.slice(at), start: at });
  return out;
}

/** Markdown as plain text on one line, for previews in tables and lists. */
export function plainText(markdown) {
  return parseBlocks(markdown)
    .filter((b) => b.type !== 'divider')
    .map((b) => (b.type === 'code' ? b.text : parseInline(b.text).map((t) => t.text).join('')).replace(/\s*\n\s*/g, ' '))
    .filter(Boolean)
    .join(' · ');
}

/** Wraps the selection [from, to) of `text` in a marker (or unwraps it): returns { text, from, to }. */
export function toggleMark(text, from, to, mark) {
  const before = text.slice(0, from);
  const sel = text.slice(from, to);
  const after = text.slice(to);
  if (before.endsWith(mark) && after.startsWith(mark)) {
    return { text: before.slice(0, -mark.length) + sel + after.slice(mark.length), from: from - mark.length, to: to - mark.length };
  }
  if (sel.startsWith(mark) && sel.endsWith(mark) && sel.length >= mark.length * 2) {
    const inner = sel.slice(mark.length, -mark.length);
    return { text: before + inner + after, from, to: from + inner.length };
  }
  return { text: before + mark + sel + mark + after, from: from + mark.length, to: to + mark.length };
}
