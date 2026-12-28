# domains/ingest/pipeline/enrichment — writes provider signals onto stored chunks, and closes out what it missed

## Invariants

- **Every payload write is scoped by `op.key` to `` `${providerKey}.file` `` or
  `` `${providerKey}.chunk` ``, and the payload carries BARE inner keys**
  (`{ fanIn, fanOut }`, never `{ codegraph: { file: … } }`). Binds
  `EnrichmentApplier` (`#applySkipStamps`, `#matchedFileEntries`,
  `#unmatchedFileEntries`, `#applyFinalizeFile`, `#applyChunkSignals`),
  `EnrichmentBackfiller` (`#runFor`, `#backfillChunkSignals`), `recovery.ts`,
  and any schema migration
  (`maintenance/migration/schema_migrations/schema-v9-enrichedat-backfill.ts`).
  Qdrant `set_payload` with a nested `key` assigns at that path and preserves
  siblings; a root write does not. `enrichedAt` obeys the same split. Why: both
  levels share the SAME physical points — `#applyFinalizeFile` writes
  `<provider>.file` onto every chunk id of a file, `#applyChunkSignals` writes
  `<provider>.chunk` onto those same ids. A root write erases the sibling level,
  the run still reports success, and the loss surfaces at query time.
- **An overlay write DELETES the optional keys it omits; a bare stamp deletes
  nothing.** The `op.key` merge above keeps every stored key the new overlay
  does not name, and an `undefined` value never reaches the wire — so a key an
  overlay leaves out to mean "no data" kept an earlier run's value (286
  self-index chunks carried `lastModifiedAt: 0` beside an `ageDays` of 13–37, bd
  tea-rags-mcp-9mwny). A provider lists such keys per level in its
  `optionalOverlayKeys` field (declared on `EnrichmentProvider`);
  `OmittedOverlayKeyCollector` (`omitted-overlay-keys.ts`) folds "omitted by the
  overlay written to these points" into one `delete_payload` op per distinct key
  set under the writer's own `<provider>.<level>`, for points whose set batch
  landed, sent as ONE `batchDeletePayload` after the apply call's sets. The
  applier and the backfiller run it: `EnrichmentApplier`, which learns the
  declarations from the provider list its constructor takes
  (`EnrichmentCoordinator#createRunState` and the facade's recovery applier pass
  it), and `EnrichmentBackfiller` (`writeOverlayOps`). `CodegraphPayloadHealer`
  (next bullet) is the one overlay writer that does NOT: it rewrites
  `codegraph.symbols.*` through raw `batchSetPayload`. That holds only while the
  codegraph provider declares no `optionalOverlayKeys` — its overlays are always
  whole — and
  `tests/core/domains/trajectory/codegraph/symbols/provider-optional-overlay-keys.test.ts`
  fails the moment it declares one; the healer must delete the optional keys its
  rewrite omits before that declaration can land. Why: an applier built without
  that list deletes nothing while every test of the applier alone still passes,
  and a new overlay writer that skips the collector reopens the stale key. A
  point that gets only the bare `enrichedAt` stamp
  (`EnrichmentApplier#unmatchedFileEntries`, the no-signal chunk stamp) keeps
  its previous overlay whole — that case is not an omission and is not cleared
  here.
