---
when:
  - delete or copy the graph database of a collection
  - remove the call graph on disk together with a deleted collection
  - the call graph is empty after the index was cleared and built again
  - seed a new worktree with the main checkout's graph data on disk
  - a copied graph database is missing the most recent edges
when_on_review:
  - the diff deletes, copies, moves or renames a .duckdb or .duckdb.wal file
  - the diff deletes or copies a directory that holds graph databases
  - the diff changes how the graph data of a collection is removed or cloned
what:
  Remove or copy a graph database through GraphDbClientPool (removeCollection,
  cloneDatabase), never unlink or copy the .duckdb file directly
tags: [duckdb, storage, codegraph]
paths:
  - "src/core/adapters/duckdb/**"
  - "src/core/domains/maintenance/**"
  - "src/core/api/internal/**"
  - "src/bootstrap/**"
---

# Removing or copying a graph database

```ts
await pool.removeCollection(physicalCollectionName);
await pool.cloneDatabase(source, target);
```

The pool waits for running operations, closes the cached client and then asks
the daemon to do the work, because the daemon may hold the file open. It touches
the file itself only when no daemon can.

A database is more than one file. `<name>.duckdb.wal` holds everything since the
last checkpoint, and closing a client does not write a checkpoint. The pool
handles the pair and the staging files of interrupted copies.

A process that has no pool (`src/bootstrap/footprint-purge.ts`) keeps the same
order: `DaemonDatabaseFileReplacer` first, its own file work only if the daemon
declines.

Pass the physical, versioned name. The alias addresses another file.

## Why

- A clear removed the file under the daemon's open handle. The next index wrote
  into the deleted file and the graph was lost without an error (bd
  tea-rags-mcp-amh78).
- An operation still running on the old client put its rows into the log of the
  new database (bd tea-rags-mcp-r4veq).
- A copy without the log rolled the graph back (bd tea-rags-mcp-zncfn).
- A copy killed halfway left a torn database that looked complete (bd
  tea-rags-mcp-i5kiu).

## Verify

`npx vitest run tests/core/adapters/duckdb/daemon/daemon-path-replacement.test.ts`

Test with the daemon running. In one process without it all four mistakes pass.
