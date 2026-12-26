/**
 * Ingest domain DTOs — indexing request/response types.
 *
 * App-facing types only. Internal pipeline types stay in core/types.ts.
 */

import type { RustcDriverStatus } from "../../../contracts/rustc-driver-status.js";
import type { ResidualPassReport } from "../../../contracts/types/codegraph-residual.js";
import type { DocDriftSummary, DocReferenceSummary } from "../../../contracts/types/codegraph-storage.js";
import type { IndexCollectionRun } from "../../../contracts/types/collection-run.js";
import type { EmbeddingStampHealth } from "../../../contracts/types/embedding-stamp-health.js";
import type { EnrichmentHealthMap } from "../../../contracts/types/enrichment.js";
import type { LlamaServerPoolHealth } from "../../../contracts/types/llama-server-pool-health.js";
import type { EmbeddingIdentityDrift } from "../../../contracts/types/project-config.js";
import {
  isRestrictingRechunkSelector,
  type RechunkFileSelector,
  type RechunkTestFileScope,
} from "../../../contracts/types/rechunk.js";
import type { EmbeddingProducerStarvation, EmbeddingThroughputOptimum } from "../../../contracts/types/registry.js";
import type { WorktreeSeedReport } from "../../../contracts/types/worktree.js";
import type {
  CodegraphResolveSummary,
  EnrichmentMetrics,
  EnrichmentProgressCallback,
  EnrichmentProgressEvent,
  IndexHolesSummary,
  IndexingStatus,
  ProgressUpdate,
  RejectedRecipeFile,
  SkippedFilesSummary,
  UnmatchedRecipePath,
} from "../../../types.js";
import type { CollectionIdentifier } from "./common.js";
import type { ProjectCollectionsStatus } from "./registry.js";
import type { WorkingTreeMarker } from "./working-tree.js";

// Re-export the enrichment progress contract on the public surface so cli/mcp
// consumers import it without crossing into core/types.ts directly.
export type { EnrichmentProgressCallback, EnrichmentProgressEvent };

// ---------------------------------------------------------------------------
// Indexing options
// ---------------------------------------------------------------------------

export interface IndexOptions {
  forceReindex?: boolean;
  extensions?: string[];
  ignorePatterns?: string[];
  /**
   * Rebuild the enrichment layer for the whole index, restricted to these
   * provider-key selectors (`all`, `git`, `codegraph`, `codegraph.symbols`, …).
   *
   * The working tree is synced incrementally first — embeddings are paid only
   * for files that actually changed — and the enrichment layer is then rebuilt
   * for every point, not just the unenriched ones. Use when a provider's OUTPUT
   * changed (new signal, new walker, new resolution strategy) while the source
   * did not. Mutually exclusive with `forceReindex`, which rebuilds everything
   * including the vectors.
   */
  forceEnrichments?: string[];
  /**
   * After codegraph enrichment, ask this model (`kev`) about the call sites the
   * static resolver left ambiguous or dynamic, and add its confident verdicts as
   * model edges. Never fails the run: an unreachable model ends that pass
   * skipped.
   */
  resolveResidual?: string;

  /**
   * Restrict the run to points of these languages.
   *
   * The second, orthogonal selector: `forceEnrichments` says WHAT to recompute,
   * this says WHICH points to touch. Valid on both force modes and refused on a
   * plain incremental, where the changed-file set already defines the scope.
   *
   * Under `forceEnrichments` it narrows the recompute. Under `forceReindex` it
   * makes the run a SCOPED force (see {@link rechunkSelectorOf}): the files of
   * these languages are re-chunked in place on the live collection and every
   * other point stays as it is (bd tea-rags-mcp-j4oww). It no longer builds a
   * new collection holding only these languages.
   */
  languages?: string[];

  /**
   * Scoped force: re-chunk the indexed files this picomatch pattern selects
   * (leading `!` negates; dot directories match). Same predicate as the search
   * `pathPattern`. Requires `forceReindex`.
   */
  pathPattern?: string;

