/**
 * Shared provider contracts — domain interfaces for trajectory system.
 * Lives in contracts/ for DIP: trajectory, ingest, search all import from here.
 *
 * EnrichmentProvider is the single interface that every trajectory provider
 * must implement. It covers both the ingest side (buildFileSignals,
 * buildChunkSignals) and the query side (signals, filters, presets).
 */

import type { ChunkLookupEntry } from "./chunker.js";
import type { CodegraphPass1FileAggregates, FileExtraction } from "./codegraph.js";
import type { PhysicalCollectionName } from "./collection-identity.js";
import type { CommitDiffMemoPort } from "./commit-diff-memo.js";
import type { PathIgnoreFilter } from "./ingest-config.js";
import type { DerivedSignalDescriptor, RerankPreset } from "./reranker.js";
import type { PayloadSignalDescriptor } from "./trajectory.js";

/**
 * Per-provider counters reported by an enrichment provider for a single run.
 * Shape is provider-defined — coordinator stores them verbatim under
 * `EnrichmentMetrics.byProvider[providerKey]` without interpreting the keys.
 * Relocated from `core/types.ts` so contracts is self-contained.
 */
export type ProviderRunMetrics = Record<string, unknown>;

/**
 * Structural shape mirroring a Qdrant filter condition without importing from
 * adapters/ — contracts is pure (no `core/` deps) per domain-boundaries.md.
 * The strict typed version lives in `core/adapters/qdrant/types.ts`; callers
 * that need it cast at the adapter boundary.
 */
type QdrantFilterConditionShape = Record<string, unknown>;

// --- Signal overlay base types ---

/** Base type for file-level signal payload. All providers extend this. */
export interface FileSignalOverlay {
  [key: string]: unknown;
}

/** Base type for chunk-level signal payload. All providers extend this. */
export interface ChunkSignalOverlay {
  [key: string]: unknown;
}

/**
 * Bare inner keys a provider's overlay at a level MAY leave out, meaning "no
 * data" — see {@link EnrichmentProvider.optionalOverlayKeys}.
 */
export interface OptionalOverlayKeys {
  readonly file?: readonly string[];
  readonly chunk?: readonly string[];
}

/** The keys an overlay interface NAMES — its `[key: string]` base signature excluded. */
type NamedOverlayKey<T> = Extract<
  keyof { [K in keyof T as string extends K ? never : number extends K ? never : K]: T[K] },
  keyof T
>;

/**
 * The keys an overlay interface declares optional (`ageDays?: number`). A
 * provider builds its {@link OptionalOverlayKeys} from a
 * `Record<OptionalOverlayKey<Overlay>, true>`, so the compiler rejects both a
 * missing optional key and a required one listed by mistake.
 */
export type OptionalOverlayKey<T> = {
  [K in NamedOverlayKey<T>]-?: Record<never, never> extends Pick<T, K> ? K : never;
}[NamedOverlayKey<T>];

// --- Scoring weights ---

export interface ScoringWeights {
  [signal: string]: number | undefined;
}

// --- Filter level ---

/** Payload level for level-aware filters ("file" or "chunk"). */
export type FilterLevel = "file" | "chunk";

// --- Filter condition result ---

/** Result of converting a user param to Qdrant filter conditions. */
export interface FilterConditionResult {
  must?: QdrantFilterConditionShape[];
  must_not?: QdrantFilterConditionShape[];
}

// --- Filter descriptor ---

export interface FilterDescriptor {
  /** Parameter name exposed to users (e.g. "author", "minAgeDays") */
  param: string;
  /** Human-readable description */
  description: string;
  /** Parameter type for schema generation */
  type: "string" | "number" | "boolean" | "string[]";
  /**
   * The values an ENUMERATED param accepts (`'only' | 'exclude' | 'include'`).
   * Required when `toCondition` emits a condition only for some values: the
   * declared payload index set learns a filter's keys by probing `toCondition`
   * with these (bd tea-rags-mcp-18xh5), and a descriptor that emits nothing
   * for its probe fails the composition parity test.
   */
  values?: readonly unknown[];
  /**
   * Convert user param value to Qdrant filter condition(s).
   *
   * `nowSec` is the REQUEST's history clock in unix seconds (bd
   * tea-rags-mcp-zwu7m): a head-anchored index reads at its indexed commit's
   * time, so a filter that measures an age from "now" (git `minAgeDays` /
   * `maxAgeDays`) must take this instant and never read the wall clock itself.
   * Absent → the wall clock. Filters that measure no age ignore it.
   */
  toCondition: (value: unknown, level?: FilterLevel, nowSec?: number) => FilterConditionResult;
}

// --- File signal transform ---

export type FileSignalTransform = (data: FileSignalOverlay, maxEndLine: number) => FileSignalOverlay;

// --- Payload builder ---

/** Builds the base Qdrant payload from a chunk. Injected into the pipeline. */
export interface PayloadBuilder {
  buildPayload: (
    chunk: { content: string; startLine: number; endLine: number; metadata: Record<string, unknown> },
    codebasePath: string,
  ) => Record<string, unknown>;
}

// --- Chunk signal options ---

/**
 * Options for buildChunkSignals — allows coordinator to inject shared
 * concurrency and opt out of HEAD-based caching for partial streaming calls.
 */
