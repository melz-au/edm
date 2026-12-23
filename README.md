# ERD Explorer

A Databricks App that draws an interactive **entity relationship diagram** for a
**Unity Catalog** schema or a **Lakebase** (Postgres) schema. You can pan, zoom,
search and click through tables. A built-in demo schema works with no
configuration.

- Pan by dragging or scrolling, and zoom with pinch or ctrl+scroll. There are also
  a minimap and fit/re-layout controls.
- Tables are laid out automatically, with primary and foreign keys marked and
  crow's-foot relationship lines. The layout fills the browser window: groups
  of related tables and unrelated tables are packed into rows sized to the
  window's shape. With columns hidden, long chains can flow top-to-bottom. Use
  the re-layout button (⟲) after resizing the window.
- **Marquee:** press **M**, or click **⬚** in the diagram controls, then drag a
  box on the canvas. When you let go, choose **Zoom to area** (fits the view to
  the box), **Group N tables** (puts the tables in the box in a new group) or
  **Select N** (selects them for the bulk actions). A table is in the box when its
  centre is. **Esc**, **Cancel** or a right-click leaves marquee mode.
- Hold **Shift** while dragging a table to keep a line straight, in any line
  style. The table snaps so its nearest line to another table has no bends:
  level for lines leaving a side, plumb for lines leaving the top or bottom.
  It still slides freely along that line. Shift can be held before or during
  the drag; release it to move freely again. (Shift+drag on empty canvas still
  draws a selection box.)
- **Tidy up diagram** (in the sidebar, or ✦ in the diagram controls) searches for
  the tidiest arrangement. For each group of linked tables it tries many
  layouts: left-to-right and top-to-bottom, three ranking methods, two spacings
  and several table orders. It keeps the one with the fewest crossing lines,
  then the fewest lines running over other tables, then the shortest lines.
  Tables in a group are kept together, so no other table lands inside the
  group's box. Lineage lines count too while they are shown. In a saved model the new
  arrangement is saved like any move.
- Hover or select a table to highlight its relationships. The details panel lists
  its columns, the tables it references and the tables that reference it.
- You can show all columns, keys only, or table names only.
- **Three model levels**, switchable at any time:
  - **Physical:** tables, columns and database types exactly as stored.
  - **Logical:** business names (`order_items` → *Order Item*, `customer_id`
    → *Customer ID*), keys and cardinality. Data types are physical, so the
    logical view leaves them out, on the diagram and in the details panel
    (hover an attribute for its column name). The details panel shows the
    attributes, keys, foreign keys and code sets, and leaves out what belongs
    to the physical model: the table's full name, DDL, derived columns,
    packages, sample data, profiling, data quality and star schema.
  - **Conceptual:** entities and relationships only. Pure junction tables
    (whose primary key is made up of foreign keys to exactly two other tables)
    collapse into many-to-many relationships. The details panel keeps the
    entity's status, description, owner, tags, group and relationships, and
    leaves out attributes and code sets as well.

  **Each level can have its own layout.** The physical layout is the base.
  The logical and conceptual views use it until you arrange tables in them:
  moving a table, **Tidy up diagram**, tidying a group or re-layout (⟲). From
  then on that view has its own layout. Tidying or moving tables there leaves
  the other views as they were, and changes in the physical view no longer
  reach it. Under the level buttons, a line says which layout the view uses.
  **Use the physical layout** puts a view back on the physical one. Each view's
  own layout is saved and exported with the data model.

  Switching level keeps every layout: tables stay where you put them and the
  view doesn't move. The same goes for changing the columns shown, turning
  inferred relationships on or off, and the schema reloading. A junction table
  hidden in the conceptual view comes back in its place, and is saved there.
  Only re-layout (⟲, for the view on screen), closing the model, starting a
  blank one or opening another schema lay the tables out afresh.
- A composite primary key's columns are numbered **PK1**, **PK2**… in the
  order the key is declared (column order when the source doesn't say); a
  single-column key is just **PK**.
- Cardinality comes from the keys at every level. A nullable foreign key is an
  optional relationship (○), and a foreign key that is also the child's
  primary key is one-to-one.
- Optional **relationship inference** from column names (`customer_id` →
  `customers.id`). Unity Catalog foreign keys are informational and often not
  declared, so this helps there. Inferred links are drawn dashed.
- Tables referenced from outside the selected schema appear as dashed "REF" nodes.
- **Connector lines** in **⚙ Settings** draws relationships right-angled, curved or
  straight. The choice is remembered in your browser.
- The **scroll wheel** zooms the diagram in and out at the pointer; drag an
  empty part of the diagram to pan. **Scroll wheel: Pan** in **⚙ Settings** makes
  the wheel pan instead (handy on a trackpad). The choice is remembered in your
  browser.
- **Esc** closes one thing at a time, the most recently opened: a dialog, the
  line or group editor, the right-click menu, then a lineage focus.
- A table's details panel has a search box above its columns (attributes in
  the logical view) that filters them by name, business name, data type (in
  the physical view) or comment.
- **Edit data types and keys in the columns list** (physical view). Click a
  column's data type to pick another from the platform's types (the same picker
  as the glossary). Click **PK** to put a column in the primary key or take it
  out; the key toggles show when you hover a row. Click **FK** on a column
  that isn't a foreign key yet to define one from it (see *Define a foreign
  key* below); click a defined key's **FK** to remove it. Foreign keys the
  source declares can't be removed here.
  - A proposed entity's column changes in the entity itself.
  - For a table from the schema, the change is kept in the data model and the
    source isn't changed. Changed types are shown in purple, on the diagram
    too, with what the source says on hover. A changed key has a purple
    outline. Setting a column back to what the source says clears the change.
  - A changed primary key decides cardinality like a declared one.
  - **Generate DDL** lists the changes as `ALTER TABLE` statements under
    *Changes to existing tables made in the data model*: `ALTER COLUMN …
    TYPE`, and dropping and re-adding the primary key. On Unity Catalog, it
    first sets the new key columns `NOT NULL`, and notes that Delta changes a
    type in place only to widen it.
  - Data types of existing tables can also be changed on the glossary page.
- **Sample data** in the details panel shows a table's first 20 rows when you
  choose **Show sample rows**. Columns that look like personal data (by name or
  by their values, as in profiling) are masked on the server and marked
  **PII**; long text is shortened. Unity Catalog tables are read through the
  SQL warehouse, so this needs one, like profiling. The demo schema has no
  data, so it shows a few made-up rows, labelled as such.

## Sidebar: Actions and Settings

The top of the sidebar has two buttons:

- **⚙ Settings** chooses the **Source** (Unity Catalog, Lakebase or Demo), the
  **Catalog** and **Schema**, the **Connector lines** (right-angled, curved or
  straight) and what the **Scroll wheel** does. Choices apply
  as you make them.
- **Actions ▾** holds everything you do with a data model:
  - **Data model:** + New blank model, Open a data model…, Save as…,
    Rename…, History…, Close model
  - **Generate:** Generate DDL, Profile data
  - **Import and export:** Import JSON…, Export JSON, Import SSIS (.dtsx)…,
    Import SSAS model…
  - **Delete model…**, for the model's creator or a data steward

  Items that don't apply yet are greyed out or hidden; arrow keys move
  through the menu and Esc closes it.

## Data models and proposed entities

**+ New blank model** in the **Actions** menu starts a data model that isn't
tied to any schema: an empty canvas for designing from scratch. Propose
entities on it (right-click the canvas, **+ Propose entity**, **Import SSIS
(.dtsx)**, **Import SSAS model** or **Import JSON**) and save it like any other model; it is listed
under *Blank models*. It uses Unity Catalog (Spark SQL) types and DDL. Choosing
a schema in Settings doesn't replace a blank canvas; use **Show … on the
canvas** for that. Tables from a schema can't be added to a blank model.

**Open a data model…** in the **Actions** menu lists every saved model, grouped
by source and schema (the one on screen first), with a search box. Choosing one
moves to its schema and opens it there, so you don't have to find the schema
first.

You can design new tables on top of a schema's ERD and save the result as a
**data model**:

