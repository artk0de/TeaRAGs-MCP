// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

/**
 * Type definitions for code vectorization module.
 *
 * Types referenced from `contracts/` (ChunkLookupEntry, ProviderRunMetrics,
 * IngestCodeConfig, EnrichmentHealthMap) now live in contracts; re-exported
 * here for back-compat with consumers that still reference the old root path.
 * New code should import from `contracts/` directly (or via `api/public`).
 */

import type { RustcDriverStatus } from "./contracts/rustc-driver-status.js";
import type { ResidualPassReport } from "./contracts/types/codegraph-residual.js";
import type { DocDriftSummary, DocReferenceSummary } from "./contracts/types/codegraph-storage.js";
import type { IndexCollectionRun } from "./contracts/types/collection-run.js";
import type { EmbeddingStampHealth } from "./contracts/types/embedding-stamp-health.js";
import type { EnrichmentHealthMap } from "./contracts/types/enrichment.js";
import type { IngestIgnoreContribution } from "./contracts/types/ingest-config.js";
import type { LlamaServerPoolHealth } from "./contracts/types/llama-server-pool-health.js";
import type { CollectionContentType } from "./contracts/types/project-config.js";
import type { ProviderRunMetrics } from "./contracts/types/provider.js";
import type { RechunkTestFileScope } from "./contracts/types/rechunk.js";
import type { RecipePayload } from "./contracts/types/recipe.js";
import type { EmbeddingProducerStarvation, EmbeddingThroughputOptimum } from "./contracts/types/registry.js";
import type { WorktreeSeedReport } from "./contracts/types/worktree.js";

// Back-compat re-exports of types relocated into contracts/.
export type { IngestCodeConfig } from "./contracts/types/ingest-config.js";
export type { ChunkLookupEntry } from "./contracts/types/chunker.js";
export type { ProviderRunMetrics } from "./contracts/types/provider.js";

/** Config for IngestFacade trajectory enrichment setup */
export interface TrajectoryIngestConfig {
  enableGitMetadata?: boolean;
  trajectoryGit?: {
    logMaxAgeMonths: number;
    logTimeoutMs: number;
    chunkConcurrency: number;
    blamePoolSize?: number;
    chunkMaxAgeMonths: number;
    chunkTimeoutMs: number;
    chunkMaxFileLines: number;
  };
}

export interface ScannerConfig {
  supportedExtensions: string[];
  ignorePatterns: string[];
  customIgnorePatterns?: string[];
  /** Per-owner contributions (the languages' aggregate) — see `IngestIgnoreContribution`. */
  ignoreContributions?: readonly IngestIgnoreContribution[];
}

export interface ChunkerConfig {
  chunkSize: number;
  chunkOverlap: number;
  maxChunkSize: number;
  /**
   * Absolute path to the compiled `domains/language` barrel (`index.js`), used
   * by the chunker worker (a second composition root) to load native language
   * providers + the `LanguageFactory` / `DefaultSymbolIdComposer` via a
   * RUNTIME dynamic `import(path)`. Injected as a serializable string through
   * `workerData` so it survives the `postMessage` boundary (functions / native
   * handles do not). Passing a runtime string — not a static import — is what
   * keeps `domains/ingest` free of any `domains/language` import (the
   * leaf-domain eslint guard inspects only literal import specifiers, never a
   * variable path). Optional: the main-thread chunker (tests, single-thread)
   * receives a fully-built `LanguageFactoryDescriptor` via DI and ignores this.
   */
  languageModulePath?: string;
  /**
   * Absolute root of the project being indexed, threaded to the chunker worker
   * so it can walk the project's dependency manifests once per worker and gate
   * framework vocabularies (Python frameworks, Ruby gem-gated DSL) on what the project declares — the cross-pass
   * extraction the worker produces must answer to the same gate the codegraph
   * provider's own pass does, or a fresh index and a recompute disagree.
   *
   * The ROOT rather than the parsed set: the walk needs a `LanguageFactory` to
   * know which files are manifests, and the worker is the composition root that
   * has one (a `Set` would not survive the `workerData` JSON transport either).
   * Undefined → no walk → every vocabulary active. bd tea-rags-mcp-w205u.1.
   */
  projectRoot?: string;
  /**
   * What the run's collection declares to hold. `recipes` cuts a markdown file
   * into exactly one chunk (`RecipeChunker`, bd tea-rags-mcp-hyp8y); absent and
   * every other type chunk by the file's language alone.
   */
  collectionContentType?: CollectionContentType;
}

