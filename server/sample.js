// Sample rows for a table's details panel. Columns that look like personal
// data (by name or by the sampled values, see pii.js) are masked before the
// rows leave the server, and long text is shortened.
import * as pii from './pii.js';

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;
const MAX_TEXT = 200;

export const sampleLimit = (limit) => Math.min(Math.max(Number(limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);

const plain = (v) => {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
};

/**
 * `columns` are { name } in display order; `rows` are objects keyed by column
 * name. Returns { columns: [{ name, masked, pii }], rows: [[...values]] }.
 */
export function maskSample(columns, rows) {
  const out = columns.map((c) => {
    const values = rows.map((r) => plain(r[c.name])).filter((v) => v !== null && v !== '');
    const found = pii.assess(c.name, values.slice(0, pii.VALUE_SAMPLE_PER_COLUMN));
    return { name: c.name, masked: Boolean(found), pii: found?.label ?? null, type: found?.type ?? null };
  });
  return {
    columns: out.map(({ type, ...c }) => c),
    rows: rows.map((r) =>
      out.map((c) => {
        const v = plain(r[c.name]);
        if (v === null) return null;
        // Free text is never echoed, even masked.
        if (c.masked) return c.type === 'free_text' ? '•••' : pii.mask(v, c.type);
        return typeof v === 'string' && v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT)}…` : v;
      }),
    ),
  };
}

/** Made-up rows for the demo schema, which has no data: clearly labelled as such by the caller. */
export function demoRows(table, limit = 5) {
  const n = Math.min(limit, 5);
  const day = (i) => new Date(Date.UTC(2024, 0, 1 + i * 3, 9 + i)).toISOString();
  const value = (c, i) => {
    const t = String(c.type).toLowerCase();
    if (/int|bigint/.test(t)) return i + 1;
    if (/decimal|numeric|double|float/.test(t)) return Math.round((i + 1) * 1234.5) / 100;
    if (/bool/.test(t)) return i % 2 === 0;
    if (/timestamp|date/.test(t)) return day(i);
    return `${c.name.replace(/_/g, ' ')} ${i + 1}`;
  };
  return Array.from({ length: n }, (_, i) => Object.fromEntries(table.columns.map((c) => [c.name, value(c, i)])));
}