1. **Right-click an empty part of the diagram** and choose **Propose new
   entity here**, or use **+ Propose entity** in the sidebar's **Data model**
   section. A starter entity appears on the canvas, where you clicked or in the
   free space nearest the middle of the screen, and the entity itself becomes
   an editable form. Everything is edited right there on the diagram:
   - **The header:** the table name, with a description line under it.
   - **Each column:** its name and data type, then the **PK** and **REQ**
     (required, `NOT NULL`) toggles. Type suggestions match the source, e.g.
     `STRING`/`BIGINT` for Unity Catalog and `text`/`bigint` for Lakebase.
   - **The reference line:** what the column points at. That can be the key of
     an existing table, another proposed entity, or the entity itself (e.g.
     `parent_id`). Picking one fills in the column's name and type. When
     Unity Catalog is connected, **Unity Catalog table…** picks a catalog,
     schema, table and column from anywhere in Unity Catalog, so one entity can
     reference tables from several schemas. On **Done**, a referenced table
     that isn't on the diagram yet is added to the model, drawn with its
     relationship. This works in Unity Catalog, Lakebase and blank models. In
     Lakebase DDL the foreign key is written as a comment, since Postgres can't
     reference a Unity Catalog table.
   - **The column buttons:** ✎ adds a column description, ↑ ↓ reorder the
     column, and × removes it.
   - **+ Add column**, or **Enter** in a column name, adds the next column.

   **Done** (Ctrl+Enter) keeps the entity. **Discard** (Esc) takes a new
   entity off the canvas again.
2. Proposed entities are drawn in purple with a dashed border and a
   *proposed* badge, and their relationships are dashed purple lines. They
   work at the logical and conceptual levels too, with cardinality from their
   keys. **Double-click** one, or right-click it and choose **Edit**, to edit
   it in place again (renaming it updates references to it). Right-click
   **Remove from model** deletes it.
3. **Draw and edit relationships.** Hover over a table to show its
   connection points, then drag from one table (its header or a column row) to
   another. That draws a relationship with no cardinality yet (a plain line)
   and opens its editor to set it. Lines join whichever sides of the two tables
   face each other (top, right, bottom or left) and follow the tables when you
   drag them; from the left or right they meet the key column's row when it is
   shown.
   **Drag either end of a line** to another connection point to pin it there
   (it stays when the tables move). A drawn relationship can also be dropped
   on another table; one that comes from the keys stays between its tables.
   Ends snap to the fixed connection points (the middle of the top and bottom,
   the header and the column rows). **Hold Alt** (Option on a Mac) while
   dropping an end, or while finishing a new line, to skip the snap: the end
   stays exactly where you let go along the table's edge.
   **Reset connection points** in the line's editor lets both ends choose
   their sides again. Pinned points are saved with the data model. **Click any relationship line** to edit it. While its editor is open the line is selected: drawn bold in the accent colour above the rest, with its key columns highlighted, while every other line fades. The editor has:
   - **Both ends:** each end is exactly one, zero or one, one or many, or zero
     or many, as read in sentences: "Each *asset spec* has *zero or one*
     *class structure*" and "Each *class structure* has *one or many* *asset
     spec*". The crow's foot markers follow. An end can also be
     **unspecified**, which draws no marker there, or **an arrow**, a plain
     arrowhead that shows direction without cardinality. **No cardinality**
     clears both ends, leaving a plain line; **Arrow →** draws a plain arrow
     from the first table to the second, and **Reverse ⇄** swaps the two ends
     (an arrow then points the other way, a crow's foot moves to the other
     table).
   - **Line text**, such as *is classified by*, replaces the text on the line.
     It is always shown, not only when the line is hovered or selected.
   - **Delete relationship** removes a drawn relationship. **Reset to keys**
     makes an existing relationship take its cardinality from the keys again.

   Drawn relationships and edited cardinalities are drawn in purple. They are
   part of the data model, saved with it, and never change the source schema.
   Generated DDL lists drawn relationships as comments, not as keys.

   **Define a foreign key** on any table, from the schema or proposed:
   - In a table's details panel, under **References**, choose **+ Add foreign
     key**, then the table it references. Each of that table's primary key
     columns is paired with a column of this one, guessed from the names
     (`customer_id` for `customers.id`); change any of them. A table without a
     primary key asks which column is referenced. A column whose type differs
     from the key's is flagged, but allowed.
   - Or click the faint **FK** on a column in the columns list: the form opens
     with that column already chosen.
   - Or draw a line between the two tables and choose **Make foreign key…** in
     its editor. **Swap ⇄** puts the key in the other table. The line keeps its
     connection points and line text.

   The columns get an **FK** badge, and the line takes its cardinality from the
   keys like a declared foreign key (a nullable key is optional). It is drawn in
   purple and marked *defined* in the details panel, with **Remove**; the line's
   editor has **Remove foreign key**. A defined key replaces a relationship
   inference guessed for the same columns. One the source already declares is
   left to the source. Defined keys are saved with the data model and
   never change the source. **Generate DDL** declares them as
   `ALTER TABLE … ADD CONSTRAINT … FOREIGN KEY`: a proposed entity's with its
   tables, and those on existing tables in a section of their own. A key that
   doesn't reference the other table's primary key is written commented, with
   the reason.
4. **Select several tables** with Ctrl, Cmd or Shift-click (on the diagram
   or in the table list), or hold Shift and drag a box around them. Dragging
   one moves them all. A bar above the diagram can add a tag to all of them or
   remove them all from the model; **Clear** or a click on an empty part of the
   diagram deselects them.
5. **Group tables in containers.** Select several tables and choose **Group**
   in the bar above the diagram, or pick a group (or **New group…**) in a
   table's details panel. A group is drawn as a labelled, coloured box around
   its tables. **Drag the box's header** to move all its tables together;
   moving a table resizes the box. Click the header to rename the group,
   change its colour or **Ungroup** it (the tables stay). A table is in at most
   one group, and groups are saved with the data model. The box is the
   rectangle around its tables, so a table that is not in the group can sit
   inside it; drag it out of the way if that is confusing.

   **Tidy a group:** hover a group's header and click **✦ Tidy**, or click the
   header and choose **Tidy group**. Its tables are rearranged close together,
   where the group is: its top-left corner stays put, and tables outside the
   group don't move. The arrangement chosen has, in order of priority:
   - the fewest crossing lines and lines passing over tables, counting lines to
     tables outside the group (which end up on the side facing them) and
     lineage lines while they're shown;
   - room between tables for the lines' labels;
   - short lines, and the least space, clear of neighbouring tables.

   The search tries layered and grid arrangements, then swaps tables to
   improve on them. It takes up to about a second and a half for a large
   group. If nothing better is found, the group is left as it is, and a
   notice says so.
6. **Leave tables out.** Right-click an existing table, or open its details
   panel, and choose **Remove from model** to leave it out of this data model,
   along with its relationships. Only the model changes: the table and its data
   are not touched. Removed tables are listed under **Removed from model** in
   the sidebar (with a search box; **Restore these** brings back just the
   matches), where **Restore** puts them back with their position, star
   schema settings and drawn relationships. Tables added from other schemas
   and proposed entities are listed there too when removed. A proposed entity
   comes back with its columns, description, owner, tags, code sets, derived
   columns and glossary entry. References to it from other entities are
   removed with it and don't come back.
7. **Entity status.** Every entity carries a status badge in its header:
   **In Draft** (the default), **In Review**, **Approved** or **To be
   Removed**. Change it with the **Status** buttons at the top of the details
   panel, from the table's right-click menu, or for several tables at once
   with **Set status…** in the bar that appears when you select more than one.
   An entity marked To be Removed is struck through and dimmed but stays on
   the diagram. The status is saved with the data model, never written to the
   source, and searching the table list for a status (e.g. `In Review`) finds
   the entities that have it. Tables from outside the schema (the dashed REF
   nodes) have no status.
