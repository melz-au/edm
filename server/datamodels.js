// Saved data models: proposed entities and diagram positions for one schema,
// stored in the Lakebase refdata schema (created on first use):
//   data_model          one row per model, with the current content and version
//   data_model_version  every saved version, for history
//
// Saving needs the version the editor started from, so two people editing the
// same model can't silently overwrite each other's work.
//
// Auto-saves still get a new version number, but a run of them by the same
// person within AUTOSAVE_WINDOW shares one history row (the latest), so the
// history isn't flooded with a version per edit.
import * as lakebase from './lakebase.js';
import * as refdata from './refdata.js';
import { validateProposal } from '../src/lib/proposals.js';

const S = lakebase.ident(refdata.SCHEMA);
// 'blank': a model of proposed entities only, not tied to a schema.
const SOURCES = new Set(['uc', 'lakebase', 'demo', 'blank']);

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const AUTOSAVE_WINDOW = '30 minutes';

let ready = null;
function ensure() {
  if (!ready) {
    ready = refdata
      .ensureSchema()
      .then(() =>
        lakebase.query(`
          CREATE TABLE IF NOT EXISTS ${S}.data_model (
            id            serial PRIMARY KEY,
            name          text NOT NULL,
            description   text,
            source_system text NOT NULL,
            scope         text NOT NULL,
            content       jsonb NOT NULL,
            version       int NOT NULL DEFAULT 1,
            created_by    text NOT NULL,
            created_at    timestamptz NOT NULL DEFAULT now(),
            updated_by    text NOT NULL,
            updated_at    timestamptz NOT NULL DEFAULT now()
          );
          CREATE UNIQUE INDEX IF NOT EXISTS data_model_name_uq ON ${S}.data_model (source_system, scope, lower(name));
          CREATE TABLE IF NOT EXISTS ${S}.data_model_version (
            model_id    int NOT NULL REFERENCES ${S}.data_model(id) ON DELETE CASCADE,
            version     int NOT NULL,
            name        text NOT NULL,
            description text,
            content     jsonb NOT NULL,
            saved_by    text NOT NULL,
            saved_at    timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (model_id, version)
          );
          ALTER TABLE ${S}.data_model_version ADD COLUMN IF NOT EXISTS autosaved boolean NOT NULL DEFAULT false`),
      )
      .catch((err) => {
        ready = null;
        throw err;
      });
  }
  return ready;
}

function checkName(name) {
  const n = String(name ?? '').trim();
  if (!n) throw fail('Give the model a name');
  if (n.length > 200) throw fail('Model names can be at most 200 characters');
  return n;
}

const description = (d) => String(d ?? '').trim().slice(0, 2000) || null;

const duplicateName = (err, name, source) =>
  err.code === '23505'
    ? fail(`A ${source === 'blank' ? 'blank model' : 'model'} called "${name}" already exists${source === 'blank' ? '' : ' for this schema'}`, 409)
    : err;

const SUMMARY = `id, name, description, source_system, scope, version, created_by, created_at, updated_by, updated_at,
  jsonb_array_length(content->'tables') AS entity_count`;

/** The models of one schema, or with no source and scope, every model. */
export async function listModels(source, scope) {
  await ensure();
  const { rows } = source || scope
    ? await lakebase.query(
      `SELECT ${SUMMARY} FROM ${S}.data_model WHERE source_system = $1 AND scope = $2 ORDER BY lower(name)`,
      [source, scope],
    )
    : await lakebase.query(`SELECT ${SUMMARY} FROM ${S}.data_model ORDER BY source_system, lower(scope), lower(name)`);
  return rows;
}

export async function getModel(id) {
  await ensure();
  const { rows } = await lakebase.query(`SELECT * FROM ${S}.data_model WHERE id = $1`, [id]);
  if (!rows.length) throw fail('Model not found', 404);
  return rows[0];
}

export async function createModel({ name, description: desc, source, scope, content }, user) {
  await ensure();
  if (!SOURCES.has(source)) throw fail('Unknown source');
  if (!scope || typeof scope !== 'string') throw fail('Choose a schema before saving a model');
  const n = checkName(name);
  const c = validateProposal(content);
  return lakebase.transaction(async (db) => {
    let row;
    try {
      ({ rows: [row] } = await db.query(
        `INSERT INTO ${S}.data_model (name, description, source_system, scope, content, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING *`,
        [n, description(desc), source, scope, c, user],
      ));
    } catch (err) {
      throw duplicateName(err, n, source);
    }
    await saveVersion(db, row, user);
    return row;
  });
}