- **`CodegraphPayloadHealer` is the SECOND writer of
  `codegraph.symbols.{chunk,file}.*`** (`codegraph-payload-heal.ts`). It
  rewrites points OUTSIDE the run's `chunkMap` whose derived signals moved
  because the graph around them did, always after `applyFinalizeFile` and the
  deferred chunk pass, as `CompletionRunner` step 7b. That order is carried by
  signatures, not comments: `CompletionRunner#runDeferredChunkPass` returns the
  `DeferredChunkPassOutcome` the heal's skip set is built from (read before the
  pass clears its map, seeded paths excluded), and
  `CompletionRunner#markChunkTerminals` requires the `CodegraphHealStepOutcome`
  — keep new dependencies between those steps as values. It obeys the same two
  rules as the applier — level-scoped `op.key` with bare inner keys, and no
  write over a level already carrying `skippedAs` — and it stamps the run's
  `enrichedAt` like any other write of those keys. HOW it finds those points is
  a cost decision taken once per heal off `countPoints`: per-file exact scrolls
  when `targetFiles * 2 < collectionPoints * 0.018`, one unfiltered streaming
  pass otherwise (~1 file per 111 points; ~200 files on the 22k-point
  self-index). Both shapes share the grouping, flush, throw and touched-id
  semantics, and only the pass logs progress. Why the constants: a pass costs
  0.018 ms per point of the COLLECTION, a per-file scroll ~2 ms whatever the
  collection holds — and the scroll is only affordable because exact matching on
  `relativePath` now rides the text index as a text+value pair
  (`adapters/qdrant/filters/text-indexed-exact.ts`, bd tea-rags-mcp-ivp12).
  Before that each one was a full scan, 677–1002 ms apiece, 19 m 16 s for the
  first heal's 1,032 files. It does NOT own the signal arithmetic: both builders
  are injected closures over the codegraph trajectory's
  `buildCodegraphFileSignals` / `buildCodegraphChunkSignals`, composed in
  `api/internal/infra/codegraph-payload-heal-runner.ts` because this domain may
  not import `domains/trajectory`. Why: a third writer that computes the payload
  itself instead of calling those builders drifts from the applier with nothing
  failing — the two write the same keys on the same points, and only a live
  query shows which one was last.
- **A point a provider declined MUST get `<provider>.<level>.skippedAs`** — a
  value of `EnrichmentSkipReason` (`policy.ts`). `"oversized"` is named when the
  file's line count (`fileLinesOf` → `shouldEnrich`'s `fileLines`) explains the
  decline and no classification flag does; `"policy"` is the mandatory catch-all
  when neither does (`enrichmentSkipReason`). Every chunk-level policy question
  must carry the line count, and every Qdrant scroll feeding one must project
  `moduleLines` — otherwise a size-driven decline is invisible at that site and
  the point gets `enrichedAt` beside the chunk phase's stamp (bd
  tea-rags-mcp-2brzq). `skippedAs` and `enrichedAt` are mutually exclusive
  terminal states of one decision, which is why
  `EnrichmentRecovery#buildUnenrichedFilter` is the conjunction
  `is_empty(enrichedAt) AND is_empty(skippedAs)`. Only
  `EnrichmentApplier#applySkipStamps` writes the stamp — it owns the whole
  `<provider>.<level>` subtree and REPLACES it (delete the subtree, then set
  `skippedAs`), so a point an earlier run enriched keeps no stale overlay or
  `enrichedAt` after a `--force-enrichments` re-stamp; the decision stays in
  policy.ts. **Corollary:** loosening a provider's `shouldEnrich` MUST clear the
  now-stale stamps. Why: an unstamped decline stays a recovery candidate on
  every run forever; a stale stamp hides the point from recovery permanently.
  The one path that enforces it is the recompute:
  `EnrichmentCoordinator#retireSkipStamps` deletes, by point id and before the
  run opens, the `skippedAs` of the points the current policy enriches at that
  level (bd tea-rags-mcp-ckfof) — an overlay write alone merges beside the old
  stamp. So a loosening reaches existing points through
  `--force-enrichments <provider>`, never through an incremental run; any other
  writer that re-decides the policy over existing points owes the same
  retirement. `RecomputeSkipStamps` picks those points with the functions and
  the batches the two phases use, from stamps the recompute scroll read behind a
  drained barrier. Why the batches: without `moduleLines` a file's line count is
  only as complete as its batch, so a decision per whole file keeps a stamp the
  chunk phase then writes an overlay beside (bd tea-rags-mcp-pb435). The same
  read names the stamps that stand ALONE on their level
  (`EnrichmentRunSpec.standingSkipStamps`); `applySkipStamps` leaves such a
  stamp unwritten when the reason is the same. Only the recompute passes them:
  any other run writes every stamp, because it has not read the level.

## Mechanics

