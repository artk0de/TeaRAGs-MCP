# domains/maintenance/footprint — the per-collection artifacts, cloned and removed as one saga

## Invariants

- **Which artifact keys on the alias and which on the versioned physical name is
  fixed, deliberate, and now DECLARED.** `ResolvedCollection` (`artifact.ts`)
  carries both `logicalName` and `physicalName`; the physical half is a
  `PhysicalCollectionName`, so a per-generation store cannot be handed the
  alias, and every artifact states its side in `readonly addressing`
  (`ArtifactAddressing`, `artifact.ts`). Qdrant points and the codegraph DuckDB
  file are `"physical"` (the versioned `_vN`, so one exists PER GENERATION); the
  file-hash snapshot, the stats cache, the quarantine store, the skip record,
  the indexing lock, the residual verdict store and the `find_recipe` miss log
  are `"logical"` (the stable alias, one per collection, surviving a version
  bump). A new artifact picks its side in that field, not by convention. Why:
  getting it wrong diverges silently rather than erroring — the measured case is
  the shadow-DuckDB defect (bd 6goqa), told in full by
  `../../ingest/operations/CLAUDE.md` — and the field is what lets
  `CollectionFootprintPurger` sweep every generation without re-encoding the
  split as a list of artifact ids somewhere else.

## Mechanics

- **The factory array IS the saga order, and `remove` runs against targets that
  may never have been cloned.** `CollectionFootprintFactory#build` (comment
  `// Order = clone order; rollback / remove walk it in reverse`) fixes the
  order; `cloneCollectionFootprint` (`clone-saga.ts` — the one copy path, run by
  `WorktreeProvisioner#create` and by the first-index worktree seed
  `WorktreeSeedOps`) pushes each artifact into its `done` list BEFORE calling
  `clone`, deliberately, so the artifact that threw participates in its own
  rollback, and teardown does the same reversed sweep
  (`WorktreeProvisioner#remove`). Every `remove` addresses `ctx.target`, never
  `ctx.source`. Why: a new artifact's `remove` (contract spelled out in the
  `CollectionArtifact` docblock, `artifact.ts`) must tolerate a target that
  never existed, be idempotent, and swallow per-step failures internally — the
  orchestrator wraps every call in `.catch(() => undefined)` and treats a throw
  as a non-fatal skip, so one dead step inside your artifact abandons the rest
  of THAT artifact's cleanup with no trace. Adding an artifact is advertised as
  "one class plus one line in the factory"; that line signs you up for this
  failure-path contract.
- **Qdrant is the one artifact that is NOT a file copy, and the asymmetry is a
  decision.** `QdrantArtifact#clone` goes `createSnapshot(source.physicalName)`
  → snapshot download URL → `recoverFromSnapshot(target.physicalName)` → the
  optional `targetIndexingMarkerPatch` of `FootprintContext` onto the target's
  marker point → `aliases.createAlias`, over HTTP, with `deleteSnapshot` in a
  `finally`. The patch goes BEFORE the alias because until the alias exists no
  run can address the clone — the worktree seed rides its pending debt there
  (`../worktree/CLAUDE.md`); it needs no compensation of its own, since it lives
  on the collection this artifact's `remove` deletes. Every other artifact in
  the factory array clones by file/store copy, except the artifacts whose
  `clone` is a documented no-op. A cold `cp -r` of the collection directory was
  rejected: the embedded Qdrant daemon is refcounted and shared across sessions
  (`adapters/qdrant/embedded/daemon.ts`) and does not hot-rescan its storage
  dir, so picking up a copied collection needs a daemon restart that tears down
  every parallel worktree session — and copying mmap'd segments mid-write is
  inconsistent anyway. Scroll+upsert over the network was rejected as slower and
  not file-level. Why: the natural "simplify this, make Qdrant look like the
  other four" instinct costs a parallel session its daemon mid-run, and the
  `finally` is what stops a failed recover leaking a snapshot.

- **Two orchestrators drive `remove`, and they disagree about scope on
  purpose.** `WorktreeProvisioner#remove` sweeps ONE generation — the clone's
  own `_v1` — because that is all a clone ever has (each sub-collection child of
  the clone gets the same one-generation sweep first, then the parent).
  `CollectionFootprintPurger` (`purger.ts`, behind
  `projects unregister --purge`) sweeps EVERY generation of a long-lived
  project, enumerating them from Qdrant and from the codegraph directory and
  taking the UNION: a `.duckdb` whose Qdrant collection is already gone is
  invisible from the Qdrant side, and that is precisely the file that leaks. It
  also cannot construct a `GraphDbClientPool` — construction sweeps the shared
  `.spill` dir on behalf of every project (`spill-files.ts`, next to the pool) —
  so the `pool` of `FootprintDeps` is the structural `CodegraphFootprintStore`
  (`contracts/types/footprint.ts`), satisfied by the pool in the app and by
  `createPurgeCodegraphStore` (`bootstrap/footprint-purge.ts`) in the purge —
  `CodegraphDbFiles` for the layout, the file replacement sent to a running
  daemon first because the purge runs while the daemon may still hold a client
  on the collection (the lease rule is `../../trajectory/codegraph/CLAUDE.md`).
  Why: "reuse the pool, it already has these methods" is the obvious move and it
  silently sabotages another process.