export interface ChunkSignalOptions {
  /**
   * External semaphore to use instead of the provider's internal concurrency
   * limiter. Lets a coordinator share one limit across many per-batch calls.
   */
  concurrencySemaphore?: { acquire: () => Promise<() => void> };
  /**
   * Skip HEAD-based caching. Required for streaming partial calls, since a
   * subset of the chunk map would corrupt the cache for the next full call.
   */
  skipCache?: boolean;
  /**
   * Active Qdrant collection name the chunks belong to. Threaded from
   * EnrichmentCoordinator.beginRun so collection-scoped providers
   * (codegraph) can route writes to their per-collection backing store
   * (per-collection DuckDB file). Optional: providers that don't care
   * about collection scope (git) ignore it. Physical, never the alias: the
   * store is per generation (bd tea-rags-mcp-39xca.1).
   */
  collectionName?: PhysicalCollectionName;
  /**
   * Run-scoped git object reader shared across every per-batch chunk-signal
   * call of one indexing run. Structural shape of `CatFileBatchReader`
   * (`core/adapters/vcs/git/git-cli/cat-file.ts`) — declared by value here, not imported,
   * because contracts is pure (no `core/` deps per domain-boundaries.md).
   *
   * When present, the git walk reuses this ONE `git cat-file --batch` process
   * (pack opened once) instead of spawning a fresh one per batch, and does NOT
   * close it — the CALLER owns the lifecycle (ChunkPhase opens it lazily for
   * the run and closes it at drain). Absent ⇒ the walk spawns and closes its
   * own per-call reader (recovery / one-off paths). Providers that don't read
   * git objects (codegraph) ignore it. See `.claude/rules/git-cat-file-batch.md`
   * and tea-rags-mcp-kc93.
   */
  blobReader?: { read: (commitOid: string, filepath: string) => Promise<string>; close: () => Promise<void> };
  /**
   * Run-scoped (commitSha, filePath) → diff-hunks memo shared across every
   * per-batch chunk-signal call of one indexing run (bd tea-rags-mcp-7gnre).
   * Structural shape of `CommitDiffMemo` (`core/primitives/collections/commit-diff-memo.ts`) —
   * declared by value here, not imported, because contracts is pure.
   *
   * The same sweep commits are walked by many per-batch calls; the memo caps
   * the re-diff cost (2 blob reads + structuredPatch) at one diff per
   * (commit, file) per run. The concrete class bounds memory via an LRU cap
   * (~50k entries — see commit-diff-memo.ts). The CALLER owns the lifecycle:
   * ChunkPhase creates it lazily per run and drops it at drain. Providers
   * that don't diff git objects (codegraph) ignore it.
   */
  diffMemo?: CommitDiffMemoPort;
  /**
   * Run-scoped commitSha → changedFiles matrix + ONE shared bugFixShaSet
   * (bd tea-rags-mcp-82va1). Structural shape of `GitCommitDiscovery`
   * (`domains/trajectory/git/history/commit-discovery.ts`) — declared by value
   * here, not imported, because contracts is pure.
   *
   * ONE repo-wide `git log --since --numstat` per indexing run replaces the
   * per-batch pathspec logs: each per-batch chunk walk slices the matrix
   * in-memory via `commitsForFiles` and consumes the shared bug-fix set via
   * `getBugFixShas`. The CALLER (ChunkPhase) owns the lifecycle — lazy create
   * at first chunk dispatch, drop at drain. Providers that don't walk git
   * history (codegraph) ignore it. Absent ⇒ per-batch pathspec discovery
   * (recovery / backfill paths).
   */
  commitDiscovery?: {
    commitsForFiles: (filePaths: string[]) => Promise<
      {
        commit: {
          sha: string;
          author: string;
          authorEmail: string;
          timestamp: number;
          body: string;
          parents: string[];
        };
        /**
         * Each file the commit touched, named by its path AS OF THAT COMMIT,
         * plus `previousPath` when the commit renamed it (structural shape of
         * `CommitChangedPath`, bd tea-rags-mcp-0dwsn). Declared by value here,
         * not imported, because contracts is pure.
         */
        changedFiles: { path: string; previousPath?: string }[];
      }[]
    >;
    getBugFixShas: () => Promise<Set<string>>;
  };
  /**
   * Run-scoped off-thread chunk-churn walk thread (bd tea-rags-mcp-iqpuu).
   * Main-side handle to a dedicated worker thread that owns the whole walk
   * pipeline (commit iteration + cat-file reader + diff memo), so the
   * per-commit await chains leave the ingest main thread (the measured
   * cause of hold inflation 120ms->1.2s and embed-call inflation ~2x).
   * The job/outcome shapes are the git domain's ChunkChurnWalk* protocol
   * types (domains/trajectory/git/infra/churn-walk/protocol.ts) — declared
   * opaque here (contracts is pure); ingest only needs close(). The CALLER
   * (ChunkPhase) owns the lifecycle: lazy create at first chunk dispatch via
   * the provider's createChunkChurnWalkThread hook, closed at drain.
   */
  churnWalkThread?: {
    walk: (job: never) => Promise<unknown>;
    close: () => Promise<void>;
  };
  /**
   * Per-walk instrumentation callback (bd tea-rags-mcp-iqpuu). Invoked once
   * per chunk-churn walk with counter snapshot; ChunkPhase binds it to the
   * pipeline debug log ([ChunkChurn] line + chunkChurn stage time). Never
   * serialized: attached only on inline/main-thread dispatch paths.
   */
  onWalkStats?: (stats: {
    files: number;
    commits: number;
    holdCount: number;
    semWaitMs: number;
    blobReads: number;
    patches: number;
    memoHits: number;
    wallMs: number;
  }) => void;
}

/**
 * What part of the project an enrichment run resolved (bd tea-rags-mcp-xpmwg).
 *
 * - `wholeCorpus` — every file of the languages the run walked: a full index
 *   (`IndexPipeline`) or an enrichment recompute (`--force-enrichments`, with or
 *   without `--languages`).
 * - `subset` — only the files the run was handed: an incremental reindex, a
 *   repair-only finalize.
 *
 * A provider that persists run-level measurements must not let a `subset` run
 * speak for the corpus — codegraph's resolve breakdown did, and a one-file
 * incremental replaced a language's whole measurement with that file's calls.
 */
