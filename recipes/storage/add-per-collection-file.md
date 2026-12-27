---
when:
  - keep a new file or cache on disk for every indexed project
  - data of a deleted project stays in the application directory
  - a copied worktree index lacks some of the original's data
  - keep a separate small database or cache on disk for each project
  - removing a project leaves one of our files behind on disk
when_on_review:
  - the diff writes a new file or directory named after a collection
  - the diff adds a store or database with one instance per collection
  - the diff changes how a per-collection store is cloned or removed
what:
  Give every per-collection store a CollectionArtifact and list it in
  CollectionFootprintFactory#build, so that clone, purge and teardown handle it
tags: [footprint, storage]
paths:
  - "src/core/domains/maintenance/footprint/**"
  - "src/core/adapters/duckdb/**"
  - "src/core/adapters/filesystem/**"
---

# A new per-collection store

1. Add a class under `src/core/domains/maintenance/footprint/` implementing
   `CollectionArtifact` (`artifact.ts`): `id`, `addressing`, `clone`, `remove`.
2. Choose `addressing`:
   - `physical`: one copy per index generation (`code_x_v2`). Qdrant points and
     the graph database.
   - `logical`: one copy per project under its alias (`code_x`). Snapshots,
     quarantine, stats.
3. Append it to the array in `CollectionFootprintFactory#build`. The order is
   the clone order; rollback and removal walk it backwards.
4. `remove` must accept a target that was never cloned: a missing file is not an
   error.
5. `clone` copies only what is true for the copy. A lock or an unfinished run is
   not copied.

A side file that lives and dies with an existing store, such as a spill next to
the graph database, belongs to that store's artifact.

## Why

Stores added without this step leaked one after another: graph databases of
swept generations took 440 MB (bd tea-rags-mcp-bhzk), purge left the graph
database, the snapshot directory and the stats file (bd tea-rags-mcp-kvnwl), and
resume directories outlived the project (bd tea-rags-mcp-x25us). Nothing fails
when a file is forgotten.

## Verify

Test clone and purge with the file present, and `remove` with it absent. Tests:
`tests/core/domains/maintenance/`.
