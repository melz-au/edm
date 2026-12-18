/**
 * Where an entity stands in review. Stored in the data model as
 * meta[tableId].status; an entity with no status is In Draft.
 */
export const ENTITY_STATUSES = [
  { id: 'draft', label: 'In Draft', hint: 'Still being worked on' },
  { id: 'review', label: 'In Review', hint: 'Ready for others to check' },
  { id: 'approved', label: 'Approved', hint: 'Agreed and ready to build' },
  { id: 'remove', label: 'To be Removed', hint: 'Marked to drop from the model or the source' },
];

const IDS = new Set(ENTITY_STATUSES.map((s) => s.id));

/** A status id, or null for anything else (including the default, draft). */
export const cleanStatus = (s) => (IDS.has(s) && s !== 'draft' ? s : null);

/** An entity's status id from its metadata; 'draft' when it has none. */
export const statusOf = (meta) => cleanStatus(meta?.status) ?? 'draft';

export const statusLabel = (id) => ENTITY_STATUSES.find((s) => s.id === id)?.label ?? 'In Draft';