/** Saves a new version. `version` must be the one the editor loaded. */
/**
 * Fills in imported packages' sources that the client didn't send again
 * ({ keepSource: true }), from what the model already has, so saves stay small.
 */
export function withKeptSources(content, stored) {
  const have = new Map((stored?.packages ?? []).map((p) => [p.id, p.source]));
  return {
    ...content,
    packages: (content?.packages ?? []).map(({ keepSource, ...p }) => (keepSource && !p.source ? { ...p, source: have.get(p.id) ?? null } : p)),
  };
}

export async function saveModel(id, { name, description: desc, content, version, autosave = false }, user) {
  await ensure();
  const n = checkName(name);
  validateProposal(withKeptSources(content, null)); // reject bad content before taking the lock
  return lakebase.transaction(async (db) => {
    const { rows: [current] } = await db.query(`SELECT * FROM ${S}.data_model WHERE id = $1 FOR UPDATE`, [id]);
    if (!current) throw fail('Model not found', 404);
    const c = validateProposal(withKeptSources(content, current.content));
    if (Number(version) !== current.version) {
      throw fail(
        `${current.updated_by} saved this model (version ${current.version}) after you opened it. Reopen it to see their changes, or save yours as a new model.`,
        409,
      );
    }
    let row;
    try {
      ({ rows: [row] } = await db.query(
        `UPDATE ${S}.data_model SET name = $2, description = $3, content = $4, version = version + 1,
                updated_by = $5, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [id, n, description(desc), c, user],
      ));
    } catch (err) {
      throw duplicateName(err, n, current.source_system);
    }
    if (autosave) {
      // Fold into the previous history row when it is this person's recent auto-save.
      const { rowCount } = await db.query(
        `UPDATE ${S}.data_model_version
            SET version = $3, name = $4, description = $5, content = $6, saved_by = $7, saved_at = now()
          WHERE model_id = $1 AND version = $2 AND autosaved AND lower(saved_by) = lower($7)
            AND saved_at > now() - interval '${AUTOSAVE_WINDOW}'`,
        [row.id, row.version - 1, row.version, row.name, row.description, row.content, user],
      );
      if (rowCount) return row;
    }
    await saveVersion(db, row, user, autosave);
    return row;
  });
}

/**
 * Renames a model: its name and, when given, its description. Nothing else
 * changes: no new version or history row, and no conflict with saves made
 * since it was opened (the content isn't touched).
 */
export async function renameModel(id, { name, description: desc } = {}, user) {
  await ensure();
  const n = checkName(name);
  const current = await getModel(id);
  try {
    const { rows: [row] } = await lakebase.query(
      `UPDATE ${S}.data_model SET name = $2, description = $3, updated_by = $4, updated_at = now()
       WHERE id = $1 RETURNING ${SUMMARY}`,
      [id, n, desc === undefined ? current.description : description(desc), user],
    );
    if (!row) throw fail('Model not found', 404);
    return row;
  } catch (err) {
    throw duplicateName(err, n, current.source_system);
  }
}

function saveVersion(db, row, user, autosaved = false) {
  return db.query(
    `INSERT INTO ${S}.data_model_version (model_id, version, name, description, content, saved_by, autosaved)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [row.id, row.version, row.name, row.description, row.content, user, Boolean(autosaved)],
  );
}

/** Only the model's creator or a data steward can delete it. */
export async function deleteModel(id, user) {
  const model = await getModel(id);
  if (model.created_by.toLowerCase() !== String(user).toLowerCase() && !refdata.isSteward(user)) {
    throw fail(`Only ${model.created_by} or a data steward can delete this model`, 403);
  }
  await lakebase.query(`DELETE FROM ${S}.data_model WHERE id = $1`, [id]);
}

export async function listVersions(id) {
  await ensure();
  const { rows } = await lakebase.query(
    `SELECT version, name, saved_by, saved_at, autosaved, jsonb_array_length(content->'tables') AS entity_count
     FROM ${S}.data_model_version WHERE model_id = $1 ORDER BY version DESC`,
    [id],
  );
  return rows;
}

export async function getVersion(id, version) {
  await ensure();
  const { rows } = await lakebase.query(`SELECT * FROM ${S}.data_model_version WHERE model_id = $1 AND version = $2`, [id, version]);
  if (!rows.length) throw fail('Version not found', 404);
  return rows[0];
}