export type EnrichmentRunCoverage = "wholeCorpus" | "subset";

/**
 * What `EnrichmentProvider#completeCollection` is told about the run it closes
 * (bd tea-rags-mcp-kv08a). The coordinator passes the fields through; the
 * provider forwards them to its collection-completion hooks unchanged.
 */
export interface EnrichmentCollectionCompletionOptions {
  collectionName: PhysicalCollectionName;
  /** The run's per-file SHA256 (relPath → hash); absent when the run had none. */
  fileContentHashes?: ReadonlyMap<string, string>;
  /** True only for a whole-corpus run over every language; absent otherwise. */
  runCoversCorpus?: boolean;
  /** True when `fileContentHashes` is the whole project tree (bd tea-rags-mcp-onfsj); absent otherwise. */
  fileContentHashesComplete?: boolean;
  /** Files the project's docs sub-collections own (bd tea-rags-mcp-u7z8h); absent when it has none. */
  subCollectionDocFiles?: readonly string[];
}

/**
 * The two halves of a finalize whose collection is split across language
 * partitions (bd tea-rags-mcp-sgo8v), in the order the executor drives them:
 *
 *   - `resolve` — every partition, concurrently: pass-2 over the files it owns
 *     and its share of the resolve tally. Reads back nothing: the graph is not
 *     whole until the LAST partition's pass-2 lands.
 *   - `readBack` — every partition again, after all of them resolved: the one
 *     that {@link FileSignalOptions.ownsCollectionCompletion owns completion}
 *     recomputes cycles and PageRank, then each returns the file overlays of
 *     the files it owns.
 *
 * The barrier between them is the point: a file's fan-in may be written by
 * another partition (a TypeScript file importing a JavaScript one), and a
 * metric computed before every pass-2 finished is computed over half a graph.
 */
export type PartitionedFinalizeStage = "resolve" | "readBack";

/**
 * What a language partition does with one extraction record it absorbs (bd
 * tea-rags-mcp-sgo8v):
 *
 *   - `own` — the record's file belongs to this partition: everything
 *     `absorbExtractedFiles` does today — durable node defs, the chunk-owner
 *     walk ranges, run-global merge, spill append, and later pass-2.
 *   - `mirror` — another partition owns the file: merge its pass-1 STATE only
 *     (symbol-table entry, run-global aggregates, inheritance rows) so this
 *     partition resolves against exactly the project a single worker would
 *     have seen. Nothing durable, nothing counted, never resolved here.
 */
export type FileExtractionAbsorbRole = "own" | "mirror";

/**
 * Options for buildFileSignals — symmetric to ChunkSignalOptions but the
 * shape is simpler (no concurrency / cache concerns at file level today).
 * Carries the active collection name so collection-scoped providers
 * (codegraph) can pick their per-collection store before walking files.
 */
