---
when:
  - clean up collections that nothing points to any more
  - a full reindex dies because its collection does not exist
  - reuse or drop a leftover version of an earlier run
what:
  Ask isCollectionBuildInFlight before deleting a versioned collection; being
  outside the alias does not make it abandoned
tags: [qdrant, concurrency, collection]
strength: must
---

# Deleting a versioned collection

```ts
if (
  await isCollectionBuildInFlight(
    qdrant,
    candidatePhysicalCollectionName,
    options,
  )
)
  continue;
await qdrant.deleteCollection(orphanPhysicalCollectionName);
```

- Leftovers of a project: call `cleanupOrphanedVersions`
  (`src/core/domains/ingest/infra/alias-cleanup.ts`). It asks the question and
  removes the codegraph database too.
- A number for a new version: call `claimVersionedCollection`
  (`infra/collection-build-lease.ts`). It reclaims a dead version, passes over a
  live one and moves on when another run wins the create.
- A run may delete the version it has just replaced itself, after `switchAlias`.

Why: a full rebuild fills the next version and moves the alias only at the end.
Until then its target looks like an orphan. A background run deleted it: the
rebuild died on its next write, and the other run reported success. One fix
covered the cleanup (commit `00832029`), and the claim branch three lines below
still deleted the same collection (commit `087b6348`, bd tea-rags-mcp-nrylk).

Verify: put a fresh in-progress marker on the candidate in the test and expect
it to survive. See `tests/core/domains/ingest/infra/alias-cleanup.test.ts`.
