---
when:
  - save a small file with facts about a project between index runs
  - a file written during indexing is gone when the run ends
  - after an index was cleared, the new one starts with old state
  - remember between runs which files of a project timed out in the parser
  - after clearing the index, an old cached summary shows up for the fresh
    project
when_on_review:
  - the diff adds a file that ingest code writes under the snapshot directory
  - the diff changes the path, the name or the moment of writing of a
    per-collection state file
  - the diff changes which files StatusModule#clearIndex or a forced rebuild
    deletes
what:
  Write it as `<collection>.<name>.json` beside the snapshot directory, never
  inside it, drop it in StatusModule#clearIndex and on a forced rebuild, and
  give it a CollectionArtifact
tags: [storage, snapshot, lifecycle]
paths:
  - "src/core/domains/ingest/**"
---

# A state file of a collection

`QuarantineStore` and `SkippedFileStore` in `src/core/domains/ingest/sync/` are
the patterns.

1. Path: ``join(snapshotDir, `${collectionName}.quarantine.json`)``.
2. Write to a temporary file with a unique name, then rename. Chain the writes
   of one instance: files fail concurrently.
3. Save when the fact appears, not at the end of the run.
4. Add the store to `StatusModule#clearIndex` and to the forced rebuild, as
   `IndexPipeline#openRunQuarantineStore` does.
5. Add an artifact under `src/core/domains/maintenance/footprint/` (see
   `skipped-files-artifact.ts`), so a worktree clone copies the file and a
   removal deletes it.

Why: `ShardedSnapshotManager` replaces the whole `<collection>/` directory on
every save. The first quarantine file lay inside and vanished in the same run;
unit tests were green (commit `9d4dce5f`). Once outside, it survived the
deletion of the collection and hid files from the next index (commit `f94e1c09`,
bd tea-rags-mcp-e0eng).

Verify: write the file, save a snapshot, read it back; then clear the index and
assert that it is gone.
