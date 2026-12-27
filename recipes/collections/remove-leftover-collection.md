---
when:
  - delete or report indexes that no project uses any more
  - clean up old versions of a collection after a rebuild
  - removing the old version of a project's index took the live index with it
  - a cleanup command deleted an index that another terminal was still
    rebuilding
  - rebuild the list of projects from the collections found in the database
when_on_review:
  - the diff adds or changes code that deletes a Qdrant collection or the files
    stored for it
  - the diff adds or changes a walk over listCollections() that reports, records
    or deletes what it finds
  - the diff adds or changes a call of purge or purgeGeneration
what:
  Ask isCollectionBuildInFlight before calling a collection abandoned, and
  remove an old generation of a live project with purgeGeneration, never with
  purge
tags: [footprint, concurrency]
paths:
  - "src/core/api/internal/ops/**"
  - "src/core/domains/maintenance/footprint/**"
  - "src/core/domains/ingest/infra/**"
  - "src/bootstrap/footprint-*.ts"
  - "src/cli/commands/**"
---

# Collections that look abandoned

A full rebuild writes `code_x_v3` while the alias `code_x` still points at
`code_x_v2`. Until the switch, the new collection has no alias and no registry
entry: it looks exactly like garbage.

```ts
if (await this.isCollectionBuildInFlight(qdrant, physicalCollectionName))
  continue;
```

This is `ProjectRegistryOps#recoverFromQdrant`. The function lives in
`src/core/domains/ingest/infra/collection-build-lease.ts`. The CLI asks through
the App method of the same name. When the check itself fails, treat the
collection as in use, as `src/bootstrap/footprint-census.ts` does.

Then remove by scope (`CollectionFootprintPurger`):

- `purgeGeneration({ logicalName, physicalName })` for one stale version. It
  refuses the version the alias points at and leaves the alias-keyed stores.
- `purge(logicalName)` for a project that goes away. It takes every version and
  the alias target, so calling it for a stale version deletes the live index.

Inside ingestion the two ready operations already ask the question:
`cleanupOrphanedVersions` (`infra/alias-cleanup.ts`) for leftovers of a project,
`claimVersionedCollection` (`infra/collection-build-lease.ts`) for the number of
a new version. A run may delete the version it has just replaced itself, after
`switchAlias`.

`<collection>_migrations` next to a live collection is part of it, not garbage
(bd tea-rags-mcp-2ji26).

## Why

The same check was missing in three places in turn: version cleanup deleted a
running rebuild (bd tea-rags-mcp-nrylk), the orphan report flagged one (bd
tea-rags-mcp-9ovlp), and registry recovery recorded one as a project (bd
tea-rags-mcp-9j2cy).

## Verify

Test with a versioned collection that has a live marker and no alias: it is
neither listed nor deleted.
