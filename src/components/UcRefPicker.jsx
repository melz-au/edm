import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';

// Schemas already read in this session, so moving between columns doesn't reload them.
const erdCache = new Map();
const loadSchema = (catalog, schema) => {
  const key = `${catalog}.${schema}`;
  if (!erdCache.has(key)) {
    const p = api.ucErd(catalog, schema, false).catch((err) => {
      erdCache.delete(key);
      throw err;
    });
    erdCache.set(key, p);
  }
  return erdCache.get(key);
};

// React Flow: don't start a node drag, a pan or a zoom from form controls.
const NO_FLOW = 'nodrag nopan nowheel';

/**
 * Picks a column of a Unity Catalog table, in any catalog and schema, for a
 * proposed entity's column to reference. Its primary key columns come first.
 * `onPick({ table, tableName, column, type, uc: true })`, where table is the
 * table's id (catalog.schema.table).
 */
export default function UcRefPicker({ initialCatalog = '', initialSchema = '', onPick, onCancel }) {
  const [catalogs, setCatalogs] = useState(null);
  const [schemas, setSchemas] = useState(null);
  const [tables, setTables] = useState(null);
  const [catalog, setCatalog] = useState(initialCatalog);
  const [schema, setSchema] = useState(initialSchema);
  const [tableId, setTableId] = useState('');
  const [error, setError] = useState(null);

  useEffect(() => {
    api.ucCatalogs().then(setCatalogs).catch((err) => setError(err.message));
  }, []);

  useEffect(() => {
    setSchemas(null);
    if (!catalog) return;
    let live = true;
    api.ucSchemas(catalog).then((list) => live && setSchemas(list)).catch((err) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [catalog]);

  useEffect(() => {
    setTables(null);
    setTableId('');
    if (!catalog || !schema) return;
    let live = true;
    setError(null);
    loadSchema(catalog, schema)
      .then((m) => live && setTables((m.tables ?? []).filter((t) => !t.external).sort((a, b) => a.name.localeCompare(b.name))))
      .catch((err) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [catalog, schema]);

  const table = tables?.find((t) => t.id === tableId);
  const columns = table ? [...table.columns.filter((c) => c.pk), ...table.columns.filter((c) => !c.pk)] : [];

  const pick = (name) => {
    const c = table.columns.find((x) => x.name === name);
    if (c) onPick({ table: table.id, tableName: `${catalog}.${schema}.${table.name}`, column: c.name, type: c.type, uc: true });
  };

  return (
    <div className="uc-ref-picker">
      <span className="uc-ref-picker__label">Reference a Unity Catalog table, from any catalog and schema</span>
      <div className="uc-ref-picker__row">
        <select className={NO_FLOW} value={catalog} onChange={(e) => { setCatalog(e.target.value); setSchema(''); }} aria-label="Catalog">
          <option value="">{catalogs ? 'Catalog…' : 'Loading…'}</option>
          {(catalogs ?? []).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
        </select>
        <select className={NO_FLOW} value={schema} onChange={(e) => setSchema(e.target.value)} disabled={!schemas} aria-label="Schema">
          <option value="">{catalog && !schemas ? 'Loading…' : 'Schema…'}</option>
          {(schemas ?? []).map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
        </select>
      </div>
      <div className="uc-ref-picker__row">
        <select className={NO_FLOW} value={tableId} onChange={(e) => setTableId(e.target.value)} disabled={!tables} aria-label="Table">
          <option value="">{schema && !tables && !error ? 'Loading…' : tables && !tables.length ? 'No tables' : 'Table…'}</option>
          {(tables ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <select className={NO_FLOW} value="" onChange={(e) => pick(e.target.value)} disabled={!table} aria-label="Referenced column">
          <option value="">Column…</option>
          {columns.map((c) => <option key={c.name} value={c.name}>{c.name} ({c.type}){c.pk ? ' · PK' : ''}</option>)}
        </select>
      </div>
      {error && <div className="edit-error">{error}</div>}
      <button className={`link small ${NO_FLOW}`} onClick={onCancel}>Cancel</button>
    </div>
  );
}