  /**
   * Scoped force: `only` re-chunks test files, `exclude` everything else — the
   * classification behind the search `testFile` filter. Requires `forceReindex`.
   */
  testFile?: RechunkTestFileScope;

  /** Scoped force: re-chunk files with these extensions (`.rb` or `rb`). Requires `forceReindex`. */
  fileExtensions?: string[];

  /** Scoped force: re-chunk exactly these project-relative files. Requires `forceReindex`. */
  files?: string[];

  /**
   * First index only: may the new collection be seeded from a registered
   * sibling working tree of the same repository (bd tea-rags-mcp-k8gac)?
   *
   * When the path has no collection yet and another working tree of the same
   * repository is indexed with stamps identical to this run's, the sibling's
   * footprint is cloned and the ordinary incremental sync embeds only the files
   * that differ — the embedding phase is ~92% of a first index. Defaults to
   * true; `false` forces an ordinary first index. Ignored on every other run.
   */
  seedFromWorktree?: boolean;

  /**
   * Internal run field — in no MCP or CLI schema. Set by the project run
   * orchestrator to index ONE collection of a project that declares
   * sub-collections (bd tea-rags-mcp-fl2q.2). Absent → the run indexes the
   * path's own collection, exactly as before.
   */
  collectionRun?: IndexCollectionRun;

  /**
   * One collection of a project that declares sub-collections (bd
   * tea-rags-mcp-fl2q.2.7): `"main"` or a declared name → only that one is
   * indexed. Absent → main and every declared sub-collection. An undeclared
   * name is rejected. A list runs exactly those (main only when named).
   */
  collection?: string | string[];
}

/**
 * How one collection of a project run settled (bd tea-rags-mcp-fl2q.2.7). A
 * failed sub-collection never fails the run: its typed error is recorded here.
 */
export interface CollectionIndexOutcome {
  /** `"main"` or the declared sub-collection name. */
  collection: string;
  /** Logical alias of the collection. */
  collectionName: string;
  /**
   * `skipped`: the run did not apply to this collection — a project-wide
   * `forceEnrichments` selection no provider of its composition matches (bd
   * tea-rags-mcp-y7swm). `skipReason` says why; it is not a failure.
   */
  status: IndexStats["status"] | "failed" | "skipped";
  filesRouted: number;
  /** Added, modified and deleted files this run, or indexed files on a full build. */
  filesChanged?: number;
  chunksCount?: number;
  error?: { code: string; message: string };
  /** Why a `skipped` collection did not run; absent for every other status. */
  skipReason?: string;
  /**
   * A sub-collection's embedding identity the run kept against its
   * collections.yml declaration (bd tea-rags-mcp-bp46g.2); absent when none.
   */
  envDrift?: EmbeddingIdentityDrift[];
  /** Recipe files this collection rejected, with their reasons (bd tea-rags-mcp-hyp8y); absent when none. */
  rejectedRecipeFiles?: RejectedRecipeFile[];
  /** `paths` globs of this collection's recipes that name no project file (bd tea-rags-mcp-hyp8y); absent when none. */
  unmatchedRecipePaths?: UnmatchedRecipePath[];
}

/**
 * Whether these options select the enrichment RECOMPUTE path instead of an
 * indexing pass.
 *
 * One source of truth for a branch two layers care about: `IndexingOps#run`
 * dispatches on it, and the CLI's index worker reads it to attribute the run's
 * phase timings — a recompute's wall time belongs to enrichment, not to
 * embedding. The worker used to hand-mirror the condition, which is how the two
 * drifted into disagreeing about what the run had just done
 * (bd tea-rags-mcp-ghcof). It lives next to {@link IndexOptions} because it is a
 * statement about the shape of those options, not about either caller.
 */