export interface FileSignalOptions {
  /** Optional path subset for backfill / incremental reindex callers. */
  paths?: string[];
  /**
   * Per-file SHA256 for the run, keyed by repo-relative path
   * (bd tea-rags-mcp-6goqa). A provider that keeps a per-file store persists
   * the hash alongside each row, so a later run can tell a row that is merely
   * PRESENT from one that is CURRENT — which is what the repair check diffs.
   *
   * Sourced from the ingest snapshot, so there is one definition of the hash
   * and no extra read. Absent in direct/test callers; a row written without it
   * persists a NULL hash and will be re-extracted, never silently assumed
   * current. Survives the worker-pool `structuredClone` boundary as a Map.
   */
  contentHashes?: ReadonlyMap<string, string>;
  /** Active Qdrant collection name — see ChunkSignalOptions.collectionName. */
  collectionName?: PhysicalCollectionName;
  /**
   * FileScanner's combined ignore verdict — the same filter that
   * `EnrichmentCoordinator` already holds in `ProviderContext.ignoreFilter`:
   * the git floor (excludes, root + nested `.gitignore`) and the context
   * layer (BUILTIN_IGNORE_PATTERNS, `.contextignore`, …). Providers that walk the file tree themselves (codegraph) read
   * this to stay aligned with the main ingest path's file selection.
   * Providers that don't walk the tree (git) ignore it.
   */
  ignoreFilter?: PathIgnoreFilter;
  /**
   * yl9tv Task 5b — run-level cross-pass flag. TRUE only on the full-index path
   * when the ingest chunk pass feeds each file's codegraph `FileExtraction` into
   * the provider's input spill (via `acceptExtraction`). The flag is sourced
   * from the PIPELINE (full index sets it; `reindex_changes` never does), NOT
   * from provider capability — see `coordinator.beginRun` threading.
   *
   * Codegraph reads it on BOTH worker entry points: `streamFileBatch` no-ops the
   * main/worker re-parse (the spill is already populated from the chunker's
   * single parse), and `finalizeSignals` drains the input spill instead. Other
   * providers (git) ignore it. Primitive boolean — survives the worker-pool
   * `structuredClone` boundary intact.
   */
  crossPass?: boolean;
  /**
   * How much of the project this run resolved (bd tea-rags-mcp-xpmwg) — see
   * {@link EnrichmentRunCoverage}. Set by the enrichment coordinator on every
   * finalize it dispatches; absent only for direct callers outside the ingest
   * pipeline (tests, offline harnesses), which hand the provider the corpus they
   * mean to measure. Primitive string — survives the worker-pool
   * `structuredClone` boundary.
   */
  runCoverage?: EnrichmentRunCoverage;
  /**
   * The run's persisted per-file pass-1 aggregate slices, read on the MAIN
   * thread (via {@link EnrichmentProvider.readPersistedPass1Aggregates}) and
   * injected into the provider's finalize (bd tea-rags-mcp-weno4). The
   * pass-1→pass-2 barrier hydrates its run-global registries from them for every
   * file the run did not walk (znxg8).
   *
   * Read on the main thread because its pool REPLACES a daemon from another build
   * or one lacking a required op; the worker's pool has no respawn hook and can
   * only refuse such a daemon. Since bd tea-rags-mcp-39xca.4 that refusal is loud:
   * `listPass1Aggregates` is a required op, so a daemon that cannot serve it
   * is rejected at connect or fails the call with `CodegraphDaemonBuildSkewError`,
   * never answered with an empty read.
   *
   * Injected rows WIN over the provider's own read; the read stays as the
   * fallback for direct/test callers, where there is no daemon. Plain data —
   * survives the worker-pool `structuredClone` boundary. Providers that keep no
   * pass-1 store (git) ignore it.
   */
  pass1Aggregates?: readonly CodegraphPass1FileAggregates[];
  /**
   * Which half of a finalize split across language partitions this call is
   * (bd tea-rags-mcp-sgo8v) — see {@link PartitionedFinalizeStage}. Absent is
   * the one-call finalize every other caller makes. Set only by an executor
   * running the provider under `workerDescriptor.languageAffinity`. Primitive —
   * survives the worker-pool `structuredClone` boundary.
   */
  finalizeStage?: PartitionedFinalizeStage;
  /**
   * True on exactly ONE partition of a collection: the one whose `readBack`
   * recomputes the collection-global products (cycles, PageRank) over the
   * graph every partition's `resolve` finished. Read only together with
   * {@link FileSignalOptions.finalizeStage}.
   */
  ownsCollectionCompletion?: boolean;
  /** Per-blame-pass instrumentation (bd tea-rags-mcp-v2mlw): invoked once per
   *  populateBlameMap pass with cache hit/miss counters and wall duration;
   *  the file phase binds it to the pipeline debug log ([GitEnrich] BLAME
   *  line + "blame" stage). Never serialized: attached only on inline /
   *  main-thread dispatch paths (precedent: onWalkStats). `misses` counts
   *  blames THIS pass dispatched; `joined` counts files served by a blame
   *  another batch of the same run queued or completed (no new `git blame`).
   *  files = hits + misses + joined. */
  onBlameStats?: (stats: { files: number; hits: number; misses: number; joined: number; durationMs: number }) => void;
  /**
   * Per-read telemetry for the whole-history file-lifetime stamps (bd
   * tea-rags-mcp-61gt2): invoked once per actual read attempt — `cold`
   * (whole-history walk), `incremental` (tip..HEAD top-up onto the persistent
   * store), `cached` (same HEAD, no git) or `failed` (the read rejected; the
   * caller's stamps come back empty and dormant files fall to the backfill).
   * The ingest file phase binds it to the pipeline debug log
   * ([GitEnrich] LIFETIME_READ / LIFETIME_READ_FAILED). Never serialized:
   * inline / main-thread dispatch paths only (same precedent as
   * onBlameStats).
   */
  onLifetimeRead?: (info: {
    mode: "cold" | "incremental" | "cached" | "failed";
    entries: number;
    durationMs: number;
    error?: string;
  }) => void;
}

/**
 * Options for handleDeletedPaths — carries the active collection so the
 * provider routes deletion to the correct per-collection store. Optional
 * for callers that haven't been threaded yet (legacy paths fall back to
 * the provider's default routing).
 */
export interface DeletedPathOptions {
  collectionName?: PhysicalCollectionName;
}

// --- Worker enrichment descriptor ---

/**
 * Per-provider declaration of how its enrichment runs on the worker pool.
 *
 * Lives on `EnrichmentProvider.workerDescriptor` (optional). The provider
 * DECLARES; the executor (`WorkerPoolEnrichmentExecutor`) DISPATCHES. Keeping
 * the descriptor data-only (no executor reference) preserves the inline ↔
 * worker swap: the provider has no idea which thread its methods run on.
 *
 * Worker DI rule (.claude/rules/domains-language.md): nothing on this object
 * may be a class instance — it crosses the `postMessage` structured-clone
 * boundary. Non-serializable deps (e.g. codegraph's `languageFactory` /
 * DuckDB pool handle) are rebuilt in-thread by the named factory export,
 * which is the SOLE place that interprets `serializableConfig`.
 */
