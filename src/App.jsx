import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  ConnectionLineType,
  ConnectionMode,
  Controls,
  MiniMap,
  ReactFlow,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import TableNode from './components/TableNode.jsx';
import GroupNode from './components/GroupNode.jsx';
import TableDetails from './components/TableDetails.jsx';
import ErdMarkers from './components/ErdMarkers.jsx';
import CodeSetDialog from './components/CodeSetDialog.jsx';
import CodeMappingDialog from './components/CodeMappingDialog.jsx';
import MasterDataEditor from './components/MasterDataEditor.jsx';
import { starterEntity } from './components/EntityEditor.jsx';
import ModelPanel from './components/ModelPanel.jsx';
import ActionsMenu from './components/ActionsMenu.jsx';
import OpenModelDialog from './components/OpenModelDialog.jsx';
import SettingsDialog from './components/SettingsDialog.jsx';
import StarPanel from './components/StarPanel.jsx';
import DdlDialog from './components/DdlDialog.jsx';
import RelationshipEditor from './components/RelationshipEditor.jsx';
import { newForeignKeyId } from './components/ForeignKeyForm.jsx';
import GroupEditor from './components/GroupEditor.jsx';
import DtsxDialog from './components/DtsxDialog.jsx';
import PackageSource from './components/PackageSource.jsx';
import Modal from './components/Modal.jsx';
import { applyDtsxProposal, tracePackages } from './lib/dtsx.js';
import { renameGlossaryColumns } from './lib/glossary.js';
import GlossaryPage from './components/GlossaryPage.jsx';
import { lineageOf } from './lib/lineage.js';
import { useEscape } from './lib/escape.js';
import ReferenceData from './pages/ReferenceData.jsx';
import Approvals from './pages/Approvals.jsx';
import UploadCsv from './pages/UploadCsv.jsx';
import { api, sourceTableName } from './lib/api.js';
import { CONCEPT_HEIGHT, CONCEPT_WIDTH, FREE_HANDLE, NODE_WIDTH, buildGraph, freeHandleAt, lineageHandles, nodeHeight, sideHandles, straightenSnap, tidyGroup, tidyLayout, visibleColumns } from './lib/layout.js';
import { LEVELS, deriveView } from './lib/modelLevels.js';
import { ENTITY_STATUSES, statusLabel, statusOf } from './lib/entityStatus.js';
import { applyStarFix, checkStarSchema, roleSuggestions, starTemplate, surrogateOf } from './lib/star.js';
import {
  addForeignKey,
  applyProposals,
  clearRelationship,
  drawnToForeignKey,
  removeForeignKey,
  renameForeignKeyColumns,
  emptyProposal,
  freeSpot,
  addIncludedTables,
  addOtherTable,
  dropOtherTable,
  dropEntity,
  restoreDropped,
  setMeta,
  addGroup,
  updateGroup,
  deleteGroup,
  setTableGroup,
  GROUP_COLORS,
  setAnchor,
  tableScope,
  placeNodes,
  proposedTableId,
  setAttributeGlossary,
  setColumnEdit,
  setCodeSetLink,
  renameColumn,
  renameEntity,
  LAYOUT_LEVELS,
  removeEntity,
  excludeTable,
  includeTable,
  renameStarColumns,
  renameDerivedColumns,
  setDerivation,
  retargetContent,
  upsertEntity,
  scopeName,
  setCardinality,
  validateProposal,
} from './lib/proposals.js';

const nodeTypes = { table: TableNode, erdGroup: GroupNode };
// Space around a group's tables, and the height of its header.
const GROUP_PAD = 16;
const GROUP_HEADER = 24;
const isGroupNode = (n) => n.type === 'erdGroup';

const SOURCES = [
  { id: 'uc', label: 'Unity Catalog' },
  { id: 'lakebase', label: 'Lakebase' },
  { id: 'demo', label: 'Demo' },
];

const PAGES = [
  { id: 'diagram', label: 'Diagram' },
  { id: 'glossary', label: 'Glossary' },
  { id: 'refdata', label: 'Reference data' },
  { id: 'approvals', label: 'Approvals' },
  { id: 'upload', label: 'Upload CSV' },
];

// Matches a table's names and, when given, what the data model says about it.
const LINE_STYLES = [
  { id: 'smoothstep', label: 'Right-angled' },
  { id: 'default', label: 'Curved' },
  { id: 'straight', label: 'Straight' },
];

const matchesQuery = (table, query, meta = null) =>
  [table.name, table.label, meta?.description, meta?.owner, meta?.notes, ...(meta?.tags ?? []), !table.external && statusLabel(statusOf(meta))]
    .some((v) => v && v.toLowerCase().includes(query));

const sourceLabel = (id) => (id === 'blank' ? 'Blank model' : SOURCES.find((s) => s.id === id)?.label ?? id);
// Blank models need no connection; other sources must be connected to this app.
const sourceAvailable = (config, id) => id === 'blank' || Boolean(config?.sources[id]?.available);

const loadErd = (source, catalog, schema, infer) =>
  source === 'demo' ? api.demoErd(infer) : source === 'uc' ? api.ucErd(catalog, schema, infer) : api.lakebaseErd(schema, infer);