export function isEnrichmentRecompute(
  options: IndexOptions | undefined,
): options is IndexOptions & { forceEnrichments: string[] } {
  return (options?.forceEnrichments?.length ?? 0) > 0;
}

/**
 * The file selector of a SCOPED force, or `undefined` when these options do not
 * ask for one (bd tea-rags-mcp-j4oww).
 *
 * `forceReindex` plus any file filter is a scoped force: the selected indexed
 * files are re-chunked in place on the live collection. `forceReindex` alone
 * stays the whole-project rebuild into a new collection. Lives here for the same
 * reason as {@link isEnrichmentRecompute}: `IndexingOps#run` dispatches on it
 * and the CLI worker reads it, and two hand-mirrored conditions drift.
 */
export function rechunkSelectorOf(options: IndexOptions | undefined): RechunkFileSelector | undefined {
  if (!options?.forceReindex) return undefined;
  const selector: RechunkFileSelector = {
    ...(options.languages ? { languages: options.languages } : {}),
    ...(options.pathPattern !== undefined ? { pathPattern: options.pathPattern } : {}),
    ...(options.testFile !== undefined ? { testFile: options.testFile } : {}),
    ...(options.fileExtensions ? { fileExtensions: options.fileExtensions } : {}),
    ...(options.files ? { files: options.files } : {}),
  };
  if (!isRestrictingRechunkSelector(selector)) return undefined;
  // A scanner `extensions` list is a restriction too: alongside a scope it
  // narrows the selection (conjunction), never widens it. On its own it keeps
  // meaning what it always did — the plain full rebuild's scanner filter.
  if (options.extensions?.length && !selector.fileExtensions) selector.fileExtensions = options.extensions;
  return selector;
}

// ---------------------------------------------------------------------------
// Indexing inputs
// ---------------------------------------------------------------------------

/**
 * Input DTO for `indexCodebase`. Identifies the target collection via
 * {@link CollectionIdentifier} (collection > project > path) and carries
 * optional indexing knobs.
 */
export interface IndexCodebaseInput extends Omit<CollectionIdentifier, "collection">, IndexOptions {}

// ---------------------------------------------------------------------------
// Indexing results
// ---------------------------------------------------------------------------

export interface IndexStats {
  /**
   * Embedding models project config declares that this run did not apply,
   * because the index it extends was built with another (bd
   * tea-rags-mcp-fl2q.1.4). Set by the App only when non-empty; an env
   * declaration never lands here — a server's spawn env is its default, not
   * this project's declaration.
   */
  envDrift?: EmbeddingIdentityDrift[];
  filesScanned: number;
  /** Files of this collection after routing; present only on a routed run (`IndexOptions.collectionRun`). */
  filesRouted?: number;
  filesIndexed: number;
  chunksCreated: number;
  durationMs: number;
  status: "completed" | "partial" | "failed";
  errors?: string[];
  /** Git enrichment status */
  enrichmentStatus?: "completed" | "partial" | "skipped" | "background" | "failed";
  enrichmentDurationMs?: number;
  /** Detailed enrichment metrics (file/chunk signal breakdown) */
  enrichmentMetrics?: EnrichmentMetrics;
  /** Present only during auto-reindex via index_codebase */
  changeDetails?: {
    filesAdded: number;
    filesModified: number;
    filesDeleted: number;
    filesNewlyIgnored: number;
    filesNewlyUnignored: number;
    chunksAdded: number;
    chunksDeleted: number;
    /** Previously-quarantined files re-attempted this pass (unchanged content). */
    filesRetried: number;
    /** Mirrors `ChangeStats.filesSkippedDueToDeleteFailure`; present only when non-zero. */
    filesSkippedDueToDeleteFailure?: number;
    /** Mirrors `ChangeStats.filesFailedToDelete`; present only when non-zero. */
    filesFailedToDelete?: number;
    /** Mirrors `ChangeStats.filesRechunked`; present only on a scoped force. */
    filesRechunked?: number;
    /** Mirrors `ChangeStats.filesHolesRepaired`; present only when non-zero. */
    filesHolesRepaired?: number;
  };
  /** First index only: whether the collection was seeded from a sibling working tree, and why not. */
  worktreeSeed?: WorktreeSeedReport;
  /**
   * Files a non-quarantinable runtime error dropped and that still hold no
   * points after this run (skip record, reason `runtimeError`). They are kept
   * out of the saved snapshot, so the next run retries them. Omitted when zero
   * (bd tea-rags-mcp-muj77).
   */
  runtimeSkippedFiles?: number;
  /**
   * Recipe files of this run's collection that break the recipe format and hold
   * no point (bd tea-rags-mcp-hyp8y) — the whole collection's, not only this
   * run's. In a project run each collection's own list is on `collections[]`.
   * Omitted when none.
   */
  rejectedRecipeFiles?: RejectedRecipeFile[];
  /** How the rustc call-site driver settled for this run (bd s3i8m T9); rendered as one line. */
  rustcDriver?: RustcDriverStatus;
  /** Project run with sub-collections: one outcome per collection, main first, then declaration order. */
  collections?: CollectionIndexOutcome[];
  /** Registered sub-collections the project no longer declares — never indexed, never deleted. */
  orphanCollections?: string[];
}