- **Per-run state lives ONLY in the freshly allocated `RunState`, and callers
  reach it only through the run's handle.**
  `EnrichmentCoordinator#createRunState` gives each run its own applier /
  filePhase / chunkPhase / backfiller / completion and its own progress
  counters. `EnrichmentCoordinator#beginRun` takes an `EnrichmentRunSpec` —
  built by the per-entry-point factories in `run-spec.ts`, which also derive run
  coverage from the scope — and returns an `EnrichmentRunHandle`.
  `onChunksStored`, `onFileExtraction`, `setChunkTotal`, `seedDeferredChunks`,
  `startChunkEnrichment` and `awaitCompletion` take that handle, so a call
  reaches the run that issued it and never `currentRun`; only `whenComplete`
  still speaks for the latest run (bd tea-rags-mcp-39xca.3). `beginRun` is
  synchronous and does NOT wait on the previous run. The one exception is
  `recomputeEnrichments`, which awaits the previous run's in-flight completion
  before it scrolls or opens its run, so that run's release and terminal marker
  cannot land inside the recompute (bd tea-rags-mcp-71n0p / u3e77). Worker-side
  provider state is cached per collection, not per run:
  `WorkerPoolEnrichmentExecutor#releaseRun` evicts it only for the latest run
  begun on the collection. There is no FIFO serialization and no `prefetch()`
  entry point (streaming replaced whole-repo prefetch). `EnrichmentMarkerStore`
  and `EnrichmentRecovery` stay constructor-time singletons on purpose — no
  per-run state, pure Qdrant proxies. Why: isolation is allocation plus
  addressing, nothing else. Add a long-lived mutable field to a phase class or
  the coordinator, reintroduce reset-in-place, or route an entry through
  `currentRun`, and two overlapping runs corrupt each other's counts.
- **Recovery does not compute chunk signals for a provider with
  `defersChunkEnrichment`; it hands its owed chunks in extractable files to the
  reindex run, and heals the non-extractable ones in place — no walk can add a
  symbol to them.** `EnrichmentRecovery#recoverAll` returns them as a
  `DeferredChunkRecoveryHandoff`. `ReindexPipeline#reindexChanges` drops the
  files it re-chunks, narrows the rest through
  `EnrichmentCoordinator#narrowDeferredChunkHandoff`, forces those files into
  `runRepairPass` even when their hash matches, and seeds them with
  `seedDeferredChunks` right after `beginRun` on both closers — the
  finalize-only run and the chunk pipeline's. Seeded paths stay out of the
  codegraph heal's skip set, since they carry only the owed chunks, not the
  whole file. Why: codegraph maps a chunk to its symbol only through
  `chunkSymbolByLine`, which only a walk writes. Recovery runs before any walk,
  so healing there stamped `enrichedAt` over empty overlays, and a
  payload-`symbolId` fallback resolved `#part` chunks to the outer symbol where
  the deferred pass picks the nested one (bd tea-rags-mcp-fxio5). A seeded chunk
  whose file the run never walks is left unsettled — owed, not stamped — which
  is why the narrowing and the forced walk promise the same set.
- **Codegraph is pinned to one worker thread by `routingKey = collectionName`**
  — the ONLY provider declaring a `workerDescriptor`
  (`dispatch: "collection-affinity"`, `wireCodegraph` in
  `src/bootstrap/factory.ts`). `executor/worker-pool.ts#routingKeyFor` pins
  `streamFileBatch`, deferred chunk work, finalize AND
  `WorkerPoolEnrichmentExecutor#releaseRun` to one thread, keeping the
  accumulated symbolTable / chunkSymbolByLine coherent. Two refinements keep
  that invariant while using idle threads: pass-1 `extractFileBatch` (parse +
  walk) is dispatched with NO routingKey by `ExtractionFanoutDispatcher`, so
  only `absorbExtractedFiles` and every DuckDB write stay on the pinned thread;
  and a provider declaring `languageAffinity` whose run declared its files
  routes by `<collection>::<language partition>` instead
  (`executor/language-affinity-plan.ts`, finalize barrier and chunk split in
  `LanguageAffinityDispatcher`). Git declares NO descriptor and dispatches
  INLINE (the `inlineFallback` arms of `WorkerPoolEnrichmentExecutor`,
  `wireComposition` in `src/bootstrap/factory.ts`) — affinity measured ~4×
  slower for it; `"stateless"` exists in the type, unused. Release is explicit
  (no LRU, no idle timeout) and `releaseEntry` (`infra/worker.ts`) deletes the
  cache entry BEFORE awaiting `onRelease`, so a throw still bounds memory. The
  pool disables the liveness timeout
  (`WorkerPoolEnrichmentExecutor#constructor`). Why: calling git "stateless
  dispatch" is wrong both ways — git never reaches the pool, and a provider
  marked `stateless` round-robins and loses affinity state mid-run. An affinity
  worker crash still loses that collection's accumulated run state — only the
  recovery scan heals THAT — but the pool slot itself is respawned, so the next
  dispatch is not posted to a dead handle.
