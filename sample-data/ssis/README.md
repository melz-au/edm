# Sample SSIS package

`LoadWorkOrders.dtsx` is a small, **fictional** SSIS package (SQL Server 2012+
format) for trying **Import SSIS (.dtsx)** in ERD Explorer's **Data model**
panel. It loads a work order fact for the sample water utility:

- an **Execute SQL task** creates `DimSite` and `DimAsset` (with a foreign key
  from `DimAsset.SiteKey` to `DimSite`);
- a **data flow** reads Maximo work orders joined to assets
  (`WORKORDER` / `ASSET`, joined on `ASSETNUM` and `SITEID`), looks up
  `DimAsset` and `DimDate`, and writes to `FactWorkOrder`.

Importing it proposes six tables and four relationships, including
`FactWorkOrder.AssetKey → DimAsset.AssetKey` and
`FactWorkOrder.ReportDateKey → DimDate.DateKey` from the lookups. It doesn't
connect to anything; the connection strings are placeholders.