8. **Describe entities.** Each entity's details panel has a **Description and
   notes** section: a business name, a description, an owner, tags and
   free-form notes. The **business name** replaces the generated name
   (`order_items` → *Order Item*) in the logical and conceptual views, the
   table list and relationship labels; in the conceptual view you can also
   double-click an entity's name to propose one. Clear it to go back to the
   generated name. The physical view keeps the table names. A renamed entity
   also shows its table name in small type under the business name (and in
   the table list and details panel), for reference. They
   are saved with the data model and never written to the source. For a
   proposed entity the description is also its comment in generated DDL. A ✎
   on the diagram marks an entity with notes (hover it to read them), and the
   table search also matches descriptions, owners, tags and notes.
9. **Derived columns.** A column computed from others, such as
   `COALESCE(customer.mobile_phone, customer.home_phone)`, can be marked as
   derived: **+ Mark a column as derived** under **Derived columns** in its
   table's details panel, with the rule and the columns it reads
   (`table.column, ...`). It shows an italic name and an **ƒx** badge on the
   diagram (the rule on hover); the details panel lists each rule with links to
   its source tables. **Lineage lines**, dotted and purple with an arrow, run
   from each source column to the column derived from it, meeting the column
   rows when they are shown; selecting either table highlights them with the
   rule, and clicking one opens the derived table's details. They aren't
   relationships (no cardinality, not counted or reconnectable); untick **Show
   derived-column lineage** in the sidebar to hide them.
   **Focus on one derived column** by clicking its **ƒx** badge on the
   diagram, a lineage line, or **Focus lineage** in the details panel: the
   diagram dims everything except that column's derivation chain, upstream
   (its sources, and theirs when those are derived too) and downstream
   (columns derived from it), highlights the columns in it and zooms to fit.
   A bar at the bottom lists each step with its rule; **Show everything**,
   Esc or a click on an empty part of the diagram ends the focus. Derivations are saved with the data model and follow
   renames. Importing an SSIS package fills them in: a destination column filled
   from an expression in a source query (`COALESCE(...) AS x`, `x = ...`) or from
   a Derived Column component is marked with that expression, traced back to
   its source columns, and the columns the expression reads are added to their
   own tables (not the expression).
10. **Browse other schemas.** Once a data model is in use (it has changes or
   is saved), the Catalog and Schema in **⚙ Settings** only change the table list in the
   sidebar: the canvas keeps the data model. While you browse another schema,
   **+ Add** puts one of its tables into the model, next to the tables already
   there and with the relationships between them. The table is shown with its
   schema name. **Remove from model** takes it out again. **Show … on the
   canvas** draws the schema you are browsing instead, asking first if there
   are unsaved changes. With no data model in use, the canvas follows the
   Settings as before. Tables can only be added from the model's own source
   (Unity Catalog or Lakebase).
11. **Save as…** stores the model in Lakebase with a name and description:
   the proposed entities, drawn relationships, cardinalities, the tables left
   out or added from other schemas, entity descriptions and notes, groups,
   derived columns, and where every table sits on the diagram. There is no
   Save button: after the first **Save as…** every change saves
   automatically. Dragging tables or re-running the layout counts as a change.

   **Renaming a model:** click the open model's name in the Data model panel
   to rename it in place (Enter keeps it, Esc cancels). **Actions → Rename…**
   changes the name and description together.
   - Only the name and description change: there's no new version or History
     entry, and unsaved edits on the diagram stay unsaved.
   - A rename doesn't conflict with saves others have made since you opened
     the model. Your next save still checks for them.
   - Names are unique per schema (and among blank models). A taken name is
     refused with a message.

   **Auto-save** (always on) saves a saved model about
   two seconds after your last change; the status shows *saving…* and then
   *auto-saved* with the time. A new model needs one **Save as…** first, to
   give it a name. Each auto-save gets a new version number, but a run of
   auto-saves by the same person within 30 minutes is kept as one entry in
   **History** (marked *auto-saved*). If someone else saved the model after
   you opened it, auto-save stops and says so instead of overwriting their
   work; **Try again** resumes it.

### Import from an SSIS package (.dtsx)

**Import SSIS (.dtsx)** in the **Data model** panel reads an SSIS package and
proposes the entities and relationships it implies. The file is read in your
browser; nothing is uploaded. It looks at:

- **Data flows:** OLE DB and ADO.NET sources and destinations (a table, or a
  SQL command whose select list is traced back to its tables), with their
  columns and SSIS data types, and **Lookups** (the reference table, its join
  columns and the columns copied into the flow).
- **SQL** in Execute SQL tasks and in source and lookup commands:
  `CREATE TABLE` (columns, primary and foreign keys) and `JOIN ... ON a.x = b.y`.

Relationships come from foreign keys, from Lookups (a destination column filled
from a lookup's reference column refers to that table; otherwise the lookup's
join columns are used) and from SQL joins (a join on several columns becomes one
relationship). A table without a declared key gets one when exactly one column
is named like it (`id`, `<table>_id`, `<table>Key`, `<table>Num`...). Types are
converted for the source: Postgres for Lakebase, Spark SQL for Unity Catalog.

A review dialog lists what was found and where in the package it came from.
Tick the entities and relationships to add. Tables already in the schema are
reused rather than proposed again. A relationship from a new entity becomes a
foreign key on its column; one from an existing table, or to a column the target
doesn't have, is added as a drawn many-to-one relationship. Merge joins, tables
named in variables and file sources aren't analysed; the dialog notes them.
After **Add**, the new entities are placed below the tables already on the
diagram, which stay where they are. The canvas then zooms to the new entities.

**Package source.** The import also shows what the package contains, on a
**Package source** tab and, after **Add**, in its own dialog:

- **Queries and tables:** source SQL commands (or the table or view a source
  reads), lookup queries, Execute SQL statements and destination tables, each
  with its task, component and connection. A statement held in a variable shows
  the variable's value and expression; one read from a file at run time is
  noted; a property expression that replaces it at run time is shown with it.
- **Connections:** name, type, server, database and provider or file (the full
  connection string on hover, passwords masked).
- **Variables** (value and expression), **property expressions**, and
  **scripts**: the C# or VB source of script tasks and script components.
  Packages saved before SSIS 2012 store only compiled script code, which can't
  be shown.

**Copy** copies one statement; **Download all as .sql** saves every statement in
one file, each headed by a comment saying where it came from. The source is kept
with the data model (up to 200 packages; saves send each source once, then refer to it), so it is there after saving and
reopening: the **Package and model source** links in the Data model panel open it again, and
**Remove from model** drops it. **Keep the package source only** keeps it without
adding entities. A package encrypted as a whole (*Encrypt all with password/user
key*) can't be read; the import says so.

**Business glossary.** **Glossary** in the top bar opens the glossary as its own
screen, edited like Notion. (The **Glossary** button in a table's details panel,
or **Open glossary** in an entity's right-click menu, opens the same screen at
that entity.)