- **Pass-1 EXTRACTION is the one thing that leaves the pinned worker.** A
  provider may declare `workerDescriptor.extractionFanout`; codegraph does
  (`factory.ts`). `ExtractionFanoutDispatcher` (`executor/extraction-fanout.ts`)
  then splits a file batch, dispatches `extractFileBatch` with NO routingKey so
  the pool's `findFreeStatelessThread` picks UNPINNED workers, and sends the
  records back through `absorbExtractedFiles` on the affinity key. Absorb,
  finalize, deferred chunk work and release are untouched — the single-writer
  invariant holds because only absorb touches the store or run state. Three
  things gate it: the batch is not `crossPass` (there the chunker already
  parsed), the run earns a spare worker (next bullet), and
  `CODEGRAPH_PASS1_FANOUT` is not `0`. The dispatcher — not the provider — owns
  the per-run "already extracted" set, reset from `coordinator.beginRun` via
  `executor.beginRun` — and from `runRepairPass`, which dispatches before any
  run is open, via `executor.beginRepairDispatch`. Why: the file phase batches
  CHUNKS and a recompute reads them back in scroll order, so one file's chunks
  are scattered across many batches; the provider's own `extracted` guard used
  to absorb that redundancy AFTER the parse, and once the parse moved
  off-thread, dedup had to move BEFORE dispatch or the same file is parsed once
  per batch it appears in.
- **A mixed-language run that DECLARED its files is served by one pinned worker
  per language partition — and every partition absorbs every file.** A provider
  opts in with `workerDescriptor.languageAffinity` (codegraph does, in
  `wireCodegraph`, from `CODEGRAPH_LANGUAGE_BY_EXTENSION`); a run qualifies only
  when it handed its file set to `executor.beginRun` (only the recompute does —
  `recomputeRunSpec`), is not cross-pass, and `planLanguageAffinity`
  (`executor/language-affinity-plan.ts`) finds two sides that each clear
  `INGEST_TUNE_ENRICHMENT_FILES_PER_THREAD`: the largest language alone,
  everything else together, completion on the smaller side. Routing key
  `<collection>::<label>`, and the worker's provider cache key carries the label
  (`enrichmentProviderCacheKey`, `infra/worker-invoke.ts`).
  `ExtractionFanoutDispatcher#runPartitionedFileBatch` hands each unit's records
  to EVERY partition in admission order, tagged `own` / `mirror`;
  `LanguageAffinityDispatcher#runFinalize` runs `resolve` on all, then
  `readBack` on the others, then on the completion owner LAST and ALONE (it
  recomputes cycles + PageRank); the chunk pass goes to the partition that
  walked each file. `CODEGRAPH_LANGUAGE_AFFINITY=0` keeps collection affinity.
  Why the mirror: the symbol table and the run-global maps span every language —
  TypeScript legitimately resolves into JavaScript files another partition owns,
  and `ancestors` / `classExtends` are keyed by bare class name — so a partition
  that absorbed only its own language resolves DIFFERENT edges
  (`provider-language-partition.test.ts` pins it). Whether a language's resolver
  filters its table lookups to its own language family is that resolver's
  choice, not a property of this executor — see
  `.claude/rules/resolver-architecture.md`. The maps they read are not filtered.
  Why last and alone: defence in depth, plus the closing timing line. The
  recompute drains the edge tables through `DuckDbGraphSession#streamRows`,
  which runs on a connection of its own inside a read snapshot and fails loudly
  (`DuckDbStreamIncompleteError`) if the drain comes up short, and
  `CodegraphDaemonServer#admitWrite` runs a collection's writes one at a time
  (both bd tea-rags-mcp-sgo8v / f924y) — so a concurrent partition statement can
  no longer truncate the drain. Before either, the stream shared the one
  connection every partition uses: probed, 3000 edges drained alone, 2048 beside
  one concurrent read, no error either way.