export interface IndexOptions {
  forceReindex?: boolean;
  extensions?: string[];
  ignorePatterns?: string[];
  /**
   * Rebuild the enrichment layer for the whole index, restricted to these
   * provider-key selectors (`all`, `git`, `codegraph`, `codegraph.symbols`, …).
   * Syncs the working tree incrementally first, so embeddings are paid only for
   * files that changed. Mutually exclusive with `forceReindex`. Mirrors the
   * public DTO in `api/public/dto/ingest.ts`.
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
   * Restrict the run to points of these languages. Valid with `forceEnrichments`
   * (narrows the recompute) and with `forceReindex` (a scoped force: re-chunks
   * those files in place); refused on a plain incremental. Mirrors the public
   * DTO in `api/public/dto/ingest.ts`.
   */
  languages?: string[];

  /** Scoped force: re-chunk files matching this picomatch pattern. Mirrors the public DTO. */
  pathPattern?: string;
  /** Scoped force: re-chunk only test files, or everything but them. Mirrors the public DTO. */
  testFile?: RechunkTestFileScope;
  /** Scoped force: re-chunk files with these extensions. Mirrors the public DTO. */
  fileExtensions?: string[];
  /** Scoped force: re-chunk exactly these project-relative files. Mirrors the public DTO. */
  files?: string[];

  /**
   * First index only: may the new collection be seeded from a registered
   * sibling working tree of the same repository (bd tea-rags-mcp-k8gac)?
   * Defaults to true; `false` forces an ordinary first index. Mirrors the
   * public DTO in `api/public/dto/ingest.ts`.
   */
  seedFromWorktree?: boolean;
  /** One collection of a project run (bd tea-rags-mcp-fl2q.2). Mirrors the public DTO. */
  collectionRun?: IndexCollectionRun;
}

export interface IndexStats {
  filesScanned: number;
  /** Files of this collection after routing; present only on a routed run. Mirrors the public DTO. */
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
  /** Schema and sparse vector migrations applied during this operation */
  migrations?: string[];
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
   * Recipe files of this collection that break the recipe format and hold no
   * point — the whole collection's, not only this run's. Omitted when none.
   */
  rejectedRecipeFiles?: RejectedRecipeFile[];
  /** How the rustc call-site driver settled for this run (bd s3i8m T9); rendered as one line. */
  rustcDriver?: RustcDriverStatus;
}