- **Sidebar:** every entity on the diagram, searchable, with a bar showing how
  many of its attributes have a business definition. A coloured dot before the
  name shows the entity's status: grey *In Draft*, amber *In Review*, green
  *Approved* or red *To be Removed*. Hover the dot for the status and what it
  means. Tables from other schemas have no dot. To change an entity's status,
  open its page and click **Status**: pick one of the four, with the mouse or
  **↑**/**↓** and **Enter**. It changes on the diagram too. **Overview** lists all the
  entities with their definitions and coverage.
- **An entity's page:** its title, then properties (status, attribute count,
  coverage), then its **Business definition** and **Notes**
  (the entity's Description and Notes) as blocks, then its **Attributes** as a
  table. **Show on diagram** goes back to the diagram with the table selected.
  **Export CSV** writes the entry with one row per attribute.
- **Blocks:** click anywhere to type. Type **/** for the block menu (text,
  headings, bulleted, numbered and to-do lists, quote, code, divider), or use
  Markdown shortcuts at the start of a line: `# `, `## `, `### `, `- `, `1. `,
  `[] `, `> `, ` ``` `, `---`.
  - **Enter** starts a new block and **Shift+Enter** a new line. Enter on an
    empty list item ends the list.
  - **Backspace** at the start of a block turns it back into text, or joins it
    to the block above. **↑**/**↓** move between blocks.
  - **⌘/Ctrl+B**, **I**, **E** and **Shift+X** make the selection bold, italic,
    code or struck through; `[text](https://…)` makes a link.
  - Hover a block for **+** (add a block below) and **⋮⋮**. Drag ⋮⋮ to move the
    block, or click it to turn the block into another kind, duplicate it, move
    it or delete it.

  Blocks are saved as Markdown when you click away. Plain text written earlier
  reads as it did.
- **The attributes table:** click a cell to edit it in place. Text cells save on
  **Enter** (Shift+Enter for a new line) or when you click away; **Esc**
  cancels. Attribute type, derivation type and lookup table are selects with
  coloured options: search, pick, type a new option to create it, or clear it.
  Filter the table with **No definition** or the search box.
- **Choosing the table's columns:** **Properties** lists every column the
  table can show. Switch each on or off, or use **Show all** / **Hide all**. The
  attribute itself is always shown, and Derivation rule and Notes start hidden.
  The choice applies to every entity's table and is kept in this browser.
- **Full width and column widths:** the **Full width** switch in the top-right
  corner lets the glossary page (overview and entity pages: title, properties,
  definition and tables) use all the width next to the sidebar instead of the
  reading width. Drag the edge of any column header to resize
  that column (or focus the edge and use the arrow keys); the table then scrolls
  sideways if it's wider than the window. **Reset widths**, or double-clicking
  a column edge, lets the columns size themselves again. Both choices apply to
  every entity and are kept in this browser.
- **An attribute's page:** click an attribute's name (or **Open**, shown on
  hover) to open it in a side peek. It has the attribute's properties (data
  type, attribute type, derivation type, authoritative source, lookup
  table, default rule, derivation rule), then its business
  definition and notes as blocks. **↑**/**↓** step through the attributes;
  **Esc** or **⇥** closes the peek.
- **Renaming an attribute:** in a proposed entity, click the attribute's title
  in its peek (in the physical view), or its **Column name** property. The new
  name carries through:
  - other tables' foreign keys, and drawn relationships with their cardinality
    and connection points;
  - star schema keys, derivations (its own and those it's a source of), and
    its glossary entry;
  - the generated DDL.

  A name the entity already has, or one that isn't a valid column name, is
  refused. Columns of tables from the schema keep their names.
- **Renaming an entity:** click the page title to rename it (Enter or click
  away to keep it, Esc to cancel).
  - In the physical view, a proposed entity's title is its table name. Renaming
    it carries the new name through its relationships, layout, groups,
    derivations and glossary, and the generated DDL. A name already used in the
    schema is refused.
  - In the logical and conceptual views, and for tables from the schema, the
    title is the **Business name**, which those views show as the entity's
    label. Tables from the schema keep their table name, since that comes from
    the source.
  - The **Table name** and **Business name** properties can also be edited.
- **Drag to fill:** hover a cell in the attributes table and a blue dot shows
  in its corner. Drag it up or down to copy the cell's value into the cells you
  pass over, as in Coda or a spreadsheet; they're outlined as you go, and the
  page scrolls when you reach its edge. **Esc** while dragging cancels. A
  notice says how many cells were filled, with **Undo** (set values come back,
  and inferred ones show again). It works in every editable column, data type
  included (see below), but not on read-only entities.
- **Data types:** data types can be changed from the attributes table or the
  attribute's peek. A proposed entity's change in the entity; a table from
  the schema's are kept in the data model (see *Edit data types and keys*
  above). The picker lists only types
  Databricks SQL supports, grouped as:
  - Numeric: `BIGINT`, `INT`, `SMALLINT`, `TINYINT`, `DECIMAL(p,s)`, `DOUBLE`,
    `FLOAT`.
  - Text: `STRING`, `VARCHAR(n)`, `CHAR(n)`.
  - Date and time: `DATE`, `TIMESTAMP`, `TIMESTAMP_NTZ`.
  - Other: `BOOLEAN`, `BINARY`, `VARIANT`.
  - Complex: `ARRAY<…>`, `MAP<…, …>`, `STRUCT<…>`.

  Types that take sizes open a small form (precision and scale, length, element
  type, key and value types, or fields) with a preview. You can also type a type
  such as `DECIMAL(18,2)` or `array<string>`. It is checked (for example
  `DECIMAL` precision is 1–38 and the scale is no more than the precision),
  written the standard way, and other databases' types such as `NVARCHAR` are
  refused. Lakebase models list PostgreSQL types instead.

  The diagram's entity editor checks types the same way. Columns of tables from
  the schema keep the source's types.

Blank fields show what the model suggests, in grey italics. Set your own to replace it:

| Field | Taken from |
| --- | --- |
| Business definition | The column comment |
| Authoritative source | A derivation's source columns, or else the table's schema |
| Attribute type | The ISO 11179 representation term the data type, keys and name suggest (see below) |
| Derivation type | Derived - Filtered Subtype, Lookup or Direct Mapping |
| Derivation rule | The derivation's rule |
| Lookup table | The table a foreign key points to, else the code set the attribute is linked to |

**Attribute types** are ISO/IEC 11179 representation terms: what kind of value
an attribute holds. Blank ones are suggested from the data type, keys and the
column name's last word (its class word, such as `_id`, `_code` or `_amt`).

| Attribute type | Holds | Suggested for |
| --- | --- | --- |
| Identifier | A value that identifies one thing | Keys (foreign keys hold their parent's identifier), `_id`, `_key`, UUIDs |
| Code | A value from a fixed list | `_code`, `_cd`, `_type`, `_status`, `class`, `subclass`, `category` |
| Name | What something is called | `_name`, `_title`, `_label` |
| Text | Free text | Other text columns |
| Indicator | Yes or no | Booleans, `is_…`, `has_…`, `_flag`, `_ind` |
| Amount | Money | Numbers ending `_amount`, `_amt`, `_price`, `_cost`, `_total`, `_balance` |
| Quantity | A count of things | Numbers ending `_qty`, `_quantity`, `_count` |
| Number | A number that isn't a measurement, or a reference number | `_number`, `_no`, `_nbr`, other whole numbers |
| Measure | A measurement | Other decimal numbers |
| Rate | A ratio between two things | `_rate`, `_ratio` |
| Percent | A percentage | `_pct`, `_percent` |
| Date, Time, Date Time | When | `DATE`, `TIME`/`INTERVAL`, `TIMESTAMP` columns |
| Binary Object | Files, images and other bytes | `BINARY` columns |

Types chosen before these terms are shown with the new names: Foreign key as
Identifier, Descriptive as Text, Flag as Indicator and Date/time as Date Time.

Some fields are stored elsewhere in the model, so each is kept in one place only:

- A proposed entity's attribute definition is the column's DDL comment.
- A derived column's rule is its derivation rule; edits in either place change
  the same value.

The glossary is saved with the data model, and the source isn't changed. With no
schema or data model in use, or for a table from another schema, the page is
read-only and says why.

**Trace an entity back to its packages.** Select a table: the details panel's
**Packages and models** section lists every imported package (or SSAS model) that touches it, and how:
**creates** (CREATE TABLE), **writes** (a data flow destination, or INSERT,
UPDATE, MERGE, DELETE, TRUNCATE or SELECT … INTO), **reads** (a source or a
FROM/JOIN) or **looks up** (a Lookup). Each use names the task or data-flow
component. Packages that create or write the table come first. Click a package
or a use to open the package source at those queries, highlighted, with the
other queries hidden until **Show all**.

Tables are matched by name, so a staging copy in another schema matches too. The
trace shows the schema-qualified name wherever it differs, so you can tell them
apart. The trace is worked out from the kept source, so packages imported before
this feature work too.

**Convert to Databricks SQL.** In the Package source view, switch from
**Original (T-SQL)** to **Databricks SQL** to rebuild the package for Unity
Catalog with built-in rules (nothing is sent anywhere, and nothing is run):

- **Where tables land:** choose a catalog and schema for each connection. A
  source connection mapped to a catalog of its own with the schema left blank
  (e.g. `maximo` → `maximo.dbo.workorder`) matches a Lakehouse Federation
  catalog for that database; destinations default to the schema on the canvas
  when it is in Unity Catalog. New views go in a schema of your choice. The
  choices are remembered per package in your browser.
- **The script:** the Execute SQL statements, translated; a view for each source
  and lookup query; and for each destination an `INSERT INTO ... SELECT` that
  rebuilds the data flow from those views, joining the lookups as the package
  does (`LEFT JOIN`, so unmatched rows keep NULL keys) and mapping the columns
  as its lineage does. Copy it or download it as `.sql`.
- **The rules:** table names mapped; `[x]` and `"x"` to backticks; `NOLOCK` and
  other hints, `OPTION (...)`, `GO` and `SET NOCOUNT` removed; `TOP n` to
  `LIMIT n`; `GETDATE`, `ISNULL`, `LEN`, `IIF`, `NEWID`, `EOMONTH`, `DATEADD`,
  `DATEDIFF`, `DATEPART`, `CONVERT` (with date styles) and `CAST` types; `+`
  next to a string literal to `||`; `@param` to `:param`;
  `IF OBJECT_ID(...)` around `CREATE`/`DROP` to `IF [NOT] EXISTS`; and in
  `CREATE TABLE`, types, `IDENTITY` (as `BIGINT GENERATED ALWAYS AS IDENTITY`),
  primary and foreign keys (informational in Unity Catalog) and SQL Server
  options. String literals and comments are never changed.
- **Review:** what the rules can't safely convert is left as it was and flagged
  (`REVIEW` in the script, and on each statement): `UPDATE ... FROM`, `APPLY`,
  temp tables, `EXEC`, transactions, cursors, loops, `PIVOT`, `FOR XML`,
  variables, run-time SSIS expressions, columns made by Derived Column and other
  transformations, and more. Each statement also lists every change it made,
  with the original T-SQL.

Try it with `sample-data/ssis/LoadWorkOrders.dtsx`.

### Import an SSAS model and translate it to SQL

**Import SSAS model** in the **Data model** panel reads an SQL Server Analysis
Services model and proposes its tables as entities. **Generate DDL** then writes
the SQL (`CREATE TABLE`, primary and foreign keys) for Unity Catalog or
Lakebase. The files are read in the browser; nothing is uploaded. It reads:

- **Tabular** — a `.bim` file (compatibility level 1200 and later), or a TMSL
  deployment script (`createOrReplace`/`create`) as `.json`, or wrapped in a
  `.xmla`. Tables and columns with their data types (whole number → `BIGINT`,
  fixed decimal → `DECIMAL(19,4)`, date → `TIMESTAMP`, …), key columns,
  relationships (the many side gets the foreign key; inactive, one-to-one,
  many-to-many and both-way filters are noted), **calculated columns** (proposed
  as derived columns with their DAX as the rule and the columns it reads as
  sources), partition queries and Power Query (M) sources.
- **Multidimensional** — choose the Visual Studio project's folder under **Or a
  project folder**, or pick its files, or a deployed database (`.asdatabase`, or
  an XMLA `Create`/`Alter` script). From a project it reads the data source
  view (`.dsv`: tables, named queries, named calculations as derived columns,
  primary keys and relationships), dimensions (`.dim`: key attributes), cubes
  (`.cube`: measure groups, measures and granularity keys to dimensions),
  partitions (`.partitions`: partition queries and table bindings), data
  sources (`.ds`: server and database) and the database (`.database`: the
  model's name). Files are read together in any order; the `.dwproj` and other
  files are skipped, and so is the build output in `bin`/`obj` when the
  project's own files are there. UTF-8 and UTF-16 files both work. Tabular 1100/1103 `.bim` files are XML of this kind and read the
  same way.

A table with no declared key gets one from the one side of its relationships, or
from a single id-like column. Measures (DAX or MDX) and calculated members are
calculated when the model is queried, so they aren't columns: they are listed
under **Model source** with the partition and named queries (which convert to
Databricks SQL like a package's), to rewrite as views. The model source is kept
with the data model like a package's, and its tables show up when you trace an
entity back to its packages.

Try it with the project folder `sample-data/ssas/SalesOLAP`, or with
`sample-data/ssas/SalesTabular.bim`.

### Star schemas

A data model can also describe a star schema. Annotations are saved with the
model and work on existing tables as well as proposed ones; they never change
the source schema.

- **Roles.** In a table's details panel, set **Role** to *Fact*, *Dimension*
  or *Bridge*. Tables named like `dim_…`, `fact_…`/`fct_…` or `bridge_…` are
  suggested, and the sidebar's **Star schema** section can classify them all
  at once. Facts and dimensions get a **FACT**/**DIM** badge on the diagram.