- **A stale generation of a LIVE project is purged by physical name, never by
  its alias.** `CollectionFootprintPurger#purge(logical)` takes every
  `^<logical>(_v\d+)?$` collection plus the alias target, so pointing it at the
  alias of `code_x_v1` while `code_x` → `code_x_v2` destroys the live project.
  `#purgeGeneration` runs only the physical half, and runs it with the
  generation standing in for `logicalName` too, because `QdrantArtifact#remove`
  drops the alias named by `ctx.target.logicalName` first. It refuses the alias
  target, a non-`_vN` name, and an unreadable alias list. `census.ts`
  (`classifyCollectionFootprints`, behind `tea-rags doctor --footprints`) is
  what decides which of the two a finding gets: a `collection` action only for a
  logical name nothing live answers to, a `generation` action otherwise. A
  `<owner>_migrations` companion (`MIGRATION_COLLECTION_SUFFIX`,
  `contracts/constants.ts`) whose owner still exists in any form is part of the
  owner's footprint, never its own finding, and `purge` of the owner also purges
  the companion when Qdrant still holds one, folded into the owner's report —
  its generations never match `^<logical>(_v\d+)?$`. Why: the 2026-10-28 cleanup
  nearly ran `unregister --collection code_3bf044a6 --purge` to drop an orphan
  `_v1` of a live project.
- **Store-only leftovers are swept in one batch.** `#purgeStoreLeftovers` reads
  Qdrant collections and aliases ONCE, refuses any name that still has an alias
  or a generation, then runs only the logical half per name through a small
  worker pool. Going through `purge` per name would list Qdrant per name, which
  is minutes on a store holding ~130k leftovers. `SnapshotArtifact#remove` also
  unlinks the pre-sharded `<logical>.json`, `.json.backup`, `.checkpoint.json`,
  `.checkpoint.json.tmp`, the retired `.recovery-complete` marker and
  interrupted-write temp entries (`<logical>.tmp.<ts>`,
  `<logical>.json.tmp.<ts>.<rand>`). The temp entries need a directory listing;
  a batch passes the `knownStoreEntries` of `FootprintContext` so it is read
  once, not per name. `doctor --footprints --fix` re-reads the snapshot dir
  afterwards and reports a row `purged` only when no file of that collection is
  left. Why: without both, the purge "cleared" collections whose files stayed.
- **The first-index resume directory is part of the snapshot artifact, not an
  artifact of its own.** `<snapshots>/<logical>.resume/<physical>/` is named by
  `FIRST_INDEX_RESUME_DIR_SUFFIX` (`contracts/constants.ts`) and written by
  ingest's `FirstIndexResumeStore`; `SnapshotArtifact#remove` deletes the whole
  `<logical>.resume` with the rest of the snapshot, and `#clone` never copies it
  — a clone has no unfinished first index to resume. Its lifecycle on a live
  collection is the store's own: `FirstIndexResumeStore#discard` runs once the
  completed index's snapshot is saved and removes the parent when no other
  generation's checkpoint is left. The census (`logicalNameOfStoreEntry`,
  `bootstrap/footprint-census.ts`) attributes the directory to `<logical>`. Why:
  before bd x25us the empty `<logical>.resume` outlived every completed first
  index AND `collections remove`, and the census read it as a collection named
  `<logical>.resume` — so `doctor --footprints --fix` would have purged a live
  interrupted index's checkpoint as an orphan.
- **A codegraph generation is more than its `.duckdb`.** The cross-pass input
  spill (`CodegraphDbFiles#inputSpillPathFor`, under `.xpass`) is keyed by the
  same physical name, so `CodegraphDbFiles#removeFiles` unlinks it with the
  database, and every generation sweep enumerates through
  `listCollectionGenerationNames` (databases AND spills), never
  `listCollectionDbNames`. Why: a run that dies before the worker's drain leaves
  a spill with no database beside it; a `*.duckdb`-only listing never sees it,
  and `.xpass` grew to 32 files / 717 MB of abandoned generations that way.
- **`QdrantArtifact#remove` swallows the alias delete and NOT the collection
  delete.** A logical name that was never an alias 404s on `deleteAlias` as a
  matter of course, so that step is best-effort and must never block the one
  after it; `deleteCollection` is the actual job, and its rejection propagates
  so a caller can report the reason. The worktree teardown wraps every `remove`
  in its own `.catch(() => undefined)`, so it is unaffected — the purge is what
  needs "network down" instead of "the collection is somehow still there". Why:
  the artifact contract (`artifact.ts`) says an implementation MAY throw and
  SHOULD attempt every step internally; that is not the same as swallowing
  everything, and reading it that way costs the only diagnostic the purge has.
- **`IndexingLockArtifact#remove` is the one teardown that refuses, and it
  refuses only the lock.** It deletes `<logical>.indexing.lock` when the run
  holding it is dead and throws `IndexingLockHeldError` when that run is live
  (the liveness rules live in `CollectionIndexingLock`,
  `domains/ingest/infra/collection-indexing-lock.ts`); `clone` copies nothing.
  Neither orchestrator treats the refusal as a veto: the purge records it as a
  failure naming the holder, the worktree teardown swallows it, and both still
  delete every other artifact — Qdrant generations included — under the live
  run. Why: the lock is keyed by the LOGICAL name because a force reindex moves
  the alias mid-run, so it is swept once, not per generation; and blocking the
  whole teardown on a live run is a separate decision that has not been made.

## See also

- `../worktree/CLAUDE.md` — the clone/teardown orchestrator; owns the commit
  point and the teardown guard.
- `src/bootstrap/footprint-purge.ts` — the purge's composition root, separate
  from `createAppContext` so a delete does not boot embeddings and the daemon.
- `.claude/rules/migrations.md` — the per-collection stores these artifacts
  clone, and who upgrades each.
