import { memo, useEffect, useState } from 'react';
import { Handle, Position, useUpdateNodeInternals } from '@xyflow/react';
import EntityEditor from './EntityEditor.jsx';
import { ROLE_BADGES } from '../lib/star.js';
import { pkLabels } from '../lib/modelLevels.js';
import { ENTITY_STATUSES, statusOf } from '../lib/entityStatus.js';
import {
  TABLE_HANDLE_BOTTOM,
  TABLE_HANDLE_IN,
  TABLE_HANDLE_OUT,
  TABLE_HANDLE_TOP,
  parseFreeHandle,
  visibleColumns,
} from '../lib/layout.js';

const SIDE_POSITION = { top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left };

/**
 * Line ends pinned anywhere along the table's sides (Alt while dropping one):
 * one handle per point in use, placed by its percentage along the side.
 */
function FreeHandles({ id, handles = '' }) {
  const updateNodeInternals = useUpdateNodeInternals();
  // React Flow measures handles once; tell it when the set changes.
  useEffect(() => {
    updateNodeInternals(id);
  }, [id, handles, updateNodeInternals]);
  return handles
    .split(' ')
    .filter(Boolean)
    .map((h) => {
      const at = parseFreeHandle(h);
      if (!at) return null;
      const along = at.side === 'top' || at.side === 'bottom' ? { left: `${at.pct}%` } : { top: `${at.pct}%` };
      return <Handle key={h} type="source" position={SIDE_POSITION[at.side]} id={h} className="erd-handle free" style={along} isConnectable={false} />;
    });
}

const TYPE_BADGE = {
  VIEW: 'view',
  MATERIALIZED_VIEW: 'mv',
  STREAMING_TABLE: 'st',
  EXTERNAL: 'ext',
  FOREIGN: 'foreign',
  EXTERNAL_REFERENCE: 'ref',
};