- **Dimensions.** Choose the **surrogate key** (a single integer primary key
  is assumed when none is chosen), tick the **business key** column(s) from the
  source system, and pick **SCD type 1** (overwrite) or **type 2** (keep
  versions). On the diagram the keys show as **SK** and **BK**.
- **Facts.** Write the **grain**, what one row represents. It goes into the
  table comment in generated DDL.
- **Templates.** Right-click the diagram for **New dimension**, **New fact**
  or **New date dimension**:
  - a new dimension comes with a surrogate key, a business key and an SCD type
  - the date dimension has a `yyyymmdd` smart key and calendar attributes
  - a new fact references the date dimension when there is one

**Generated DDL**:
- a dimension's surrogate key becomes `GENERATED ALWAYS AS IDENTITY`; Unity
  Catalog requires `BIGINT`, and smart keys can opt out
- the business key gets a `UNIQUE` constraint in Postgres, plus the
  version start column for SCD type 2; Unity Catalog doesn't enforce unique
  constraints, so there it is noted as a comment

**Checks.** The sidebar lists issues for the whole model, and the details panel
lists each table's own. Tables with errors or warnings show a count on the
diagram. Click a table name in the list to go to it.

| Severity | Rule |
| --- | --- |
| Error | Dimension without a surrogate key *(fix: add one; the old key becomes the business key)* |
| Error | SCD type 2 dimension without effective-from, effective-to and current-flag columns *(fix: add them)* |
| Error | Dimension that references a fact |
| Error | Fact that references no dimension |
| Error | Fact that joins a dimension on something other than its surrogate key |
| Warning | Surrogate key that isn't the only primary key, or isn't an integer |
| Warning | Dimension without a business key, or with a nullable one *(fix: make required)* |
| Warning | Nullable fact foreign key: use an "unknown" member row instead *(fix: make required)* |
| Warning | Fact key type that differs from the dimension's surrogate key |
| Warning | Fact joined directly to another fact |
| Warning | Fact without a declared grain |
| Warning | Bridge linking fewer than two tables |
| Warning | Role that contradicts the table's name |
| Note | Snowflaked dimension (references another dimension) |
| Note | Dimension no fact uses |
| Note | Fact without numeric measures (fine for a factless fact) |

Fixes change proposed tables only; for existing tables the checks explain
what to change at the source.

Each model belongs to one schema. The **Data model** list shows that schema's
saved models; opening one restores its entities and layout. Several people can
work on the same model: a save is refused (with who saved in between) if the
model changed since you opened it, so nobody's work is silently overwritten.
**History** lists every version and can restore an earlier one as unsaved
changes. **Export JSON** downloads the model, which also works without
Lakebase. **Import JSON** opens an exported model as unsaved changes. If it was
made for another schema or source (say Lakebase `water_star`, imported into
Unity Catalog `main.water_star`), its tables are moved onto the open schema. Only the model's creator or a data steward can delete it.

**Generate DDL** (**Actions** menu, or **DDL** on one selected entity) writes the
`CREATE TABLE` script for the proposed entities, to copy or download as
`.sql`. The dialect follows the source:

- **Lakebase:** Postgres, with `"schema"."table"` names and `COMMENT ON` statements.
- **Unity Catalog (and the demo):** Databricks SQL, with
  `` `catalog`.`schema`.`table` `` names and inline `COMMENT`s. Foreign keys
  there are informational and not enforced.