export interface WorkerEnrichmentDescriptor {
  /** Absolute compiled-JS path; worker dynamic-imports it (DI rule). */
  providerModulePath: string;
  /**
   * Named factory export the worker calls to build the provider in-thread:
   *   `(config: <ProviderConfig>) => Promise<EnrichmentProvider>`
   * The factory itself is the rebuild seam — it does dynamic-imports of
   * non-serializable deps (language module path) and opens connections
   * (DuckDB daemon socket) inside the worker thread. The provider type
   * stays opaque to ingest; only the factory module knows its real shape.
   */
  providerFactoryExport: string;
  /**
   * `stateless` — any free worker; no routingKey; round-robin. Use only for
   * providers that carry no cross-call state (no shared caches, symbol tables,
   * or result buffers across file/chunk/finalize batches).
   * `collection-affinity` — pinned worker per `routingKey = collectionName`.
   * All file/chunk/finalize batches for the same collection land on the same
   * thread so providers can share in-process state across the ingest cycle.
   * Used by codegraph (symbolTable/chunkSymbolByLine). Git does NOT use this —
   * git runs inline (no workerDescriptor) so its blameByRelPath/enrichmentCache
   * are reused automatically on the main-thread instance.
   */
  dispatch: "stateless" | "collection-affinity";
  /**
   * Opt in to pass-1 EXTRACTION fan-out: the executor may split a file batch
   * across the workers this provider's affinity binding leaves idle, calling
   * `extractFileBatch` on each and handing the records to the pinned worker's
   * `absorbExtractedFiles`. Only meaningful together with
   * `dispatch: "collection-affinity"` — a stateless provider already spreads.
   *
   * Declaring it asserts that `extractFileBatch` is PURE per file: no store
   * write, no run-global accumulation, nothing the pinned worker owns. The
   * affinity contract is otherwise untouched — absorb, finalize, deferred
   * chunk work and release all stay on the one pinned thread.
   */
  extractionFanout?: boolean;
  /**
   * Opt in to per-LANGUAGE affinity (bd tea-rags-mcp-sgo8v): the executor may
   * serve one collection with one pinned worker per language partition instead
   * of one worker for the whole collection, so the pass-2 of each partition runs
   * concurrently rather than back to back. Only meaningful together with
   * `extractionFanout` — the partitions are fed by the same extract/absorb
   * split, every partition absorbing every record (see
   * {@link FileExtractionAbsorbRole}).
   *
   * `partitionByExtension` maps a file extension (with its dot) to the language
   * label the provider walks it as; a file whose extension is absent belongs to
   * no language and is served by the partition that owns collection
   * completion. Plain data — the executor reads it on the main thread.
   */
  languageAffinity?: { partitionByExtension: Readonly<Record<string, string>> };
  /**
   * Per-provider structured-clone-safe payload. Each provider declares its
   * own typed config inside its own module; ingest treats it as opaque
   * data. For git: `GitWorkerConfig`; for codegraph: `CodegraphWorkerConfig`.
   * The factory referenced by `providerFactoryExport` is the single place
   * that interprets this payload.
   */
  serializableConfig: unknown;
}

// --- Pass-1 extraction fan-out ---

/**
 * One language's share of an extraction unit's pass-1 cost.
 *
 * `ms` is that unit's OWN wall clock — an extraction worker measures only what
 * it parsed itself, so several units' figures are concurrent, not additive.
 * The executor merges them accordingly (see `FileExtractionFanoutBatch`).
 */
export interface FileExtractionPass1Telemetry {
  /** Wall clock this unit spent parsing files of this language. */
  ms: number;
  /** Files of this language the unit produced an extraction for. */
  files: number;
}

/**
 * What one `extractFileBatch` call hands back: the serializable extraction
 * records plus the pass-1 attribution the pinned worker folds into its own
 * phase timings at absorb time (the extraction worker has no run of its own to
 * report against).
 */
export interface FileExtractionFanoutBatch {
  extractions: FileExtraction[];
  pass1ByLanguage: Record<string, FileExtractionPass1Telemetry>;
}

// --- Enrichment scope ---

/**
 * How much enrichment a provider wants for one file.
 *   "full"      — file-level AND chunk-level enrichment (default).
 *   "file-only" — file-level only; skip the expensive chunk-churn walk.
 *   "none"      — skip both. The file stays indexed/searchable; only this
 *                 provider's signals are omitted for it.
 */
export type EnrichmentScope = "full" | "file-only" | "none";

// --- Enrichment provider ---

/**
 * One step inside a recovery batch. `done`/`total` count files in THAT batch.
 * `extract` is the read; `resolve` is the later write of the same files.
 * Recovery turns the two into one bar that does not jump backwards.
 */
export interface RecoveryFileProgress {
  phase: "extract" | "resolve";
  done: number;
  total: number;
}

export interface EnrichmentProvider {
  /** Namespace key for Qdrant payload: { [key].file: ..., [key].chunk: ... } */
  readonly key: string;
  /**
   * Revision of the computation that writes this provider's payload
   * (bd tea-rags-mcp-xi2r9). Bumped when an unchanged input now yields
   * different values under the same keys — no payload-key drift can see that.
   * A run that rebuilt the provider for every point stamps it on the registry
   * entry (`CollectionEntry.trajectoryVersions`); the trajectory-version drift
   * monitor compares the stamp and recommends `--force-enrichments <key>`.
   * Absent ⇒ the provider is not versioned and never reported.
   */
  readonly algorithmVersion?: number;

  // ── Query-side contract ──

  /** Payload signal descriptors (raw payload field docs for MCP schema generation) */
  readonly signals: PayloadSignalDescriptor[];
  /** Derived signal descriptors for reranking (normalized transforms of raw signals) */
  readonly derivedSignals: DerivedSignalDescriptor[];
  /** Typed filter parameters → Qdrant conditions */
  readonly filters: FilterDescriptor[];
  /** Trajectory-owned presets (weight configurations) */
  readonly presets: RerankPreset[];

  // ── Ingest-side contract ──