- **`INGEST_TUNE_ENRICHMENT_POOL_SIZE` is a CEILING, not an allocation.** A
  slot's worker is spawned by its FIRST dispatch (this pool is the only one that
  passes `WorkerDispatchPool`'s `spawnOnDemand`; the chunker stays eager), and a
  run takes
  `clamp(ceil(files / INGEST_TUNE_ENRICHMENT_FILES_PER_THREAD), 1, poolSize)`
  extraction threads from the `fileCount` that reached `executor.beginRun` (a
  store repair: its own, through `executor.beginRepairDispatch`, or it inherits
  the previous run's width — bd tea-rags-mcp-pb435) — an UNCOUNTED run
  (0/undefined) keeps the full width, since "not counted" is not evidence of
  "small". Why: on ugnest (234 Python files, pass 1 = 1.10 s) a pool of 4
  carried 115 MB more than a pool of 1 at RECOMPUTE_SCROLL and 245 MB more at
  ALL_COMPLETE, for three threads that corpus cannot keep busy; an isolate plus
  its module load costs ~200 ms and only earns it at ~400 files. Large corpora
  are untouched — taxdome's ~19,000 hit the ceiling on the first comparison.
- **With the liveness timeout off, a per-thread HEAP CEILING is the only bound
  on a runaway provider** — `ENRICHMENT_WORKER_MEMORY_LIMIT_MB`, default 6144
  (raised from 2048 once the whole-project `ts.Program` strategy put the
  measured taxdome peak at 5,375 MB heapUsed), `0` disables, applied as
  `resourceLimits.maxOldGenerationSizeMb` by `ThreadTransport`. Breaching it
  kills that thread with `ERR_WORKER_OUT_OF_MEMORY`, which arrives as a
  transport `error` — and `WorkerDispatchPool#bindHandle` must therefore RECYCLE
  the slot, not merely clear `busy`. A process-wide
  `NODE_OPTIONS --max_old_space_size` OVERRIDES the per-worker limit, making the
  ceiling inert with no error anywhere; `infra/heap-ceiling-enforcement.ts`
  compares declared against `v8.getHeapStatistics().heap_size_limit` at worker
  boot and says so once. The kill leaves NO post-mortem of its own — no
  exception, and the thread's buffered stdout goes with it — so
  `ENRICHMENT_WORKER_HEAPSNAPSHOT_DIR` (off by default) is what puts
  `--heapsnapshot-near-heap-limit=1` on the thread's `execArgv`. Why: a
  `worker_threads` error is terminal and posting to a dead handle is silently
  discarded, so without the respawn the ceiling converts a slow host-wide
  degradation into a dispatch that never settles for the rest of the run (bd
  8qf86) — and a ceiling set BELOW the shipped configuration's working set turns
  that same mechanism into a guaranteed kill on every host that enforces it.

## Gotchas

- **`enrichedAt` is the run's `startedAt`, not a write timestamp** — threaded
  `EnrichmentCoordinator#beginRun` → `filePhase.init` / `chunkPhase.init`, held
  as `runStartedAt`, so every point one run touches shares an identical value.
  `EnrichmentRecovery#recoverAll` is the exception (one timestamp per pass). It
  IS stamped bare on a genuine no-result (a file no commit ever touched,
  `EnrichmentApplier#unmatchedFileEntries`; chunk ids with no commits,
  `EnrichmentApplier#applyChunkSignals`) so those points leave the recovery set;
  it is NOT stamped on a policy decline. Why: absence of `enrichedAt` alone no
  longer means "never reached", and a point carrying both stamps is a
  contradiction — branch on the conjunction the recovery filter uses, not on
  `enrichedAt`.

- **Every payload write is `wait: false`, so a read that decides a terminal
  status must follow a drain.** Qdrant acknowledges such a write from the WAL
  and applies it later; a count or scroll issued meanwhile reads the segments as
  they were. Both `CompletionRunner` marker steps open with
  `EnrichmentMarkerStore#awaitQueuedPayloadWrites` (a `wait: true` update
  matching no point — `QdrantPointStore#awaitQueuedUpdates`) before
  `readUnenriched`. Why: the marker's own `wait: true` write used to be the only
  barrier, and it came AFTER the scan — taxdome's file marker read
  `degraded / 92` for points whose first stamp was still queued behind 37.9 s of
  finalize writes, and the index showed them stamped a minute later (bd
  tea-rags-mcp-vnmj1). Mock Qdrant applies writes synchronously, so no suite
  catches a new scan placed before the drain unless it queues writes the way
  `completion-runner-terminal-scan-visibility.test.ts` does. A `wait: true`
  answer is NOT proof of a drain: Qdrant ends the wait after ~60 s with a
  SUCCESSFUL `wait_timeout` status, so the barrier repeats until `completed`
  within `QDRANT_TUNE_WRITE_BARRIER_BUDGET_MS`, and a spent budget skips the
  scan and writes `degraded` with `degradedReason: "barrier-timeout"`
  (`PayloadWriteBarrierOutcome`, bd tea-rags-mcp-yf4je). A new waited write
  whose completion matters must read the returned `QdrantUpdateStatus` the same
  way `EnrichmentMarkerStore#writeKeys` does. The bounded loop itself is
  `awaitWriteBarrier` (`adapters/qdrant/write-barrier.ts`); the marker store
  only binds its budget and its `PAYLOAD_WRITE_BARRIER_*` log lines to it (bd
  tea-rags-mcp-wjyaf).

## Boundaries

- **Streamable per stored batch: git file signals, git chunk signals, codegraph
  edge EXTRACTION (side effects only, empty overlay map). NOT streamable:
  codegraph file signals** (fanIn/fanOut/instability/ isHub/transitiveImpact
  need the complete graph) **and codegraph chunk signals** (PageRank/SCC need
  the complete method graph) — hence `streamFileBatch` + `finalizeSignals` +
  `defersChunkEnrichment` on `EnrichmentProvider`
  (`contracts/types/provider.ts`); where the deferred chunk pass sits in
  `CompletionRunner`'s step order is `../../../trajectory/codegraph/CLAUDE.md`.
  At finalize only PER-COLLECTION maps drop by key; the run-global ancestor /
  extends / return-type / dispatch maps reset instance-wide via
  `runState.clearForNextRun()` (takes no key), and `chunkSymbolByLine` is
  deliberately KEPT past finalize. Why: the deferred chunk pass still reads
  `chunkSymbolByLine` — "cleaning it up" at finalize empties the chunk-level
  codegraph signals with no error anywhere.
- **`classify()` (`core/primitives/paths/file-classification/`) is the FACT;
  `shouldEnrich` is per-provider POLICY**, and the two policies deliberately
  diverge: git declines generated, gives docs `file-only`, keeps tests at `full`
  (`GitEnrichmentProvider#shouldEnrich` — ownership is legitimate); codegraph
  declines generated plus its own exclusion filter, which takes tests out
  unconditionally and says nothing about docs — that filter is owned by
  `../../../trajectory/codegraph/CLAUDE.md`. `FileClassification` is NOT
  duplicated — `primitives/paths/file-classification/classify.ts` imports and
  re-exports it from `contracts/types/file-classification.ts`. Why: collapsing
  both into one shared boolean loses a deliberate divergence, and re-creating a
  classifier-local copy of the type contradicts the foundation order that
  legalized the type-only edge.

## See also

- `.claude/rules/git-cat-file-batch.md`,
  `.claude/rules/deep-path-navigation.md`, `.claude/rules/domain-boundaries.md`,
  `.claude/rules/migrations.md`, `../CLAUDE.md`, `../../CLAUDE.md`