Tables are created first with their primary keys, then foreign keys are added
with `ALTER TABLE`, so entities can reference each other in any order.
Both dialects require a foreign key to point at the parent's primary key. A
reference to any other column is written out commented, with the reason. The
app never runs the script: run it with an identity that can create tables in
the schema. `IF NOT EXISTS` can be switched off.

Proposals never change the source schema. When a table with a proposed
entity's name appears in the schema (it has been built), the real table is
shown instead and the sidebar offers to remove the proposal. References to
tables that have gone are listed as a warning.

## Categorical fields, reference data and master data

**Detect categorical fields.** *Detect categorical fields* (sidebar, or per
table in the details panel) samples up to 10,000 rows of each table. It flags
columns with few distinct values relative to their rows, such as `STATUS`,
`ASSETTYPE`, `SITEID` or Y/N flags, and shows each one's top values; flagged
columns get a purple **CAT** badge in the diagram. Keys, foreign keys,
mostly-unique text, amounts, coordinates and dates are skipped. Names like
*status*, *type* and *code* raise confidence. Lakebase tables are profiled
directly; Unity Catalog tables need a SQL warehouse (see below). The limit on
distinct values is 50, configurable with `ERD_CATEGORICAL_MAX_DISTINCT`.

**Detect personal data (PII).** The same profiling pass (**Actions → Profile
data**) flags columns holding personal data with a red **PII** badge. It uses
two kinds of evidence:

- **Column name:** `email`, `first_name`, `mobile`, `dob`, `tfn`/`ssn`/
  `passport`/`medicare`, `credit_card`/`bsb`/`bank_account`, `password`,
  `gender`, `address`, and audit columns such as `created_by`/`CHANGEBY`.
- **Sampled values** (up to 100 per text column): email addresses, phone
  numbers, card numbers that pass the Luhn check, IP/MAC addresses, IBANs, US
  SSNs and formatted AU TFNs (with checksum). A column named `contact` that
  holds email addresses is still caught.
- **Free text** (notes, comments): values are scanned for embedded email
  addresses, phone numbers, card numbers and "DOB …" mentions. The finding
  only says what kind of data was found, with no examples.

Each finding has a type, a **sensitivity** and a **confidence**. High
sensitivity covers IDs, financial data, credentials, birth dates and special
categories. Medium covers contact details, names and user IDs. Low covers
location. Coordinates and postcodes are only flagged in tables that also hold
direct personal details, so asset and site locations aren't. Values from PII
columns are **masked on the server** (`j•••@example.com`, `•••• 1111`) in the
profile, in categorical top values and in the distinct-values endpoint, and
PII columns aren't offered as code sets. Detection is a heuristic aid, not a
compliance guarantee: review the results.

**Data quality checks.** In a table's details panel, **Data quality →
Suggest rules** profiles the table and proposes checks. Each comes with the
reason it was suggested:

| Rule | Suggested when |
| --- | --- |
| Unique | Primary keys, and identifier-like columns (`*_NO`, `*_ID`, email) that are at least 90% distinct, so the repeats get caught |
| Not null | Primary keys, and columns at least 95% filled. Blanks and tokens like `N/A`, `NULL` and `-` count as missing |
| Allowed values | Categorical columns. Values come from the linked code set, the approved code mappings, or the dominant values. In a clean list every value stays allowed; in a dirty one, spelling variants fold into the main spelling (`S.A.`, `sa` → `SA`) and the variants fail |
| Format | The dominant value shape (`AA9999999`, `99/99/9999`, `999-999`) for structured columns, plus email and Australian phone formats for detected PII |
| Not in the future | Date columns for past events (birth, created, install, connect, …) |
| References | Declared foreign keys: the value must exist in the parent table. This is useful for Unity Catalog, where keys aren't enforced |

You pick which suggestions to add, then **Run checks**. Each rule shows its pass
rate, failing row count and most common failing values (masked for PII). Rules
other than not null judge present values only. The table gets an overall score,
also shown as a **DQ %** badge on the diagram. Rules and their latest results are
stored in `refdata.dq_rule` in Lakebase. Checks run directly on Lakebase, or
through the SQL warehouse for Unity Catalog tables.

On `sample-data/billing` the suggested rules catch the injected issues, for
example:

- the 10 exact duplicate rows
- duplicate account numbers and shared meters
- every non-standard `STATE`, `ACCT_TYPE` and `CONC_FLAG` value
- the 27 home phones without an area code
- the 16 bank accounts in scientific notation
- invalid and badly formatted emails
- mixed date formats

**Reference data.** Any categorical field can become a managed **code set**:
*Create code set* reads all of the column's distinct values. Review the codes,
add labels and descriptions, and submit. The **Reference data** tab lists code
sets, where codes can be added, edited, deactivated and reactivated.

**Link code sets to entities.** An attribute's values often come from a
code set, such as an order's `status` from *Order status*. To record that,
open the entity's details panel (on the diagram), go to **Reference data**,
choose **+ Link a code set**, then pick the attribute and the code set.

- **Code set names:** you can search the reference data's code sets by name,
  ignoring case. A name that isn't there yet is linked by name and shown as
  *not created yet* until a code set with that name exists. This means you can
  design reference data before it is built.
- **What it works on:** links work for tables from the schema and for proposed
  entities, and are saved with the data model. They follow renames of the
  entity or attribute, and go when a proposed entity is removed.
- **Where links show:**
  - The attribute gets a **CS** badge on the diagram, in the details panel and
    on the glossary page.
  - In the glossary, its **Lookup table** defaults to the code set and its
    **Derivation type** to *Lookup*. A foreign key's table still wins.
- **Reference data page:**
  - A code set's page lists the attributes of the open data model that use it.
    Each links back to its entity on the diagram.
  - The code set's name in the details panel opens it on the Reference data
    page.
- **Code sets created from a column:** those created from one of the table's
  columns (*Create code set* in the data profile) are listed too. **Link**
  keeps that link in the data model as well.

**Code mapping.** Other systems often use different codes for the same thing,
such as billing `A`, `act` and `Active` versus CRM `ACTIVE`. To standardise
them, use *Map to code set* on a categorical field from the other source. This
loads every distinct value with its row count and suggests a target code for
each one:

- exact match, ignoring case, spaces and punctuation (`Closed ` → CLOSED, `S.A.` → SA)
- abbreviation (`act` → ACTIVE)
- initials (`DD` → Direct Debit)
- a word of the value (`Credit Card` → CARD)
- letters in order (`CHQ` → CHEQUE)
- small typos
- missing-value tokens (`N/A`, `NULL`, `-` → *treat as missing*)
- earlier decisions for the same value in another source

Ties and anything without a match are left for you to decide, and a coverage
bar shows the share of rows mapped. The result is submitted for approval like
any other change, with a conflict check on approval. Approved mappings live in
`refdata.code_mapping`. The **Source mappings** tab of each code set lists
them, and the view `refdata.code_mapping_v` (raw value → code, label,
`maps_to_missing`) is ready for pipelines to join.

**Sync to Unity Catalog.** Reference data is managed in Lakebase, and there
are two ways to make it available in Unity Catalog.

1. **Publish as Delta tables (built in).** On the **Reference data** page, a
   steward sets a target `catalog.schema` (e.g. `main.refdata`) in the **Unity
   Catalog sync** panel, then clicks **Publish now**, or turns on *Publish
   automatically after each approved change*. The app writes three Delta
   tables through its SQL warehouse:

   | Table | Contents |
   | --- | --- |
   | `code_set` | Code sets and their source column |
   | `code_value` | Codes, labels, order and active flag, with the set name |
   | `code_mapping` | `source_system`, `source_table`, `source_column`, `source_value` → `code`, `label`, `maps_to_missing` |

   Each table is replaced in a single `CREATE OR REPLACE TABLE … AS SELECT`, so
   readers never see a half-written table. Delta history keeps every published
   version (`DESCRIBE HISTORY`, `VERSION AS OF`). Runs are serialised, logged
   in `refdata.publish_log`, and shown in the panel. The service principal
   needs these grants on the target schema:
   ```sql
   GRANT USE CATALOG ON CATALOG main TO `<sp-application-id>`;
   GRANT USE SCHEMA, CREATE TABLE, MODIFY, SELECT ON SCHEMA main.refdata TO `<sp-application-id>`;
   ```
   Standardise source codes in a notebook or pipeline:
   ```sql
   SELECT b.*, coalesce(m.code, CASE WHEN m.maps_to_missing THEN NULL ELSE 'UNMAPPED' END) AS account_status
   FROM main.billing.customer_master b
   LEFT JOIN main.refdata.code_mapping m
     ON  m.source_table = 'billing.customer_master' AND m.source_column = 'ACCT_STATUS'
     AND m.source_value = b.ACCT_STATUS;
   ```
   The defaults can also be set with `ERD_UC_REFDATA_TARGET` and
   `ERD_UC_AUTO_PUBLISH=true`.

