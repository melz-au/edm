import { useMemo, useState } from 'react';
import Modal from './Modal.jsx';
import PackageSource from './PackageSource.jsx';
import { parseDtsx, proposeFromDtsx } from '../lib/dtsx.js';
import { decodeText, parseSsas, projectFiles } from '../lib/ssas.js';

// What each kind of import reads.
const KINDS = {
  ssis: {
    title: 'Import SSIS package',
    subtitle: 'Proposes entities and relationships from a .dtsx file. The file is read in your browser; nothing is uploaded.',
    field: 'Package file',
    label: 'SSIS package file',
    accept: '.dtsx,.xml',
    multiple: false,
    noun: 'Package',
    sourceTab: 'Package source',
    keep: 'The package\'s source is kept with the model too, to look at later',
    keepOnly: 'Keep the package source only',
    parse: async (files) => parseDtsx(await files[0].text()),
  },
  ssas: {
    title: 'Import SSAS model',
    subtitle: 'Proposes entities, relationships and calculated columns from an Analysis Services model; Generate DDL then writes the SQL. Choose a multidimensional project\'s folder (or its .dsv, .dim, .cube and .partitions files), a deployed .asdatabase or .xmla, or a Tabular .bim. Files are read in your browser; nothing is uploaded.',
    field: 'Model files',
    label: 'SSAS model files',
    accept: '.bim,.asdatabase,.xmla,.dsv,.cube,.dim,.partitions,.ds,.database,.json,.xml',
    multiple: true,
    folder: true,
    noun: 'Model',
    sourceTab: 'Model source',
    keep: 'The model\'s queries and measures are kept with the data model too, to look at later',
    keepOnly: 'Keep the model source only',
    parse: async (files) => parseSsas(await Promise.all(files.map(async (f) => ({ name: f.name, text: decodeText(await f.arrayBuffer()) })))),
  },
};

const STATUS = {
  new: null,
  exists: 'already in the schema',
  proposed: 'already proposed',
};

/**
 * Reads an SSIS package (.dtsx) in the browser and lets the user choose which
 * of the tables and relationships it implies to add to the data model.
 */