export interface ChangeStats {
  /** Files of this collection after routing; present only on a routed run. */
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
  /** Schema and sparse vector migrations applied during this operation */
  migrations?: string[];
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

export type IndexingStatus = "not_indexed" | "indexing" | "indexed" | "stale_indexing" | "unavailable";

/** Metrics from streaming enrichment (parallel with embedding) */
export interface EnrichmentMetrics {
  /** Time spent reading git log */
  prefetchDurationMs: number;
  /** Batches applied via callback while embedding was still running */
  streamingApplies: number;
  /** Batches applied from pending queue after git log resolved */
  flushApplies: number;
  /** Time spent on chunk-level churn analysis */
  chunkChurnDurationMs: number;
  /** Total enrichment wall time */
  totalDurationMs: number;
  /** Files that matched in the git log map */
  matchedFiles: number;
  /** Files with no entry in git log (not modified in GIT_LOG_MAX_AGE_MONTHS window) */
  missedFiles: number;
  /** First 10 unmatched paths for diagnosing issues */
  missedPathSamples: string[];
  /**
   * Wall time of each serial step of the run, in the order they ended. A step
   * the run did not take has no key. `--force-enrichments` adds the recompute's
   * own steps before them and `statsRefresh` after them.
   */
  stepDurationsMs?: Record<string, number>;
  /**
   * Provider-specific counters keyed by `provider.key`. Coordinator
   * collects via the optional `provider.getRunMetrics()` hook. Absent
   * when no provider exposes it.
   */
  byProvider?: Record<string, ProviderRunMetrics>;
}

/**
 * tea-rags-mcp-ykj7 — post-hoc codegraph resolve-quality, read from the
 * persisted `cg_run_stats` table at status time (NOT a per-payload signal, so
 * it lives here on IndexStatus rather than in `get_index_metrics`, which is the
 * signal-statistics DTO per the Stats-vs-Metrics rule). Absent when codegraph
 * was not indexed for the collection or the run-stats table is empty.
 */
export interface CodegraphResolveSummary {
  /**
   * Graph-completeness metric, always present: `callsResolved / (callsResolved +
   * missWithInProjectDef)` where `missWithInProjectDef` excludes misses whose
   * member has no in-project definition (gem/core/runtime-generated — they can
   * never produce an in-project edge). This is the honest "what fraction of
   * resolvable in-project calls became edges" number a casual reader wants.
   * `null` when that denominator is empty (every attempted call fell into an
   * excluded bucket): nothing was scored, which is neither 1 nor 0 (bd
   * tea-rags-mcp-stpvj). A scored zero stays 0.
   */
  inProjectEdgeRecall: number | null;
  /**
   * bd tea-rags-mcp-f2jsb / j0pki — dual-recall companion to
   * {@link inProjectEdgeRecall}: `(callsResolved + ambiguousFanout) / SAME
   * denominator`. An over-cap ambiguous dispatch fan-out stays a miss for the
   * strict recall (it produced no edge), but its persisted aggregate still
   * covers the call site — this number reports completeness when that
   * aggregate is accepted as coverage. `null` exactly when
   * {@link inProjectEdgeRecall} is.
   */
  coveredRecall: number | null;
  /**
   * bd tea-rags-mcp-2m83f.38 — {@link inProjectEdgeRecall} counts a residual
   * site an applied model edge resolves (`origin = 'model'`, `p` at or above the
   * provider threshold) as resolved; this is the static share alone, the floor
   * the compiler-truth edges guarantee. Present only when a model resolved a
   * site (absent = the combined figure IS the static one).
   */
  staticInProjectEdgeRecall?: number | null;
  /**
   * Sites counted in {@link callsResolved} because a model edge resolved them,
   * moved out of {@link ambiguousFanout} or the in-project miss. A site counts
   * once. Present only when non-zero.
   */
  callsResolvedByModel?: number;
  /**
   * bd tea-rags-mcp-2m83f.45 — sites a model answered "none of these — defined
   * outside the project" for at or above `CODEGRAPH_RESIDUAL_NONE_THRESHOLD`:
   * moved out of {@link ambiguousFanout} or the in-project miss into
   * {@link callsExternalSkipped}, so out of the recall denominator. Present only
   * when non-zero.
   */
  callsExternalByModel?: number;
  /**
   * Model-resolved sites from residual rows written before migration 055, which
   * carry no receiver kind: counted in no per-kind row (055 labels their language
   * from the file row). Present only when non-zero; a re-walk of their files
   * labels them.
   */
  callsResolvedByModelUnlabeled?: number;
  /** Which model resolved the sites and at what threshold. Present with {@link callsResolvedByModel}. */
  modelResolution?: CodegraphModelResolutionRow[];
  /**
   * Raw resolver capability over ALL internal-attempted calls (denominator
   * polluted by no-in-project-def calls, so it reads far lower than recall).
   * Surfaced ONLY under DEBUG — it misleads a casual reader who expects it to
   * mean graph completeness. `null` when the rate denominator is empty (every
   * attempted site fell into an excluded bucket): nothing was scored, which is
   * neither 1 nor 0 (bd tea-rags-mcp-qodqg). Absent = not DEBUG.
   */
  resolveSuccessRate?: number | null;
  callsAttempted: number;
  callsResolved: number;
  /** Unresolved calls classified as external-library / runtime targets, excluded from the rate. */
  callsExternalSkipped: number;
  /** bd cai0 — unresolved dynamic-send calls (statically undeterminable), excluded from the rate. */
  callsUnresolvable: number;
  /**
   * Genuine-miss calls whose member has no in-project definition — excluded from
   * the inProjectEdgeRecall denominator (they cannot become an in-project edge).
   */
  callsNoInProjectDef: number;
  /**
   * bd tea-rags-mcp-83cl7 — genuine-miss calls whose member IS defined in the
   * project but is a CORE/runtime name (`each`, `to_s`, `first`) reached through
   * an UNTYPED receiver, so the project def is a same-name coincidence and the
   * real callee is the language runtime. Excluded from the inProjectEdgeRecall
   * denominator alongside {@link callsNoInProjectDef}.
   */
  callsCoreAmbiguous: number;
  /**
   * bd f2jsb / j0pki — unresolved calls the dispatch kernel judged over-cap
   * AMBIGUOUS and recorded as a cg_ambiguous_fanout aggregate instead of m
   * edges. Its own bucket (not a genuine miss, not external): strict recall
   * keeps it in the denominator, {@link coveredRecall} counts it as coverage.
   */
  ambiguousFanout: number;
  /**
   * bd tea-rags-mcp-znxg8 — RESOLVED calls that stopped at a SHARED
   * self-dispatch entry node (a `selfDispatchTemplates` key or a
   * `selfInstantiatingClassMethods` member) instead of the concrete hook their
   * constant receiver names.
   *
   * The only number here that is not a miss, and the only one no rate consumes.
   * That is the point: an entry call `Const.call` landing on
   * `KindOfService.call` is a WRONG target, and every rate above reads it as a
   * right one — the report that opened znxg8 found 200 of 200 sampled caller
   * edges of one such node degraded while `inProjectEdgeRecall` sat at 1.0.
   *
   * Read it as an invariant, not a metric: near zero is healthy, because a
   * concrete constant receiver narrows the abstract hook to exactly one target
   * by construction. A jump means entry narrowing stopped happening.
   *
   * CONSTANT receivers only (bd tea-rags-mcp-4vg1i). Narrowing is anchored on
   * the receiver, so an idiom that names no concrete type — a bare call to an
   * INHERITED hook above all — never had a target to narrow to and is not a
   * defect. Counting those inflated the taxdome reading from 1858 to 2507, a
   * quarter of it noise, and a counter that over-reports is worse than none:
   * the next reader takes the headline for a defect count.
   */
  callsUnnarrowedTemplate: number;
  /**
   * bd tea-rags-mcp-2m83f.43 — residual sites whose receiver's constraint set
   * settled them to one target, written as static edges (a subset of the
   * resolved calls), and residual sites whose constraint set intersected to no
   * project class. Absent until a run narrowed or failed to narrow a site.
   */
  callsNarrowed?: number;
  callsNarrowEmpty?: number;
  /**
   * bd tea-rags-mcp-2m83f.49 — calls resolved on a receiver rooted at a
   * parameter only its callers typed (a subset of the resolved calls). Absent
   * until a run resolved one.
   */
  callsParamTyped?: number;
  /**
   * bd tea-rags-mcp-2m83f.55 — residual calls whose callee is a schema column accessor:
   * a subset of the no-in-project-def calls, out of the recall denominator. Absent
   * until a run settled one.
   */
  callsSchemaAttribute?: number;
  /**
   * tea-rags-mcp-cnqrg — per-code-language breakdown of the same rate, so a
   * polyglot index reveals WHICH language's resolver carries the gap. Test
   * call-sites are excluded from every tally (production-code capability only).
   * Restricted to officially-supported codegraph languages and filtered by the
   * same min-share rule as `get_index_metrics` (a language whose call-site
   * share is below the floor is omitted as noise). Absent when only one
   * language survives the filter (the aggregate already says it).
   */
  byLanguage?: CodegraphResolveLanguageRow[];
  /**
   * tea-rags-mcp-7m5xz — per-receiver-kind breakdown of the resolve tally so
   * cai0 phases can rank which receiver-kind bucket is the largest unresolved
   * gap. Set at the TOP level only in the single-language case (when
   * {@link byLanguage} is suppressed); in the multi-language case the
   * per-kind rows are nested under each {@link CodegraphResolveLanguageRow}
   * instead (precise lang×kind), and this stays absent.
   */
  byReceiverKind?: CodegraphResolveKindRow[];
  /**
   * Precision-confidence signal: how many emitted method edges are `exact`
   * (pinned to one target, confidence 1) vs cone / poly-base / dynamic
   * over-approximations. Present when the edge distribution was read alongside
   * the resolve stats; absent otherwise.
   */
  edgeKinds?: EdgeKindBreakdown;
}

/** One model's share of {@link CodegraphResolveSummary.callsResolvedByModel}. */
export interface CodegraphModelResolutionRow {
  model: string;
  /** The provider threshold its edges were counted at; absent when the running configuration names none. */
  threshold?: number;
  sites: number;
  /** Sites the model put outside the project; see {@link CodegraphResolveSummary.callsExternalByModel}. Absent when zero. */
  external?: number;
  /**
   * Sites whose picked class reads the member as a schema column (bd 2m83f.55):
   * no edge, out of the recall denominator like {@link external}, and counted in
   * `callsExternalByModel` with it. Absent when zero.
   */
  attribute?: number;
}

/**
 * Emitted method-edge `edge_kind` counts + the exact ratio. `exactRatio` is the
 * fraction of edges pinned to a single target (confidence 1) — the rest are
 * fan-out over-approximations whose precision is below 1.
 */
export interface EdgeKindBreakdown {
  exact: number;
  cone: number;
  polyBase: number;
  dynamic: number;
  registry: number;
  /** Model edges (`origin = 'model'`) of any kind — probabilistic, never counted as exact. */
  model: number;
  total: number;
  exactRatio: number;
}

/**
 * tea-rags-mcp-cnqrg — one per-language slice of {@link CodegraphResolveSummary}.
 * `resolveSuccessRate` uses the same formula as the aggregate, scoped to this
 * language's call-sites, and the same `null` for an empty denominator.
 */
export interface CodegraphResolveLanguageRow {
  language: string;
  /** Graph-completeness for this language (always present; `null` = nothing scored). See {@link CodegraphResolveSummary.inProjectEdgeRecall}. */
  inProjectEdgeRecall: number | null;
  /** Static share of {@link inProjectEdgeRecall}; see {@link CodegraphResolveSummary.staticInProjectEdgeRecall}. */
  staticInProjectEdgeRecall?: number | null;
  /** Sites of this language a model edge resolved; see {@link CodegraphResolveSummary.callsResolvedByModel}. */
  callsResolvedByModel?: number;
  /** Sites of this language a model put outside the project; see {@link CodegraphResolveSummary.callsExternalByModel}. */
  callsExternalByModel?: number;
  /** Raw resolver capability for this language. DEBUG-only; `null` = nothing scored (see summary). */
  resolveSuccessRate?: number | null;
  callsAttempted: number;
  callsResolved: number;
  callsExternalSkipped: number;
  /** bd cai0 — unresolved dynamic-send calls in this language, excluded from the rate. */
  callsUnresolvable: number;
  /** Genuine-miss calls in this language whose member has no in-project def. */
  callsNoInProjectDef: number;
  /** bd 83cl7 — core-homonym misses in this language (untyped receiver, core member). */
  callsCoreAmbiguous: number;
  /**
   * bd znxg8 — resolved calls in this language that stopped at a shared
   * self-dispatch entry node. An invariant, not a rate input; see
   * {@link CodegraphResolveSummary.callsUnnarrowedTemplate}. Stays 0 for
   * languages with no self-dispatch registry.
   */
  callsUnnarrowedTemplate: number;
  /**
   * bd tea-rags-mcp-2m83f.43 — residual sites whose receiver's constraint set
   * settled them to one target, written as static edges (a subset of the
   * resolved calls), and residual sites whose constraint set intersected to no
   * project class. Absent until a run narrowed or failed to narrow a site.
   */
  callsNarrowed?: number;
  callsNarrowEmpty?: number;
  /**
   * bd tea-rags-mcp-2m83f.49 — calls resolved on a receiver rooted at a
   * parameter only its callers typed (a subset of the resolved calls). Absent
   * until a run resolved one.
   */
  callsParamTyped?: number;
  /**
   * bd tea-rags-mcp-2m83f.55 — residual calls whose callee is a schema column accessor:
   * a subset of the no-in-project-def calls, out of the recall denominator. Absent
   * until a run settled one.
   */
  callsSchemaAttribute?: number;
  /**
   * tea-rags-mcp-7m5xz — per-receiver-kind breakdown scoped to this language's
   * call-sites. Present only in the multi-language case (precise lang×kind).
   */
  byReceiverKind?: CodegraphResolveKindRow[];
}

/**
 * tea-rags-mcp-7m5xz — one per-receiver-kind slice of the resolve tally.
 * `receiverKind` mirrors {@link ResolveRunStatsRow.receiverKind} (a plain
 * string — the domain `ReceiverKind` enum is NOT imported across this
 * boundary). `resolveSuccessRate` uses the same formula as the aggregate, and
 * is `null` when the bucket's denominator is empty (bd tea-rags-mcp-qodqg).
 */
export interface CodegraphResolveKindRow {
  receiverKind: string;
  /** Graph completeness for this receiver-kind bucket — `resolved / (resolved +
   *  missWithInProjectDef)`, excluding no-in-project-def misses. Surfaces WHICH
   *  bucket holds the real recall holes so recall work is targeted, not estimated.
   *  `null` = empty denominator, nothing scored in this bucket (bd tea-rags-mcp-stpvj). */
  inProjectEdgeRecall: number | null;
  /** bd f2jsb / j0pki — dual-recall companion for this bucket:
   *  `(resolved + ambiguousFanout) / SAME denominator` as inProjectEdgeRecall;
   *  `null` exactly when inProjectEdgeRecall is. */
  coveredRecall: number | null;
  /** Static share of {@link inProjectEdgeRecall}; see {@link CodegraphResolveSummary.staticInProjectEdgeRecall}. */
  staticInProjectEdgeRecall?: number | null;
  attempted: number;
  resolved: number;
  /** Sites in {@link resolved} a model edge resolved; see {@link CodegraphResolveSummary.callsResolvedByModel}. */
  resolvedByModel?: number;
  /** Sites a model put outside the project; see {@link CodegraphResolveSummary.callsExternalByModel}. */
  externalByModel?: number;
  externalSkipped: number;
  /** bd cai0 — unresolved dynamic-send calls in this bucket, excluded from the rate. */
  unresolvable: number;
  /** Genuine-miss calls in this bucket whose member has no in-project def. */
  callsNoInProjectDef: number;
  /** bd 83cl7 — core-homonym misses in this bucket (untyped receiver, core member). */
  callsCoreAmbiguous: number;
  /** bd f2jsb / j0pki — over-cap ambiguous dispatch fan-outs in this bucket
   *  (recorded as aggregates, not edges). */
  ambiguousFanout: number;
  /**
   * bd znxg8 / 4vg1i — resolved calls in THIS receiver-kind bucket that stopped
   * at a shared self-dispatch entry node.
   *
   * Every bucket but `constant` reads 0 by construction, since the counter is
   * gated on the one receiver idiom entry narrowing can act on. The split is
   * kept anyway, and surfaced in `prime`, because it is what makes the gate
   * checkable from outside: a non-zero elsewhere means the gate broke. It also
   * localises the count on a multi-language index, where the aggregate alone
   * cannot say which language carries it.
   *
   * Always present (0, never absent), so "measured zero" reads differently from
   * a pre-migration-022 index whose column was never written.
   */
  callsUnnarrowedTemplate: number;
  /** `null` = empty denominator, nothing scored in this bucket (bd tea-rags-mcp-qodqg). */
  resolveSuccessRate: number | null;
}

/**
 * Why a file deterministically produced NO points. The same content yields the
 * same verdict on every pass, so these are never retried (unlike quarantine).
 */
export type DeterministicSkipReason = "secretsGate" | "compiled" | "emptyFile" | "recipeFormat";

/** The rule of the recipe format a file breaks (bd tea-rags-mcp-hyp8y); `${field} ${reason}` reads as a sentence. */
export interface RecipeFormatViolation {
  /** Frontmatter key at fault, or `file` / `frontmatter` for the whole. */
  field: string;
  reason: string;
}

/** A `paths` glob of a recipe that names no file of the project. */
export interface UnmatchedRecipePath {
  /** The recipe file, project-relative. */
  path: string;
  glob: string;
}

/** A recipe file its collection rejected, and why. */
export interface RejectedRecipeFile extends RecipeFormatViolation {
  /** Project-relative. */
  path: string;
}

/**
 * A file dropped by a NON-quarantinable run-time failure (an `IngestError` /
 * `InfraError`, e.g. a chunker worker timeout). Retryable: the file is kept out
 * of the sync snapshot, so the next incremental pass re-ingests it (bd
 * tea-rags-mcp-muj77).
 */
export type RuntimeSkipReason = "runtimeError";

/** Every reason a file can sit in the skip record. */
export type SkippedFileReason = DeterministicSkipReason | RuntimeSkipReason;

/** Whole-index summary of the skipped files (deterministic and runtime). */
export interface SkippedFilesSummary {
  count: number;
  byReason: Partial<Record<SkippedFileReason, number>>;
  /** First paths by path order — set only by the CLI `--json` result (≤10). */
  sample?: { path: string; reason: SkippedFileReason }[];
}

/**
 * Files the sync snapshot lists that hold NO points and are neither a
 * deterministic skip nor quarantined — lost files (bd tea-rags-mcp-muj77).
 * A count-level probe: snapshot file count minus the persisted distinct-path
 * count of the points (`Distributions.totalFiles`, recomputed after every run).
 */
export interface IndexHolesSummary {
  count: number;
}

export interface IndexStatus {
  /** @deprecated Use `status` instead. True only when status is 'indexed'. */
  isIndexed: boolean;
  /** Current indexing status: 'not_indexed', 'indexing', or 'indexed' */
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
  /** Codegraph resolve-quality from the persisted cg_run_stats table (tea-rags-mcp-ykj7). */
  codegraphResolve?: CodegraphResolveSummary;
  /** BM25 sparse vector version (from schema metadata) */
  sparseVersion?: number;
  /**
   * Poison-pill quarantine summary. `count` is the number of files that broke
   * indexing (oversized chunk, parse/read failure, …) and were skipped instead
   * of aborting the pass. The full list with error codes is read by
   * `tea-rags doctor <project> --quarantine`, not exposed here.
   */
  quarantine?: { count: number };
  /**
   * Files the index holds NO points for by design — secrets gate, compiled
   * bundle, blank content — read from `<collection>.skipped.json`, so it covers
   * the whole index, not only the last run. Omitted when nothing is skipped.
   * `sample` is never set here: only the CLI `index-codebase --json` result
   * attaches one.
   */
  skippedFiles?: SkippedFilesSummary;
  /** Recipe files the collection rejected, by path order. Omitted when none. */
  rejectedRecipeFiles?: RejectedRecipeFile[];
  /**
   * Snapshot-vs-points consistency probe: files the snapshot says are indexed
   * that hold no points. Omitted when none, or when the persisted stats predate
   * the snapshot (no verdict). Remedy: a force re-index of those files.
   */
  indexHoles?: IndexHolesSummary;
  /**
   * On-disk size of the codegraph database in bytes, when CODEGRAPH_ENABLED.
   * Reported separately from the Qdrant collection size
   * (`infraHealth.qdrant.indexSizeBytes`). Omitted when codegraph disabled or
   * absent.
   */
  codegraphSizeBytes?: number;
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
       * than the embedding server (bd tea-rags-mcp-y1ynz). Omitted when no run
       * recorded one.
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

export type ProgressCallback = (progress: ProgressUpdate) => void;

export interface ProgressUpdate {
  /**
   * Canonical phases:
   * - `scanning`  — file discovery
   * - `chunking`  — files parsed and queued (current=filesProcessed, total=files.length)
   * - `embedding` — chunks embedded by the pipeline (current=itemsProcessed, total=chunksQueued)
   * - `storing`   — finalization
   * - `enriching` — git/static enrichment
   * - `resolving-residual` — model verdicts for residual call sites (current/total = methods asked)
   */
  phase: "scanning" | "chunking" | "embedding" | "storing" | "enriching" | "resolving-residual";
  current: number;
  total: number;
  percentage: number;
  message: string;
  /** Chunks per second from the embedding pipeline; present on `embedding` phase updates only. */
  throughput?: number;
  /**
   * True once `total` is the final value and the percentage is meaningful.
   * On `embedding` updates `total` is `chunksQueued`, which grows while chunking
   * runs — so it is `false` until chunking completes, then `true`. Consumers (the
   * CLI progress bar) render an indeterminate bar while this is `false` so a
   * still-growing denominator never produces a misleading near-100% fraction.
   * Absent on phases where `total` is known up front (scanning/chunking/storing).
   */
  totalFinal?: boolean;
}

/**
 * Per-batch enrichment progress event emitted by the in-process enrichment
 * pipeline (one per provider, per level, as work is applied). The denominator
 * (`total`) is known once the level starts; `applied` is cumulative. Used by the
 * CLI to render determinate per-provider bars and a real ETA — the terminal-only
 * enrichment markers cannot supply a live numerator.
 */
export interface EnrichmentProgressEvent {
  providerKey: string;
  /**
   * `"symbols"` (yl9tv Task 3) is a synthetic level emitted from
   * `EnrichmentCoordinator.onFileExtraction` for the cross-pass codegraph
   * eager node write — `providerKey: "codegraph.symbols"`, always
   * `totalFinal: false` (no fixed denominator until the pass finishes).
   * Not backed by the applier's `EnrichmentApplyEvent` (that stays `"file" | "chunk"`).
   */
  level: "file" | "chunk" | "symbols";
  applied: number;
  total: number;
  /**
   * True when `total` is a usable denominator for a determinate bar. File-level
   * events are always final (`total` = grandFileCount, known up front). Chunk-level
   * events are determinate as soon as a non-zero total is known: `total` is the
   * embedding chunk total (`chunksQueued`, pushed via `setChunkTotal` — the SAME
   * denominator embeddings uses), so git chunk tracks embeddings rather than its
   * own lagging stored count. `symbols`-level events are always indeterminate.
   */
  totalFinal?: boolean;
}

export type EnrichmentProgressCallback = (event: EnrichmentProgressEvent) => void;

export interface CodeChunk {
  content: string;
  startLine: number;
  endLine: number;
  metadata: {
    filePath: string;
    language: string;
    chunkIndex: number;
    chunkType?: "function" | "class" | "interface" | "block" | "test" | "test_setup";
    name?: string; // Function/class name if applicable
    parentSymbolId?: string; // Parent class/module name for methods extracted from large classes
    parentType?: string; // Parent AST node type (e.g., "class", "module")
    /** Symbol identifier: "ClassName.methodName" or just "functionName" */
    symbolId?: string;
    /** Non-contiguous line ranges (e.g., Ruby body groups with gaps where methods live) */
    lineRanges?: { start: number; end: number }[];
    /**
     * True for documentation chunks (markdown, etc.)
     * Used to filter search results: include/exclude documentation
     */
    isDocumentation?: boolean;

    /**
     * Imports extracted from the file (file-level, inherited by all chunks)
     * Used for imports structural signal in reranking
     */
    imports?: string[];

    /** Original method/block line count before chunk splitting. Used by decomposition signals. */
    methodLines?: number;

    /**
     * Symbol mass, stamped by the `symbol-mass.ts` post-pass over the file's
     * assembled chunk array. `memberCount` lands on ONE chunk per container —
     * the lowest-startLine one — so each class contributes a single value; the
     * file-scoped fields are flat on every code chunk of the file.
     */
    /** Distinct direct members of this class. Container representative chunk only. */
    memberCount?: number;
    /** Physical line count of the file. */
    moduleLines?: number;
    /** Distinct callables (functions, methods, tests) declared in this file. */
    moduleMethodCount?: number;

    /** Heading breadcrumb path for documentation chunks. Internal — stripped from API responses. */
    headingPath?: { depth: number; text: string }[];

    /** The parsed recipe of a recipes collection's single chunk (bd tea-rags-mcp-hyp8y). */
    recipe?: RecipePayload;

    /** Navigation links to adjacent chunks in the same file. */
    navigation?: { prevSymbolId?: string; nextSymbolId?: string };

    /** A test setup chunk's member scope spans — `BodyChunkResult.scopeLineRanges` (bd tea-rags-mcp-5xpq4). */
    scopeLineRanges?: { start: number; end: number }[];

    /** A test setup chunk's rows per member — `BodyChunkResult.memberRowCounts`. */
    memberRowCounts?: number[];

    /** The member ids a packed test chunk carries — `BodyChunkResult.memberSymbolIds`. */
    memberSymbolIds?: string[];

    /** A packed test chunk's own line range per member, aligned with `memberSymbolIds` (bd tea-rags-mcp-g5i0a). */
    memberLineRanges?: { start: number; end: number }[];

    /**
     * Transient. Set by the engine for chunks produced by a classifier `emit`
     * decision, and read by `mergeSmallChunks` to exempt them from adjacent
     * merging. NOT part of the persisted Qdrant payload (the payload builder
     * selects explicit fields).
     */
    claimed?: boolean;

    /**
     * Transient. The leading text of `content` that names the chunk's container
     * and maps to no row of its own — the hierarchy headers plus the container
     * header — set by the engine on hook body chunks. The `enforceMaxChunkSize`
     * post-pass repeats it on every `#partN` it cuts and then removes the field,
     * so it never leaves the chunker (bd tea-rags-mcp-j4jrn).
     */
    contextPrefix?: string;

    /**
     * Transient. A hook body chunk's `BodyChunkResult.partHeader`: the row
     * after `contextPrefix` that every `#part2+` the post-pass cuts repeats
     * (bd tea-rags-mcp-l24yk). Removed with `contextPrefix`.
     */
    partHeader?: string;

    /**
     * Transient. A hook body chunk's `BodyChunkResult.rowSourceLines`: the
     * source line of each row after `contextPrefix`, which the post-pass reads
     * each part's line span from (bd tea-rags-mcp-adt4d). Removed with
     * `contextPrefix`.
     */
    rowSourceLines?: number[];
  };
}

export interface FileChanges {
  added: string[];
  modified: string[];
  deleted: string[];
  /** Files in `deleted` that still exist on disk (removed due to ignore pattern changes) */
  newlyIgnored: string[];
  /** Files in `added` that existed before the previous snapshot (added due to ignore pattern changes) */
  newlyUnignored: string[];
}