  /** Resolve the effective root for this provider (e.g. git repo root). */
  resolveRoot: (absolutePath: string) => string;
  /** Optional per-file transform applied at write time. */
  readonly fileSignalTransform?: FileSignalTransform;
  /**
   * Overlay keys this provider leaves OUT to say "no data" (git: a file or chunk
   * with no commit carries no `ageDays`). An overlay write MERGES into the
   * stored `<key>.<level>` object, so an omitted key would keep the value an
   * earlier run wrote; the enrichment writers therefore delete every key listed
   * here that the written overlay omits (bd tea-rags-mcp-9mwny). Bare inner
   * keys, per level; absent ⇒ the provider always writes its whole overlay and
   * nothing is deleted. A bare `enrichedAt` stamp is not an overlay and never
   * triggers the delete.
   */
  readonly optionalOverlayKeys?: OptionalOverlayKeys;
  /** File-level signal enrichment (prefetch at T=0, or backfill for specific paths) */
  buildFileSignals: (root: string, options?: FileSignalOptions) => Promise<Map<string, FileSignalOverlay>>;
  /** Chunk-level signal enrichment (streaming per-batch or post-flush). */
  buildChunkSignals: (
    root: string,
    chunkMap: Map<string, ChunkLookupEntry[]>,
    options?: ChunkSignalOptions,
  ) => Promise<Map<string, Map<string, ChunkSignalOverlay>>>;
  /**
   * Per-batch streaming file enrichment. Returns signals to apply immediately
   * for the given batch of repo-relative paths. Providers whose file signals
   * need the complete data set (codegraph graph metrics) return an empty map
   * and defer to finalizeSignals. Optional: when absent the coordinator falls
   * back to buildFileSignals({ paths: batchPaths }).
   */
  streamFileBatch?: (
    root: string,
    batchPaths: string[],
    options?: FileSignalOptions,
  ) => Promise<Map<string, FileSignalOverlay>>;
  /**
   * Deferred whole-repo FILE finalize, run once after the embedding stream.
   * Returns FILE-level overlays that require the complete data set (e.g. graph
   * fanIn p95 / transitive impact). Optional: providers that stream everything
   * (git) omit it or return an empty map. CHUNK-level deferred signals are NOT
   * returned here — providers that defer chunk signals set
   * `defersChunkEnrichment` and the coordinator runs a separate post-finalize
   * `buildChunkSignals` pass (see codegraph-chunk-defer-design spec).
   */
  finalizeSignals?: (root: string, options?: FileSignalOptions) => Promise<Map<string, FileSignalOverlay>>;
  /**
   * When true, this provider's CHUNK signals cannot be computed per-batch —
   * they depend on the whole finalized data set (codegraph: the graph is only
   * queryable after the run sink's finish()). The coordinator skips per-batch
   * chunk dispatch for such providers and runs ONE buildChunkSignals pass after
   * the file-level finalize. Absent / false ⇒ chunk signals stream per batch
   * (git).
   */
  readonly defersChunkEnrichment?: boolean;
  /**
   * When true, `buildChunkSignals` settles chunks EXPLICITLY: every chunk it
   * settles has an entry in the returned map — an EMPTY overlay settles it
   * without signal values — and a requested chunk it leaves out is one it could
   * not settle, so no caller may stamp `enrichedAt` on it (codegraph, bd
   * tea-rags-mcp-39xca.2). Absent / false ⇒ callers stamp every requested chunk
   * the map omits (git: a chunk with no commits).
   */
  readonly settlesChunksExplicitly?: boolean;
  /**
   * Per-file content hashes this provider has already persisted for
   * `collectionName`, as `relPath -> hash`, with `null` for a row written
   * before the provider stored hashes at all (bd tea-rags-mcp-6goqa).
   *
   * The coordinator diffs this against the run's eligible files to decide which
   * files a provider must re-extract before its store matches the code. A
   * provider that keeps no per-file store simply omits the method and the
   * repair pass skips it — git does exactly that.
   *
   * An empty map means "this provider knows nothing about this collection", so
   * a collection with no graph yet repairs everything, which is what a freshly
   * created versioned collection needs.
   */
  readPersistedFileHashes?: (physicalCollectionName: PhysicalCollectionName) => Promise<Map<string, string | null>>;
  /**
   * The persisted per-file pass-1 aggregate slices this provider holds for
   * `collectionName` that a run restricted to `runLanguages` can use (bd
   * tea-rags-mcp-weno4); `runLanguages` empty means an unrestricted run, the
   * same convention as the run spec's `languages`. Called on the MAIN-thread
   * provider instance, whose pool replaces a skewed daemon, and threaded to the
   * worker's finalize as {@link FileSignalOptions.pass1Aggregates} — see that
   * field for why the read happens on this side. Which languages a restriction
   * pulls in (a TypeScript run needs JavaScript's slices) is the provider's call.
   *
   * Optional and modelled on {@link readPersistedFileHashes}: a provider with no
   * pass-1 store omits it and the injection is simply absent, which is what git
   * does. A collection with no graph yet yields an empty list, not an error.
   */
  readPersistedPass1Aggregates?: (
    physicalCollectionName: PhysicalCollectionName,
    runLanguages: readonly string[],
  ) => Promise<CodegraphPass1FileAggregates[]>;
  /**
   * Narrow repo-relative `paths` to the ones this provider's per-file store can
   * ever hold a row for (bd tea-rags-mcp-65bkl). The write-side counterpart of
   * {@link readPersistedFileHashes}, and only the repair diff consults it.
   *
   * `shouldEnrich` cannot answer this. It decides whether a POINT is owed a
   * payload block, which for codegraph is deliberately wider than the walk: a
   * `tsconfig.json` or a `README.md` comes back `"full"` and carries an all-zero
   * codegraph block, but has no `CODEGRAPH_LANGUAGES` entry, so pass-1 drops it
   * and pass-2 writes no `cg_symbols_files` row. Diffing hashes over the wider
   * set reports every such file missing on EVERY run — `repaired=482` in
   * perpetuity on taxdome — and the run can do nothing about it.
   *
   * Absent ⇒ the provider persists whatever it is asked for and the repair set
   * is the `shouldEnrich`-eligible set unchanged. Must be a pure filter: same
   * order, same strings, subset only. `projectRoot` — the root the paths are
   * relative to — admits that project's declared test files into the
   * provider's exclusion (bd tea-rags-mcp-52wk3.10); absent ⇒ conventions only.
   */
  filterExtractablePaths?: (paths: readonly string[], projectRoot?: string) => string[];
  /**
   * Factory for the run-scoped commit discovery (bd tea-rags-mcp-82va1) —
   * the provider owns the window config (chunkMaxAgeMonths / timeout),
   * ChunkPhase owns the instance lifecycle (lazy create at first chunk
   * dispatch, dropped at drain). Construction is synchronous; the repo-wide
   * git log inside is lazy (first `commitsForFiles` / `getBugFixShas` call).
   * Providers whose chunk signals don't walk git history omit this.
   */
  createCommitDiscovery?: (repoRoot: string) => NonNullable<ChunkSignalOptions["commitDiscovery"]>;
  /**
   * Factory for the run-scoped off-thread chunk-churn walk thread
   * (bd tea-rags-mcp-iqpuu) — the provider owns the walk implementation
   * (the thread wraps the git domain's walk pipeline), ChunkPhase owns the
   * instance lifecycle (lazy create at first chunk dispatch, closed at
   * drain). Construction is synchronous; the worker thread is spawned
   * lazily on the first walk. Providers whose chunk signals don't walk git
   * history omit this.
   */
  createChunkChurnWalkThread?: () => NonNullable<ChunkSignalOptions["churnWalkThread"]>;
  /**
   * Optional per-run counters surfaced via
   * `EnrichmentMetrics.byProvider[provider.key]`. Returned shape is
   * provider-defined; coordinator stores it verbatim. Called once per
   * enrichment cycle by `CompletionRunner.run`; provider is expected to
   * reset internal counters after each call (or return values aggregated
   * since the last reset).
   */
  getRunMetrics?: () => ProviderRunMetrics | undefined;
  /**
   * Optional deletion hook — invoked by `EnrichmentCoordinator.notifyDeletions`
   * before sync removes the corresponding Qdrant points. Provider clears
   * its provider-owned state for those paths (e.g. codegraph deletes graph
   * edges + symbol-table entries; future providers might clear per-file
   * caches). Calling order is sync → coordinator → all providers →
   * qdrant.deletePoints, so if Qdrant deletion fails the provider state
   * is already consistent — preferable to the inverse: orphan graph
   * edges are silent corruption, orphan Qdrant points are just clutter.
   *
   * `paths` are repo-relative POSIX (same shape as buildFileSignals
   * `options.paths`). Provider is expected to be idempotent: receiving a
   * path it never enriched must be a no-op, not an error.
   */
  handleDeletedPaths?: (paths: string[], options?: DeletedPathOptions) => Promise<void>;
  /**
   * Optional — whether a deletion left this provider's derived (whole-graph)
   * state pruned but not recomputed (bd tea-rags-mcp-dy852). A reindex with
   * nothing else to do asks through `EnrichmentCoordinator#hasStaleDerivedState`
   * and, when true, drives `runFinalizeOnly` so the provider's finalize
   * recomputes. Absent ⇒ the provider keeps no such state.
   */
  hasStaleDerivedState?: (physicalCollectionName?: PhysicalCollectionName) => Promise<boolean>;
  /**
   * Optional — the whole-collection work a provider's finalize ends with, for a
   * reindex that finalized nothing (bd tea-rags-mcp-l1ot.2): a deletion-only
   * run, or one with no file to chunk. Such a run opens no enrichment run, so
   * `finalizeSignals` never fires; `EnrichmentCoordinator#runCollectionCompletion`
   * asks here instead, once, on the main-thread instance. `root` is this
   * provider's `resolveRoot` of the project. Must be best-effort (log, never
   * throw) and cheap when there is nothing to redo — every such run pays it.
   * Absent ⇒ the provider's finalize owns no whole-collection work.
   */
  completeCollection?: (root: string, options: EnrichmentCollectionCompletionOptions) => Promise<void>;
  /**
   * Optional — what the last `completeCollection` of `collectionName` swallowed,
   * one `<step>: <message>` per failed step, cleared by the read (bd
   * tea-rags-mcp-n6n3c). `completeCollection` stays best-effort; the coordinator
   * asks here right after it and downgrades the provider's terminal marker to
   * `degraded` when the list is non-empty, so the failure reaches
   * `get_index_status` and the `--json` outcome. Absent ⇒ nothing is reported.
   */
  takeCollectionCompletionFailures?: (physicalCollectionName: PhysicalCollectionName) => readonly string[];
  /**
   * Per-file enrichment policy. The coordinator classifies each file once
   * (FileClassification) and asks the provider how much enrichment it wants.
   * Absent ⇒ "full" (backward-compatible: existing providers enrich
   * everything as before). `classification` is duck-typed structurally
   * (contracts is pure — no infra import); the canonical type is
   * FileClassification in contracts/types/file-classification.ts.
   *
   * `fileLines` is the file's physical line count as the caller knows it: the
   * chunker's `moduleLines` when any chunk at hand carries it, otherwise the
   * largest chunk `endLine` at hand — a lower bound. Absent when the caller has
   * no chunk of the file (file-level dispatch by path). A provider declining
   * by size must therefore treat absent as "not oversized", and should decline
   * only the CHUNK level (`"file-only"`): file-level callers never know the
   * count, so a size-driven `"none"` would be answered differently per caller
   * (bd tea-rags-mcp-2brzq).
   */
  shouldEnrich?: (file: {
    relPath: string;
    classification: { isSource: boolean; isGenerated: boolean; isDocumentation: boolean; isTest: boolean };
    fileLines?: number;
  }) => EnrichmentScope;
  /**
   * Worker-pool descriptor for the unified enrichment executor. Absent ⇒
   * `WorkerPoolEnrichmentExecutor` runs this provider on the main thread
   * (graceful inline fallback for providers not yet migrated). Present ⇒
   * executor dispatches calls through the pool per `dispatch` mode.
   *
   * Data-only by design: provider DECLARES, executor DISPATCHES. Provider
   * never references `EnrichmentExecutor` or `WorkerPool`, so the inline ↔
   * worker swap stays transparent. See `.claude/rules/domains-language.md`
   * (worker DI via module-path injection).
   */
  readonly workerDescriptor?: WorkerEnrichmentDescriptor;
  /**
   * In-batch progress for a repeat index's recovery pass. Recovery binds a
   * listener on the main-thread provider, the provider calls it while it
   * reads files (`extract`) and again while it writes them (`resolve`), then
   * recovery unbinds. Optional: a provider that never reports still gets one
   * update per recovered batch. A function, so it does not cross the
   * worker-pool clone boundary — there the bar advances per batch only.
   */
  bindRecoveryProgress?: (listener: ((event: RecoveryFileProgress) => void) | undefined) => void;
  /**
   * Optional release hook the worker calls when the executor signals
   * `releaseRun(handle)` at the end of the latest run on the collection. The provider drops per-collection in-memory state held on the
   * cached instance (codegraph: `symbolTable` / `chunkSymbolByLine` via
   * `clearRunState`; git: no-op — no cross-call state). Failures are
   * swallowed by the worker (bounded memory wins over perfect cleanup): the
   * next index pass rebuilds the provider from scratch.
   */
  readonly onRelease?: () => Promise<void>;
  /**
   * yl9tv Task 5b — cross-pass channel. When set, the ingest chunk pass tees
   * each file's codegraph `FileExtraction` (produced from the SAME worker parse
   * it chunked with) here instead of the provider re-parsing. The codegraph
   * provider SYNC-APPENDS it (root-relative `relPath`) to a DETERMINISTIC
   * per-collection input spill on disk. This runs on the MAIN-thread provider
   * instance (the coordinator calls it directly); the off-thread worker's
   * `finalizeSignals` later reads that same deterministic path (both pools share
   * `rootDir`) and drains it — the disk file IS the main→worker bridge. Providers
   * without a codegraph spill (git) omit this. Fire-and-forget by contract; the
   * provider dedups + swallows IO errors internally (best-effort spill). SYNC by
   * design (`appendFileSync`) — the bytes must be flushed before the worker's
   * finalize reads them, and the call is made directly on the main-thread
   * instance (never dispatched through the worker executor), so it returns void.
   * `projectRoot` is the root `extraction.relPath` is relative to, as in
   * `filterExtractablePaths`.
   */
  acceptExtraction?: (
    extraction: FileExtraction,
    options?: { collectionName?: PhysicalCollectionName; projectRoot?: string },
  ) => void;
  /**
   * yl9tv Task 5b — truncate the per-collection input spill + reset the
   * main-side dedup set at run start. Called by `coordinator.beginRun` on the
   * MAIN-thread provider BEFORE any `acceptExtraction`, ONLY when the run is
   * cross-pass (full index). Idempotent. Providers without an input spill (git)
   * omit this.
   */
  beginExtractionRun?: (physicalCollectionName?: PhysicalCollectionName) => void;
  /**
   * Cross-pass end-of-file-phase seam — mirror of `beginExtractionRun`. Called by
   * `CompletionRunner` on the MAIN-thread provider AFTER the file phase drains
   * and BEFORE the WORKER's `finalizeSignals` (`runFinalize`) is dispatched, ONLY
   * when the run is cross-pass. Flushes the MAIN instance's sub-cadence node-def
   * remainder (the `acceptExtraction` buffer's `N mod flushCadence` tail that the
   * eager batch threshold never reached) durably before pass-2 resolves edges —
   * the WORKER's own remainder flush sees only its empty buffer, so without this
   * seam the MAIN remainder is discarded by the next run's reset (dangling edges).
   * Awaited (unlike sync `beginExtractionRun`) so nodes-before-edges holds across
   * the MAIN↔WORKER instance boundary. Providers without an input spill (git) omit
   * this.
   */
  endExtractionRun?: (physicalCollectionName?: PhysicalCollectionName) => Promise<void>;
  /**
   * Cross-pass run-END seam — the other bookend of `beginExtractionRun`. Called
   * by the coordinator on the MAIN-thread provider once a cross-pass run's
   * completion settles, on success AND failure, ONLY when the run is cross-pass.
   * Deletes the run's input spill: the worker's drain already removed it on the
   * happy path, so this reclaims what a run that never reached the drain left
   * behind. Synchronous, idempotent, never throws. Providers without an input
   * spill (git) omit this.
   */
  discardExtractionRun?: (physicalCollectionName?: PhysicalCollectionName) => void;
  /**
   * Pass-1 fan-out, extraction half. Parse + walk `paths` and return the
   * records — nothing else. MUST be pure with respect to everything the
   * collection-pinned worker owns: no store write, no symbol-table upsert, no
   * run-global merge, no spill. That purity is what lets the executor run this
   * on ANY free worker while the pinned one keeps its accumulated run state.
   *
   * Declared together with `workerDescriptor.extractionFanout`; a provider that
   * omits either keeps the single-threaded `streamFileBatch` path.
   */
  extractFileBatch?: (root: string, paths: string[], options?: FileSignalOptions) => Promise<FileExtractionFanoutBatch>;
  /**
   * Pass-1 fan-out, absorb half — the mirror of `extractFileBatch`, and the
   * ONLY half that runs on the pinned worker. Takes records produced elsewhere
   * and performs exactly what `streamFileBatch` would have done after its own
   * parse: symbol table, durable node defs, run-global merge, spill append.
   *
   * `pass1ByLanguage` is the merged attribution of the extraction units that
   * produced these records, folded into the provider's phase timings here
   * because the pinned worker is the one that reports the run.
   *
   * `absorbRoles`, aligned index-for-index with `extractions`, is set only under
   * `workerDescriptor.languageAffinity` (bd tea-rags-mcp-sgo8v); absent, every
   * record is `own`.
   */
  absorbExtractedFiles?: (
    root: string,
    extractions: FileExtraction[],
    options?: FileSignalOptions & {
      pass1ByLanguage?: Record<string, FileExtractionPass1Telemetry>;
      absorbRoles?: readonly FileExtractionAbsorbRole[];
    },
  ) => Promise<void>;
}

// Re-export for convenience
export type { ChunkLookupEntry } from "./chunker.js";
