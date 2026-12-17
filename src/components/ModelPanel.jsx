import { useCallback, useEffect, useRef, useState } from 'react';
import Modal from './Modal.jsx';
import { api } from '../lib/api.js';

const when = (t) => new Date(t).toLocaleString();

/** The open model's name: click to rename it in place (Enter keeps, Esc cancels). */
function ModelName({ name, canRename, onRename }) {
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false); // Enter, then the blur as the field closes: rename once
  const input = useRef(null);
  // The field is disabled while the rename is sent, which takes the focus away: give it back.
  useEffect(() => {
    if (error) input.current?.focus();
  }, [error]);
  useEffect(() => {
    setDraft(null);
    setError(null);
  }, [name]);
  if (!canRename) return <strong>{name}</strong>;
  if (draft == null) {
    return (
      <button type="button" className="model-name" title="Click to rename the model" onClick={() => setDraft(name)}>
        {name}
      </button>
    );
  }
  const keep = async () => {
    const next = draft.trim();
    if (!next || next === name) {
      setDraft(null);
      setError(null);
      return;
    }
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      await onRename(next);
    } catch (err) {
      setError(err.message);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  return (
    <span className="model-name__edit">
      <input
        ref={input}
        autoFocus
        value={draft}
        maxLength={200}
        disabled={busy}
        aria-label="Model name"
        aria-invalid={Boolean(error)}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          setDraft(e.target.value);
          setError(null);
        }}
        onBlur={() => !error && keep()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            keep();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            setDraft(null);
            setError(null);
          }
        }}
      />
      {error && <span className="error inline model-name__error" role="alert">{error}</span>}
    </span>
  );
}

/**
 * Content to send when saving a saved model: imported packages whose source the
 * server already has are sent by reference ({ keepSource: true }), not again.
 */
export function forSave(content, saved) {
  const stored = new Set((saved?.content?.packages ?? []).filter((p) => p.source).map((p) => p.id));
  if (!stored.size || !content.packages?.length) return content;
  return { ...content, packages: content.packages.map(({ source, ...p }) => (stored.has(p.id) ? { ...p, keepSource: true } : { ...p, source })) };
}
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
// How long auto-save waits after the last edit.
const AUTOSAVE_DELAY = 2000;

function SaveAsDialog({
  initial,
  onSave,
  onClose,
  title = 'Save data model',
  subtitle = 'Saved in Lakebase with its proposed entities and diagram layout',
  action = 'Save',
}) {
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description ?? '');
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave({ name, description });
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  };
  return (
    <Modal
      title={title}
      subtitle={subtitle}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={saving || !name.trim()} onClick={save}>
            {saving ? 'Saving…' : action}
          </button>
        </>
      }
    >
      <label className="field">
        <span>Name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Service requests v1" autoFocus />
      </label>
      <label className="field">
        <span>Description</span>
        <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What is this model for?" />
      </label>
      {error && <div className="error inline">{error}</div>}
    </Modal>
  );
}