export default function App() {
  const rf = useReactFlow();
  const [config, setConfig] = useState(null);
  // The pickers in the sidebar choose what the table list shows.
  const [pickSource, setPickSource] = useState(null);
  const [catalogs, setCatalogs] = useState([]);
  const [pickCatalog, setPickCatalog] = useState('');
  const [schemas, setSchemas] = useState([]);
  const [pickSchema, setPickSchema] = useState('');
  // The schema on the canvas, with its data model. It follows the pickers
  // until a data model is in use; after that the pickers only browse, and
  // "Show on the canvas" moves the canvas to the schema being browsed.
  const [canvas, setCanvas] = useState({ source: null, catalog: '', schema: '' });
  const { source, catalog, schema } = canvas;
  // Loaded ERDs of other schemas that the data model has tables from, by scope.
  const [others, setOthers] = useState(() => new Map());
  const loadingOthers = useRef(new Set());
  // The schema being browsed in the sidebar when it isn't the one on the canvas.
  const [browse, setBrowse] = useState(null); // { key, model, error }
  const [infer, setInfer] = useState(false);
  const [columnMode, setColumnMode] = useState('all');
  // How relationship lines are drawn: React Flow edge types. Remembered in this browser only.
  const [lineStyle, setLineStyle] = useState(() => {
    try {
      return LINE_STYLES.some((s) => s.id === localStorage.getItem('erd.lineStyle')) ? localStorage.getItem('erd.lineStyle') : 'smoothstep';
    } catch {
      return 'smoothstep';
    }
  });
  // What the scroll wheel does on the diagram: 'zoom' (default) or 'pan'. Remembered in this browser.
  const [wheel, setWheel] = useState(() => {
    try {
      return localStorage.getItem('erd.wheel') === 'pan' ? 'pan' : 'zoom';
    } catch {
      return 'zoom';
    }
  });
  const chooseWheel = (w) => {
    setWheel(w);
    try {
      localStorage.setItem('erd.wheel', w);
    } catch {
      // Storage may be unavailable; the choice still applies now.
    }
  };
  // One derived column whose lineage the diagram is focused on: { table, column }.
  const [lineageFocus, setLineageFocus] = useState(null);
  // Lineage lines for derived columns; on unless turned off in this browser.
  const [showLineage, setShowLineage] = useState(() => {
    try {
      return localStorage.getItem('erd.lineage') !== 'off';
    } catch {
      return true;
    }
  });
  const chooseShowLineage = (on) => {
    setShowLineage(on);
    try {
      localStorage.setItem('erd.lineage', on ? 'on' : 'off');
    } catch {
      // Storage may be unavailable; the choice still applies now.
    }
  };
  const chooseLineStyle = (id) => {
    setLineStyle(id);
    try {
      localStorage.setItem('erd.lineStyle', id);
    } catch {
      // Storage may be unavailable (private window); the choice still applies now.
    }
  };
  const [level, setLevel] = useState('physical');
  const [model, setModel] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [hoveredId, setHoveredId] = useState(null);
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges] = useState([]);
  const requestId = useRef(0);
  const canvasRef = useRef(null);
  const defaults = useRef({});
  const [page, setPage] = useState('diagram');
  // The glossary page's open entity and attribute ({ id, column }; no id: the overview).
  const [glossaryAt, setGlossaryAt] = useState({ id: null, column: null });
  const [me, setMe] = useState(null);
  const [pending, setPending] = useState(0);
  const [profiles, setProfiles] = useState(() => new Map());
  const [profiling, setProfiling] = useState(null); // { done, total } while profiling a schema
  const [dialog, setDialog] = useState(null);
  const [linked, setLinked] = useState([]);
  const [mapped, setMapped] = useState([]);
  const [mappingsVersion, setMappingsVersion] = useState(0);
  const [dqScores, setDqScores] = useState(new Map());
  const [dqVersion, setDqVersion] = useState(0);
  const [notice, setNotice] = useState(null);
  // The data model: proposed entities for this schema, and the saved model they belong to.
  const [proposal, setProposal] = useState(emptyProposal);
  const [savedModel, setSavedModel] = useState(null);
  const [dirty, setDirty] = useState(false);
  // Counts edits, so auto-save waits until the edits stop.
  const [revision, setRevision] = useState(0);
  const modelPanel = useRef(null);
  // The Settings and Open a data model dialogs.
  const [showSettings, setShowSettings] = useState(false);
  const [showOpen, setShowOpen] = useState(false);
  // Node positions for the next layout: saved ones, or the current ones while editing.
  const nextPositions = useRef(null);
  // The proposed entity open in the panel editor: { name, isNew, before } (before = state to restore on discard).
  const [editing, setEditing] = useState(null);
  // Right-click menu on the canvas: { x, y } within the canvas, the flow position, and the node clicked, if any.
  const [menu, setMenu] = useState(null);
  // The relationship whose cardinality is being edited: { id, x, y } within the canvas.
  const [relEdit, setRelEdit] = useState(null);

  // Runs an async loader, ignoring results from superseded requests.
  const run = useCallback(async (loader, onResult) => {
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const result = await loader();
      if (id === requestId.current) onResult(result);
    } catch (err) {
      if (id === requestId.current) setError(err.message);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, []);

  // Loads the pickers' lists without touching the canvas.
  const runList = useCallback(async (loader, onResult) => {
    try {
      onResult(await loader());
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    api
      .config()
      .then((cfg) => {
        setConfig(cfg);
        defaults.current = { catalog: cfg.defaultCatalog, schema: cfg.defaultSchema };
        const preferred = cfg.sources[cfg.defaultSource]?.available ? cfg.defaultSource : 'demo';
        setPickSource(preferred);
      })
      .catch((err) => {
        setError(`Could not reach the app server: ${err.message}`);
        setPickSource('demo');
      });
  }, []);

  const refdataAvailable = Boolean(config?.sources.refdata?.available);
  const ingestAvailable = Boolean(config?.sources.ingest?.available);
  // Why a page can't be used here, shown on its greyed-out tab; null when available.
  const unavailable = (id) => {
    if (id === 'upload') {
      return ingestAvailable ? null : 'Uploading CSV files needs Unity Catalog and a SQL warehouse connected to this app.';
    }
    if (id === 'refdata' || id === 'approvals') {
      return refdataAvailable ? null : 'Reference data and approvals need a Lakebase database connected to this app.';
    }
    return null;
  };

  const refreshPending = useCallback(() => {
    if (!refdataAvailable) return;
    api.pendingCount().then((r) => setPending(r.pending)).catch(() => {});
  }, [refdataAvailable]);

  useEffect(() => {
    if (!refdataAvailable) return;
    api.me().then(setMe).catch(() => {});
    refreshPending();
  }, [refdataAvailable, refreshPending]);

  // Code sets in the reference data, for linking attributes to them.
  const [refSets, setRefSets] = useState([]);
  const [refOpen, setRefOpen] = useState(null); // a code set to show on the Reference data page
  useEffect(() => {
    if (!refdataAvailable || page === 'refdata') return;
    api.codeSets().then((list) => setRefSets(list.map((s) => ({ id: s.id, name: s.name })))).catch(() => {});
  }, [refdataAvailable, page]);
  useEffect(() => {
    if (page !== 'refdata') setRefOpen(null);
  }, [page]);

  const scope = scopeName(source, catalog, schema);
  const pickScope = scopeName(pickSource, pickCatalog, pickSchema);
  const confirmDiscard = useCallback(
    () => !dirty || window.confirm('Discard your unsaved changes to the data model?'),
    [dirty],
  );

  // The canvas follows the pickers while no data model is in use.
  const modelInUse = Boolean(savedModel) || dirty;
  useEffect(() => {
    // A blank canvas stays until the user chooses a schema for it ("Show … on the canvas").
    if (!pickScope || modelInUse || source === 'blank' || (pickSource === source && pickScope === scope)) return;
    setCanvas({ source: pickSource, catalog: pickCatalog, schema: pickSchema });
  }, [pickScope, modelInUse, pickSource, pickCatalog, pickSchema, source, scope]);
  const browsing = Boolean(pickScope) && !(pickSource === source && pickScope === scope);

  const showOnCanvas = () => {
    if (!confirmDiscard()) return;
    setSavedModel(null);
    setDirty(false);
    setCanvas({ source: pickSource, catalog: pickCatalog, schema: pickSchema });
  };

  // A data model belongs to one schema: start afresh when the canvas schema changes.
  useEffect(() => {
    setModel(null);
    setSelectedId(null);
    setProposal(emptyProposal());
    setSavedModel(null);
    setDirty(false);
    setEditing(null);
    setMenu(null);
    setRelEdit(null);
    nextPositions.current = { fresh: true };
    hiddenPositions.current = {};
    forgetLayouts();
  }, [source, scope]);

  // A saved model chosen from the list of all models opens once its schema is on the canvas.
  const [pendingModel, setPendingModel] = useState(null);
  useEffect(() => {
    if (!pendingModel || source !== pendingModel.source_system || scope !== pendingModel.scope) return;
    openModel(pendingModel);
    setPendingModel(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingModel, source, scope]);
  /**
   * Opens any saved model: the pickers move to its schema, the canvas follows
   * them (no model is in use any more), and the model opens when it gets there.
   */
  const openAnyModel = async (id) => {
    if (!id || !confirmDiscard()) return;
    try {
      const row = await api.model(id);
      const src = row.source_system;
      if (!sourceAvailable(config, src)) {
        setError(`${row.name} is a model of ${sourceLabel(src)}, which isn't connected to this app.`);
        return;
      }
      const dot = row.scope.indexOf('.');
      const cat = src === 'uc' ? row.scope.slice(0, dot) : null;
      const sch = src === 'uc' ? row.scope.slice(dot + 1) : src === 'lakebase' ? row.scope : null;
      setError(null);
      setEditing(null);
      setSavedModel(null);
      setDirty(false);
      setPendingModel(row);
      // A blank model goes straight onto the canvas; the pickers keep browsing.
      if (src === 'blank') {
        setCanvas({ source: 'blank', catalog: '', schema: '' });
        return;
      }
      // Already picked but not on the canvas (e.g. a blank canvas is): draw it now.
      if (src === pickSource && row.scope === pickScope) {
        setCanvas({ source: src, catalog: cat ?? pickCatalog, schema: sch ?? pickSchema });
        return;
      }
      // The pickers choose these once their lists load.
      defaults.current = { catalog: cat ?? defaults.current.catalog, schema: sch ?? defaults.current.schema };
      if (pickSource !== src) setPickSource(src);
      else if (src === 'uc' && pickCatalog !== cat) setPickCatalog(cat);
      else if (sch) setPickSchema(sch);
    } catch (err) {
      setError(err.message);
    }
  };

  /** A new, empty data model on a blank canvas, with no schema behind it. */
  const startBlankModel = () => {
    if (!confirmDiscard()) return;
    setError(null);
    setPendingModel(null);
    setEditing(null);
    setSavedModel(null);
    setDirty(false);
    if (source === 'blank') {
      // Already blank: start over.
      setProposal(emptyProposal());
      setSelectedId(null);
      nextPositions.current = { fresh: true };
      hiddenPositions.current = {};
      forgetLayouts();
    } else {
      setCanvas({ source: 'blank', catalog: '', schema: '' });
    }
    setNotice('New blank model. Right-click the canvas to propose entities; Save as… to keep it.');
  };

  useEffect(() => {
    setOthers(new Map());
    loadingOthers.current = new Set();
  }, [source, infer]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Picked source changed: reset and load the first level of choices.
  useEffect(() => {
    if (!pickSource) return;
    setCatalogs([]);
    setSchemas([]);
    setPickCatalog('');
    setPickSchema('');
    if (pickSource === 'uc') {
      runList(api.ucCatalogs, (list) => {
        setCatalogs(list);
        const def = defaults.current.catalog;
        if (def && list.some((c) => c.name === def)) setPickCatalog(def);
      });
    } else if (pickSource === 'lakebase') {
      runList(api.lakebaseSchemas, (list) => {
        setSchemas(list);
        const def = defaults.current.schema;
        const pick = (def && list.find((s) => s.name === def)) || list.find((s) => s.name === 'public');
        if (pick) setPickSchema(pick.name);
      });
    }
  }, [pickSource, runList]);

  // Unity Catalog: picked catalog changed -> load schemas.
  useEffect(() => {
    if (pickSource !== 'uc' || !pickCatalog) return;
    setSchemas([]);
    setPickSchema('');
    runList(
      () => api.ucSchemas(pickCatalog),
      (list) => {
        setSchemas(list);
        const def = defaults.current.schema;
        if (def && list.some((s) => s.name === def)) setPickSchema(def);
      },
    );
  }, [pickSource, pickCatalog, runList]);

  // The schema being browsed, when it isn't the one on the canvas.
  useEffect(() => {
    if (!browsing) {
      setBrowse(null);
      return;
    }
    const key = `${pickSource}|${pickScope}`;
    let live = true;
    setBrowse({ key, model: null });
    loadErd(pickSource, pickCatalog, pickSchema, infer)
      .then((m) => live && setBrowse({ key, model: m }))
      .catch((err) => live && setBrowse({ key, model: null, error: err.message }));
    return () => {
      live = false;
    };
  }, [browsing, pickSource, pickCatalog, pickSchema, pickScope, infer]);

  // Other schemas the data model has tables from.
  const included = proposal.included ?? [];
  // A catalog.schema scope is in Unity Catalog, whatever the model's own source
  // (a proposed entity can reference Unity Catalog tables from any schema); a
  // bare schema is in Lakebase.
  const ucOn = Boolean(config?.sources?.uc?.available);
  useEffect(() => {
    if (!source || source === 'demo') return;
    const originOf = (s) => (s.includes('.') ? (ucOn ? 'uc' : null) : source === 'lakebase' ? 'lakebase' : null);
    const needed = [...new Set(included.map(tableScope))].filter(
      (s) => s !== scope && originOf(s) && !others.has(s) && !loadingOthers.current.has(s),
    );
    for (const s of needed) {
      loadingOthers.current.add(s);
      const origin = originOf(s);
      const [cat, sch] = origin === 'uc' ? [s.slice(0, s.indexOf('.')), s.slice(s.indexOf('.') + 1)] : [null, s];
      loadErd(origin, cat, sch, infer)
        .catch((err) => ({ tables: [], relationships: [], error: err.message }))
        .then((m) => {
          loadingOthers.current.delete(s);
          setOthers((prev) => new Map(prev).set(s, m));
        });
    }
  }, [included, source, scope, infer, others, ucOn]);

  // Load the ERD once the scope is fully chosen.
  useEffect(() => {
    if (source === 'blank') {
      setModel({ tables: [], relationships: [] });
    } else if (source === 'demo') {
      run(() => api.demoErd(infer), setModel);
    } else if (source === 'uc' && catalog && schema) {
      run(() => api.ucErd(catalog, schema, infer), setModel);
    } else if (source === 'lakebase' && schema) {
      run(() => api.lakebaseErd(schema, infer), setModel);
    }
  }, [source, catalog, schema, infer, run]);

  const withOthers = useMemo(() => addIncludedTables(model, proposal.included, others), [model, proposal.included, others]);
  const merged = useMemo(
    () => applyProposals(withOthers.model, { source, scope, proposal }),
    [withOthers, source, scope, proposal],
  );
  // Business names proposed in the data model, for the logical and conceptual views.
  const names = useMemo(
    () => new Map(Object.entries(proposal.meta ?? {}).filter(([, m]) => m.name).map(([id, m]) => [id, m.name])),
    [proposal.meta],
  );
  const view = useMemo(() => deriveView(merged.model, level, { names }), [merged, level, names]);

  const layout = useCallback(() => {
    if (!view) {
      setNodes([]);
      setEdges([]);
      return;
    }
    const box = canvasRef.current?.getBoundingClientRect();
    const graph = buildGraph(view, {
      columnMode,
      viewport: box && { width: box.width, height: box.height },
    });
    let known = nextPositions.current;
    nextPositions.current = null;
    if (known?.fresh) known = null;
    else if (!known) {
      // A redraw nobody placed (another model level, columns shown, inferred
      // relationships, the schema reloaded): tables already on the canvas stay
      // where the user put them, and the view doesn't move. Tables the new view
      // hides keep their place for when they come back.
      const live = new Set(rf.getNodes().filter((n) => !isGroupNode(n)).map((n) => n.id));
      if (graph.nodes.some((n) => live.has(n.id))) {
        const ids = new Set((merged.model?.tables ?? []).map((t) => t.id));
        const positions = Object.fromEntries(Object.entries(currentPositions()).filter(([id]) => ids.has(id)));
        hiddenPositions.current = positions;
        known = { positions, keepViewport: true };
      }
    }
    // Tables stay selected when the diagram is laid out again.
    const selected = new Set(rf.getNodes().filter((n) => n.selected).map((n) => n.id));
    const placed = known ? placeNodes(graph.nodes, known.positions) : graph.nodes;
    setNodes(selected.size ? placed.map((n) => (selected.has(n.id) ? { ...n, selected: true } : n)) : placed);
    setEdges(graph.edges);
    if (known?.fitTo?.length) {
      // Zoom to just these tables (e.g. those an import added), once React Flow has measured them.
      const fitTo = known.fitTo.map((id) => ({ id }));
      requestAnimationFrame(() =>
        requestAnimationFrame(() => rf.fitView({ nodes: fitTo, padding: 0.2, duration: 400, maxZoom: 1.2 })),
      );
    } else if (!known?.keepViewport) requestAnimationFrame(() => rf.fitView({ padding: 0.06, duration: 300 }));
  }, [view, columnMode, rf, setNodes, merged]);

  const autoLayout = () => {
    ownLayoutFor(level);
    nextPositions.current = { fresh: true };
    hiddenPositions.current = {};
    layout();
    if (savedModel || proposal.tables.length) {
      setDirty(true);
      setRevision((r) => r + 1);
    }
  };

  // Tidy up: searches many arrangements for the one with the fewest crossing
  // lines (and lines over other tables), keeping user-defined groups together.
  const [tidying, setTidying] = useState(false);
  // Lineage lines are laid out by too while they're shown.
  const lineageLinks = () =>
    showLineage || lineageFocus
      ? Object.entries(proposal.derivations ?? {}).flatMap(([table, cols]) =>
          Object.values(cols).flatMap((d) => d.sources.map((src) => ({ from: src.table, to: table }))),
        )
      : [];
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const lineSummary = (stats) =>
    `${plural(stats.crossings, 'line crossing')}${stats.throughTables ? `, ${plural(stats.throughTables, 'line')} over other tables` : ''}`;

  // Tidies one group where it is: its tables close together, with the fewest
  // crossing lines and lines over tables, in the least space.
  const tidyGroupTables = (groupId) => {
    const group = (proposal.groups ?? []).find((g) => g.id === groupId);
    if (!group || !view || tidying) return;
    ownLayoutFor(level);
    setGroupEdit(null);
    setTidying(true);
    setNotice(`Tidying ${group.name}…`);
    setTimeout(() => {
      try {
        const before = currentPositions();
        const result = tidyGroup(view, group.members, { columnMode, current: before, links: lineageLinks() });
        if (!result) {
          setNotice(`${group.name} needs at least two tables on the diagram to tidy.`);
          return;
        }
        if (result.unchanged) {
          setNotice(`${group.name} is already as tidy as it gets: ${lineSummary(result.after)}.`);
          return;
        }
        nextPositions.current = { positions: { ...before, ...result.positions }, keepViewport: true };
        layout();
        setDirty(true);
        setRevision((r) => r + 1);
        setNotice(null);
      } catch (err) {
        setNotice(`Couldn't tidy ${group.name}: ${err.message}`);
      } finally {
        setTidying(false);
      }
    }, 30);
  };
  const tidyGroupRef = useRef(null);
  tidyGroupRef.current = tidyGroupTables;
  const tidyUp = () => {
    if (!view?.tables.length || tidying) return;
    ownLayoutFor(level);
    setTidying(true);
    setNotice('Tidying up…');
    // Let the notice paint before the search, which can take a second or so.
    setTimeout(() => {
      try {
        const box = canvasRef.current?.getBoundingClientRect();
        const before = currentPositions();
        const links = lineageLinks();
        const result = tidyLayout(view, {
          columnMode,
          viewport: box && { width: box.width, height: box.height },
          groups: proposal.groups ?? [],
          links,
          current: before,
        });
        nextPositions.current = { positions: result.positions };
        layout();
        const changed = savedModel || proposal.tables.length;
        if (changed) {
          setDirty(true);
          setRevision((r) => r + 1);
        }
        setNotice(null);
      } catch (err) {
        setNotice(`Couldn't tidy up: ${err.message}`);
      } finally {
        setTidying(false);
      }
    }, 30);
  };

  // Tables the current level hides (junction tables in the conceptual view) keep
  // their last position, so they come back where they were and are saved there.
  const hiddenPositions = useRef({});
  const currentPositions = () => ({
    ...hiddenPositions.current,
    ...Object.fromEntries(rf.getNodes().filter((n) => !isGroupNode(n)).map((n) => [n.id, { ...n.position }])),
  });

  // Each model level can have its own layout. The physical layout is the base;
  // the logical and conceptual views use it until tables are arranged in them
  // (moved, tidied or laid out again), which gives that view a layout of its own.
  // The tables on screen are the current level's layout; the others are kept here.
  const physicalLayout = useRef(null); // { [id]: { x, y } } while a level with its own layout is on screen
  const levelLayouts = useRef({}); // { logical?, conceptual? }: levels with their own layout
  const [, setLayoutOwners] = useState(0); // redraws when a level gets or loses its own layout
  const hasOwnLayout = (lvl) => LAYOUT_LEVELS.includes(lvl) && Boolean(levelLayouts.current[lvl]);
  /** Every layout as it is now: { physical, own: { [level]: positions } }. */
  const layoutsNow = () => {
    const live = currentPositions();
    const own = { ...levelLayouts.current };
    if (hasOwnLayout(level)) own[level] = live;
    return { physical: hasOwnLayout(level) ? physicalLayout.current ?? {} : live, own };
  };
  /** Positions for a level: its own layout over the physical one (for tables it hasn't placed). */
  const layoutFor = (lvl, { physical, own }) => (own[lvl] ? { ...physical, ...own[lvl] } : physical);
  /** Before the tables move in a level, gives it its own layout (the physical one stays as it was). */
  const ownLayoutFor = (lvl) => {
    if (!LAYOUT_LEVELS.includes(lvl) || hasOwnLayout(lvl)) return;
    const live = currentPositions();
    physicalLayout.current = live;
    levelLayouts.current = { ...levelLayouts.current, [lvl]: live };
    setLayoutOwners((n) => n + 1);
  };
  const forgetLayouts = () => {
    physicalLayout.current = null;
    levelLayouts.current = {};
    setLayoutOwners((n) => n + 1);
  };
  /** Shows another model level in its own layout, keeping the one on screen. */
  const switchLevel = (next) => {
    if (next === level) return;
    const now = layoutsNow();
    physicalLayout.current = now.physical;
    levelLayouts.current = now.own;
    if (rf.getNodes().length) {
      const positions = layoutFor(next, now);
      hiddenPositions.current = positions;
      nextPositions.current = { positions, keepViewport: true };
    }
    setLevel(next);
  };
  /** The logical or conceptual view on screen goes back to the physical layout. */
  const usePhysicalLayout = () => {
    if (!hasOwnLayout(level)) return;
    const { physical } = layoutsNow();
    const { [level]: _dropped, ...rest } = levelLayouts.current;
    levelLayouts.current = rest;
    physicalLayout.current = null;
    hiddenPositions.current = physical;
    nextPositions.current = { positions: physical, keepViewport: true };
    layout();
    setDirty(true);
    setRevision((r) => r + 1);
    setLayoutOwners((n) => n + 1);
  };
  /** Loads a saved model's layouts and shows the level on screen in its own. */
  const loadLayouts = (content) => {
    const physical = content.positions ?? {};
    const own = Object.fromEntries(LAYOUT_LEVELS.filter((l) => content.levelPositions?.[l]).map((l) => [l, content.levelPositions[l]]));
    levelLayouts.current = own;
    physicalLayout.current = physical;
    const positions = layoutFor(level, { physical, own });
    hiddenPositions.current = { ...positions };
    nextPositions.current = { positions };
  };
  /** What's saved: the physical layout as `positions`, the others as `levelPositions`. */
  const savedLayouts = () => {
    const { physical, own } = layoutsNow();
    return { positions: { ...removedPositions(), ...physical }, levelPositions: own };
  };
  /** Keeps every level's layout in step with a renamed entity (a new table id). */
  const renameInLayouts = (from, to) => {
    if (from === to) return;
    const move = (positions) => {
      if (!positions?.[from]) return positions;
      const { [from]: p, ...rest } = positions;
      return { ...rest, [to]: p };
    };
    physicalLayout.current = move(physicalLayout.current);
    levelLayouts.current = Object.fromEntries(Object.entries(levelLayouts.current).map(([l, p]) => [l, move(p)]));
    hiddenPositions.current = move(hiddenPositions.current) ?? {};
  };
  // Removed tables keep their last position, so they come back where they were.
  const removedPositions = () =>
    Object.fromEntries(
      [...(proposal.excluded ?? []), ...(proposal.dropped ?? []).filter((d) => d.kind === 'included').map((d) => d.id)]
        .filter((id) => proposal.positions?.[id])
        .map((id) => [id, proposal.positions[id]]),
    );
  const modelContent = () => ({
    tables: proposal.tables,
    ...savedLayouts(),
    excluded: proposal.excluded ?? [],
    included: proposal.included ?? [],
    meta: proposal.meta ?? {},
    anchors: proposal.anchors ?? {},
    groups: proposal.groups ?? [],
    packages: proposal.packages ?? [],
    derivations: proposal.derivations ?? {},
    glossary: proposal.glossary ?? {},
    relationships: proposal.relationships ?? [],
    cardinality: proposal.cardinality ?? {},
    star: proposal.star ?? {},
    foreignKeys: proposal.foreignKeys ?? [],
    columnEdits: proposal.columnEdits ?? {},
    codeSets: proposal.codeSets ?? {},
    dropped: proposal.dropped ?? [],
  });

  // Changes the proposed entities while keeping the diagram where it is.
  const editProposal = (next, positions = currentPositions()) => {
    nextPositions.current = { positions, keepViewport: true };
    setProposal(next);
    setDirty(true);
    setRevision((r) => r + 1);
  };

  /**
   * Puts a starter entity on the canvas and opens it in the panel editor:
   * at `at` (a flow position, from the right-click menu), or in the free space
   * nearest the middle of the screen.
   */
  const startNewEntity = (at = null, kind = null) => {
    // kind: null for a plain entity, or a star schema template ('dimension', 'fact', 'date').
    const template = kind ? starTemplate(kind, { source, scope, model: merged.model, star: proposal.star ?? {} }) : null;
    const entity = template?.entity ?? starterEntity(source, merged.model);
    const id = proposedTableId(scope, entity.name);
    const size = { width: NODE_WIDTH, height: nodeHeight(level === 'conceptual' || columnMode === 'none' ? 0 : entity.columns.length) };
    const rects = rf.getNodes().map((n) => ({
      ...n.position,
      width: n.measured?.width ?? NODE_WIDTH,
      height: n.measured?.height ?? 200,
    }));
    let preferred = at;
    if (!preferred) {
      const box = canvasRef.current.getBoundingClientRect();
      const centre = rf.screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
      preferred = { x: centre.x - size.width / 2, y: centre.y - size.height / 2 };
    }
    const spot = freeSpot(rects, preferred, size, { gap: 16, step: 20 });
    showEditor(id, spot);
    setEditing({ name: entity.name, isNew: true, before: { proposal, dirty } });
    const added = upsertEntity(proposal, scope, entity);
    editProposal(template ? { ...added, star: { ...(added.star ?? {}), [id]: template.star } } : added, { ...currentPositions(), [id]: spot });
    setSelectedId(id);
  };

  // Brings the entity being edited to the middle of the screen at a readable zoom.
  const showEditor = (id, spot = null) =>
    requestAnimationFrame(() => {
      const node = rf.getNode(id);
      const p = spot ?? node?.position;
      if (!p) return;
      rf.setCenter(p.x + 200, p.y + 120, { zoom: Math.max(rf.getZoom(), 1), duration: 300 });
    });

  const editEntity = (name) => {
    setMenu(null);
    const id = proposedTableId(scope, name);
    setEditing({ name, isNew: false });
    setSelectedId(id);
    showEditor(id);
  };

  const saveEntity = (next, name, renames = {}) => {
    const previous = editing.name;
    const id = proposedTableId(scope, name);
    const entity = next.tables.find((t) => t.name === name);
    const remaining = new Set(entity.columns.map((c) => c.name));
    next = { ...next, star: renameStarColumns(next.star, id, renames, remaining), derivations: renameDerivedColumns(next.derivations, id, renames, remaining), glossary: renameGlossaryColumns(next.glossary, id, renames, remaining), foreignKeys: renameForeignKeyColumns(next.foreignKeys, id, renames), codeSets: renameDerivedColumns(next.codeSets, id, renames, remaining) };
    const positions = currentPositions();
    if (previous !== name) {
      const oldId = proposedTableId(scope, previous);
      positions[id] = positions[oldId];
      delete positions[oldId];
      renameInLayouts(oldId, id);
    }
    editProposal(next, positions);
    setEditing(null);
    setSelectedId(id);
  };

  // Discarding a just-placed entity takes it off the canvas again.
  const cancelEditing = () => {
    if (editing?.isNew) {
      nextPositions.current = { positions: currentPositions(), keepViewport: true };
      setProposal(editing.before.proposal);
      setDirty(editing.before.dirty);
      setSelectedId(null);
    }
    setEditing(null);
  };

  // Relationships drawn by dragging from one table (or column) to another.
  // The column a row's handle belongs to; null for a table's own handles (top, bottom, left, right).
  const handleColumn = (handle) => (handle?.startsWith('__table') ? null : /^(.+)-(in|out)$/.exec(handle ?? '')?.[1] ?? null);
  const canvasPoint = (flow) => {
    const box = canvasRef.current.getBoundingClientRect();
    const p = rf.flowToScreenPosition(flow);
    return { x: Math.min(Math.max(p.x - box.left, 8), box.width - 340), y: Math.min(Math.max(p.y - box.top, 8), box.height - 260) };
  };
  const drawRelationship = ({ source: from, sourceHandle, target: to, targetHandle }, pin = null) => {
    if (!from || !to) return;
    // With Alt the end isn't snapped to a handle: onConnectEnd draws it instead.
    if (!pin && altHeld.current) return;
    const id = `drawn:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const relationship = {
      id,
      from: { table: from, column: handleColumn(sourceHandle) },
      to: { table: to, column: handleColumn(targetHandle) },
      // No cardinality until it is set in the editor that opens next.
      fromEnd: 'none',
      toEnd: 'none',
      phrase: null,
    };
    const next = { ...proposal, relationships: [...(proposal.relationships ?? []), relationship] };
    editProposal(pin ? setAnchor(next, id, pin) : next);
    // Open the editor between the two tables so the cardinality can be set straight away.
    const a = rf.getNode(from);
    const b = rf.getNode(to);
    const mid = {
      x: ((a?.position.x ?? 0) + (b?.position.x ?? 0)) / 2 + NODE_WIDTH / 2,
      y: ((a?.position.y ?? 0) + (b?.position.y ?? 0)) / 2,
    };
    setRelEdit({ id, ...canvasPoint(mid) });
  };
  const editedRel = relEdit && view?.relationships.find((r) => r.id === relEdit.id);

  /**
   * One end of a line was dragged to another connection point. That end stays
   * there (an anchor). A drawn relationship can also move to another table; one
   * that comes from the keys keeps its tables.
   */
  const reconnectRelationship = (oldEdge, conn) => {
    // With Alt the end isn't snapped to a handle: onReconnectEnd pins it instead.
    if (altHeld.current) return;
    const rel = oldEdge.data.relationship;
    // Dragging an end onto the other table's side can arrive reversed in loose mode.
    const c = conn.source === oldEdge.target && conn.target === oldEdge.source && oldEdge.source !== oldEdge.target
      ? { source: conn.target, sourceHandle: conn.targetHandle, target: conn.source, targetHandle: conn.sourceHandle }
      : conn;
    const movedSource = c.source !== oldEdge.source || c.sourceHandle !== oldEdge.sourceHandle;
    const movedTarget = c.target !== oldEdge.target || c.targetHandle !== oldEdge.targetHandle;
    if (!movedSource && !movedTarget) return;
    let next = proposal;
    if (c.source !== oldEdge.source || c.target !== oldEdge.target) {
      if (!rel.drawn) {
        setNotice('This relationship comes from the keys, so it stays between the same tables. Drag its end to another point on the same table, or draw a new relationship.');
        return;
      }
      next = {
        ...next,
        relationships: next.relationships.map((d) =>
          d.id === rel.id
            ? {
                ...d,
                from: c.source !== d.from.table ? { table: c.source, column: handleColumn(c.sourceHandle) } : d.from,
                to: c.target !== d.to.table ? { table: c.target, column: handleColumn(c.targetHandle) } : d.to,
              }
            : d,
        ),
      };
    }
    editProposal(setAnchor(next, rel.id, {
      ...(movedSource && { source: c.sourceHandle }),
      ...(movedTarget && { target: c.targetHandle }),
    }));
  };

  /**
   * Alt while dropping a line end: no snapping to the table's fixed connection
   * points. The end is pinned to the spot on the edge of the table under the
   * pointer nearest where it was dropped. Returns { table, handle } or null.
   */
  const freePointAt = (event) => {
    const pt = 'changedTouches' in event ? event.changedTouches[0] : event;
    const el = document.elementFromPoint(pt.clientX, pt.clientY)?.closest('.react-flow__node');
    const id = el?.dataset.id;
    const node = id && !id.startsWith('group:') ? rf.getInternalNode(id) : null;
    if (!node) return null;
    const rect = { ...node.internals.positionAbsolute, width: node.measured?.width ?? NODE_WIDTH, height: node.measured?.height ?? 120 };
    return { table: id, handle: freeHandleAt(rect, rf.screenToFlowPosition({ x: pt.clientX, y: pt.clientY })) };
  };
  const reconnecting = useRef(false);
  const reconnectFree = (event, edge, fixedType) => {
    reconnecting.current = false;
    if (!(event.altKey || altHeld.current) || !edge.data?.relationship) return;
    const at = freePointAt(event);
    if (!at) return;
    const rel = edge.data.relationship;
    const end = fixedType === 'target' ? 'source' : 'target';
    let next = proposal;
    if (at.table !== edge[end]) {
      if (!rel.drawn) {
        setNotice('This relationship comes from the keys, so it stays between the same tables. Drag its end to another point on the same table, or draw a new relationship.');
        return;
      }
      const key = end === 'source' ? 'from' : 'to';
      next = { ...next, relationships: next.relationships.map((d) => (d.id === rel.id ? { ...d, [key]: { table: at.table, column: null } } : d)) };
    }
    editProposal(setAnchor(next, rel.id, { [end]: at.handle }));
  };
  // A new line dropped with Alt: drawn to the table under the pointer, its end pinned there.
  const connectFree = (event, state) => {
    if (reconnecting.current || !(event.altKey || altHeld.current) || !state?.fromNode || !model || !scope || editing) return;
    const at = freePointAt(event);
    if (!at) return;
    drawRelationship(
      { source: state.fromNode.id, sourceHandle: state.fromHandle?.id ?? null, target: at.table, targetHandle: null },
      { target: at.handle },
    );
  };

  const removeProposed = (table) => {
    const referencedBy = proposal.tables.filter(
      (t) => t.name !== table.name && t.columns.some((c) => c.references?.table === table.id),
    );
    const also = referencedBy.length
      ? ` References to it from ${referencedBy.map((t) => t.name).join(', ')} will be removed too.`
      : '';
    if (!window.confirm(`Remove the proposed entity ${table.name} from the model?${also}`)) return;
    setSelectedId(null);
    setEditing(null);
    editProposal(dropEntity(proposal, scope, table.name, rf.getNode(table.id)?.position));
    setNotice(`Removed ${table.name} from the data model. Restore it from "Removed from model" in the sidebar.`);
  };

  // Leaves a source table out of this data model. The table and its data are not changed.
  const removeFromModel = (table) => {
    const position = rf.getNode(table.id)?.position;
    setSelectedId(null);
    setHoveredId(null);
    if (table.included) {
      editProposal(dropOtherTable(proposal, table.id, table.name, position));
      setNotice(`Removed ${table.label ?? table.name} (from ${table.home}) from the data model. The table and its data are unchanged; restore it from "Removed from model" in the sidebar.`);
      return;
    }
    editProposal(excludeTable({ ...proposal, positions: { ...proposal.positions, ...(position && { [table.id]: { ...position } }) } }, table.id));
    setNotice(`Removed ${table.label ?? table.name} from the data model. The table and its data are unchanged; restore it from "Removed from model" in the sidebar.`);
  };

  // The "Removed from model" list: this schema's source tables left out, then
  // tables from other schemas and proposed entities that were removed.
  const [removedQuery, setRemovedQuery] = useState('');
  const removedAll = [
    ...(merged.removed ?? []).map((t) => ({ ...t, kind: 'source' })),
    ...(proposal.dropped ?? []).filter((d) => !(merged.removed ?? []).some((t) => t.id === d.id)),
  ];
  const removedShown = removedAll.filter((t) => t.name.toLowerCase().includes(removedQuery.trim().toLowerCase()));

  const restoreToModel = (ids) => {
    const back = [ids].flat();
    const positions = Object.fromEntries(back.filter((id) => proposal.positions?.[id]).map((id) => [id, proposal.positions[id]]));
    const { proposal: next, skipped } = restoreDropped(includeTable(proposal, back), back);
    for (const d of proposal.dropped ?? []) if (back.includes(d.id) && d.position && !skipped.includes(d.name)) positions[d.id] = d.position;
    editProposal(next, { ...currentPositions(), ...positions });
    setNotice(skipped.length ? `Not restored: another entity is now called ${skipped.join(', ')}. Rename it first.` : null);
  };

  // Adds a table from the schema being browsed to the data model on the canvas.
  const addToModel = (table) => {
    if (browse?.model) setOthers((prev) => (prev.has(pickScope) ? prev : new Map(prev).set(pickScope, browse.model)));
    const size = { width: NODE_WIDTH, height: nodeHeight(level === 'conceptual' || columnMode === 'none' ? 0 : table.columns.length) };
    const rects = rf.getNodes().map((n) => ({ ...n.position, width: n.measured?.width ?? NODE_WIDTH, height: n.measured?.height ?? 200 }));
    const box = canvasRef.current.getBoundingClientRect();
    const centre = rf.screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
    const spot = freeSpot(rects, { x: centre.x - size.width / 2, y: centre.y - size.height / 2 }, size, { gap: 16, step: 20 });
    // Adding it again takes it off the "Removed from model" list.
    const added = addOtherTable(proposal, table.id);
    editProposal({ ...added, dropped: (added.dropped ?? []).filter((d) => d.id !== table.id) }, { ...currentPositions(), [table.id]: spot });
    setSelectedId(table.id);
  };

  const setEntityMeta = (id, patch) => editProposal(setMeta(proposal, scope, id, patch));
  // Lets a node rename itself without its data changing on every edit (an empty name goes back to the generated one).
  const renameRef = useRef(null);
  renameRef.current = (id, name) => setEntityMeta(id, { name });
  // What the model says about an entity; a proposed entity's description is its comment.
  const metaOf = (table) => {
    const m = proposal.meta?.[table.id] ?? null;
    return table.proposed ? { ...(m ?? { owner: null, tags: [], notes: null }), description: table.comment ?? null } : m;
  };

  const openModel = (row) => {
    setEditing(null);
    loadLayouts(row.content);
    setProposal(validateProposal(row.content));
    setSavedModel(row);
    setDirty(false);
    setSelectedId(null);
  };

  const restoreVersion = (v) => {
    setEditing(null);
    loadLayouts(v.content);
    setProposal(validateProposal(v.content));
    setDirty(true);
    setNotice(`Restored version ${v.version} of ${v.name}. Save to make it the current version.`);
  };

  // A model exported as JSON, possibly from another schema or source: its table
  // ids are moved onto this schema, and it opens as unsaved changes. Returns
  // { ok, message } for the Data model panel to show next to the button.
  const importModel = (doc) => {
    let content;
    try {
      content = validateProposal(retargetContent(doc, doc.scope, scope));
    } catch (err) {
      return { ok: false, message: `Could not import ${doc.name ?? 'the model'}: ${err.message}` };
    }
    // Which of the tables the model talks about exist in this schema (or are proposed in it).
    const here = new Set([
      ...(model?.tables ?? []).filter((t) => !t.external).map((t) => t.id),
      ...content.tables.map((t) => proposedTableId(scope, t.name)),
    ]);
    const mentioned = [...new Set([
      ...Object.keys(content.star),
      ...Object.keys(content.cardinality).map((id) => id.split(':')[0]),
      ...content.relationships.flatMap((r) => [r.from.table, r.to.table]),
    ])].filter((id) => !content.tables.some((t) => proposedTableId(scope, t.name) === id));
    const found = mentioned.filter((id) => here.has(id));
    const name = doc.name ?? 'the model';
    if (mentioned.length && !found.length && !content.tables.length) {
      const example = mentioned[0].slice(scope.length + 1);
      const visible = (model?.tables ?? []).filter((t) => !t.external).map((t) => t.name ?? t.id.slice(scope.length + 1));
      const sees = visible.length
        ? `The app sees ${visible.length} other table${visible.length === 1 ? '' : 's'} there (${visible.slice(0, 5).join(', ')}${visible.length > 5 ? ', …' : ''}).`
        : source === 'uc'
          ? `The app sees no tables in ${scope}: load them there (check with SHOW TABLES IN ${scope}), or grant the app's service principal USE SCHEMA and SELECT on ${scope}.`
          : `The app sees no tables in ${scope}.`;
      return {
        ok: false,
        message: `None of the ${mentioned.length} tables in ${name} (e.g. ${example}) are in ${scope}. ${sees} Open the schema that holds them, then import again.`,
      };
    }
    setEditing(null);
    loadLayouts(content);
    setProposal(content);
    setSavedModel(null);
    setDirty(true);
    setSelectedId(null);
    const from = doc.scope && doc.scope !== scope ? ` (made for ${doc.scope}, applied to ${scope})` : '';
    const missing = mentioned.length - found.length;
    return {
      ok: true,
      name: doc.name ?? null,
      description: doc.description ?? null,
      message: `Imported ${name}${from}: ${found.length} of ${mentioned.length} tables found${missing ? `; ${missing} not in this schema` : ''}. Save it to keep it.`,
    };
  };

  const closeModel = () => {
    setEditing(null);
    nextPositions.current = { fresh: true };
    hiddenPositions.current = {};
    forgetLayouts();
    setProposal(emptyProposal());
    setSavedModel(null);
    setDirty(false);
    setSelectedId(null);
  };

  useEffect(layout, [layout]);

  // Profiles belong to the loaded schema.
  useEffect(() => setProfiles(new Map()), [model]);

  // Data quality scores per table, for the diagram badges.
  const dqPrefix = source === 'uc' ? (catalog && schema ? `${catalog}.${schema}.` : null) : source === 'lakebase' && schema ? `${schema}.` : null;
  useEffect(() => {
    setDqScores(new Map());
    if (!model || !dqPrefix || !config?.sources.refdata?.available) return;
    api
      .dqSummary(source, dqPrefix)
      .then((rows) => setDqScores(new Map(rows.filter((r) => r.score !== null).map((r) => [r.source_table, r]))))
      .catch(() => {});
  }, [model, source, dqPrefix, config, dqVersion]);

  const canProfile = source === 'lakebase' || (source === 'uc' && Boolean(config?.sources.warehouse?.available));

  const profileOne = useCallback(
    async (table) => {
      const result = await api.profile(source, table);
      setProfiles((m) => new Map(m).set(table.id, result));
      return result;
    },
    [source],
  );

  const profileAll = useCallback(async () => {
    const tables = (model?.tables ?? []).filter((t) => !t.external);
    setProfiling({ done: 0, total: tables.length });
    setError(null);
    const queue = [...tables];
    const failures = [];
    const worker = async () => {
      while (queue.length) {
        const t = queue.shift();
        try {
          await profileOne(t);
        } catch (err) {
          failures.push(`${t.name}: ${err.message}`);
        }
        setProfiling((p) => p && { ...p, done: p.done + 1 });
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    setProfiling(null);
    if (failures.length) setError(`Profiling failed for ${failures.length} table(s). ${failures[0]}`);
  }, [model, profileOne]);

  const categoricalCount = useMemo(
    () => [...profiles.values()].reduce((n, p) => n + p.columns.filter((c) => c.categorical).length, 0),
    [profiles],
  );
  const piiCount = useMemo(
    () => [...profiles.values()].reduce((n, p) => n + p.columns.filter((c) => c.pii).length, 0),
    [profiles],
  );

  const tablesById = useMemo(
    () => new Map((view?.tables ?? []).map((t) => [t.id, t])),
    [view],
  );
  // Attributes linked to reference data code sets, for the Reference data page.
  const codeSetUses = useMemo(
    () =>
      (merged.model?.tables ?? []).flatMap((t) =>
        t.columns.filter((c) => c.codeSet).map((c) => ({ table: t.id, tableLabel: tablesById.get(t.id)?.label ?? t.name, column: c.name, link: c.codeSet })),
      ),
    [merged, tablesById],
  );
  // Tables with their physical columns, for defining foreign keys at any level.
  const fkTables = useMemo(
    () => (merged.model?.tables ?? []).map((t) => ({ ...t, label: tablesById.get(t.id)?.label ?? t.name })),
    [merged, tablesById],
  );

  const focusTable = useCallback(
    (id) => {
      setSelectedId(id);
      rf.fitView({ nodes: [{ id }], duration: 500, padding: 0.6, maxZoom: 1.2 });
    },
    [rf],
  );

  // Several tables can be selected (React Flow keeps `selected` on each node).
  // The details panel follows `selectedId`, the one table chosen last; choosing
  // a table on its own makes it the only selected one.
  const selectedIds = useMemo(() => nodes.filter((n) => n.selected).map((n) => n.id), [nodes]);
  const multi = selectedIds.length > 1;
  useEffect(() => {
    if (!selectedId) return;
    setNodes((ns) =>
      ns.some((n) => n.id === selectedId && n.selected) ? ns : ns.map((n) => (n.selected !== (n.id === selectedId) ? { ...n, selected: n.id === selectedId } : n)),
    );
  }, [selectedId, setNodes]);
  const toggleSelected = (id) => {
    setSelectedId(null);
    setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, selected: !n.selected } : n)));
  };
  const clearSelection = () => {
    setSelectedId(null);
    setNodes((ns) => ns.map((n) => (n.selected ? { ...n, selected: false } : n)));
  };
  const isModifierClick = (e) => e.metaKey || e.ctrlKey || e.shiftKey;

  // Takes the selected tables out of the data model: proposals are deleted,
  // tables from other schemas dropped and this schema's tables left out.
  const removeSelectedFromModel = () => {
    const tables = selectedIds.map((id) => tablesById.get(id)).filter((t) => t && !t.external);
    const proposed = tables.filter((t) => t.proposed);
    const also = proposed.length ? ` ${proposed.length} proposed entit${proposed.length === 1 ? 'y' : 'ies'} will be deleted.` : '';
    if (!window.confirm(`Remove ${tables.length} tables from the data model? The source tables and their data are not changed.${also}`)) return;
    const positions = currentPositions();
    let next = proposal;
    for (const t of tables) {
      if (t.proposed) next = dropEntity(next, scope, t.name, positions[t.id]);
      else if (t.included) next = dropOtherTable(next, t.id, t.name, positions[t.id]);
      else next = excludeTable({ ...next, positions: { ...next.positions, [t.id]: positions[t.id] } }, t.id);
    }
    clearSelection();
    editProposal(next);
    setNotice(`Removed ${tables.length} tables from the data model. Restore them from "Removed from model" in the sidebar.`);
  };

  // Groups: dragging a group's header moves its tables by the same amount.
  const groupBoxes = useRef(new Map());
  const groupDrag = useRef(null); // { id, start: {x, y}, members: Map(id -> {x, y}) }
  const [groupEdit, setGroupEdit] = useState(null); // { id, x, y }
  const openGroupRef = useRef(null);
  openGroupRef.current = (id, e) => {
    const box = canvasRef.current.getBoundingClientRect();
    setMenu(null);
    setGroupEdit({ id, x: Math.min(e.clientX - box.left, box.width - 300), y: Math.min(e.clientY - box.top + 12, box.height - 220) });
  };
  const groupable = (ids) => ids.filter((id) => tablesById.get(id) && !tablesById.get(id).external);
  const groupTables = (ids) => {
    const members = groupable(ids);
    const id = Date.now().toString(36);
    const name = `Group ${(proposal.groups ?? []).length + 1}`;
    editProposal(addGroup(proposal, { id, name, members }));
    clearSelection();
    setNotice(`Grouped ${members.length} tables as "${name}". Click its header to rename it; drag the header to move them together.`);
  };
  const groupSelected = () => {
    groupTables(selectedIds);
  };
  // Holding Shift while dragging a table snaps it so a line runs straight.
  // Holding Alt while dropping a line end pins it where it was dropped (see altDrop).
  const shiftHeld = useRef(false);
  const altHeld = useRef(false);
  useEffect(() => {
    const down = (e) => {
      if (e.key === 'Shift') shiftHeld.current = true;
      if (e.key === 'Alt') altHeld.current = true;
    };
    const up = (e) => {
      if (e.key === 'Shift') shiftHeld.current = false;
      if (e.key === 'Alt') altHeld.current = false;
    };
    const reset = () => {
      shiftHeld.current = false;
      altHeld.current = false;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', reset);
    };
  }, []);
  const straighten = (changes) => {
    const moving = changes.filter((c) => c.type === 'position' && c.position && !c.id?.startsWith('group:'));
    if (!moving.length) return changes;
    const ids = new Set(moving.map((c) => c.id));
    // A handle's centre, for a node placed at `pos`.
    const handleAt = (node, handleId, pos) => {
      const bounds = node?.internals?.handleBounds;
      const h = [...(bounds?.source ?? []), ...(bounds?.target ?? [])].find((b) => b.id === handleId);
      return h && { x: pos.x + h.x + h.width / 2, y: pos.y + h.y + h.height / 2, side: h.position };
    };
    const pairs = [];
    for (const c of moving) {
      const me = rf.getInternalNode(c.id);
      for (const e of rf.getEdges()) {
        const mine = e.source === c.id ? 'source' : e.target === c.id ? 'target' : null;
        if (!mine) continue;
        const otherId = mine === 'source' ? e.target : e.source;
        // Lines between tables that move together keep their shape anyway.
        if (ids.has(otherId)) continue;
        const other = rf.getInternalNode(otherId);
        const a = handleAt(me, mine === 'source' ? e.sourceHandle : e.targetHandle, c.position);
        const b = other && handleAt(other, mine === 'source' ? e.targetHandle : e.sourceHandle, other.internals.positionAbsolute);
        if (a && b) pairs.push({ side: a.side, mine: a, other: b });
      }
    }
    // Always straighten the nearest line, however far out it is, on one axis only.
    const { dx, dy } = straightenSnap(pairs, Infinity, { oneAxis: true });
    if (!dx && !dy) return changes;
    return changes.map((c) => (ids.has(c.id) ? { ...c, position: { x: c.position.x + dx, y: c.position.y + dy } } : c));
  };

  const onNodesChangeWithGroups = (input) => {
    // Moving tables in the logical or conceptual view gives that view its own layout.
    if (input.some((c) => c.type === 'position' && c.dragging)) ownLayoutFor(level);
    // Shift while dragging snaps the table so a line runs straight, in any line style.
    const changes = shiftHeld.current ? straighten(input) : input;
    const rest = [];
    for (const c of changes) {
      if (!c.id?.startsWith('group:')) {
        rest.push(c);
        continue;
      }
      if (c.type !== 'position' || !c.position) continue;
      const g = (proposal.groups ?? []).find((x) => `group:${x.id}` === c.id);
      if (!g) continue;
      if (!groupDrag.current || groupDrag.current.id !== c.id) {
        const members = new Map(nodes.filter((n) => g.members.includes(n.id)).map((n) => [n.id, { ...n.position }]));
        groupDrag.current = { id: c.id, start: groupBoxes.current.get(c.id) ?? c.position, members };
      }
      const { start, members } = groupDrag.current;
      const dx = c.position.x - start.x;
      const dy = c.position.y - start.y;
      for (const [id, p] of members) rest.push({ id, type: 'position', position: { x: p.x + dx, y: p.y + dy }, dragging: c.dragging });
      if (c.dragging === false) groupDrag.current = null;
    }
    // React Flow reports size changes for group boxes on every render; with nothing left
    // to apply, updating the nodes anyway would render again, forever.
    if (rest.length) onNodesChange(rest);
    if ((savedModel || proposal.tables.length || proposal.groups?.length) && changes.some((c) => c.type === 'position' && c.dragging === false)) {
      setDirty(true);
      setRevision((r) => r + 1);
    }
  };

  // Marquee: drag a box on the canvas, then zoom to it, or group or select the tables in it.
  // null, or { start, end } in canvas pixels while drawing, plus `done` once released.
  const [marquee, setMarquee] = useState(null);
  const marqueeRect = marquee?.start && marquee.end
    ? {
        left: Math.min(marquee.start.x, marquee.end.x),
        top: Math.min(marquee.start.y, marquee.end.y),
        width: Math.abs(marquee.end.x - marquee.start.x),
        height: Math.abs(marquee.end.y - marquee.start.y),
      }
    : null;
  const marqueePoint = (e) => {
    const box = canvasRef.current.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top, clientX: e.clientX, clientY: e.clientY };
  };
  const marqueeDown = (e) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const p = marqueePoint(e);
    setMarquee({ start: p, end: p });
  };
  const marqueeMove = (e) => {
    if (!marquee?.start || marquee.done) return;
    setMarquee((m) => ({ ...m, end: marqueePoint(e) }));
  };
  const marqueeUp = (e) => {
    if (!marquee?.start || marquee.done) return;
    const end = marqueePoint(e);
    // A click, not a drag: stay ready for one.
    if (Math.abs(end.x - marquee.start.x) < 6 && Math.abs(end.y - marquee.start.y) < 6) {
      setMarquee({});
      return;
    }
    const a = rf.screenToFlowPosition({ x: marquee.start.clientX, y: marquee.start.clientY });
    const b = rf.screenToFlowPosition({ x: end.clientX, y: end.clientY });
    const flow = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
    // A table is in the box when its centre is.
    const ids = rf
      .getNodes()
      .filter((n) => !isGroupNode(n))
      .filter((n) => {
        const cx = n.position.x + (n.measured?.width ?? NODE_WIDTH) / 2;
        const cy = n.position.y + (n.measured?.height ?? 60) / 2;
        return cx >= flow.x && cx <= flow.x + flow.width && cy >= flow.y && cy <= flow.y + flow.height;
      })
      .map((n) => n.id);
    setMarquee({ start: marquee.start, end, done: true, flow, ids });
  };
  const zoomToMarquee = () => {
    rf.fitBounds(marquee.flow, { padding: 0.02, duration: 300 });
    setMarquee(null);
  };
  const groupMarquee = () => {
    groupTables(marquee.ids);
    setMarquee(null);
  };
  const selectMarquee = () => {
    const ids = new Set(marquee.ids);
    setSelectedId(null);
    setNodes((ns) => ns.map((n) => (n.selected !== ids.has(n.id) ? { ...n, selected: ids.has(n.id) } : n)));
    setMarquee(null);
  };
  useEscape(() => setMarquee(null), Boolean(marquee));
  // M toggles the marquee, unless typing.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'm' && e.key !== 'M') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t?.tagName)) return;
      if (document.querySelector('.modal')) return;
      setMarquee((m) => (m ? null : {}));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const [bulkTag, setBulkTag] = useState('');
  const tagSelected = () => {
    const tag = bulkTag.trim();
    if (!tag) return;
    let next = proposal;
    for (const id of selectedIds) {
      const t = tablesById.get(id);
      if (!t || t.external) continue;
      next = setMeta(next, scope, id, { tags: [...(next.meta?.[id]?.tags ?? []), tag] });
    }
    editProposal(next);
    setBulkTag('');
    setNotice(`Tagged ${selectedIds.length} tables "${tag}".`);
  };
  // Sets the status of the selected tables (or of one, from its right-click menu).
  const setStatusOf = (ids, status) => {
    let next = proposal;
    let count = 0;
    for (const id of ids) {
      const t = tablesById.get(id);
      if (!t || t.external) continue;
      next = setMeta(next, scope, id, { status });
      count += 1;
    }
    if (next === proposal) return;
    editProposal(next);
    if (count > 1) setNotice(`Marked ${count} tables ${statusLabel(status)}.`);
  };

  const categoricalByTable = useMemo(
    () =>
      new Map(
        [...profiles].map(([id, p]) => [id, new Set(p.columns.filter((c) => c.categorical).map((c) => c.name))]),
      ),
    [profiles],
  );
  const piiByTable = useMemo(
    () => new Map([...profiles].map(([id, p]) => [id, new Map(p.columns.filter((c) => c.pii).map((c) => [c.name, c.pii]))])),
    [profiles],
  );

  // Highlight the active table, its neighbours and connecting edges.
  // A table renamed or removed while hovered or selected must not dim the whole diagram.
  const activeId = (hoveredId && tablesById.has(hoveredId) ? hoveredId : null) ?? (selectedId && tablesById.has(selectedId) ? selectedId : null);
  const query = search.trim().toLowerCase();

  // The proposed entity being edited on the canvas, and what its node needs to be the form.
  const editedEntity = editing && proposal.tables.find((t) => t.name === editing.name);
  // Star schema: annotations, the issues found, and what each node shows.
  const star = proposal.star ?? {};
  const starIssues = useMemo(() => checkStarSchema(merged.model, star), [merged, star]);
  const starSuggestions = useMemo(() => roleSuggestions(merged.model, star), [merged, star]);
  const starByTable = useMemo(() => {
    const out = new Map();
    for (const t of merged.model?.tables ?? []) {
      const a = star[t.id];
      if (!a?.role) continue;
      const own = starIssues.filter((i) => i.table === t.id);
      out.set(t.id, {
        role: a.role,
        sk: a.role === 'dimension' ? surrogateOf(t, a)?.column.name : null,
        bk: new Set(a.business ?? []),
        errors: own.filter((i) => i.severity === 'error').length,
        warnings: own.filter((i) => i.severity === 'warning').length,
      });
    }
    return out;
  }, [merged, star, starIssues]);
  const setStar = (tableId, annotation) => {
    const next = { ...star };
    if (annotation) next[tableId] = annotation;
    else delete next[tableId];
    editProposal({ ...proposal, star: next });
  };
  const fixStar = (fix) => editProposal(validateProposal(applyStarFix(proposal, scope, fix, { source })));
  const applyRoleSuggestions = () =>
    editProposal({
      ...proposal,
      star: {
        ...star,
        ...Object.fromEntries(starSuggestions.map((s) => [s.table, { role: s.role, scd: 1, surrogate: null, business: [], grain: null, identity: true }])),
      },
    });

  const editorFor = editedEntity
    ? {
        id: proposedTableId(scope, editedEntity.name),
        props: {
          source,
          scope,
          model: merged.model,
          proposal,
          entity: editedEntity,
          isNew: editing.isNew,
          ucAvailable: ucOn,
          onSave: saveEntity,
          onCancel: cancelEditing,
        },
      }
    : null;

  // The derivation chain in focus, and how to enter and leave it.
  const focus = useMemo(() => (lineageFocus ? lineageOf(proposal.derivations ?? {}, lineageFocus) : null), [lineageFocus, proposal.derivations]);
  const focusRef = useRef(null);
  focusRef.current = (table, column) => {
    setMenu(null);
    setRelEdit(null);
    setLineageFocus({ table, column });
  };
  useEffect(() => {
    if (!focus) return;
    const ids = [...focus.tables].filter((id) => rf.getNode(id));
    if (ids.length) requestAnimationFrame(() => rf.fitView({ nodes: ids.map((id) => ({ id })), padding: 0.25, duration: 400, maxZoom: 1.2 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineageFocus]);
  // Escape closes one layer at a time: lineage focus and the right-click menu are layers too.
  useEscape(() => setLineageFocus(null), Boolean(focus));
  useEscape(() => setMenu(null), Boolean(menu));
  // A new canvas leaves focus.
  useEffect(() => setLineageFocus(null), [source, scope]);

  const { displayNodes, displayEdges } = useMemo(() => {
    const neighbours = new Set();
    // The selected relationship (its editor is open) stands out above every other line.
    const picked = relEdit?.id && edges.some((e) => e.id === relEdit.id) ? relEdit.id : null;
    const columnsByTable = new Map();
    const mark = (table, cols) => {
      if (!columnsByTable.has(table)) columnsByTable.set(table, new Set());
      cols.forEach((c) => columnsByTable.get(table).add(c));
    };

    const anchors = proposal.anchors ?? {};
    // Free connection points in use on each table (see FreeHandles in TableNode).
    const freeByNode = new Map();
    // Each line joins the facing sides of its tables, wherever they have been moved.
    const rects = new Map(
      nodes.map((n) => [
        n.id,
        {
          ...n.position,
          width: n.measured?.width ?? NODE_WIDTH,
          height: n.measured?.height ?? 120,
          cols: new Set(visibleColumns(n.data.table, n.data.columnMode).map((c) => c.name)),
        },
      ]),
    );
    const displayEdges = edges.map((e) => {
      const connected = activeId && (e.source === activeId || e.target === activeId);
      const a = rects.get(e.source);
      const b = rects.get(e.target);
      const auto = a && b && e.source !== e.target ? sideHandles(e.data.relationship, a, b, a.cols, b.cols) : null;
      // Ends dragged to a connection point stay there, while that point is shown.
      const pinned = anchors[e.id];
      const shown = (rect, h) => Boolean(rect && h && (h.startsWith('__table') || h.startsWith(FREE_HANDLE) || rect.cols.has(h.replace(/-(in|out)$/, ''))));
      const handles = {
        ...auto,
        ...(shown(a, pinned?.source) && { sourceHandle: pinned.source }),
        ...(shown(b, pinned?.target) && { targetHandle: pinned.target }),
      };
      for (const [node, h] of [[e.source, handles.sourceHandle], [e.target, handles.targetHandle]]) {
        if (h?.startsWith(FREE_HANDLE)) (freeByNode.get(node) ?? freeByNode.set(node, new Set()).get(node)).add(h);
      }
      if (connected) {
        neighbours.add(e.source);
        neighbours.add(e.target);
        const r = e.data.relationship;
        mark(r.from.table, r.from.columns);
        mark(r.to.table, r.to.columns);
      }
      if (picked) {
        const isPicked = e.id === picked;
        if (isPicked) {
          const r = e.data.relationship;
          mark(r.from.table, r.from.columns);
          mark(r.to.table, r.to.columns);
        }
        return {
          ...e,
          ...handles,
          className: `${e.className}${isPicked ? ' picked' : ' faded'}`,
          ...(isPicked && e.markerStart && { markerStart: `${e.markerStart}-picked` }),
          ...(isPicked && e.markerEnd && { markerEnd: `${e.markerEnd}-picked` }),
          label: isPicked ? e.data.relationship.phrase || e.data.relationship.label : undefined,
          zIndex: isPicked ? 20 : 0,
          type: lineStyle,
        };
      }
      return {
        ...e,
        ...handles,
        className: `${e.className}${connected && !focus ? ' active' : ''}${focus || (activeId && !connected) ? ' dimmed' : ''}`,
        // Text set on the line replaces the default label, hovered or not.
        label: focus ? undefined : e.data.relationship.phrase || (connected ? e.data.relationship.label : undefined),
        zIndex: connected ? 10 : 0,
        type: lineStyle,
      };
    });

    // Derived-column lineage: a dotted line from each source column to the column derived from it.
    // These aren't relationships: no cardinality, not counted, not reconnectable.
    if (showLineage || focus) {
      const short = (s) => (s.length > 60 ? `${s.slice(0, 57)}…` : s);
      for (const [tableId, cols] of Object.entries(proposal.derivations ?? {})) {
        const b = rects.get(tableId);
        if (!b) continue;
        for (const [column, d] of Object.entries(cols)) {
          d.sources.forEach((src, i) => {
            const a = rects.get(src.table);
            if (!a || src.table === tableId) return;
            const id = `lineage:${tableId}:${column}:${i}`;
            // Focused on one column's lineage: its lines stand out, others fade (or stay hidden when lineage is off).
            if (focus && !focus.edges.has(id) && !showLineage) return;
            const connected = focus ? focus.edges.has(id) : activeId && (src.table === activeId || tableId === activeId);
            if (connected) {
              neighbours.add(src.table);
              neighbours.add(tableId);
              mark(src.table, [src.column]);
              mark(tableId, [column]);
            }
            displayEdges.push({
              id,
              source: src.table,
              target: tableId,
              ...lineageHandles(src.column, column, a, b),
              type: lineStyle,
              className: `lineage-edge${connected && !picked ? ' active' : ''}${picked ? ' faded' : (focus || activeId) && !connected ? ' dimmed' : ''}`,
              markerEnd: 'erd-lineage',
              reconnectable: false,
              label: connected ? `ƒx ${column} = ${short(d.rule)}` : undefined,
              zIndex: connected ? 10 : 0,
              data: { lineage: { table: tableId, column, rule: d.rule, source: src } },
            });
          });
        }
      }
    }

    if (focus) for (const [t, cols] of focus.columns) mark(t, [...cols]);
    const displayNodes = nodes.map((n) => {
      const matches = !query || matchesQuery(n.data.table, query, metaOf(n.data.table));
      const related = focus ? focus.tables.has(n.id) : !activeId || n.id === activeId || neighbours.has(n.id);
      const classes = [];
      if (n.id === activeId) classes.push('active');
      if (!matches || !related) classes.push('dimmed');
      if (query && matches) classes.push('match');
      return {
        ...n,
        selected: Boolean(n.selected),
        className: classes.join(' '),
        data: {
          ...n.data,
          highlightColumns: columnsByTable.get(n.id),
          freeHandles: [...(freeByNode.get(n.id) ?? [])].sort().join(' '),
          categorical: categoricalByTable.get(n.id),
          pii: piiByTable.get(n.id),
          dq: dqScores.get(n.id),
          editor: n.id === editorFor?.id ? editorFor.props : undefined,
          star: starByTable.get(n.id),
          meta: metaOf(n.data.table),
          derived: proposal.derivations?.[n.id],
          onFocusLineage: (column) => focusRef.current(n.id, column),
          // Conceptual view: double-click an entity's name to propose a business name.
          onRename: level === 'conceptual' && scope && !n.data.table.external && !editing
            ? (name) => renameRef.current(n.id, name)
            : undefined,
        },
        // The node being edited sits above its neighbours while it is larger.
        ...(n.id === editorFor?.id ? { zIndex: 1000, className: 'editing' } : {}),
      };
    });

    // Group containers, drawn behind their tables and sized to fit them.
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const groupNodes = [];
    // A table's size before React Flow has measured it, so a group is about right from the start.
    const sizeOf = (n) => {
      if (n.measured?.width && n.measured?.height) return n.measured;
      if (level === 'conceptual') return { width: CONCEPT_WIDTH, height: CONCEPT_HEIGHT };
      const shown = visibleColumns(n.data.table, n.data.columnMode).length;
      return { width: NODE_WIDTH, height: nodeHeight(shown, shown < n.data.table.columns.length && n.data.columnMode !== 'none') };
    };
    for (const g of proposal.groups ?? []) {
      const members = g.members.map((id) => byId.get(id)).filter(Boolean);
      if (!members.length) continue;
      const x0 = Math.min(...members.map((n) => n.position.x)) - GROUP_PAD;
      const y0 = Math.min(...members.map((n) => n.position.y)) - GROUP_PAD - GROUP_HEADER;
      const x1 = Math.max(...members.map((n) => n.position.x + sizeOf(n).width)) + GROUP_PAD;
      const y1 = Math.max(...members.map((n) => n.position.y + sizeOf(n).height)) + GROUP_PAD;
      groupNodes.push({
        id: `group:${g.id}`,
        type: 'erdGroup',
        position: { x: x0, y: y0 },
        width: x1 - x0,
        height: y1 - y0,
        zIndex: -1,
        selectable: false,
        connectable: false,
        dragHandle: '.erd-group__header',
        data: { group: g, count: members.length, width: x1 - x0, height: y1 - y0, onEdit: (e) => openGroupRef.current(g.id, e), onTidy: () => tidyGroupRef.current(g.id) },
      });
    }
    groupBoxes.current = new Map(groupNodes.map((n) => [n.id, n.position]));

    return { displayNodes: [...groupNodes, ...displayNodes], displayEdges };
  }, [nodes, edges, relEdit?.id, activeId, selectedId, query, categoricalByTable, piiByTable, dqScores, editorFor, starByTable, proposal.meta, proposal.anchors, level, scope, editing, lineStyle, proposal.groups, proposal.derivations, showLineage, focus]);

  const filteredTables = useMemo(
    () =>
      (view?.tables ?? [])
        .filter((t) => !query || matchesQuery(t, query, metaOf(t)))
        .sort((a, b) => a.label.localeCompare(b.label)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view, query, proposal.meta],
  );
  // Tables of the schema being browsed.
  const browseTables = useMemo(
    () =>
      (browse?.model ? deriveView(browse.model, level, { names }).tables : [])
        .filter((t) => !t.external && (!query || matchesQuery(t, query)))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [browse, level, query, names],
  );

  const selectedTable = selectedId ? tablesById.get(selectedId) : null;
  // The imported SSIS packages that create, write, read or look up the selected table.
  const packageTrace = useMemo(
    () => (selectedTable ? tracePackages(proposal.packages, selectedTable) : []),
    [selectedTable, proposal.packages],
  );

  // Code sets already created from the selected table's columns.
  useEffect(() => {
    setLinked([]);
    setMapped([]);
    if (!selectedTable || !refdataAvailable || source === 'demo' || selectedTable.external || selectedTable.proposed) return;
    const name = sourceTableName(source, selectedTable);
    api.linkedCodeSets(source, name).then(setLinked).catch(() => {});
    api.sourceMappings(source, name).then(setMapped).catch(() => {});
  }, [selectedTable, refdataAvailable, source, mappingsVersion]);

  const submitted = (change) => {
    setNotice(`Submitted for approval: ${change.summary}`);
    refreshPending();
  };
  const inferredCount = view?.relationships.filter((r) => r.inferred).length ?? 0;
  const physical = level === 'physical';

  // The Actions menu: models, saving, generating and importing. Model actions
  // need the Data model panel, which shows once a schema or blank canvas is open.
  const panelReady = Boolean(model && scope);
  const busyEditing = (go) => () => (editing ? setNotice('Finish or cancel the entity you are editing first.') : go());
  const canDeleteModel = Boolean(savedModel) && (me?.isSteward || savedModel.created_by?.toLowerCase() === (me?.user ?? '').toLowerCase());
  const actionItems = [
    { heading: 'Data model' },
    { id: 'new', label: '+ New blank model', onClick: startBlankModel, title: 'A new data model of proposed entities only, not tied to a schema' },
    { id: 'open', label: 'Open a data model…', onClick: () => setShowOpen(true), hidden: !refdataAvailable },
    {
      id: 'saveAs',
      label: 'Save as…',
      onClick: () => modelPanel.current?.saveAs(),
      disabled: !panelReady,
      hidden: !refdataAvailable,
      hint: savedModel ? 'Changes save automatically' : 'Then it saves automatically',
    },
    { id: 'rename', label: 'Rename…', onClick: () => modelPanel.current?.rename(), hidden: !refdataAvailable || !savedModel },
    { id: 'history', label: 'History…', onClick: () => modelPanel.current?.history(), hidden: !savedModel },
    { id: 'close', label: 'Close model', onClick: () => confirmDiscard() && closeModel(), hidden: !savedModel, title: 'Back to the schema alone' },
    { heading: 'Generate' },
    { id: 'ddl', label: 'Generate DDL', onClick: () => setDialog({ type: 'ddl', only: null }), disabled: !proposal.tables.length && !proposal.foreignKeys?.length && !Object.keys(proposal.columnEdits ?? {}).length },
    {
      id: 'profile',
      label: profiling ? `Profiling ${profiling.done}/${profiling.total} tables…` : 'Profile data',
      onClick: profileAll,
      disabled: !model || !canProfile || Boolean(profiling),
      hidden: !model || source === 'demo' || source === 'blank',
      title: canProfile
        ? `Finds categorical fields and personal data (PII)${source === 'uc' && config?.sources.warehouse?.name ? ` using warehouse ${config.sources.warehouse.name}` : ''}`
        : 'Profiling Unity Catalog tables needs a SQL warehouse: in Databricks, open this app → Edit → App resources → add a SQL warehouse (Can use), then reload.',
    },
    { heading: 'Import and export' },
    { id: 'importJson', label: 'Import JSON…', onClick: () => modelPanel.current?.importJson(), disabled: !panelReady },
    { id: 'exportJson', label: 'Export JSON', onClick: () => modelPanel.current?.exportJson(), disabled: !panelReady },
    { id: 'dtsx', label: 'Import SSIS (.dtsx)…', onClick: busyEditing(() => setDialog({ type: 'dtsx' })), disabled: !panelReady, title: 'Propose entities and relationships from an SSIS package' },
    {
      id: 'ssas',
      label: 'Import SSAS model…',
      onClick: busyEditing(() => setDialog({ type: 'ssas' })),
      disabled: !panelReady,
      title: 'Propose entities, relationships and calculated columns from an Analysis Services model (.bim, .asdatabase, .xmla, .dsv, .cube, .dim)',
    },
    { heading: ' ' },
    { id: 'delete', label: 'Delete model…', onClick: () => modelPanel.current?.remove(), hidden: !canDeleteModel, danger: true },
  ];

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand__logo" aria-hidden="true">◆</span>
          ERD Explorer
        </div>
        {view && (
          <div className="stats">
            <span>{view.tables.length} {physical ? 'tables' : 'entities'}</span>
            <span>
              {view.relationships.length} relationships
              {inferredCount > 0 && ` (${inferredCount} inferred)`}
            </span>
          </div>
        )}
        {config && (
          <nav className="tabs">
            {PAGES.map((p) => (
              <button
                key={p.id}
                className={page === p.id ? 'active' : ''}
                aria-disabled={Boolean(unavailable(p.id))}
                title={unavailable(p.id) ?? undefined}
                onClick={() => !unavailable(p.id) && setPage(p.id)}
              >
                {p.label}
                {p.id === 'approvals' && pending > 0 && <span className="badge">{pending}</span>}
              </button>
            ))}
          </nav>
        )}
        {(me?.user || config?.user) && (
          <div className="user">
            {me?.user ?? config.user}
            {me?.isSteward && <span className="tag steward">steward</span>}
          </div>
        )}
      </header>

      {page === 'glossary' && (
        <GlossaryPage
          tables={view?.tables ?? []}
          glossary={proposal.glossary ?? {}}
          metaOf={metaOf}
          derivationsOf={(id) => proposal.derivations?.[id] ?? {}}
          relationships={view?.relationships ?? []}
          labelOf={(id) => tablesById.get(id)?.label ?? tablesById.get(id)?.name ?? id}
          editableOf={(t) =>
            !scope
              ? 'Choose a schema, or start a blank model, to write the glossary.'
              : t.external
                ? 'This table is from another schema, so its glossary is read-only here.'
                : editing
                  ? 'Finish or cancel the entity you are editing on the diagram first.'
                  : null
          }
          at={glossaryAt}
          onNavigate={setGlossaryAt}
          onEntityChange={(id, patch) => setEntityMeta(id, patch)}
          onAttributeChange={(id, column, patch) => editProposal(setAttributeGlossary(proposal, scope, id, column, patch))}
          onFillCells={(id, key, cells) => {
            // A drag to fill: every cell in one change, so it saves (and undoes) as one.
            try {
              let next = proposal;
              const table = merged.model?.tables.find((t) => t.id === id);
              for (const { column, value } of cells) {
                next = key === 'type'
                  ? setColumnEdit(next, { scope, source, table, column, patch: { type: value } })
                  : setAttributeGlossary(next, scope, id, column, { [key]: value });
              }
              editProposal(next);
            } catch (err) {
              setNotice(`Could not fill: ${err.message}`);
            }
          }}
          physical={physical}
          onRename={(id, name) => {
            // Throws when the name can't be used; the page shows why.
            const taken = (merged.model?.tables ?? []).filter((t) => t.id !== id && !t.external).map((t) => t.name);
            const next = renameEntity(proposal, scope, id, name, taken);
            if (next === proposal) return;
            const newId = proposedTableId(scope, name.trim());
            const positions = currentPositions();
            if (positions[id]) {
              positions[newId] = positions[id];
              delete positions[id];
            }
            renameInLayouts(id, newId);
            editProposal(next, positions);
            if (selectedId === id) setSelectedId(newId);
            setGlossaryAt((at) => (at.id === id ? { ...at, id: newId } : at));
          }}
          onRenameColumn={(id, column, name) => {
            // Throws when the name can't be used; the page shows why.
            const next = renameColumn(proposal, scope, id, column, name);
            if (next === proposal) return;
            editProposal(next);
            setGlossaryAt((at) => (at.id === id && at.column === column ? { ...at, column: name.trim() } : at));
          }}
          source={source}
          onTypeChange={(id, column, type) => {
            try {
              const table = merged.model?.tables.find((t) => t.id === id);
              editProposal(setColumnEdit(proposal, { scope, source, table, column, patch: { type } }));
            } catch (err) {
              setNotice(`Could not change the data type: ${err.message}`);
            }
          }}
          onShowOnDiagram={(id) => {
            setPage('diagram');
            // The diagram has to be on screen before it can zoom to the table.
            requestAnimationFrame(() => requestAnimationFrame(() => focusTable(id)));
          }}
        />
      )}
      {page === 'refdata' && (
        <ReferenceData
          me={me}
          onChanged={refreshPending}
          openId={refOpen}
          usedBy={codeSetUses}
          modelName={savedModel?.name ?? scope}
          onShowTable={(id) => {
            setPage('diagram');
            requestAnimationFrame(() => requestAnimationFrame(() => focusTable(id)));
          }}
        />
      )}
      {page === 'approvals' && <Approvals me={me} onChanged={refreshPending} />}
      {page === 'upload' && <UploadCsv config={config} />}

      <div className="body" hidden={page !== 'diagram'}>
        <aside className="sidebar">
          <section className="sidebar__top">
            <div className="sidebar__toolbar">
              <ActionsMenu items={actionItems} />
              <button className="btn small" onClick={() => setShowSettings(true)} title="Source, catalog and schema, and the scroll wheel">
                ⚙ Settings
              </button>
            </div>
            {pendingModel && <div className="muted small">Opening {pendingModel.name}…</div>}
          </section>

          <section className="options">
            <label className="label">Model</label>
            <div className="segmented">
              {LEVELS.map((l) => (
                <button
                  key={l.id}
                  className={level === l.id ? 'active' : ''}
                  onClick={() => switchLevel(l.id)}
                >
                  {l.label}
                </button>
              ))}
            </div>
            {level !== 'physical' && (
              <p className="muted small level-layout">
                {hasOwnLayout(level) ? (
                  <>
                    This view has its own layout.{' '}
                    <button className="link" onClick={usePhysicalLayout} title="Lay this view out like the physical view again">
                      Use the physical layout
                    </button>
                  </>
                ) : (
                  'Uses the physical layout. Moving or tidying tables here gives this view its own.'
                )}
              </p>
            )}
            <label className="check">
              <input
                type="checkbox"
                checked={infer}
                onChange={(e) => setInfer(e.target.checked)}
              />
              Infer relationships from column names
            </label>
            <label className="label" htmlFor="columns">{physical ? 'Columns' : 'Attributes'}</label>
            <select
              id="columns"
              value={level === 'conceptual' ? 'none' : columnMode}
              disabled={level === 'conceptual'}
              onChange={(e) => setColumnMode(e.target.value)}
            >
              <option value="all">{physical ? 'All columns' : 'All attributes'}</option>
              <option value="keys">Keys only</option>
              <option value="none">{physical ? 'Table names only' : 'Entity names only'}</option>
            </select>
            <label className="check" title="Dotted lines from each source column to the column derived from it">
              <input type="checkbox" checked={showLineage} onChange={(e) => chooseShowLineage(e.target.checked)} />
              Show derived-column lineage
            </label>
            <button
              className="btn block"
              style={{ marginTop: 8 }}
              disabled={!view?.tables.length || tidying}
              onClick={tidyUp}
              title="Tries many arrangements and keeps the one with the fewest crossing lines and lines running over other tables. Groups stay together."
            >
              {tidying ? 'Tidying up…' : 'Tidy up diagram'}
            </button>
          </section>

          {model && source !== 'demo' && source !== 'blank' && (profiling || profiles.size > 0) && (
            <section>
              <label className="label">Data</label>
              {profiling ? (
                <div className="muted small">Profiling {profiling.done}/{profiling.total} tables…</div>
              ) : (
                <div className="muted small">
                  {profiles.size} table{profiles.size === 1 ? '' : 's'} profiled: {categoricalCount} categorical{' '}
                  <span className="key cat">CAT</span> · {piiCount} personal data <span className="key pii">PII</span>
                </div>
              )}
            </section>
          )}

          {model && scope && (
            <ModelPanel
              ref={modelPanel}
              source={source}
              scope={scope}
              canSave={refdataAvailable}
              me={me}
              saved={savedModel}
              dirty={dirty}
              entityCount={proposal.tables.length}
              getContent={modelContent}
              onSaved={(row, { auto = false, content, renamed = false } = {}) => {
                setSavedModel(row);
                // A rename keeps the saved content, so unsaved edits on the diagram are still unsaved.
                if (renamed) {
                  setNotice(`Renamed to ${row.name}.`);
                  return;
                }
                // Edits made while the save was on its way are still unsaved.
                setDirty(Boolean(content) && JSON.stringify(modelContent()) !== JSON.stringify(content));
                if (!auto) setNotice(`Saved ${row.name} (version ${row.version}).`);
              }}
              revision={revision}
              paused={Boolean(editing)}
              onRestore={restoreVersion}
              onImport={importModel}
              onClose={closeModel}
              onAddEntity={() => (editing ? setNotice('Finish or cancel the entity you are editing first.') : startNewEntity())}
              packages={proposal.packages ?? []}
              onOpenPackage={(id) => setDialog({ type: 'packageSource', id })}
              confirmDiscard={confirmDiscard}
            />
          )}
          {model && scope && (
            <StarPanel
              star={star}
              issues={starIssues}
              suggestions={starSuggestions}
              tableLabel={(id) => tablesById.get(id)?.label ?? id}
              onSelect={focusTable}
              onFix={fixStar}
              onApplySuggestions={applyRoleSuggestions}
            />
          )}
          {merged.built.length > 0 && (
            <div className="notice warn small">
              Now built in the schema, so the real table is shown instead: {merged.built.join(', ')}.{' '}
              <button
                className="link"
                onClick={() => editProposal(merged.built.reduce((p, name) => removeEntity(p, scope, name, { keepReferences: true }), proposal))}
              >
                Remove the proposal{merged.built.length === 1 ? '' : 's'} from the model
              </button>
            </div>
          )}
          {removedAll.length > 0 && (
            <details className="removed-tables small">
              <summary>
                Removed from model ({removedAll.length})
              </summary>
              <p className="muted">Left out of this data model only; source tables and their data are unchanged.</p>
              <input
                type="search"
                placeholder="Search removed tables…"
                value={removedQuery}
                onChange={(e) => setRemovedQuery(e.target.value)}
                aria-label="Search removed tables"
              />
              <ul>
                {!removedShown.length && <li className="muted">No removed tables match "{removedQuery.trim()}".</li>}
                {removedShown.map((t) => (
                  <li key={t.id}>
                    <span title={t.kind === 'proposed' ? 'Proposed entity' : t.id}>
                      {t.name}
                      {t.kind === 'included' && <span className="muted"> · {t.id.split('.').slice(0, -1).join('.')}</span>}
                      {t.kind === 'proposed' && <span className="muted"> · proposed</span>}
                    </span>
                    <button className="link" onClick={() => restoreToModel(t.id)}>Restore</button>
                  </li>
                ))}
              </ul>
              {removedShown.length > 1 && (
                <button className="link" onClick={() => restoreToModel(removedShown.map((t) => t.id))}>
                  {removedShown.length === removedAll.length ? 'Restore all' : `Restore these ${removedShown.length}`}
                </button>
              )}
            </details>
          )}
          {merged.broken.length > 0 && (
            <div className="notice warn small">
              Some references point at tables that are no longer in the schema: {merged.broken.join('; ')}.
            </div>
          )}

          {error && <div className="error">{error}</div>}
          {notice && (
            <div className="notice" onClick={() => setNotice(null)}>
              {notice}
            </div>
          )}

          {(model || browsing) && (
            <section className="tables">
              {browsing && (
                <div className="browse-bar small">
                  <div>
                    Browsing <strong>{pickScope}</strong>.{' '}
                    {scope ? (
                      <>The canvas still shows <strong>{savedModel?.name ?? (source === 'blank' ? 'a blank model' : scope)}</strong>.</>
                    ) : (
                      'Nothing is on the canvas yet.'
                    )}
                  </div>
                  <button className="link" onClick={showOnCanvas} title="Draw this schema on the canvas instead">
                    Show {pickScope} on the canvas
                  </button>
                </div>
              )}
              <input
                type="search"
                placeholder={physical ? 'Search tables…' : 'Search entities…'}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {browsing ? (
                browse?.error ? (
                  <div className="error inline">{browse.error}</div>
                ) : !browse?.model ? (
                  <p className="muted small">Loading {pickScope}…</p>
                ) : (
                  <ul>
                    {!browseTables.length && <li className="muted small">No tables found in {pickScope}.</li>}
                    {browseTables.map((t) => {
                      // A table only drawn as the far end of a link (external) can still be added.
                      const inModel = tablesById.has(t.id) && !tablesById.get(t.id).external;
                      const why = !model || !scope
                        ? 'Open a schema on the canvas first'
                        : source === 'blank'
                          ? 'A blank model holds proposed entities only; open a schema to add its tables'
                          : pickSource !== source
                            ? `Only ${sourceLabel(source)} tables can be added to this model`
                            : null;
                      return (
                        <li key={t.id} className="browse-row">
                          <button
                            className={t.id === selectedId ? 'active' : ''}
                            onClick={() => inModel && focusTable(t.id)}
                            title={inModel ? 'In the data model: show it on the canvas' : t.comment ?? undefined}
                          >
                            <span>
                              {t.label}
                              {inModel && <span className="tag ok">in model</span>}
                            </span>
                            <span className="muted">{t.columns.length}</span>
                          </button>
                          {!inModel && (
                            <button
                              className="btn small"
                              disabled={Boolean(why) || Boolean(editing)}
                              title={why ?? `Add ${t.label} to the data model on the canvas. The table itself is not changed.`}
                              onClick={() => addToModel(t)}
                            >
                              + Add
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )
              ) : (
              <ul>
                {filteredTables.map((t) => (
                  <li key={t.id}>
                    <button
                      className={t.id === selectedId || selectedIds.includes(t.id) ? 'active' : ''}
                      onClick={(e) => (isModifierClick(e) ? toggleSelected(t.id) : focusTable(t.id))}
                      title="Ctrl, Cmd or Shift-click to select several"
                      onMouseEnter={() => setHoveredId(t.id)}
                      onMouseLeave={() => setHoveredId(null)}
                    >
                      <span>
                        {t.label}
                        {t.renamedFrom && <span className="orig-name" title="The table's name in the source">{t.renamedFrom}</span>}
                        {t.proposed && <span className="tag proposed">proposed</span>}
                        {t.included && <span className="tag">{t.home}</span>}
                      </span>
                      <span className="muted">{t.columns.length}</span>
                    </button>
                  </li>
                ))}
              </ul>
              )}
            </section>
          )}
        </aside>

        <main className="canvas" ref={canvasRef}>
          <ErdMarkers />
          <ReactFlow
            nodes={displayNodes}
            edges={displayEdges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChangeWithGroups}
            // A plain click selects one table; Ctrl, Cmd or Shift-click adds to the selection (React Flow).
            onNodeClick={(e, node) => !isGroupNode(node) && setSelectedId(isModifierClick(e) ? null : node.id)}
            multiSelectionKeyCode={['Meta', 'Control', 'Shift']}
            selectionKeyCode="Shift"
            onNodeDoubleClick={(_, node) => !isGroupNode(node) && level !== 'conceptual' && node.data.table.proposed && !editing && editEntity(node.data.table.name)}
            deleteKeyCode={null}
            onNodeMouseEnter={(_, node) => !isGroupNode(node) && setHoveredId(node.id)}
            onNodeMouseLeave={() => setHoveredId(null)}
            onPaneClick={() => {
              setMenu(null);
              setRelEdit(null);
              setGroupEdit(null);
              setLineageFocus(null);
              if (!editing) setSelectedId(null);
            }}
            onEdgeClick={(e, edge) => {
              if (!model || !scope) return;
              // A lineage line selects the derived table, whose details list the rule.
              if (edge.data?.lineage) {
                setRelEdit(null);
                setSelectedId(edge.data.lineage.table);
                focusRef.current(edge.data.lineage.table, edge.data.lineage.column);
                return;
              }
              const box = canvasRef.current.getBoundingClientRect();
              setMenu(null);
              setRelEdit({
                id: edge.id,
                x: Math.min(e.clientX - box.left + 8, box.width - 340),
                y: Math.min(e.clientY - box.top + 8, box.height - 260),
              });
            }}
            onConnect={drawRelationship}
            edgesReconnectable={Boolean(model && scope) && !editing}
            onReconnect={reconnectRelationship}
            onReconnectStart={() => {
              reconnecting.current = true;
            }}
            onReconnectEnd={reconnectFree}
            onConnectEnd={connectFree}
            // A wider grab area than the default, so an end can be picked up beside the table's own connection dot.
            reconnectRadius={16}
            onPaneContextMenu={(e) => {
              if (!model || !scope) return;
              e.preventDefault();
              const box = canvasRef.current.getBoundingClientRect();
              setMenu({ x: e.clientX - box.left, y: e.clientY - box.top, flow: rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }) });
            }}
            onNodeContextMenu={(e, node) => {
              if (!scope || isGroupNode(node) || node.data.table.external) return;
              e.preventDefault();
              const box = canvasRef.current.getBoundingClientRect();
              setMenu({ x: e.clientX - box.left, y: e.clientY - box.top, node: node.data.table });
            }}
            onMoveStart={() => setMenu(null)}
            nodesConnectable={Boolean(model && scope) && !editing}
            connectionMode={ConnectionMode.Loose}
            connectionLineStyle={{ stroke: '#6941c6', strokeWidth: 2, strokeDasharray: '5 4' }}
            connectionLineType={{ default: ConnectionLineType.Bezier, straight: ConnectionLineType.Straight }[lineStyle] ?? ConnectionLineType.SmoothStep}
            edgesFocusable={false}
            minZoom={0.05}
            maxZoom={2}
            // The scroll wheel zooms (at the pointer) by default; dragging the canvas pans.
            zoomOnScroll={wheel === 'zoom'}
            panOnScroll={wheel === 'pan'}
            selectionOnDrag={false}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={20} size={1} />
            <Controls showInteractive={false}>
              <button
                className="react-flow__controls-button"
                title="Re-run auto layout"
                onClick={autoLayout}
              >
                ⟲
              </button>
              <button
                className={`react-flow__controls-button${marquee ? ' active' : ''}`}
                title="Marquee (M): drag a box to zoom to it, or to group or select the tables in it"
                onClick={() => setMarquee((m) => (m ? null : {}))}
              >
                ⬚
              </button>
              <button
                className="react-flow__controls-button"
                title="Tidy up: arrange for the fewest crossing lines"
                disabled={tidying}
                onClick={tidyUp}
              >
                ✦
              </button>
            </Controls>
            <MiniMap
              pannable
              zoomable
              nodeColor={(n) => (isGroupNode(n) ? 'rgba(105, 65, 198, 0.08)' : n.id === activeId ? '#ff3621' : n.data.table.proposed ? '#6941c6' : n.data.table.external ? '#c9d1d5' : '#1b3139')}
              nodeStrokeWidth={0}
            />
          </ReactFlow>

          {marquee && (
            <div
              className="marquee-layer"
              onPointerDown={marqueeDown}
              onPointerMove={marqueeMove}
              onPointerUp={marqueeUp}
              onContextMenu={(e) => {
                e.preventDefault();
                setMarquee(null);
              }}
            >
              {!marquee.done && (
                <div className="marquee-hint" onPointerDown={(e) => e.stopPropagation()}>
                  Drag a box to zoom to it, or to group the tables in it.{' '}
                  <button className="link" onClick={() => setMarquee(null)}>Cancel</button> <span className="muted">(Esc)</span>
                </div>
              )}
              {marqueeRect && <div className="marquee-rect" style={marqueeRect} />}
              {marquee.done && (() => {
                const n = marquee.ids.length;
                const canGroup = Boolean(model && scope && !editing) && groupable(marquee.ids).length > 0;
                const box = canvasRef.current?.getBoundingClientRect();
                const left = Math.max(8, Math.min(marqueeRect.left, (box?.width ?? 800) - 420));
                const below = marqueeRect.top + marqueeRect.height + 8;
                const top = below + 44 > (box?.height ?? 600) ? Math.max(8, marqueeRect.top - 44) : below;
                return (
                  <div className="marquee-menu" style={{ left, top }} onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
                    <button className="btn small primary" onClick={zoomToMarquee}>Zoom to area</button>
                    <button
                      className="btn small"
                      disabled={!canGroup}
                      onClick={groupMarquee}
                      title={canGroup ? 'Put these tables in a container you can move as one' : !n ? 'No tables in the box' : 'Grouping needs a data model (and tables that belong to it)'}
                    >
                      Group {n} {n === 1 ? 'table' : 'tables'}
                    </button>
                    <button className="btn small" disabled={!n} onClick={selectMarquee}>
                      Select {n}
                    </button>
                    <button className="btn small" onClick={() => setMarquee(null)}>Cancel</button>
                  </div>
                );
              })()}
            </div>
          )}

          {loading && <div className="overlay">Loading…</div>}
          {!loading && view && view.tables.length === 0 && source === 'blank' && (
            <div className="overlay">
              A blank model: right-click the canvas to propose an entity, or use <strong>Import SSIS (.dtsx)</strong>, <strong>Import SSAS model</strong> or{' '}
              <strong>Import JSON</strong> in the <strong>Actions</strong> menu.
            </div>
          )}
          {!loading && view && view.tables.length === 0 && source !== 'blank' && !removedAll.length && (
            <div className="overlay">
              No tables found in this schema.
              {source === 'uc' && (
                <div className="small">
                  If it has tables, this app can't see them: grant its service principal access, e.g.{' '}
                  <code>GRANT USE SCHEMA, SELECT ON SCHEMA {catalog}.{schema} TO `&lt;app service principal&gt;`</code>
                </div>
              )}
            </div>
          )}
          {!loading && !model && !error && pickSource !== 'demo' && (
            <div className="overlay">
              Choose a {pickSource === 'uc' ? 'catalog and schema' : 'schema'} to draw its ERD.
              <div>
                <button className="btn small primary" onClick={() => setShowSettings(true)}>Open Settings</button>
              </div>
            </div>
          )}

          {menu && (
            <div className="context-menu" style={{ left: menu.x, top: menu.y }} onContextMenu={(e) => e.preventDefault()}>
              {menu.node && (
                <>
                  <button
                    title="The entity's glossary page: business definitions of it and its attributes"
                    onClick={() => {
                      setMenu(null);
                      setGlossaryAt({ id: menu.node.id, column: null });
                      setPage('glossary');
                    }}
                  >
                    📖 Open glossary
                  </button>
                  <hr className="context-menu__rule" />
                </>
              )}
              {menu.node && (
                <div className="context-menu__status" role="group" aria-label="Status">
                  <div className="context-menu__heading">Status</div>
                  {ENTITY_STATUSES.map((st) => {
                    const current = statusOf(proposal.meta?.[menu.node.id]) === st.id;
                    return (
                      <button
                        key={st.id}
                        className={current ? 'current' : ''}
                        title={st.hint}
                        onClick={() => {
                          setMenu(null);
                          if (!current) setStatusOf([menu.node.id], st.id);
                        }}
                      >
                        <span className={`status-dot ${st.id}`} aria-hidden="true" /> {st.label}
                        {current && <span className="muted"> ✓</span>}
                      </button>
                    );
                  })}
                  <hr />
                </div>
              )}
              {menu.node && !menu.node.proposed ? (
                <button
                  disabled={Boolean(editing)}
                  title="Hide it from this data model. The table and its data are not changed."
                  onClick={() => {
                    setMenu(null);
                    removeFromModel(menu.node);
                  }}
                >
                  Remove {menu.node.label ?? menu.node.name} from model
                </button>
              ) : menu.node ? (
                <>
                  <button disabled={Boolean(editing)} onClick={() => editEntity(menu.node.name)}>Edit {menu.node.name}</button>
                  <button
                    disabled={Boolean(editing)}
                    onClick={() => {
                      setMenu(null);
                      removeProposed(menu.node);
                    }}
                  >
                    Remove from model
                  </button>
                </>
              ) : (
                <>
                  {[
                    [null, 'Propose new entity here'],
                    ['dimension', 'New dimension here'],
                    ['fact', 'New fact here'],
                    ['date', 'New date dimension here'],
                  ].map(([kind, text]) => (
                    <button
                      key={text}
                      disabled={Boolean(editing)}
                      title={editing ? 'Finish or cancel the entity you are editing first' : undefined}
                      onClick={() => {
                        setMenu(null);
                        startNewEntity(menu.flow, kind);
                      }}
                    >
                      {text}
                    </button>
                  ))}
                </>
              )}
            </div>
          )}

          {editedRel && (
            <RelationshipEditor
              rel={editedRel}
              fromLabel={tablesById.get(editedRel.from.table)?.label ?? editedRel.from.table}
              toLabel={tablesById.get(editedRel.to.table)?.label ?? editedRel.to.table}
              position={relEdit}
              onChange={(ends) => editProposal(setCardinality(proposal, editedRel, ends))}
              onResetAnchors={proposal.anchors?.[editedRel.id] ? () => editProposal(setAnchor(proposal, editedRel.id, { source: null, target: null })) : null}
              onClear={() => {
                editProposal(clearRelationship(proposal, editedRel));
                if (editedRel.drawn) setRelEdit(null);
              }}
              fkTables={fkTables}
              onMakeForeignKey={scope && editedRel.drawn ? (key) => {
                const id = newForeignKeyId();
                editProposal(drawnToForeignKey(proposal, editedRel.id, { id, ...key }));
                setRelEdit({ ...relEdit, id });
              } : null}
              onRemoveForeignKey={editedRel.defined ? () => {
                editProposal(removeForeignKey(proposal, editedRel.id));
                setRelEdit(null);
              } : null}
              onClose={() => setRelEdit(null)}
            />
          )}

          {multi && model && scope && !editing && (
            <div className="bulk-bar" onClick={(e) => e.stopPropagation()}>
              <strong>{selectedIds.length} tables selected</strong>
              <span className="muted small">Drag one to move them together.</span>
              <input
                value={bulkTag}
                placeholder="Tag…"
                onChange={(e) => setBulkTag(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && tagSelected()}
                aria-label="Tag to add to the selected tables"
              />
              <button className="btn small" disabled={!bulkTag.trim()} onClick={tagSelected}>Add tag</button>
              <select
                className="bulk-bar__status"
                value=""
                aria-label="Set the status of the selected tables"
                onChange={(e) => e.target.value && setStatusOf(selectedIds, e.target.value)}
              >
                <option value="">Set status…</option>
                {ENTITY_STATUSES.map((st) => (
                  <option key={st.id} value={st.id}>{st.label}</option>
                ))}
              </select>
              <button className="btn small" onClick={groupSelected} title="Put the selected tables in a container you can move as one">
                Group
              </button>
              <button className="btn small" onClick={removeSelectedFromModel} title="The source tables and their data are not changed">
                Remove from model
              </button>
              <button className="btn small" onClick={clearSelection}>Clear</button>
            </div>
          )}

          {focus && (
            <div className="lineage-bar" role="status">
              <div className="lineage-bar__head">
                <span className="key derived">ƒx</span>
                <span>
                  Lineage of <strong>{tablesById.get(lineageFocus.table)?.label ?? lineageFocus.table}.{lineageFocus.column}</strong>
                </span>
                <span className="muted small">
                  {focus.upstream} step{focus.upstream === 1 ? '' : 's'} upstream · {focus.downstream} downstream
                </span>
                <span className="grow" />
                <button className="btn small" onClick={() => setLineageFocus(null)} title="Esc">Show everything</button>
              </div>
              {focus.steps.length > 0 ? (
                <ul className="lineage-bar__steps">
                  {focus.steps.slice(0, 8).map((s, i) => (
                    <li key={i}>
                      <code>{tablesById.get(s.from.table)?.label ?? s.from.table}.{s.from.column}</code> →{' '}
                      <code>{tablesById.get(s.to.table)?.label ?? s.to.table}.{s.to.column}</code>
                      <span className="muted"> · {s.rule.length > 70 ? `${s.rule.slice(0, 67)}…` : s.rule}</span>
                    </li>
                  ))}
                  {focus.steps.length > 8 && <li className="muted">and {focus.steps.length - 8} more</li>}
                </ul>
              ) : (
                <p className="muted small">This column has no recorded sources, and nothing is derived from it.</p>
              )}
            </div>
          )}

          {groupEdit && (proposal.groups ?? []).some((g) => g.id === groupEdit.id) && (
            <GroupEditor
              group={proposal.groups.find((g) => g.id === groupEdit.id)}
              position={groupEdit}
              onChange={(patch) => editProposal(updateGroup(proposal, groupEdit.id, patch))}
              onTidy={() => tidyGroupTables(groupEdit.id)}
              tidying={tidying}
              onUngroup={() => {
                editProposal(deleteGroup(proposal, groupEdit.id));
                setGroupEdit(null);
              }}
              onClose={() => setGroupEdit(null)}
            />
          )}

          {selectedTable && !editing && !multi && (
            <TableDetails
              table={selectedTable}
              level={level}
              relationships={view.relationships}
              tablesById={tablesById}
              onSelect={focusTable}
              onClose={() => setSelectedId(null)}
              profile={profiles.get(selectedTable.id)}
              canProfile={canProfile && !selectedTable.external && !selectedTable.proposed}
              onProfile={() => profileOne(selectedTable)}
              linked={linked}
              mapped={mapped}
              onEditEntity={selectedTable.proposed ? () => editEntity(selectedTable.name) : null}
              onRemoveEntity={selectedTable.proposed ? () => removeProposed(selectedTable) : null}
              onRemoveFromModel={scope && !selectedTable.proposed && !selectedTable.external ? () => removeFromModel(selectedTable) : null}
              meta={scope ? metaOf(selectedTable) : null}
              groups={scope && !selectedTable.external ? proposal.groups ?? [] : null}
              onGroupChange={(groupId) => {
                if (groupId === '__new') {
                  const id = Date.now().toString(36);
                  editProposal(addGroup(proposal, { id, name: `Group ${(proposal.groups ?? []).length + 1}`, members: [selectedTable.id] }));
                } else {
                  editProposal(setTableGroup(proposal, selectedTable.id, groupId || null));
                }
              }}
              onMetaChange={scope && !selectedTable.external ? (patch) => setEntityMeta(selectedTable.id, patch) : null}
              // Sample rows need the table to exist; Unity Catalog reads them through the SQL warehouse.
              sampleSource={!selectedTable.external && !selectedTable.proposed && (source === 'demo' || canProfile) ? source : null}
              starAnnotation={scope ? star[selectedTable.id] ?? null : undefined}
              starIssues={starIssues.filter((i) => i.table === selectedTable.id)}
              derivations={scope && !selectedTable.external ? proposal.derivations?.[selectedTable.id] ?? {} : null}
              onDerivationChange={(column, d) => editProposal(setDerivation(proposal, selectedTable.id, column, d))}
              onFocusLineage={(column) => focusRef.current(selectedTable.id, column)}
              resolveTable={(text) => {
                // "Customer" or "dbo.Customer" → the table on the diagram with that name or label, else as typed.
                const name = text.split('.').pop().toLowerCase();
                return [...tablesById.values()].find((t) => t.name.toLowerCase() === name || t.label?.toLowerCase() === name)?.id ?? text;
              }}
              onStarChange={scope && !selectedTable.external ? (a) => setStar(selectedTable.id, a) : null}
              onStarFix={fixStar}
              packageTrace={packageTrace}
              packageCount={(proposal.packages ?? []).filter((x) => x.source).length}
              onOpenPackage={(id, uses) =>
                setDialog({ type: 'packageSource', id, focus: { name: selectedTable.label ?? selectedTable.name, queries: [...new Set(uses.map((u) => u.query))], uses } })
              }
              onShowGlossary={(column) => {
                setGlossaryAt({ id: selectedTable.id, column: column ?? null });
                setPage('glossary');
              }}
              codeSets={refdataAvailable ? refSets : null}
              onLinkCodeSet={scope && !selectedTable.external ? (column, link) => editProposal(setCodeSetLink(proposal, selectedTable.id, column, link)) : null}
              onOpenCodeSet={refdataAvailable ? (id) => {
                setRefOpen(id);
                setPage('refdata');
              } : null}
              source={source}
              onColumnEdit={scope && !selectedTable.external ? (column, patch) => editProposal(setColumnEdit(proposal, { scope, source, table: selectedTable, column, patch })) : null}
              fkTables={fkTables}
              onAddForeignKey={scope && !selectedTable.external && level !== 'conceptual' ? (key) => editProposal(addForeignKey(proposal, { id: newForeignKeyId(), ...key })) : null}
              onRemoveForeignKey={scope ? (id) => editProposal(removeForeignKey(proposal, id)) : null}
              onShowDdl={selectedTable.proposed ? () => setDialog({ type: 'ddl', only: [selectedTable.id], title: `DDL for ${selectedTable.name}` }) : null}
              onCreateCodeSet={refdataAvailable ? (column) => setDialog({ type: 'codeSet', table: selectedTable, column }) : null}
              onMapCodes={refdataAvailable ? (column) => setDialog({ type: 'mapping', table: selectedTable, column }) : null}
              dqSource={refdataAvailable && canProfile ? source : null}
              onDqChanged={() => setDqVersion((v) => v + 1)}
              onEditData={
                refdataAvailable && source === 'lakebase' && !selectedTable.external && !selectedTable.proposed
                  ? () => setDialog({ type: 'masterData', table: selectedTable })
                  : null
              }
            />
          )}
        </main>
      </div>

      {dialog?.type === 'codeSet' && (
        <CodeSetDialog
          source={source}
          table={dialog.table}
          column={dialog.column}
          onClose={() => setDialog(null)}
          onSubmitted={submitted}
        />
      )}
      {dialog?.type === 'mapping' && (
        <CodeMappingDialog
          source={source}
          table={dialog.table}
          column={dialog.column}
          onClose={() => {
            setDialog(null);
            setMappingsVersion((v) => v + 1);
          }}
          onSubmitted={submitted}
        />
      )}
      {showSettings && (
        <SettingsDialog
          sources={SOURCES}
          config={config}
          source={pickSource}
          onSource={setPickSource}
          catalogs={catalogs}
          catalog={pickCatalog}
          onCatalog={setPickCatalog}
          schemas={schemas}
          schema={pickSchema}
          onSchema={setPickSchema}
          wheel={wheel}
          onWheel={chooseWheel}
          lineStyles={LINE_STYLES}
          lineStyle={lineStyle}
          onLineStyle={chooseLineStyle}
          onClose={() => setShowSettings(false)}
        />
      )}
      {showOpen && (
        <OpenModelDialog
          current={savedModel?.id ?? null}
          scopeKey={`${source}|${scope}`}
          sourceLabel={sourceLabel}
          available={(id) => sourceAvailable(config, id)}
          onOpen={(id) => {
            setShowOpen(false);
            openAnyModel(id);
          }}
          onClose={() => setShowOpen(false)}
        />
      )}
      {(dialog?.type === 'dtsx' || dialog?.type === 'ssas') && (
        <DtsxDialog
          key={dialog.type}
          kind={dialog.type === 'ssas' ? 'ssas' : 'ssis'}
          ucDefaults={source === 'uc' ? { catalog, schema } : {}}
          source={source}
          scope={scope}
          model={merged.model}
          proposal={proposal}
          onClose={() => setDialog(null)}
          onApply={(review, picked, pkgSource, fileName) => {
            try {
              const next = applyDtsxProposal(proposal, scope, review, picked);
              // Keep the package's source with the model (replacing an earlier import of the same package).
              const name = review.package ?? fileName ?? 'Package';
              const pkg = { id: Date.now().toString(36), name, file: fileName ?? null, importedAt: new Date().toISOString(), source: pkgSource };
              editProposal(validateProposal({ ...next, packages: [...(next.packages ?? []).filter((x) => x.name !== name), pkg] }));
              // Existing tables stay put; the canvas zooms to the new ones, placed below them.
              const added = review.entities.filter((e) => e.status === 'new' && picked.entities.has(e.key)).map((e) => e.id);
              nextPositions.current = added.length
                ? { positions: currentPositions(), fitTo: added }
                : { positions: currentPositions(), keepViewport: true };
              setDialog({ type: 'packageSource', id: pkg.id });
              setNotice(
                picked.entities.size || picked.relationships.size
                  ? `Added ${picked.entities.size} entities and ${picked.relationships.size} relationships from ${name}, and kept its source. Review them, then save the model.`
                  : `Kept the source of ${name} with the model.`,
              );
            } catch (err) {
              // The import dialog shows it; it stays open to try again.
              throw err;
            }
          }}
        />
      )}
      {dialog?.type === 'packageSource' && (proposal.packages ?? []).some((x) => x.id === dialog.id) && (() => {
        const pkg = proposal.packages.find((x) => x.id === dialog.id);
        return (
          <Modal
            title={`${pkg.source?.package?.kind?.startsWith('SSAS') ? 'Model' : 'Package'} source: ${pkg.name}`}
            subtitle={`Imported from ${pkg.file ?? pkg.name}${pkg.importedAt ? ` on ${new Date(pkg.importedAt).toLocaleString()}` : ''}; kept with the data model.`}
            wide
            onClose={() => setDialog(null)}
            footer={
              <>
                <button
                  className="btn danger"
                  onClick={() => {
                    if (!window.confirm(`Remove the source of ${pkg.name} from the model? Entities already added stay.`)) return;
                    editProposal({ ...proposal, packages: proposal.packages.filter((x) => x.id !== pkg.id) });
                    setDialog(null);
                  }}
                >
                  Remove from model
                </button>
                <span className="grow" />
                <button className="btn primary" onClick={() => setDialog(null)}>Close</button>
              </>
            }
          >
            {pkg.source ? (
              <PackageSource
                key={JSON.stringify(dialog.focus?.queries ?? [])}
                source={pkg.source}
                fileName={pkg.file}
                ucDefaults={source === 'uc' ? { catalog, schema } : {}}
                focus={dialog.focus}
              />
            ) : (
              <p className="muted">No source was kept for this package.</p>
            )}
          </Modal>
        );
      })()}
      {dialog?.type === 'ddl' && (
        <DdlDialog
          star={proposal.star ?? {}}
          source={source}
          scope={scope}
          model={merged.model}
          saved={savedModel}
          only={dialog.only}
          title={dialog.title}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === 'masterData' && (
        <MasterDataEditor table={dialog.table} onClose={() => setDialog(null)} onSubmitted={submitted} />
      )}
    </div>
  );
}