function TableNode({ id, data }) {
  // A proposed entity being edited is its own form.
  if (data.editor) return <EntityEditor {...data.editor} />;
  const { table, columnMode, level, highlightColumns, categorical, pii, dq, star, meta, derived } = data;
  const [renaming, setRenaming] = useState(false);
  const columns = visibleColumns(table, columnMode);
  const pkLabel = pkLabels(table);
  const hidden = table.columns.length - columns.length;
  const badge = TYPE_BADGE[table.type];
  const status = table.external ? null : ENTITY_STATUSES.find((s) => s.id === statusOf(meta));

  // Every handle is a source: with ConnectionMode.Loose a line can start or end
  // at any of them, so it can join whichever side of the table faces the other.
  return (
    // nokey: Shift+drag on a table moves it (straightening its lines) rather
    // than starting React Flow's Shift selection box.
    <div className={`table-node nokey level-${level}${status ? ` status-${status.id}` : ''}${table.external ? ' external' : ''}${table.proposed ? ' proposed' : ''}${star ? ` role-${star.role}` : ''}`}>
      <Handle type="source" position={Position.Top} id={TABLE_HANDLE_TOP} className="erd-handle" />
      <Handle type="source" position={Position.Bottom} id={TABLE_HANDLE_BOTTOM} className="erd-handle" />
      <FreeHandles id={id} handles={data.freeHandles} />
      <div className="table-node__header" title={[meta?.description ?? table.comment, table.id].filter(Boolean).join('\n')}>
        <Handle type="source" position={Position.Left} id={TABLE_HANDLE_IN} className="erd-handle" />
        {renaming ? (
          <input
            className="table-node__rename nodrag nopan"
            defaultValue={table.label ?? table.name}
            autoFocus
            maxLength={100}
            aria-label={`Business name for ${table.name}`}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') setRenaming(false);
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            onBlur={(e) => {
              setRenaming(false);
              const name = e.currentTarget.value.trim();
              if (name !== (table.label ?? table.name)) data.onRename(name);
            }}
          />
        ) : (
          <span className={`table-node__title${table.renamedFrom ? ' renamed' : ''}`}>
            <span
              className="table-node__name"
              title={data.onRename ? 'Double-click to propose a business name' : undefined}
              onDoubleClick={data.onRename ? (e) => {
                e.stopPropagation();
                setRenaming(true);
              } : undefined}
            >
              {table.label ?? table.name}
            </span>
            {table.renamedFrom && (
              <span className="table-node__orig" title="The table's name in the source">{table.renamedFrom}</span>
            )}
          </span>
        )}
        {badge && level === 'physical' && <span className="table-node__badge">{badge}</span>}
        {star && <span className={`table-node__badge role ${star.role}`}>{ROLE_BADGES[star.role]}</span>}
        {table.proposed && level !== 'conceptual' && <span className="table-node__badge proposed">proposed</span>}
        {star && (star.errors > 0 || star.warnings > 0) && (
          <span
            className={`table-node__issues ${star.errors ? 'error' : 'warning'}`}
            title={`Star schema: ${star.errors} error(s), ${star.warnings} warning(s)`}
          >
            {star.errors || star.warnings}
          </span>
        )}
        {(table.external || table.included) && <span className="table-node__schema">{table.schema}</span>}
        {status && (
          <span className={`table-node__status ${status.id}`} title={`Status: ${status.label}. ${status.hint}. Change it in the details panel or by right-clicking the table.`}>
            {status.label}
          </span>
        )}
        {meta && (meta.notes || meta.owner || meta.tags?.length || (meta.description && !table.proposed)) && (
          <span
            className="table-node__meta"
            title={[
              meta.description,
              meta.owner && `Owner: ${meta.owner}`,
              meta.tags?.length && `Tags: ${meta.tags.join(', ')}`,
              meta.notes && `Notes: ${meta.notes}`,
            ].filter(Boolean).join('\n')}
          >
            ✎
          </span>
        )}
        {dq && (
          <span
            className={`table-node__dq ${dq.score >= 0.98 ? 'ok' : dq.score >= 0.9 ? 'warn' : 'bad'}`}
            title={`Data quality: ${dq.rules} rules, ${dq.failing} failing`}
          >
            DQ {Math.round(dq.score * 100)}%
          </span>
        )}
        <Handle type="source" position={Position.Right} id={TABLE_HANDLE_OUT} className="erd-handle" />
      </div>
      {columns.map((c) => (
        <div
          key={c.name}
          className={`table-node__row${highlightColumns?.has(c.name) ? ' highlight' : ''}`}
          title={[derived?.[c.name] && `Derived: ${derived[c.name].rule}`, c.comment, level !== 'physical' && c.name !== (c.label ?? c.name) && `Column ${c.name}`].filter(Boolean).join('\n') || undefined}
        >
          <Handle type="source" position={Position.Left} id={`${c.name}-in`} className="erd-handle" />
          <span className="table-node__keys">
            {star?.sk === c.name ? (
              <span className="key sk" title="Surrogate key">SK</span>
            ) : (
              c.pk && (
                <span className="key pk" title={pkLabel.size > 1 ? `Part ${pkLabel.get(c.name).slice(2)} of a ${pkLabel.size}-column primary key` : 'Primary key'}>
                  {pkLabel.get(c.name)}
                </span>
              )
            )}
            {star?.bk.has(c.name) && <span className="key bk" title="Business key">BK</span>}
            {c.fk && <span className="key fk" title="Foreign key">FK</span>}
            {c.codeSet && <span className="key cs" title={`Values from the code set ${c.codeSet.name}`}>CS</span>}
            {derived?.[c.name] && (
              <span
                className="key derived clickable nodrag"
                title={`Derived: ${derived[c.name].rule}\nClick to focus on its lineage`}
                onClick={(e) => {
                  e.stopPropagation();
                  data.onFocusLineage?.(c.name);
                }}
              >
                ƒx
              </span>
            )}
            {pii?.has(c.name) && (
              <span className={`key pii ${pii.get(c.name).sensitivity}`} title={`Personal data: ${pii.get(c.name).label}`}>PII</span>
            )}
            {categorical?.has(c.name) && !pii?.has(c.name) && <span className="key cat" title="Categorical field">CAT</span>}
          </span>
          <span className={`table-node__col${c.nullable ? '' : ' required'}${derived?.[c.name] ? ' derived' : ''}`}>{c.label ?? c.name}</span>
          {/* Data types are physical: the logical view leaves them out. */}
          {level === 'physical' && <span className={`table-node__type${c.sourceType !== undefined ? ' edited' : ''}`} title={c.sourceType !== undefined ? `Changed in this data model; the source says ${c.sourceType}` : undefined}>{c.displayType ?? c.type}</span>}
          <Handle type="source" position={Position.Right} id={`${c.name}-out`} className="erd-handle" />
        </div>
      ))}
      {hidden > 0 && columnMode !== 'none' && (
        <div className="table-node__more">+{hidden} more column{hidden === 1 ? '' : 's'}</div>
      )}
    </div>
  );
}

export default memo(TableNode);
