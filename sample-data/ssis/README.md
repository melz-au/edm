# Sample SSIS package

`LoadWorkOrders.dtsx` is a small, **fictional** SSIS package (SQL Server 2012+
format) for trying **Import SSIS (.dtsx)** in ERD Explorer's **Data model**
panel. It loads a work order fact for the sample water utility:

- an **Execute SQL task** creates `DimSite` and `DimAsset` (with a foreign key
  from `DimAsset.SiteKey` to `DimSite`);
- a **data flow** reads Maximo work orders joined to assets
  (`WORKORDER` / `ASSET`, joined on `ASSETNUM` and `SITEID`), looks up
  `DimAsset` and `DimDate`, and writes to `FactWorkOrder`.

It also has what the **Package source** view shows: two connections (one with
a password, which is masked), variables set by value and by expression, an
Execute SQL task whose statement is in a variable (**Purge staging**), a
property expression that rewrites the source query at run time, and a C#
script task (**Log start**).

Under **Package source → Databricks SQL** it converts to a Unity Catalog script:
the dimension DDL, the purge statement, views for the source and lookup queries,
and an `INSERT INTO factworkorder ... SELECT` that joins the lookups.

Its source query reads `COALESCE(w.ACTLABCOST, 0) AS ACTLABCOST`, so
`FactWorkOrder.LabourCost` is imported as a derived column (**ƒx**) of
`WORKORDER.ACTLABCOST`.

Importing it proposes six tables and four relationships, including
`FactWorkOrder.AssetKey → DimAsset.AssetKey` and
`FactWorkOrder.ReportDateKey → DimDate.DateKey` from the lookups. It doesn't
connect to anything; the connection strings are placeholders.