function HistoryDialog({ model, onRestore, onClose }) {
  const [versions, setVersions] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    api.modelVersions(model.id).then(setVersions).catch((err) => setError(err.message));
  }, [model.id]);
  const restore = async (v) => {
    try {
      onRestore(await api.modelVersion(model.id, v.version));
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <Modal title={`History of ${model.name}`} subtitle="Every saved version" onClose={onClose}>
      {error && <div className="error inline">{error}</div>}
      {!versions ? (
        <p className="muted">Loading…</p>
      ) : (
        <table className="grid compact">
          <thead>
            <tr><th>Version</th><th>Saved</th><th>By</th><th className="num">Entities</th><th /></tr>
          </thead>
          <tbody>
            {versions.map((v) => (
              <tr key={v.version}>
                <td>
                  v{v.version}
                  {v.version === model.version && <span className="tag ok">current</span>}
                  {v.autosaved && <span className="tag" title="Auto-saves in a row are kept as one version">auto-saved</span>}
                </td>
                <td>{when(v.saved_at)}</td>
                <td>{v.saved_by}</td>
                <td className="num">{v.entity_count}</td>
                <td>
                  {v.version !== model.version && (
                    <button className="btn small" onClick={() => restore(v)} title="Load this version as unsaved changes">
                      Restore
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}

/**
 * Sidebar section for the data model of the current schema: proposed
 * entities, and saving, opening and versioning models in Lakebase.
 */
export default function ModelPanel({
  source,
  scope,
  canSave,
  me,
  saved,
  dirty,
  entityCount,
  getContent,
  onOpen,
  onSaved,
  onRestore,
  onClose,
  onAddEntity,
  onGenerateDdl,
  onImportDtsx,
  onImportSsas,
  packages = [],
  onOpenPackage,
  onImport,
  confirmDiscard,
  autosave,
  onAutosaveChange,
  revision,
  paused,
}) {
  const [models, setModels] = useState([]);
  const importRef = useRef(null);
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [imported, setImported] = useState(null); // { ok, message, name, description } of the last import
  const [saveAsInitial, setSaveAsInitial] = useState(null);
  // Auto-save: when the last one ran, and why it stopped (e.g. someone else saved).
  const [autoSavedAt, setAutoSavedAt] = useState(null);
  const [autoBlocked, setAutoBlocked] = useState(null);
  useEffect(() => {
    setAutoSavedAt(null);
    setAutoBlocked(null);
  }, [saved?.id]);

  const refresh = useCallback(() => {
    if (!canSave || !scope) return setModels([]);
    api.models(source, scope).then(setModels).catch((err) => setError(err.message));
  }, [canSave, source, scope]);
  useEffect(refresh, [refresh]);
  // An import message belongs to the schema it was made in.
  useEffect(() => setImported(null), [source, scope]);

  const open = async (id) => {
    if (!confirmDiscard()) return;
    setError(null);
    if (!id) return onClose();
    try {
      onOpen(await api.model(id));
    } catch (err) {
      setError(err.message);
    }
  };

  const save = async ({ auto = false } = {}) => {
    if (!saved) return setDialog('saveAs');
    setBusy(true);
    if (!auto) setError(null);
    const content = getContent();
    try {
      const row = await api.saveModel(saved.id, {
        name: saved.name,
        description: saved.description,
        content: forSave(content, saved),
        version: saved.version,
        autosave: auto,
      });
      onSaved(row, { auto, content });
      if (auto) setAutoSavedAt(Date.now());
      else setAutoBlocked(null);
      refresh();
    } catch (err) {
      if (auto) setAutoBlocked(err.message);
      else setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  // Saves a saved model a moment after the edits stop.
  useEffect(() => {
    if (!autosave || !canSave || !saved || !dirty || busy || paused || autoBlocked) return;
    const timer = setTimeout(() => save({ auto: true }), AUTOSAVE_DELAY);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autosave, canSave, saved?.id, saved?.version, dirty, revision, busy, paused, autoBlocked]);

  const saveAs = async ({ name, description }) => {
    const row = await api.createModel({ name, description, source, scope, content: getContent() });
    setDialog(null);
    setSaveAsInitial(null);
    onSaved(row);
    refresh();
  };

  // Renames the model: only its name and description change (no new version), so
  // unsaved edits stay unsaved and the next save still checks for others' saves.
  const rename = async ({ name, description }) => {
    const row = await api.renameModel(saved.id, { name: name.trim(), description: description === undefined ? undefined : description?.trim() || null });
    setDialog(null);
    onSaved({ ...saved, name: row.name, description: row.description }, { content: saved.content, renamed: true });
    refresh();
  };

  const remove = async () => {
    if (!window.confirm(`Delete the data model "${saved.name}" and its history? The schema itself is not changed.`)) return;
    setError(null);
    try {
      await api.deleteModel(saved.id);
      onClose();
      refresh();
    } catch (err) {
      setError(err.message);
    }
  };

  const exportJson = () => {
    const doc = { name: saved?.name ?? null, description: saved?.description ?? null, source, scope, ...getContent() };
    const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), {
      href: url,
      download: `${(saved?.name ?? `${scope}-model`).replace(/[^\w.-]+/g, '_')}.json`,
    });
    a.click();
    URL.revokeObjectURL(url);
  };

  // Reads a model exported as JSON (here or from another schema) as unsaved changes.
  const importJson = async (file) => {
    setError(null);
    if (!file || !confirmDiscard()) return;
    try {
      const doc = JSON.parse(await file.text());
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('not a data model');
      const result = onImport(doc);
      setImported(result);
      // Go straight to saving it, so it shows in the Data model list.
      if (result.ok && canSave) {
        setSaveAsInitial({ name: result.name ?? file.name.replace(/\.json$/i, ''), description: result.description });
        setDialog('saveAs');
      }
    } catch (err) {
      setImported({ ok: false, message: `Could not import ${file.name}: ${err.message}` });
    } finally {
      if (importRef.current) importRef.current.value = '';
    }
  };

  const canDelete = saved && (me?.isSteward || saved.created_by?.toLowerCase() === (me?.user ?? '').toLowerCase());

  return (
    <section className="model-panel">
      <label className="label" htmlFor="data-model">Data model</label>
      {canSave && (
        <select id="data-model" value={saved?.id ?? ''} onChange={(e) => open(e.target.value && Number(e.target.value))}>
          <option value="">{saved ? 'Close model (schema only)' : 'Unsaved model'}</option>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} ({m.entity_count} proposed)
            </option>
          ))}
        </select>
      )}
      <div className="model-panel__status small">
        {saved ? (
          <>
            <ModelName name={saved.name} canRename={canSave} onRename={(name) => rename({ name })} /> <span className="muted">v{saved.version}</span>
          </>
        ) : (
          <span className="muted">Not saved</span>
        )}
        {dirty && !(autosave && saved && !autoBlocked) && <span className="tag warn">unsaved changes</span>}
        {saved && autosave && !autoBlocked && (busy || dirty) && <span className="tag">saving…</span>}
        {saved && autosave && !autoBlocked && !busy && !dirty && autoSavedAt && (
          <span className="tag ok" title="Saved automatically">auto-saved {clock(autoSavedAt)}</span>
        )}
        <div className="muted">
          {entityCount} proposed entit{entityCount === 1 ? 'y' : 'ies'}
          {saved && ` · saved by ${saved.updated_by}, ${when(saved.updated_at)}`}
        </div>
      </div>
      <div className="model-panel__actions">
        <button className="btn small primary" onClick={onAddEntity}>+ Propose entity</button>
        {canSave && (
          <button className="btn small" disabled={busy || (saved && !dirty)} onClick={() => save()}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        )}
        {canSave && (
          <button className="btn small" onClick={() => setDialog('saveAs')}>Save as…</button>
        )}
      </div>
      <div className="model-panel__links small">
        <button className="link" onClick={onGenerateDdl} disabled={!entityCount}>Generate DDL</button>
        <button className="link" onClick={onImportDtsx} title="Propose entities and relationships from an SSIS package">Import SSIS (.dtsx)</button>
        <button className="link" onClick={onImportSsas} title="Propose entities, relationships and calculated columns from an Analysis Services model (.bim, .asdatabase, .xmla, .dsv, .cube, .dim)">Import SSAS model</button>
        <button className="link" onClick={exportJson}>Export JSON</button>
        <button className="link" onClick={() => importRef.current?.click()}>Import JSON</button>
        <input
          ref={importRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => importJson(e.target.files?.[0])}
          aria-label="Import a data model JSON file"
        />
        {saved && canSave && <button className="link" onClick={() => setDialog('rename')} title="Change the model's name and description">Rename</button>}
        {saved && <button className="link" onClick={() => setDialog('history')}>History</button>}
        {canDelete && <button className="link danger" onClick={remove}>Delete</button>}
      </div>
      {canSave && (
        <label className="check small" title="Save a saved model automatically a moment after each change">
          <input type="checkbox" checked={autosave} onChange={(e) => onAutosaveChange(e.target.checked)} />
          Auto-save{!saved && autosave ? ' (after the first Save as…)' : ''}
        </label>
      )}
      {autoBlocked && (
        <div className="error inline">
          Auto-save stopped: {autoBlocked}{' '}
          <button className="link" onClick={() => setAutoBlocked(null)}>Try again</button>
        </div>
      )}
      {packages.length > 0 && (
        <div className="model-panel__packages small">
          <span className="muted">Package and model source:</span>{' '}
          {packages.map((p, i) => (
            <span key={p.id}>
              {i > 0 && ', '}
              <button className="link" onClick={() => onOpenPackage(p.id)} title="Queries, connections, variables and scripts from this package">
                {p.name}
              </button>
            </span>
          ))}
        </div>
      )}
      {!canSave && (
        <div className="muted small">Saving data models needs a Lakebase database connected to this app; you can still export them as JSON.</div>
      )}
      {error && <div className="error inline">{error}</div>}
      {imported && (
        <div className={imported.ok ? 'notice small model-panel__import' : 'error inline'} onClick={() => setImported(null)} title="Dismiss">
          {imported.message}
        </div>
      )}

      {dialog === 'saveAs' && (
        <SaveAsDialog
          initial={saveAsInitial ?? { name: saved ? `${saved.name} (copy)` : '', description: saved?.description }}
          onSave={saveAs}
          onClose={() => {
            setDialog(null);
            setSaveAsInitial(null);
          }}
        />
      )}
      {dialog === 'rename' && saved && (
        <SaveAsDialog
          title="Rename data model"
          subtitle="Changes only the name and description; unsaved changes on the diagram stay unsaved"
          action="Rename"
          initial={{ name: saved.name, description: saved.description }}
          onSave={rename}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'history' && saved && (
        <HistoryDialog
          model={saved}
          onRestore={(v) => {
            setDialog(null);
            onRestore(v);
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </section>
  );
}
