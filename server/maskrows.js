// Masks personal data in whole rows and in the row values carried by change
// requests and the audit log, for people who aren't data stewards. Columns are
// judged as in sample.js: by name, or by a sample of their values (pii.js).
import * as pii from './pii.js';

const plain = (v) => {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
};

const maskValue = (v, type) => {
  const p = plain(v);
  if (p === null || p === '') return p;
  // Free text is never echoed, even masked.
  return type === 'free_text' ? '•••' : pii.mask(p, type);
};

/** Columns holding personal data: Map of name → PII type, judged from `rows`. */
export function piiColumns(columnNames, rows) {
  const found = new Map();
  for (const name of columnNames) {
    const values = rows
      .map((r) => plain(r?.[name]))
      .filter((v) => v !== null && v !== '')
      .slice(0, pii.VALUE_SAMPLE_PER_COLUMN);
    const hit = pii.assess(name, values);
    if (hit) found.set(name, hit.type);
  }
  return found;
}

/** A copy of `row` with the given columns masked. */
export function maskRow(row, columns) {
  if (!row || typeof row !== 'object') return row;
  const out = { ...row };
  for (const [name, type] of columns) if (name in out) out[name] = maskValue(out[name], type);
  return out;
}

/**
 * A master-data change request or audit entry with its row values masked:
 * payload, previous, before, after and target.key, plus any of the masked
 * values quoted in its summary. Other kinds are returned as they are.
 */
export function maskChange(change) {
  if (change?.kind !== 'master_row') return change;
  const objects = ['payload', 'previous', 'before', 'after'].map((k) => change[k]).filter((o) => o && typeof o === 'object');
  const key = change.target?.key;
  const names = new Set([...objects, ...(key ? [key] : [])].flatMap((o) => Object.keys(o)));
  const columns = piiColumns([...names], [...objects, ...(key ? [key] : [])]);
  if (!columns.size) return change;
  const out = { ...change };
  for (const k of ['payload', 'previous', 'before', 'after']) {
    if (out[k] && typeof out[k] === 'object') out[k] = maskRow(out[k], columns);
  }
  if (key) out.target = { ...change.target, key: maskRow(key, columns) };
  // The summary names the row by its key values ("… row jane@x.com"): mask those too.
  if (typeof out.summary === 'string') {
    for (const o of [...objects, ...(key ? [key] : [])]) {
      for (const [name, type] of columns) {
        const raw = plain(o[name]);
        if (typeof raw === 'string' ? raw.length >= 3 : raw !== null && raw !== undefined) {
          out.summary = out.summary.split(String(raw)).join(String(maskValue(raw, type)));
        }
      }
    }
  }
  return out;
}