export default function DtsxDialog({ kind = 'ssis', source: modelSource, scope, model, proposal, ucDefaults, onApply, onClose }) {
  const k = KINDS[kind] ?? KINDS.ssis;
  const [file, setFile] = useState(null);
  const [review, setReview] = useState(null);
  const [source, setSource] = useState(null);
  const [tab, setTab] = useState('model');
  const [error, setError] = useState(null);
  const [applyError, setApplyError] = useState(null);
  const [entities, setEntities] = useState(new Set());
  const [rels, setRels] = useState(new Set());

  const read = async (list, { folder = false } = {}) => {
    let files = [...(list ?? [])];
    // A project folder: its model files, without the build output.
    if (folder) {
      const picked = projectFiles(files.map((f) => ({ name: f.name, path: f.webkitRelativePath || f.name, file: f })));
      if (files.length && !picked.length) {
        setFile(null);
        setReview(null);
        setError('No Analysis Services files (.dsv, .dim, .cube, .partitions, .ds, .database, .bim) were found in that folder.');
        return;
      }
      const top = files[0]?.webkitRelativePath?.split('/')[0];
      files = picked.map((x) => x.file);
      if (files.length) files.folderName = top;
    }
    setError(null);
    setReview(null);
    setSource(null);
    // One name for what was read: the file, or "a.dsv + 2 more".
    setFile(files.length ? { name: files.folderName ?? (files.length === 1 ? files[0].name : `${files[0].name} + ${files.length - 1} more`), count: files.length, folder: Boolean(files.folderName) } : null);
    if (!files.length) return;
    try {
      const parsed = await k.parse(files);
      const r = proposeFromDtsx(parsed, { source: modelSource, scope, model, proposal });
      setSource(parsed.source);
      setReview(r);
      setEntities(new Set(r.entities.filter((e) => e.status === 'new' && e.columns.length).map((e) => e.key)));
      setRels(new Set(r.relationships.map((x) => x.key)));
    } catch (err) {
      setError(err.message);
    }
  };

  const toggle = (set, setter, key) => {
    const next = new Set(set);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setter(next);
  };
  // A relationship needs both its tables on the diagram: chosen, or already there.
  const usable = useMemo(() => {
    if (!review) return new Set();
    const onDiagram = new Set(review.entities.filter((e) => e.status !== 'new' || entities.has(e.key)).map((e) => e.id));
    return new Set(review.relationships.filter((r) => onDiagram.has(r.from.id) && onDiagram.has(r.to.id)).map((r) => r.key));
  }, [review, entities]);
  const relCount = [...rels].filter((k) => usable.has(k)).length;

  return (
    <Modal
      title={k.title}
      subtitle={k.subtitle}
      wide
      onClose={onClose}
      footer={
        <>
          {applyError && <span className="error small dtsx-apply-error" role="alert">{applyError}</span>}
          <button className="btn" onClick={onClose}>Cancel</button>
          <button
            className="btn primary"
            disabled={!review}
            title={k.keep}
            onClick={() => {
              // Shown here, not behind the dialog, so a failure is never silent.
              setApplyError(null);
              try {
                onApply(review, { entities, relationships: new Set([...rels].filter((k) => usable.has(k))) }, source, file?.name);
              } catch (err) {
                setApplyError(`Could not add them: ${err.message}`);
              }
            }}
          >
            {entities.size || relCount
              ? `Add ${entities.size} entit${entities.size === 1 ? 'y' : 'ies'} and ${relCount} relationship${relCount === 1 ? '' : 's'}`
              : k.keepOnly}
          </button>
        </>
      }
    >
      <label className="field">
        <span>{k.field}</span>
        <input type="file" accept={k.accept} multiple={k.multiple} onChange={(e) => read(e.target.files)} aria-label={k.label} />
      </label>
      {k.folder && (
        <label className="field">
          <span>Or a project folder</span>
          {/* webkitdirectory: every browser the app supports picks a folder this way. */}
          <input type="file" webkitdirectory="" directory="" onChange={(e) => read(e.target.files, { folder: true })} aria-label="SSAS project folder" />
        </label>
      )}
      {file?.folder && !error && <p className="muted small">Read {file.count} files from {file.name}.</p>}
      {error && <div className="error inline">{error}</div>}
      {file && review && source && (
        <div className="modal-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'model'} className={tab === 'model' ? 'active' : ''} onClick={() => setTab('model')}>
            Entities and relationships
          </button>
          <button role="tab" aria-selected={tab === 'source'} className={tab === 'source' ? 'active' : ''} onClick={() => setTab('source')}>
            {k.sourceTab} ({source.queries.length} quer{source.queries.length === 1 ? 'y' : 'ies'}
            {source.measures ? `, ${source.measures.length} measure${source.measures.length === 1 ? '' : 's'}` : ''})
          </button>
        </div>
      )}
      {file && review && tab === 'source' && source && <PackageSource source={source} fileName={file.name} ucDefaults={ucDefaults} />}
      {file && review && tab === 'model' && (
        <div className="dtsx-review">
          <p className="muted small">
            {review.package ? <>{k.noun} <strong>{review.package}</strong>: </> : null}
            {review.entities.length} table{review.entities.length === 1 ? '' : 's'} and {review.relationships.length} relationship
            {review.relationships.length === 1 ? '' : 's'} found. Types are converted for {modelSource === 'lakebase' ? 'Lakebase (Postgres)' : 'Unity Catalog'}.
          </p>

          <h4>Entities</h4>
          <ul className="dtsx-review__list">
            {review.entities.map((e) => {
              const disabled = e.status !== 'new' || !e.columns.length;
              return (
                <li key={e.key}>
                  <label className={disabled ? 'muted' : ''}>
                    <input type="checkbox" disabled={disabled} checked={!disabled && entities.has(e.key)} onChange={() => toggle(entities, setEntities, e.key)} />
                    <strong>{e.name}</strong>
                    <span className="muted"> · {e.columns.length} column{e.columns.length === 1 ? '' : 's'}</span>
                    {e.columns.some((c) => c.pk) && <span className="muted"> · key {e.columns.filter((c) => c.pk).map((c) => c.name).join(', ')}</span>}
                    {STATUS[e.status] && <span className="tag">{STATUS[e.status]}</span>}
                    {!e.columns.length && <span className="tag warn">no columns known</span>}
                  </label>
                  <div className="muted small dtsx-review__origin">From {e.origins.join('; ')}</div>
                </li>
              );
            })}
          </ul>

          {review.relationships.length > 0 && (
            <>
              <h4>Relationships</h4>
              <ul className="dtsx-review__list">
                {review.relationships.map((r) => (
                  <li key={r.key}>
                    <label className={usable.has(r.key) ? '' : 'muted'}>
                      <input type="checkbox" disabled={!usable.has(r.key)} checked={usable.has(r.key) && rels.has(r.key)} onChange={() => toggle(rels, setRels, r.key)} />
                      <code>{r.label}</code>
                      {!usable.has(r.key) && <span className="tag">needs both tables</span>}
                    </label>
                    <div className="muted small dtsx-review__origin">From {r.via}</div>
                  </li>
                ))}
              </ul>
            </>
          )}

          {review.derivations?.length > 0 && (
            <>
              <h4>Derived columns</h4>
              <ul className="dtsx-review__list">
                {review.derivations.map((d) => (
                  <li key={d.key}>
                    <label className={review.entities.some((e) => e.id === d.id && (e.status !== 'new' || entities.has(e.key))) ? '' : 'muted'}>
                      <span className="key derived">ƒx</span>
                      <strong>{d.name}.{d.column}</strong>
                      <code className="dtsx-review__rule">= {d.rule}</code>
                    </label>
                    <div className="muted small dtsx-review__origin">From {d.via}; added with its table</div>
                  </li>
                ))}
              </ul>
            </>
          )}

          {review.notes.length > 0 && (
            <>
              <h4>Notes</h4>
              <ul className="dtsx-review__notes small">
                {review.notes.map((n) => <li key={n}>{n}</li>)}
              </ul>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