export interface ChangeStats {
  /** Files of this collection after routing; present only on a routed run (`IndexOptions.collectionRun`). */
  filesRouted?: number;
  filesAdded: number;
  filesModified: number;
  filesDeleted: number;
  /** Files removed from index because they now match ignore patterns */
  filesNewlyIgnored: number;
  /** Files added to index because they no longer match ignore patterns */
  filesNewlyUnignored: number;
  /** Mirrors `IndexStats.runtimeSkippedFiles`; omitted when zero. */
  runtimeSkippedFiles?: number;
  /** Previously-quarantined files re-attempted this pass (unchanged content). */
  filesRetried: number;
  chunksAdded: number;
  chunksDeleted: number;
  durationMs: number;
  status: "completed" | "partial" | "failed";
  /** Git enrichment status */
  enrichmentStatus?: "completed" | "partial" | "skipped" | "background" | "failed";
  enrichmentDurationMs?: number;
  /** Detailed enrichment metrics (file/chunk signal breakdown) */
  enrichmentMetrics?: EnrichmentMetrics;
  /**
   * Files whose upsert was skipped because their delete silently failed.
   * Their old chunks remain in the index; the saved snapshot keeps their
   * previous hash, so the next reindex detects them as modified and retries.
   * Present only when at least one path was blocked (see Phase 3.2).
   */
  filesSkippedDueToDeleteFailure?: number;
  /**
   * Files removed from disk (deleted or newly ignored) whose old chunks could
   * not be deleted, so they remain in the index. Present only when at least one
   * such delete failed; the run is then reported as "partial". The saved
   * snapshot keeps listing them, so the next reindex retries the delete.
   */
  filesFailedToDelete?: number;
  /**
   * Scoped force only (bd tea-rags-mcp-j4oww): indexed files the selector forced
   * into the work set. They re-chunk as modified files, so `filesModified`
   * counts them too.
   */
  filesRechunked?: number;
  /**
   * Index holes this pass repaired (GitHub #10): files the snapshot listed as
   * indexed that held no points. They re-chunk as modified files, so
   * `filesModified` counts them too. Present only when non-zero.
   */
  filesHolesRepaired?: number;
}

// ---------------------------------------------------------------------------
// Index status
// ---------------------------------------------------------------------------

