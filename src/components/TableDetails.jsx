const CARDINALITY_TEXT = {
  'N:1': 'many-to-one', '1:1': 'one-to-one', '1:N': 'one-to-many', 'M:N': 'many-to-many', unspecified: 'cardinality not specified', directed: 'directed (arrow)',
};

import { useEffect, useRef, useState } from 'react';
import DataQuality from './DataQuality.jsx';
import StarSection from './StarSection.jsx';
import MetaSection from './MetaSection.jsx';
import SampleSection from './SampleSection.jsx';
import DerivationSection from './DerivationSection.jsx';
import ForeignKeyForm from './ForeignKeyForm.jsx';
import CodeSetSection from './CodeSetSection.jsx';
import TypePicker from './TypePicker.jsx';
import { pkLabels } from '../lib/modelLevels.js';

function ProfileSection({ table, profile, canProfile, onProfile, linked, mapped, onCreateCodeSet, onMapCodes }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  if (!canProfile && !profile) return null;

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await onProfile();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const categorical = profile?.columns.filter((c) => c.categorical) ?? [];
  const personal = profile?.columns.filter((c) => c.pii) ?? [];
  const linkedBy = new Map((linked ?? []).map((l) => [l.source_column, l]));
  const mappedBy = new Map();
  for (const m of mapped ?? []) {
    const key = m.source_column;
    if (!mappedBy.has(key)) mappedBy.set(key, { name: m.code_set_name, count: 0 });
    mappedBy.get(key).count += 1;
  }
  const rank = { high: 0, medium: 1, low: 2 };

  return (
    <>
      <h4>Data profile</h4>
      {!profile ? (
        <button className="btn small" disabled={busy} onClick={run}>
          {busy ? 'Profiling…' : 'Profile data (categorical & PII)'}
        </button>
      ) : (
        <>
          <p className="muted small">
            {categorical.length} categorical, {personal.length} personal data field{personal.length === 1 ? '' : 's'} in a
            sample of {profile.sampled.toLocaleString()} rows
            {canProfile && (
              <>
                {' · '}
                <button className="link" disabled={busy} onClick={run}>{busy ? 'profiling…' : 're-run'}</button>
              </>
            )}
          </p>
          {personal.length > 0 && <h4>Personal data (PII)</h4>}
          {[...personal]
            .sort((a, b) => rank[a.pii.sensitivity] - rank[b.pii.sensitivity])
            .map((c) => (
              <div key={c.name} className={`cat-field pii-field ${c.pii.sensitivity}`}>
                <div className="cat-field__head">
                  <code>{c.name}</code>
                  <span className={`tag pii ${c.pii.sensitivity}`}>{c.pii.sensitivity} sensitivity</span>
                  <span className="grow" />
                  <span className="muted small">{c.pii.confidence} confidence</span>
                </div>
                <div className="small">{c.pii.label}</div>
                <div className="muted small">Evidence: {c.pii.evidence}</div>
                {c.pii.examples.length > 0 && (
                  <div className="chips">
                    {c.pii.examples.map((v, i) => (
                      <span key={i} className="chip masked" title="Masked sample value">{v}</span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          {categorical.length > 0 && <h4>Categorical fields</h4>}
          {categorical.map((c) => (
            <div key={c.name} className="cat-field">
              <div className="cat-field__head">
                <code>{c.name}</code>
                <span className={`tag ${c.confidence === 'high' ? 'ok' : ''}`}>{c.confidence}</span>
                <span className="grow" />
                {c.pii ? (
                  <span className="tag pii medium" title="Personal data is not offered as reference data">PII · values masked</span>
                ) : linkedBy.has(c.name) ? (
                  <span className="tag ok" title="Managed as reference data">code set: {linkedBy.get(c.name).name}</span>
                ) : (
                  <>
                    {onMapCodes && (
                      <button className="btn small" onClick={() => onMapCodes(c.name)}>
                        {mappedBy.has(c.name) ? 'Edit mapping' : 'Map to code set'}
                      </button>
                    )}
                    {onCreateCodeSet && !mappedBy.has(c.name) && (
                      <button className="btn small" onClick={() => onCreateCodeSet(c.name)}>
                        Create code set
                      </button>
                    )}
                  </>
                )}
              </div>
              <div className="muted small">{c.reason}</div>
              {mappedBy.has(c.name) && (
                <div className="small">
                  <span className="tag ok">mapped → {mappedBy.get(c.name).name}</span>{' '}
                  <span className="muted">{mappedBy.get(c.name).count} source values mapped</span>
                </div>
              )}
              <div className="chips">
                {c.topValues.map((v) => (
                  <span key={v.value} className="chip" title={`${v.count} rows`}>
                    {v.value} <em>{v.count}</em>
                  </span>
                ))}
              </div>
            </div>
          ))}
        </>
      )}
      {error && <div className="error inline">{error}</div>}
    </>
  );
}

export default function TableDetails({
  table,
  level,
  relationships,
  tablesById,
  onSelect,
  onClose,
  profile,
  canProfile,
  onProfile,
  linked,
  mapped,
  onCreateCodeSet,
  onMapCodes,
  onEditData,
  dqSource,
  onDqChanged,
  onEditEntity,
  onRemoveEntity,
  onRemoveFromModel,
  meta,
  onMetaChange,
  sampleSource,
  derivations,
  onDerivationChange,
  onFocusLineage,
  resolveTable,
  groups,
  onGroupChange,
  onShowDdl,
  onShowGlossary,
  starAnnotation,
  starIssues = [],
  onStarChange,
  onStarFix,
  packageTrace,
  packageCount = 0,
  onOpenPackage,
  fkTables,
  onAddForeignKey,
  onRemoveForeignKey,
  source,
  onColumnEdit,
  codeSets,
  onLinkCodeSet,
  onOpenCodeSet,
}) {
  const [addingFk, setAddingFk] = useState(null); // { table, column } the form was opened for
  const showFkForm = onAddForeignKey && addingFk?.table === table.id;
  const fkFormRef = useRef(null);
  useEffect(() => {
    if (showFkForm) fkFormRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [showFkForm, addingFk?.column]);
  const [typeAt, setTypeAt] = useState(null); // { table, column, style } while the type picker is open
  const [editError, setEditError] = useState(null);
  // Filter for the column list; starts empty for each table.
  const [colQuery, setColQuery] = useState('');
  const [colQueryFor, setColQueryFor] = useState(table.id);
  if (colQueryFor !== table.id) {
    setColQueryFor(table.id);
    setColQuery('');
  }
  const q = colQuery.trim().toLowerCase();
  const columns = q
    ? table.columns.filter((c) => [c.name, c.label, level === 'physical' && c.type, c.comment].some((v) => v && String(v).toLowerCase().includes(q)))
    : table.columns;
  const pkLabel = pkLabels(table);
  const categorical = new Set(profile?.columns.filter((c) => c.categorical).map((c) => c.name));
  const piiNames = new Set(profile?.columns.filter((c) => c.pii).map((c) => c.name));
  const physical = level === 'physical';
  // What each model level shows. Conceptual: the entity, what it means and how
  // it relates. Logical: that plus its attributes, keys and reference data.
  // Physical: everything, including how it is stored, loaded and profiled.
  const conceptual = level === 'conceptual';
  const editable = physical && onColumnEdit;
  const edit = (column, patch) => {
    try {
      setEditError(null);
      onColumnEdit(column, patch);
    } catch (err) {
      setEditError(err.message);
    }
  };
  const openType = (e, column) => {
    const r = e.currentTarget.getBoundingClientRect();
    const width = 360;
    const left = Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8));
    const below = window.innerHeight - r.bottom > 420;
    const box = { position: 'fixed', left, width, minWidth: 0 };
    setTypeAt({ table: table.id, column, style: below ? { ...box, top: r.bottom + 2 } : { ...box, bottom: window.innerHeight - r.top + 2, top: 'auto' } });
  };
  // Foreign keys defined in the model, by the columns that hold them.
  const definedKeys = (column) => relationships.filter((r) => r.defined && r.from.table === table.id && r.from.columns.includes(column));
  const outgoing = relationships.filter((r) => r.from.table === table.id);
  const incoming = relationships.filter((r) => r.to.table === table.id && r.from.table !== table.id);
  const label = (id) => tablesById.get(id)?.label ?? tablesById.get(id)?.name ?? id;

  // Physical view shows the key columns; a relationship drawn between tables has none.
  const describe = (r, cols) =>
    physical && cols.length && !r.override ? (
      <code>({cols.join(', ')})</code>
    ) : (
      <span className="tag">
        {CARDINALITY_TEXT[r.cardinality] ?? r.cardinality}
        {r.parentEnd === 'zero-one' && ', optional'}
        {r.via && `, via ${r.via.label}`}
      </span>
    );

  const RelList = ({ rels, otherEnd, cols }) => (
    <ul className="details__rels">
      {rels.map((r) => (
        <li key={r.id}>
          {physical && r.from.table === table.id && <><code>{r.from.columns.join(', ')}</code> → </>}
          <button className="link" onClick={() => onSelect(r[otherEnd].table)}>
            {label(r[otherEnd].table)}
          </button>
          {describe(r, r[cols].columns)}
          {r.inferred && <span className="tag">inferred</span>}
          {r.proposed && <span className="tag proposed">proposed</span>}
          {r.drawn && <span className="tag proposed">drawn</span>}
          {r.defined && <span className="tag proposed" title="Foreign key defined in this data model">defined</span>}
          {r.phrase && <span className="tag">{r.phrase}</span>}
          {r.defined && onRemoveForeignKey && (
            <button className="link small danger fk-remove" onClick={() => onRemoveForeignKey(r.id)} title="Remove this foreign key from the data model">
              Remove
            </button>
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <div className="details">
      <div className="details__header">
        <div>
          <div className="details__title">
            {table.label ?? table.name}
            {table.proposed && <span className="tag proposed">proposed</span>}
            {table.included && <span className="tag" title="Added to the data model from another schema">{table.home}</span>}
          </div>
          {physical ? (
            <div className="details__subtitle">{table.id}</div>
          ) : (
            table.renamedFrom && <div className="details__subtitle">Table <code>{table.renamedFrom}</code></div>
          )}
        </div>
        {onShowGlossary && (
          <button className="btn small details__glossary" onClick={() => onShowGlossary()} title="Business glossary entry for this entity and its attributes">
            Glossary
          </button>
        )}
        <button className="icon-btn" onClick={onClose} aria-label="Close details">×</button>
      </div>
      {table.comment && !onMetaChange && <p className="details__comment">{table.comment}</p>}
      {table.proposed && (
        <>
          <p className="muted small">Proposed in this data model; it doesn't exist in the source yet.</p>
          <div className="details__actions">
            {/* Editing its columns and their types, and its DDL, are physical. */}
            {physical && onEditEntity && <button className="btn small" onClick={onEditEntity}>Edit entity</button>}
            {physical && onShowDdl && <button className="btn small" onClick={onShowDdl}>DDL</button>}
            {onRemoveEntity && <button className="btn small danger" onClick={onRemoveEntity}>Remove from model</button>}
          </div>
        </>
      )}
      {onRemoveFromModel && (
        <button
          className="btn small"
          onClick={onRemoveFromModel}
          title="Hide it from this data model. The table and its data are not changed."
        >
          Remove from model
        </button>
      )}
      {physical && onEditData && (
        <button className="btn small" onClick={onEditData}>
          Edit master data
        </button>
      )}

      {groups && (
        <label className="details__group">
          <span>Group</span>
          <select value={groups.find((g) => g.members.includes(table.id))?.id ?? ''} onChange={(e) => onGroupChange(e.target.value)}>
            <option value="">None</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>{g.name}</option>
            ))}
            <option value="__new">New group…</option>
          </select>
        </label>
      )}
      {onMetaChange && <MetaSection table={table} meta={meta} onChange={onMetaChange} />}

      {!conceptual && (
        <>
          <h4>
            {physical ? 'Columns' : 'Attributes'}
            {q && <span className="muted"> · {columns.length} of {table.columns.length}</span>}
          </h4>
          {table.columns.length > 0 && (
            <input
              type="search"
              className="details__col-search"
              placeholder={physical ? 'Search columns…' : 'Search attributes…'}
              value={colQuery}
              onChange={(e) => setColQuery(e.target.value)}
              aria-label={physical ? 'Search columns' : 'Search attributes'}
            />
          )}
          <table className="details__columns">
            <tbody>
              {q && !columns.length && (
                <tr>
                  <td className="muted small">No {physical ? 'columns' : 'attributes'} match "{colQuery.trim()}".</td>
                </tr>
              )}
              {columns.map((c) => (
                <tr key={c.name} title={[c.comment, !physical && c.name].filter(Boolean).join('\n') || undefined}>
                  <td className="keys">
                    {editable ? (
                      <button
                        type="button"
                        className={`key key-btn ${c.pk ? 'pk' : 'off'}${c.sourcePk !== undefined ? ' edited' : ''}`}
                        aria-pressed={Boolean(c.pk)}
                        aria-label={`${c.name}: primary key`}
                        title={`${c.pk ? 'Part of the primary key: click to take it out' : 'Click to make it part of the primary key'}${c.sourcePk !== undefined ? `. Changed in this data model (the source says ${c.sourcePk ? 'it is' : 'it isn’t'})` : ''}`}
                        onClick={() => edit(c.name, { pk: !c.pk })}
                      >
                        {c.pk ? pkLabel.get(c.name) : 'PK'}
                      </button>
                    ) : (
                      c.pk && <span className="key pk">{pkLabel.get(c.name)}</span>
                    )}
                    {editable && onAddForeignKey ? (
                      definedKeys(c.name).length ? (
                        <button
                          type="button"
                          className="key key-btn fk edited"
                          aria-label={`${c.name}: remove foreign key`}
                          title={`Foreign key defined in this data model (→ ${definedKeys(c.name).map((r) => label(r.to.table)).join(', ')}): click to remove it`}
                          onClick={() => definedKeys(c.name).forEach((r) => onRemoveForeignKey(r.id))}
                        >
                          FK
                        </button>
                      ) : c.fk ? (
                        <span className="key fk" title="Foreign key declared in the source">FK</span>
                      ) : (
                        <button
                          type="button"
                          className="key key-btn off"
                          aria-label={`${c.name}: make a foreign key`}
                          title="Make it a foreign key: choose the table it references"
                          onClick={() => setAddingFk({ table: table.id, column: c.name })}
                        >
                          FK
                        </button>
                      )
                    ) : (
                      c.fk && <span className="key fk">FK</span>
                    )}
                    {c.codeSet && <span className="key cs" title={`Values from the code set ${c.codeSet.name}`}>CS</span>}
                    {physical && derivations?.[c.name] && <span className="key derived" title={`Derived: ${derivations[c.name].rule}`}>ƒx</span>}
                    {physical && piiNames.has(c.name) && <span className="key pii">PII</span>}
                    {physical && categorical.has(c.name) && !piiNames.has(c.name) && <span className="key cat">CAT</span>}
                  </td>
                  <td className={`${c.nullable ? '' : 'required'}${physical && derivations?.[c.name] ? ' derived' : ''}`}>{c.label ?? c.name}</td>
                  {/* Data types are physical: the logical view leaves them out. */}
                  {physical && (
                    <td className={`type${c.sourceType !== undefined ? ' edited' : ''}`}>
                      {editable ? (
                        <button
                          type="button"
                          className="type-btn"
                          aria-label={`${c.name}: data type ${c.type}`}
                          title={c.sourceType !== undefined ? `Changed in this data model; the source says ${c.sourceType}. Click to change.` : 'Click to change the data type'}
                          onClick={(e) => openType(e, c.name)}
                        >
                          {c.type}
                        </button>
                      ) : (
                        c.type
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          {editError && <div className="edit-error small">{editError}</div>}
          {editable && !table.proposed && (
            <p className="muted small">Click a type or key to change it. Changes are kept in this data model; the source isn't changed.</p>
          )}
          {typeAt?.table === table.id && (
            <TypePicker
              source={source}
              value={table.columns.find((c) => c.name === typeAt.column)?.type}
              onPick={(type) => edit(typeAt.column, { type })}
              onClose={() => setTypeAt(null)}
              style={typeAt.style}
            />
          )}
        </>
      )}

      {physical && derivations && (
        <DerivationSection
          key={`derived-${table.id}`}
          table={table}
          derivations={derivations}
          tableLabel={label}
          resolveTable={resolveTable}
          onSelect={onSelect}
          onChange={onDerivationChange}
          onFocus={onFocusLineage}
        />
      )}

      {!conceptual && onLinkCodeSet && (
        <CodeSetSection
          key={`codes-${table.id}`}
          table={table}
          sets={codeSets}
          sourceLinks={linked}
          onLink={onLinkCodeSet}
          onOpen={onOpenCodeSet}
        />
      )}

      {physical && packageCount > 0 && (
        <>
          <h4>Packages and models</h4>
          {packageTrace?.length ? (
            <ul className="pkg-trace small">
              {packageTrace.map(({ package: pkg, uses }) => (
                <li key={pkg.id}>
                  <button
                    className="link"
                    title="Open the package source at the queries that use this table"
                    onClick={() => onOpenPackage(pkg.id, uses)}
                  >
                    {pkg.name}
                  </button>{' '}
                  <span className="muted">{[...new Set(uses.map((u) => u.role))].join(', ')}</span>
                  <ul className="pkg-trace__uses">
                    {uses.map((u, i) => (
                      <li key={i}>
                        <span className={`tag pkg-role pkg-role--${u.role.replace(' ', '-')}`}>{u.role}</span>
                        {/* Matched by name: the schema tells a staging copy from the table itself. */}
                        {u.qualified && u.qualified.toLowerCase() !== u.name.toLowerCase() && <code>{u.qualified}</code>}{' '}
                        <button className="link" onClick={() => onOpenPackage(pkg.id, [u])} title={u.qualified}>
                          {u.where}
                        </button>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">
              Not used by {packageCount === 1 ? 'the imported package' : `any of the ${packageCount} imported packages`}.
            </p>
          )}
        </>
      )}

      {physical && sampleSource && (
        <SampleSection
          source={sampleSource}
          table={table}
          labelOf={(name) => table.columns.find((c) => c.name === name)?.label ?? name}
        />
      )}

      {physical && onStarChange && (
        <StarSection table={table} annotation={starAnnotation} issues={starIssues} onChange={onStarChange} onFix={onStarFix} />
      )}

      {physical && (
        <ProfileSection
          table={table}
          profile={profile}
          canProfile={canProfile}
          onProfile={onProfile}
          linked={linked}
          mapped={mapped}
          onCreateCodeSet={onCreateCodeSet}
          onMapCodes={onMapCodes}
        />
      )}

      {physical && dqSource && !table.external && !table.proposed && (
        <DataQuality source={dqSource} table={table} onChanged={onDqChanged} />
      )}

      {(outgoing.length > 0 || onAddForeignKey) && (
        <>
          <h4>{physical ? 'References' : 'Relates to'}</h4>
          {outgoing.length > 0 && <RelList rels={outgoing} otherEnd="to" cols="to" />}
          {showFkForm ? (
            <div ref={fkFormRef}>
            <ForeignKeyForm
              key={addingFk.column ?? ''}
              tables={fkTables}
              childId={table.id}
              column={addingFk.column}
              onSave={(key) => {
                onAddForeignKey(key);
                setAddingFk(null);
              }}
              onCancel={() => setAddingFk(null)}
            />
            </div>
          ) : (
            onAddForeignKey && (
              <button className="btn small" onClick={() => setAddingFk({ table: table.id, column: null })} title="Say which columns of this table point at another table's key">
                + Add foreign key
              </button>
            )
          )}
        </>
      )}
      {incoming.length > 0 && (
        <>
          <h4>{physical ? 'Referenced by' : 'Related from'}</h4>
          <RelList rels={incoming} otherEnd="from" cols="from" />
        </>
      )}
    </div>
  );
}