2. **Register the Lakebase database in Unity Catalog (no copy, read-only).**
   In Catalog Explorer, create a catalog of type *Lakebase Postgres* for your
   database. The `refdata` tables and the `code_mapping_v` view can then be
   queried live from Databricks SQL. This needs a serverless SQL warehouse; see
   [Register a Lakebase database in Unity Catalog](https://docs.databricks.com/aws/en/oltp/projects/register-uc).
   Option 1 suits pipelines that want versioned Delta tables, and option 2
   suits live lookups.

**Master data.** For Lakebase tables with a primary key, *Edit master data* in
the details panel opens a row browser with search and paging. You can propose
new rows, edits and deletes. Only schemas that may be edited are browsable here
(all but the app's own store, or just those in `ERD_EDITABLE_SCHEMAS` when it's
set). For anyone who isn't a data steward, columns holding personal data are
**masked** (as in sample rows), left out of search and read-only; a table keyed
by personal data can't be edited by them at all. The same masking applies to
row values in the Approvals list and change history.

**Approval workflow.** Every change, whether to code sets, codes or master data
rows, becomes a *change request*:

1. Anyone proposes a change. It waits as **pending**, and the **Approvals** tab
   shows the field-by-field before/after.
2. A **data steward** (`ERD_STEWARDS`) approves or rejects it, with an optional
   comment. Stewards can't approve their own requests, and requesters can
   cancel theirs.
3. On approval the change is applied in the same transaction and written to the
   **change history** (audit log) with before and after images, who requested
   it and who approved it.
4. If the data changed between request and approval (someone else edited the
   row), the request is marked **failed** rather than overwriting that edit.

Everything is stored in Lakebase, in the `refdata` schema (`ERD_REFDATA_SCHEMA`),
which is created on first use:

| Table | Holds |
| --- | --- |
| `code_set` | Named code lists, optionally linked to the source column |
| `code_value` | Codes with label, description, sort order and active flag |
| `code_mapping` | Raw source values (system, table, column, value) mapped to a code, or to *missing* |
| `code_mapping_v` | View joining the mappings to set name, code and label, for pipelines |
| `setting`, `publish_log` | Unity Catalog publish settings and run history |
| `dq_rule` | Data quality rules per table, with their latest result |
| `data_model`, `data_model_version` | Saved data models (proposed entities and diagram layout per schema) and every saved version |
| `change_request` | Every proposed change, its status and review |
| `audit_log` | Every applied change with before/after JSON |

Users are identified by the email Databricks Apps forwards for the signed-in
user (`X-Forwarded-Email`). Outside Databricks Apps that header is just a
request header, so don't expose a locally run server to other people.

## Upload a CSV to a bronze table

The **Upload CSV** tab lets anyone, without writing SQL, turn a spreadsheet
export into a **bronze** Unity Catalog table: a raw copy of the file that data
engineers clean up into silver later.

1. **Choose your file:** drag a `.csv`, `.tsv` or `.txt` file onto the page (or
   browse). It is read in the browser first: the separator (comma, semicolon,
   tab or pipe) is detected, and rows are counted.
2. **Check your data:** each column gets a database-safe name (`Customer ID`
   → `customer_id`, duplicates get `_2`), with a hint of what it holds
   (number, date, yes/no, text) and example values. Any name can be changed,
   and problems such as rows with a different number of values are explained in
   plain language.
3. **Choose where to save it:** pick a catalog and schema (`bronze` is
   preselected when it exists) and a table name (suggested from the file name).
   To put the table in a new schema, choose **+ Create a new schema…** and type
   its name; it is created when the file is loaded. A catalog with no schemas
   starts in this mode with `bronze` filled in.
   If the table exists, choose to **add the rows** to it (only offered when its
   columns match) or **replace** it.

On **Load to bronze table** the file is uploaded unchanged to a landing volume,
`/Volumes/<catalog>/<schema>/landing/uploads/<date>/<load id>_<file>`, and a
SQL warehouse writes the table with `read_files()`:

- Every column is `STRING`, exactly as in the file. Columns are read by
  position, so the chosen names replace the file's header.
- Four lineage columns are added: `_source_file`, `_ingested_at`,
  `_ingested_by` (the signed-in user) and `_load_id`.
- The table gets the property `quality = bronze` and a comment naming the file
  and uploader.

The result page shows how many rows were loaded and the query for that load.


`sample-data/` has fictional data for the same water utility, for trying the
features end to end:

- `crm/`: a clean CRM customer table (1,000 rows).
- `billing/`: a legacy billing extract of the same customers, with injected
  data quality issues and a ground-truth issue list.
- `assets/`: a three-level asset hierarchy (facility → system → equipment)
  from a legacy register. The same assets were entered several times with
  different names, tags, codes and parents. It comes with the clean hierarchy
  and match keys as ground truth.
- `star/`: a star schema reporting warehouse built from the samples above:
  - three facts: meter reads, work orders and water quality results
  - eight dimensions, including an SCD type 2 customer dimension
  - surrogate keys, business keys and unknown members
  - a saved data model with the star annotations

Each folder has a README with load steps for Lakebase and Unity Catalog.

## Architecture

```
src/      React + Vite + React Flow (@xyflow/react) + dagre layout
server/   Express: serves dist/ and the /api endpoints
  databricks.js    REST client (OAuth M2M → PAT; user token if opted in)
  unityCatalog.js  /api/2.1/unity-catalog/{catalogs,schemas,tables}
  lakebase.js      pg_catalog queries for columns, PKs and FKs
  model.js         shared ERD model, relationship inference, demo data
  profile.js       categorical field detection (SQL for Postgres and Databricks SQL)
  pii.js           personal data detection (name patterns, value formats, masking)
  warehouse.js     Statement Execution API client for Unity Catalog profiling
  refdata.js       code sets, mappings, change requests, approvals and audit log (Lakebase)
  mapping.js       suggests standard codes for raw source values
  ingest.js        CSV upload to a landing volume and bronze table load
  ucpublish.js     publishes reference data to Unity Catalog as Delta tables
  dq.js            data quality rule suggestions and check SQL (Postgres and Databricks SQL)
  dqstore.js       stores data quality rules and runs them
  datamodels.js    saved data models and their versions (Lakebase)
src/lib/modelLevels.js  physical → logical → conceptual transforms
src/lib/proposals.js    proposed entities: validation, merging into the ERD, placement (shared with the server)
src/lib/ddl.js          CREATE TABLE scripts for proposed entities (Postgres or Databricks SQL)
src/lib/star.js         star schema roles, keys, templates, fixes and pattern checks
app.yaml  Databricks Apps entry point (npm run start)
```

| Endpoint | Description |
| --- | --- |
| `GET /api/config` | Which sources are configured, plus defaults |
| `GET /api/uc/catalogs`, `/api/uc/schemas?catalog=` | Unity Catalog pickers |
| `GET /api/uc/erd?catalog=&schema=&infer=true` | ERD model for a UC schema |
| `GET /api/lakebase/schemas` | Lakebase schemas |
| `GET /api/lakebase/erd?schema=&infer=true` | ERD model for a Lakebase schema |
| `GET /api/demo/erd` | Sample retail schema |
| `GET /api/{lakebase,uc}/profile?…&table=` | Categorical field profile of one table |
| `GET /api/{lakebase,uc,demo}/sample?…&table=` | First rows of a table, personal data masked |
| `GET /api/{lakebase,uc}/values?…&column=` | All distinct values of a column |
| `GET /api/lakebase/rows?schema=&table=` | A page of rows for master data editing |
| `GET /api/me` | Signed-in user and steward status |
| `GET /api/refdata/code-sets[/:id]` | Code sets and their values |
| `GET /api/refdata/changes?status=` · `POST /api/refdata/changes` | List or propose change requests |
| `POST /api/refdata/changes/:id/review` · `…/cancel` | Approve/reject (`{decision, comment}`) or cancel |
| `GET /api/refdata/code-sets/:id/mappings` · `GET /api/refdata/mappings?system=&table=` | Mappings by code set or by source table |
| `POST /api/refdata/code-sets/:id/suggest` | Suggested codes for `{values: [...]}` |
| `GET /api/refdata/publish` · `PUT …/publish/settings` · `POST /api/refdata/publish` | Unity Catalog publish status, settings and run (stewards) |
| `GET /api/dq/suggest?system=&schema=&table=` | Profile a table and suggest data quality rules |
| `GET/POST /api/dq/rules` · `DELETE /api/dq/rules/:id` | List, add or remove a table's rules |
| `POST /api/dq/run` · `GET /api/dq/summary?system=&prefix=` | Run a table's rules; scores per table |
| `GET /api/models?source=&scope=` · `GET /api/models/:id` | Saved data models for a schema (`main.sales`, `maximo`, `demo.retail`); one model with its content |
| `POST /api/models` · `PUT /api/models/:id` · `DELETE /api/models/:id` | Create (`{name, description, source, scope, content}`), save a new version (`{…, version}`; 409 if someone saved in between) or delete |
| `GET /api/models/:id/versions[/:version]` | A model's saved versions |
| `GET /api/refdata/audit` | Change history |
| `GET /api/ingest/table?catalog=&schema=&table=` | Whether an upload's target table exists, and its columns |
| `POST /api/ingest/schema` | Create a schema for uploads (`{catalog, schema}`) |
| `PUT /api/ingest/upload?catalog=&schema=&fileName=` | Store a raw CSV (request body) in the landing volume |
| `POST /api/ingest/load` | Write a stored upload to a bronze table (`{catalog, schema, table, path, loadId, columns, delimiter, header, mode}`) |

## Security notes

- **Identity** comes from the `x-forwarded-email` header that the Databricks
  Apps proxy sets for the signed-in user. Only run the server behind that proxy:
  if its port were reachable directly, anyone could claim any identity.
- **Data access** runs as the app's service principal by default, so every user
  sees what it can see. `ERD_USE_USER_TOKEN=true` makes Unity Catalog calls use
  each user's own permissions.
- **Personal data** is masked in sample rows, distinct values and data quality
  samples for everyone, and in master data rows, approvals and history for
  anyone who isn't a data steward.
- **Lakebase system schemas** (`pg_catalog`, `information_schema`, …) and the
  app's own store (`ERD_REFDATA_SCHEMA`) aren't listed or readable through the
  table endpoints.
- Responses carry `X-Content-Type-Options: nosniff`, `Referrer-Policy:
  same-origin` and a `frame-ancestors` policy that only lets the app itself and
  Databricks pages embed it.

## Deploy as a Databricks App

1. Get the code into your workspace, either through a Git folder or with the CLI:
   ```bash
   databricks sync . /Workspace/Users/<you>/edm-erd
   databricks apps create edm-erd
   databricks apps deploy edm-erd --source-code-path /Workspace/Users/<you>/edm-erd
   ```
   Databricks runs `npm install` and `npm run build`, then the `command` from
   `app.yaml`.
2. **Unity Catalog:** grant the app's service principal `USE CATALOG`,
   `USE SCHEMA` and `SELECT` (or `BROWSE`) on the schemas it should show.
   By default the app always queries Unity Catalog as this service principal.
   To make each viewer see only what they can access, enable **user
   authorization** on the app with the `catalog.catalogs:read`,
   `catalog.schemas:read` and `catalog.tables:read` scopes, and set
   `ERD_USE_USER_TOKEN=true` in `app.yaml`. Without those scopes the user's
   token is rejected with "invalid scope".
3. **Lakebase:** add a **Database** resource to the app (permission *Can
   connect and create*). Databricks injects `PGHOST`, `PGPORT`, `PGDATABASE`,
   `PGUSER` and `PGSSLMODE`, and the app uses the service principal's OAuth
   token as the Postgres password.
4. Optional defaults in `app.yaml`: `ERD_DEFAULT_SOURCE` (`uc` | `lakebase` |
   `demo`), `ERD_DEFAULT_CATALOG`, `ERD_DEFAULT_SCHEMA`.
5. **Profiling Unity Catalog tables:** add a **SQL warehouse** resource with
   permission *Can use*, such as the *Serverless Starter Warehouse*. The app
   finds it automatically: it prefers a running warehouse, then serverless,
   then one named "Starter". To pin one, set `ERD_WAREHOUSE_NAME`, or
   `DATABRICKS_WAREHOUSE_ID` via `valueFrom`. Profiling reads rows, so the service principal needs `SELECT`
   on those tables; `BROWSE` alone only covers the diagram.
6. **Reference and master data:** this needs the Lakebase resource from step 3.
   The app creates the `refdata` schema itself, using the *create* permission.
   To edit existing master tables, the service principal needs table grants:
   ```sql
   GRANT USAGE ON SCHEMA maximo TO "<sp-client-id>";
   GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA maximo TO "<sp-client-id>";
   ```
   Set `ERD_STEWARDS` to the emails of the people who approve changes.
   **Until it's set, everyone counts as a data steward**: anyone can approve
   others' changes, publish to Unity Catalog and see unmasked master data.
7. **CSV upload:** this needs the SQL warehouse from step 5. Grant the service
   principal, on each schema people upload into:
   ```sql
   GRANT USE CATALOG ON CATALOG main TO `<sp-client-id>`;
   GRANT USE SCHEMA, CREATE TABLE, CREATE VOLUME, SELECT, MODIFY
     ON SCHEMA main.bronze TO `<sp-client-id>`;
   ```
   The app creates the `landing` volume on first use. To use an existing volume
   instead, set `ERD_UPLOAD_VOLUME=catalog.schema.volume` and grant
   `READ VOLUME` and `WRITE VOLUME` on it (then `CREATE VOLUME` isn't needed).
   `ERD_BRONZE_CATALOG` and `ERD_BRONZE_SCHEMA` (default `bronze`) preselect
   the target, and `ERD_UPLOAD_MAX_MB` (default 100) caps the file size.
   To let people create schemas from the upload page, also grant
   `USE CATALOG, CREATE SCHEMA ON CATALOG main`; set
   `ERD_UPLOAD_CREATE_SCHEMA=false` to hide the option. A schema the app
   creates is owned by its service principal, which then has full rights on it.
   Tables are created as the service principal, so anyone who can open the app
   can write to those schemas: grant only the schemas meant for uploads.

To declare keys in Unity Catalog so they show up as solid relationships:

```sql
ALTER TABLE main.sales.customers ADD CONSTRAINT customers_pk PRIMARY KEY (customer_id);
ALTER TABLE main.sales.orders ADD CONSTRAINT orders_customers_fk
  FOREIGN KEY (customer_id) REFERENCES main.sales.customers;
```

## Local development

```bash
npm install
# Unity Catalog (either OAuth M2M or a personal access token)
export DATABRICKS_HOST=https://<workspace>.cloud.databricks.com
export DATABRICKS_TOKEN=<pat>
# Lakebase or any Postgres
export PGHOST=<host> PGUSER=<user> PGPASSWORD=<password-or-token> PGDATABASE=databricks_postgres
npm run dev    # API on :8000, Vite on :5173 with /api proxied
npm test       # server unit tests
```

With no environment variables set, only the demo source is enabled.