export interface IndexStatus {
  /** @deprecated Use `status` instead. True only when status is 'indexed'. */
  isIndexed: boolean;
  /**
   * Set when the path asked about is a working tree read against another
   * index (live D10): the status is THAT index's, and this is its root.
   */
  indexPath?: string;
  /** The working tree's marker beside `indexPath` (bd tea-rags-mcp-xi2r9). */
  workingTree?: WorkingTreeMarker;
  /** Sub-collection state of an indexed project that has children or declarations (bd tea-rags-mcp-fl2q.2.9). */
  subCollections?: ProjectCollectionsStatus;
  /**
   * A named sub-collection's status: the embedding identity its next
   * incremental run keeps against its declaration (bd tea-rags-mcp-bp46g.2).
   */
  envDrift?: EmbeddingIdentityDrift[];
  /** Current indexing status */
  status: IndexingStatus;
  collectionName?: string;
  filesCount?: number;
  chunksCount?: number;
  lastUpdated?: Date;
  languages?: string[];
  /** Embedding model used to index this collection */
  embeddingModel?: string;
  /** Qdrant URL (useful for embedded Qdrant with dynamic ports) */
  qdrantUrl?: string;
  /** Per-provider enrichment health (e.g. { git: { file: ..., chunk: ... } }) */
  enrichment?: EnrichmentHealthMap;
  /** BM25 sparse vector version (from schema metadata) */
  sparseVersion?: number;
  /** Codegraph resolve-quality from the persisted cg_run_stats table (tea-rags-mcp-ykj7 / cnqrg / 7m5xz). */
  codegraphResolve?: CodegraphResolveSummary;
  /**
   * On-disk size of the codegraph database in bytes, when CODEGRAPH_ENABLED.
   * Reported separately from the Qdrant collection size
   * (`infraHealth.qdrant.indexSizeBytes`). Omitted when codegraph disabled or
   * absent.
   */
  codegraphSizeBytes?: number;
  /**
   * Files the index holds NO points for by design (secrets gate, compiled
   * bundle, blank content), counted by reason over the whole index (bd
   * tea-rags-mcp-6xdwe). Omitted when none. `sample` is attached only by the
   * CLI `index-codebase --json` result, never by `get_index_status`. Also
   * counts the retryable `runtimeError` skips (bd tea-rags-mcp-muj77).
   */
  skippedFiles?: SkippedFilesSummary;
  /**
   * Recipe files a collection of type `recipes` rejected, with their reasons
   * (bd tea-rags-mcp-hyp8y). Omitted when none.
   */
  rejectedRecipeFiles?: RejectedRecipeFile[];
  /**
   * Snapshot files that hold no points and are neither skipped nor quarantined
   * (bd tea-rags-mcp-muj77). Omitted when none or when the stats predate the
   * snapshot.
   */
  indexHoles?: IndexHolesSummary;
  /**
   * Minimal per-run enrichment metrics (matched/missed/durations).
   * Omitted at status-read time: full EnrichmentMetrics is in-memory per-run only;
   * the persisted marker stores only a subset per provider level (matchedFiles,
   * missedFiles, durationMs, unenrichedChunks). Task 7 sources enrichmentMetrics
   * from IndexStats.enrichmentMetrics returned by the live indexing run instead.
   */
  enrichmentMetrics?: EnrichmentMetrics;
  /**
   * Seed outcome of the live indexing run, carried like `enrichmentMetrics`:
   * never read at status time, attached by the CLI worker from
   * `IndexStats.worktreeSeed` so `--json` reports it.
   */
  worktreeSeed?: WorktreeSeedReport;
  /** How the rustc call-site driver settled for this run (bd s3i8m T9); rendered as one line. */
  rustcDriver?: RustcDriverStatus;
  /** Doc reference graph summary read from the codegraph DB (bd kv08a T6); absent when unreadable. */
  docReferences?: DocReferenceSummary;
  /** Doc drift over live docs (bd tea-rags-mcp-ltqx3) — the prime line's counts; absent when unreadable. */
  docDrift?: DocDriftSummary;
  /**
   * The collection's last residual pass in this process (`--resolve-residual`,
   * or the cache-only re-apply of an index run). Never persisted.
   */
  residualResolution?: ResidualPassReport;
  /**
   * Outcome of a live scoped force (bd tea-rags-mcp-j4oww), carried like
   * `worktreeSeed`: attached by the CLI worker from `IndexStats.changeDetails`.
   * `filesModified` includes the re-chunked files plus any genuinely changed.
   */
  scopedRechunk?: { filesRechunked: number; filesModified: number; chunksAdded: number; chunksDeleted: number };
  /** Per-collection outcomes of a sub-collection project run, carried like `worktreeSeed` from `IndexStats.collections`. */
  collections?: CollectionIndexOutcome[];
  /** Carried like `collections`, from `IndexStats.orphanCollections`. */
  orphanCollections?: string[];
  /**
   * Registered project alias for this collection, when one exists.
   * Intentionally unset in StatusModule to keep it registry-free (domain-boundary
   * rule). Resolved at the CLI layer in Task 7.
   */
  projectName?: string;
  /** Infrastructure health status (Qdrant + embedding provider) */
  infraHealth?: {
    qdrant: {
      available: boolean;
      url: string;
      /** Qdrant collection health. `yellow` = background optimization running. */
      status?: "green" | "yellow" | "red";
      /** Optimizer state (`"ok"` or `"unknown"`). */
      optimizerStatus?: string;
      /** Running daemon's reported server version (raw GET `/`). Omitted when unreachable. */
      version?: string;
      /**
       * Actual on-disk size in bytes of the embedded collection's storage
       * directory, summed at status-read time. Embedded Qdrant only — omitted
       * for external Qdrant (no filesystem access) and on any fs error.
       */
      indexSizeBytes?: number;
      /**
       * Vector quantization mode (`turbo` 8x / `scalar` int8 / `none`), read
       * from the live collection config. Omitted when the collection does not
       * yet exist or the info probe is unavailable.
       */
      quantization?: "turbo" | "scalar" | "none";
    };
    embedding: {
      available: boolean;
      provider: string;
      url?: string;
      /** Endpoint currently in use once runtime failover is factored in. Under
       *  failover this differs from `url` — a run that lived on the fallback
       *  says so here rather than only in the debug log. */
      activeUrl?: string;
      /** Live reachability of the CONFIGURED primary endpoint, independent of failover. */
      primaryAvailable?: boolean;
      /** Why the primary read unavailable (errno cause / foreign process); only when it did. */
      primaryUnavailableReason?: string;
      fallbackUrl?: string;
      /** Live reachability of the fallback endpoint. Omitted when no fallback configured. */
      fallbackAvailable?: boolean;
      /** Why the fallback read unavailable; only when it did. */
      fallbackUnavailableReason?: string;
      /**
       * Embed batch size and concurrency the throughput tuner last settled on
       * for the ACTIVE endpoint + model (bd tea-rags-mcp-7ju66), read from the
       * registry the run recorded into. Omitted when nothing has settled yet.
       */
      throughputTune?: EmbeddingThroughputOptimum;
      /**
       * Whether the project's last run was bound by the chunk producer rather
       * than the embedding server (bd tea-rags-mcp-y1ynz) — a starved run's
       * throughput is not the server's ceiling. Omitted when no run recorded one.
       */
      producerStarvation?: EmbeddingProducerStarvation;
      /**
       * A managed llama-server pool still provisioning, retrying or failed for
       * the provider's model (bd tea-rags-mcp-lfs8e.8). Omitted when healthy.
       */
      llamaServerPool?: LlamaServerPoolHealth;
    };
    /**
     * The collection's registry embedding stamp does not resolve, so searches
     * fall back to the process default binding (bd tea-rags-mcp-csprg).
     * Omitted when the stamp is fine or no resolver is wired.
     */
    embeddingStamp?: EmbeddingStampHealth;
  };
}

// ---------------------------------------------------------------------------
// Progress reporting
// ---------------------------------------------------------------------------

export type ProgressCallback = (progress: ProgressUpdate) => void;
