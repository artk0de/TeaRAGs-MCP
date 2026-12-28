/**
 * ChunkPhase — streaming, deferred, and post-flush chunk-signal enrichment.
 *
 * Owns Semaphore(10) shared across both entry points so total git-blame
 * parallelism stays bounded. Streaming records files in
 * streamingEnrichedFiles AT BATCH ARRIVAL (bd tea-rags-mcp-7gnre) — before the
 * file-work dispatch gate — so enrichRemaining's post-flush snapshot excludes
 * files whose batches are queued/in-flight and never walks them twice.
 *
 * Two provider classes:
 * - Streaming (git): onBatchProvider marks coverage at arrival, then
 *   dispatches buildChunkSignals once the provider's file-work gate resolves
 *   (immediately when no gate is passed).
 * - Fully-deferred (codegraph, `defersChunkEnrichment === true`): onBatch only
 *   accumulates the batch's chunkMap into deferredChunkMap; CompletionRunner
 *   drives a single runDeferredChunk pass after the graph is finalized.
 */

import type { BlobBatchReader } from "../../../../adapters/vcs/index.js";
import type { PhysicalCollectionName } from "../../../../contracts/types/collection-identity.js";
import type { EnrichmentExecutor } from "../../../../contracts/types/enrichment-executor.js";
import type { ChunkSignalOptions, ChunkSignalOverlay } from "../../../../contracts/types/provider.js";
import { CommitDiffMemo } from "../../../../primitives/collections/index.js";
import { Semaphore } from "../../../../primitives/concurrency/index.js";
import type { ChunkLookupEntry } from "../../../../types.js";
import { pipelineLog } from "../infra/debug-log/index.js";
import type { ChunkItem } from "../infra/index.js";
import { bareStampableChunkIds, type EnrichmentApplier } from "./applier.js";
import { partitionChunkEntries, type EnrichmentSkipReason } from "./policy.js";
import type { ProviderContext } from "./types.js";

const CHUNK_ENRICHMENT_CONCURRENCY = 10;

interface ChunkPhaseState {
  readonly streamingEnrichedFiles: Set<string>;
  readonly chunkWork: Promise<void>[];
  /**
   * Accumulated full chunkMap for a fully-deferred provider
   * (`defersChunkEnrichment === true`). onBatch appends each batch here instead
   * of dispatching; runDeferredChunk consumes it once the graph is finalized.
   */
  readonly deferredChunkMap: Map<string, ChunkLookupEntry[]>;
  /**
   * True once the provider's file-side stream/finalize errored. Stops streaming
   * and post-flush dispatch — matches the original `if (state.prefetchFailed)
   * continue;` short-circuit. Set by FilePhase via markFailed.
   */
  prefetchFailed: boolean;
  /**
   * Wall-clock start of the first apply in this run (ms since epoch). 0 = no
   * applies have started yet. Set once on the first apply-start; never
   * overwritten so concurrent batches don't shift the origin.
   */
  chunkFirstStartAt: number;
  /**
   * Wall-clock end of the most recently completed apply (ms since epoch). 0 =
   * no applies have completed yet. Updated on every apply-completion
   * (success or error) so the wall-clock span always reflects the last settled
   * batch.
   */
  chunkLastEndAt: number;
  chunkEnrichmentFailed: boolean;
  chunkEnrichmentInvoked: boolean;
  /**
   * Paths whose deferredChunkMap entries were seeded from a recovery handoff
   * (bd tea-rags-mcp-fxio5) rather than accumulated from this run's own
   * batches. A seeded path carries only the chunks recovery found owed, not
   * the file's whole chunk set.
   */
  readonly seededDeferredPaths: Set<string>;
}

function createState(): ChunkPhaseState {
  return {
    streamingEnrichedFiles: new Set(),
    chunkWork: [],
    deferredChunkMap: new Map(),
    seededDeferredPaths: new Set(),
    prefetchFailed: false,
    chunkFirstStartAt: 0,
    chunkLastEndAt: 0,
    chunkEnrichmentFailed: false,
    chunkEnrichmentInvoked: false,
  };
}

export interface ChunkPhaseMetrics {
  /**
   * Wall span across NON-deferred (streaming churn) providers only — the
   * deferred codegraph resolve pass no longer pollutes the churn duration
   * (bd tea-rags-mcp-iqpuu).
   */
  totalChunkEnrichmentDurationMs: number;
  /**
   * Per-provider wall spans (first apply start -> last apply end), deferred
   * providers included under their own key.
   */
  providerDurationsMs: Record<string, number>;
}

/**
 * Factory for a run-scoped git object reader. Injected (DI) so ChunkPhase never
 * imports the git adapter at runtime — the composition root wires it from the
 * active VcsGitAdapter (`createBlobBatchReader`). May be async: es-git opens a
 * repository handle before it can hand out readers. Absent ⇒ each git walk
 * spawns its own per-call reader (legacy behavior). See tea-rags-mcp-kc93.
 */
export type BlobReaderFactory = (repoRoot: string) => Promise<BlobBatchReader> | BlobBatchReader;

/**
 * One stored batch as the chunk phase looks it up: path relative to `pathBase` →
 * the batch's entries of that file. Shared with the recompute's skip-stamp
 * retirement, which must ask the policy about the same entries.
 */
export function batchChunkMap(items: readonly ChunkItem[], pathBase: string): Map<string, ChunkLookupEntry[]> {
  const map = new Map<string, ChunkLookupEntry[]>();
  for (const item of items) {
    const fp = item.chunk.metadata.filePath;
    const rel = fp.startsWith(pathBase) ? fp.slice(pathBase.length + 1) : fp;
    const arr = map.get(rel) ?? [];
    const { symbolId, moduleLines, chunkType } = item.chunk.metadata;
    arr.push({
      chunkId: item.chunkId,
      startLine: item.chunk.startLine,
      endLine: item.chunk.endLine,
      // The codegraph chunk-owner rule anchors on it (bd tea-rags-mcp-9i2ow).
      ...(typeof symbolId === "string" ? { symbolId } : {}),
      // The size-driven chunk decline reads it per FILE (bd tea-rags-mcp-2brzq).
      ...(typeof moduleLines === "number" ? { moduleLines } : {}),
      // The test-chunk decline reads it per ENTRY (bd tea-rags-mcp-52wk3.7).
      ...(typeof chunkType === "string" ? { chunkType } : {}),
    });
    map.set(rel, arr);
  }
  return map;
}

export class ChunkPhase {
  private readonly states = new Map<string, ChunkPhaseState>();
  private readonly semaphore = new Semaphore(CHUNK_ENRICHMENT_CONCURRENCY);
  private contexts: Map<string, ProviderContext> = new Map();
  private runStartedAt = "";
  private onComplete?: (physicalCollectionName: PhysicalCollectionName) => Promise<void>;
  /**
   * One batch blob reader for the whole run, shared across every per-batch
   * chunk walk so the backend (git pack / repository handle) is opened once
   * instead of once-per-batch. The PROMISE is created synchronously on the
   * first streaming/post-flush git batch (anti-double-create under concurrent
   * batches) and awaited at use; closed at `drain()`. Undefined when no
   * factory is injected (legacy per-call reader).
   */
  private runBlobReader?: Promise<BlobBatchReader>;
  /**
   * One (commitSha, filePath) → hunks memo for the whole run, shared across
   * every per-batch chunk walk (bd tea-rags-mcp-7gnre) — the same sweep
   * commits are otherwise re-diffed by every batch. Lazily created beside the
   * blobReader on the first chunk-signal dispatch, dropped at `drain()`.
   * Memory is bounded inside CommitDiffMemo (LRU cap ~50k entries — see
   * primitives/collections/commit-diff-memo.ts for the bound rationale).
   */
  private runDiffMemo?: CommitDiffMemo;
  /**
   * bd tea-rags-mcp-82va1: ONE run-scoped commitSha → changedFiles matrix (+
   * shared bugFixShaSet) for the whole run, shared by streaming batches AND
   * the post-flush mega-walk so every per-batch walk slices the same single
   * repo-wide discovery instead of paying its own pathspec log. Construction
   * is delegated to the provider offering the `createCommitDiscovery` hook —
   * the provider owns the window config. Lifecycle here mirrors the
   * blobReader/diffMemo pair: lazy create at first chunk dispatch, dropped at
   * `drain()`.
   */
  private runCommitDiscovery?: NonNullable<ChunkSignalOptions["commitDiscovery"]>;
  /**
   * bd tea-rags-mcp-iqpuu: ONE run-scoped churn-walk worker thread for the
   * whole run, shared by streaming batches AND the post-flush mega-walk so
   * the per-commit await chains run off the ingest main thread. Construction
   * is delegated to the provider offering `createChunkChurnWalkThread` — the
   * provider owns the walk implementation. Lifecycle mirrors the
   * blobReader/diffMemo/commitDiscovery trio: lazy create at first chunk
   * dispatch, closed at `drain()`.
   */
  private runChurnWalkThread?: NonNullable<ChunkSignalOptions["churnWalkThread"]>;

  constructor(
    private readonly applier: EnrichmentApplier,
    private readonly executor: EnrichmentExecutor,
    private readonly blobReaderFactory?: BlobReaderFactory,
  ) {}

  init(
    contexts: ReadonlyMap<string, ProviderContext>,
    _physicalCollectionName: PhysicalCollectionName,
    runStartedAt: string,
  ): void {
    this.contexts = new Map(contexts);
    this.runStartedAt = runStartedAt;
    this.states.clear();
    for (const key of contexts.keys()) this.states.set(key, createState());
    // A fresh run never inherits a prior run's reader or diff memo.
    // createRunState builds a new ChunkPhase per run in production, so this
    // only matters for the init()-reuse path (tests / future pooling);
    // drain() owns the close/drop.
    this.runBlobReader = undefined;
    this.runDiffMemo = undefined;
    this.runCommitDiscovery = undefined;
    this.runChurnWalkThread = undefined;
  }

  setOnComplete(cb: (physicalCollectionName: PhysicalCollectionName) => Promise<void>): void {
    this.onComplete = cb;
  }

  /**
   * Manually invoke the bound onComplete callback. Used by CompletionRunner to
   * fire a second stats-refresh after backfill writes file-level overlays.
   * No-op if no callback is bound. Errors are caught and logged with the same
   * semantics as the streaming-end fire site.
   */
  async fireOnComplete(physicalCollectionName: PhysicalCollectionName): Promise<void> {
    const cb = this.onComplete;
    if (!cb) return;
    try {
      await cb(physicalCollectionName);
    } catch (error) {
      console.error("[Enrichment] onChunkEnrichmentComplete (post-backfill) callback failed:", error);
    }
  }

  /**
   * Mark a provider as permanently failed. Suppresses streaming + post-flush +
   * deferred dispatch — matches old prefetchFailed semantics that stopped
   * chunk enrichment when the file-side stream/finalize errored.
   */
  markFailed(providerKey: string): void {
    const state = this.states.get(providerKey);
    if (!state) return;
    state.prefetchFailed = true;
  }

  /**
   * Streaming entry — fire-and-forget across ALL providers. Retained for
   * unit-level callers that drive every provider at once; the coordinator now
   * drives providers individually via onBatchProvider so each provider's chunk
   * work gates only on its own file work.
   */
  onBatch(physicalCollectionName: PhysicalCollectionName, absolutePath: string, items: ChunkItem[]): void {
    for (const ctx of this.contexts.values()) {
      this.onBatchProvider(ctx.key, physicalCollectionName, absolutePath, items);
    }
  }

  /**
   * Streaming entry for a SINGLE provider — fire-and-forget. The coordinator
   * calls this once per provider AT BATCH ARRIVAL, passing that provider's own
   * file-work promise as `fileWorkGate`, so git chunk never waits on codegraph
   * file extraction (wy5i). Unknown / unregistered keys are a benign no-op.
   *
   * bd tea-rags-mcp-7gnre: streaming coverage is marked HERE, synchronously at
   * arrival — before the gate — so enrichRemaining's post-flush snapshot
   * excludes files whose batches are queued/in-flight (each is covered by its
   * own gated dispatch). Only the WALK dispatch waits on the gate. A marked
   * batch that later fails its walk leaves its chunks unenriched — exactly as
   * when marking happened at dispatch — and the backfill / recovery safety net
   * still covers them (miss-tracking and enrichedAt scans are independent of
   * streamingEnrichedFiles).
   */
  onBatchProvider(
    providerKey: string,
    physicalCollectionName: PhysicalCollectionName,
    absolutePath: string,
    items: ChunkItem[],
    fileWorkGate?: Promise<void>,
  ): void {
    const ctx = this.contexts.get(providerKey);
    if (!ctx) return;
    const state = this.states.get(providerKey);
    if (!state) return;
    // Suppress dispatch when the file-side stream/finalize already failed.
    if (state.prefetchFailed) return;
    const root = ctx.effectiveRoot ?? absolutePath;
    const map = batchChunkMap(items, root);
    // Settle the batch's chunk-level declines here, before either dispatch path
    // filters them out silently. Both do, so without this the run ends with
    // those points carrying neither terminal marker and the NEXT run's recovery
    // scan is what settles them (bd tea-rags-mcp-okra9).
    this.stampDeclinedChunks(physicalCollectionName, ctx, state, map, root);
    if (ctx.provider.defersChunkEnrichment) {
      // Fully-deferred provider (codegraph): accumulate the batch's chunkMap
      // once the provider's file work settles (parity with the pre-7gnre
      // coordinator gating); chunk signals are produced by a single
      // runDeferredChunk pass after the graph is finalized. Do NOT dispatch
      // buildChunkSignals here, and do NOT mark these files streaming-enriched.
      const accumulate = (): void => {
        if (state.prefetchFailed) return;
        this.appendToDeferredChunkMap(state, map);
      };
      if (fileWorkGate) void fileWorkGate.then(accumulate);
      else accumulate();
      return;
    }

    // Mark streaming coverage at ARRIVAL, policy-filtered so files dropped by
    // per-file enrichment policy are never marked (they are dropped by the
    // post-flush path's own filter too).
    const covered = this.filterByEnrichmentPolicy(map, ctx.provider, root);
    if (covered.size === 0) return;
    for (const rel of covered.keys()) state.streamingEnrichedFiles.add(rel);

    if (!fileWorkGate) {
      void this.runChunkSignals(ctx, state, physicalCollectionName, root, covered, /* useSemaphore */ true);
      return;
    }
    // Gate only the DISPATCH on the provider's own file work (the walk reads
    // the batch's blame results). Track the gated wrapper in chunkWork
    // synchronously so drain() sees late batches before their gate resolves.
    const work = fileWorkGate
      .then(async () => {
        // File work may have failed while this batch waited on the gate — a
        // failed provider dispatches nothing (backfill/recovery covers).
        if (state.prefetchFailed) return;
        await this.runChunkSignals(ctx, state, physicalCollectionName, root, covered, /* useSemaphore */ true);
      })
      .catch(() => undefined);
    state.chunkWork.push(work);
  }

  /** Post-flush catch-up entry — applied to files NOT covered by streaming. */
  enrichRemaining(
    physicalCollectionName: PhysicalCollectionName,
    absolutePath: string,
    chunkMap: Map<string, ChunkLookupEntry[]>,
  ): void {
    const providerPromises: Promise<boolean>[] = [];

    for (const ctx of this.contexts.values()) {
      const state = this.states.get(ctx.key);
      if (!state) continue;
      // Skip providers whose file-side stream/finalize failed — matches the
      // original `if (state.prefetchFailed) continue;` short-circuit.
      if (state.prefetchFailed) continue;
      // Fully-deferred providers (codegraph) have their chunk signals produced by
      // the deferred pass; the catch-up path doesn't apply to them.
      if (ctx.provider.defersChunkEnrichment) continue;
      state.chunkEnrichmentInvoked = true;

      const root = ctx.effectiveRoot ?? absolutePath;
      const filtered = this.filterByIgnore(chunkMap, ctx.ignoreFilter, root);
      const remaining = new Map<string, ChunkLookupEntry[]>();
      for (const [filePath, entries] of filtered) {
        const rel = filePath.startsWith(root) ? filePath.slice(root.length + 1) : filePath;
        if (!state.streamingEnrichedFiles.has(rel)) {
          remaining.set(filePath, entries);
        }
      }
      if (remaining.size === 0) {
        pipelineLog.enrichmentPhase("CHUNK_ENRICHMENT_SKIPPED", {
          provider: ctx.key,
          reason: "all files enriched via streaming",
          streamingEnrichedFiles: state.streamingEnrichedFiles.size,
        });
        providerPromises.push(Promise.resolve(true));
        continue;
      }

      pipelineLog.enrichmentPhase("CHUNK_ENRICHMENT_START", {
        provider: ctx.key,
        files: remaining.size,
        streamingEnrichedFiles: state.streamingEnrichedFiles.size,
      });

      providerPromises.push(
        this.runChunkSignals(ctx, state, physicalCollectionName, root, remaining, /* useSemaphore */ false),
      );
    }

    if (providerPromises.length > 0 && this.onComplete) {
      const cb = this.onComplete;
      // Wait for both post-flush providerPromises AND streaming chunkWork in
      // flight. When remaining.size === 0 for all providers (full reindex —
      // streaming covered every file), providerPromises = [Promise.resolve(true)]
      // settles instantly; without this, the callback fires while streaming
      // Qdrant writes are still pending and the bound refreshStatsByCollection
      // caches partial stats.
      const streamingInFlight = [...this.states.values()].flatMap((s) => s.chunkWork);
      void Promise.allSettled([...providerPromises, ...streamingInFlight]).then(async (results) => {
        // The "any succeeded" check applies to providerPromises only —
        // streaming chunkWork resolves to void, not boolean.
        const providerResults = results.slice(0, providerPromises.length);
        if (!providerResults.some((r) => r.status === "fulfilled" && r.value === true)) {
          return;
        }
        try {
          await cb(physicalCollectionName);
        } catch (error) {
          console.error("[Enrichment] onChunkEnrichmentComplete callback failed:", error);
        }
      });
    }
  }

  /** Accumulated deferred chunkMap for a provider (empty map if none / streaming). */
  getDeferredChunkMap(providerKey: string): Map<string, ChunkLookupEntry[]> {
    return this.states.get(providerKey)?.deferredChunkMap ?? new Map<string, ChunkLookupEntry[]>();
  }

  /**
   * Seed a fully-deferred provider's deferredChunkMap with chunks this run did
   * not chunk itself: the entries pre-reindex recovery handed off (bd
   * tea-rags-mcp-fxio5). Appends, never replaces — batches the pipeline
   * accumulates for the same provider keep their entries. runDeferredChunk
   * applies the chunk-level policy to seeded entries exactly as to accumulated
   * ones. A streaming or unknown provider is a no-op: nothing reads its map.
   */
  appendDeferredChunks(providerKey: string, entriesByPath: ReadonlyMap<string, readonly ChunkLookupEntry[]>): void {
    const ctx = this.contexts.get(providerKey);
    const state = this.states.get(providerKey);
    if (!ctx?.provider.defersChunkEnrichment || !state) return;
    this.appendToDeferredChunkMap(state, entriesByPath);
    for (const rel of entriesByPath.keys()) state.seededDeferredPaths.add(rel);
  }

  /**
   * Paths `appendDeferredChunks` seeded this run (empty for none / streaming).
   * CompletionRunner keeps them out of the codegraph heal's skip set: the
   * deferred pass rewrites only their owed chunks, not the whole file.
   */
  getSeededDeferredPaths(providerKey: string): ReadonlySet<string> {
    return this.states.get(providerKey)?.seededDeferredPaths ?? new Set<string>();
  }

  /** Append entries to a provider's deferredChunkMap, per relPath. */
  private appendToDeferredChunkMap(
    state: ChunkPhaseState,
    entriesByPath: ReadonlyMap<string, readonly ChunkLookupEntry[]>,
  ): void {
    for (const [rel, entries] of entriesByPath) {
      const existing = state.deferredChunkMap.get(rel) ?? [];
      existing.push(...entries);
      state.deferredChunkMap.set(rel, existing);
    }
  }

  /**
   * Single deferred chunk-signal pass for a fully-deferred provider (codegraph).
   * Runs buildChunkSignals against the now-finalized graph with the full
   * accumulated chunkMap, then applies the overlays. Driven by CompletionRunner
   * after the finalize file pass and the streaming chunk drain.
   *
   * WHY deferred (cannot overlap embedding): codegraph chunk signals
   * (fanIn/fanOut/pageRank) resolve CROSS-FILE call edges, which requires the
   * COMPLETE symbol graph — a call to a symbol defined in a not-yet-extracted
   * file cannot be resolved mid-stream. Edge extraction DOES overlap embedding
   * (provider.streamFileBatch writes nodes/edges per batch); only the resolve +
   * PageRank pass is deferred to finalize. This is the intended two-phase
   * design, not a serialization bug.
   *
   * Ordering note: this pass runs AFTER the streaming chunk drain (git churn).
   * With git chunk enrichment pinned per-collection (collection-affinity) the
   * drain is fast, so the serialization cost is small. FUTURE optimization
   * (tracked separately): an incremental codegraph chunk resolve that streams
   * resolved edges as the graph grows would let part of this overlap embedding.
   */
  async runDeferredChunk(
    physicalCollectionName: PhysicalCollectionName,
    ctx: ProviderContext,
    root: string,
    chunkMap: Map<string, ChunkLookupEntry[]>,
  ): Promise<void> {
    const state = this.states.get(ctx.key);
    if (!state) return;
    // Only "full"-scope files get the deferred resolve, the same rule
    // runChunkSignals applies to the streaming path. The accumulated map is
    // deliberately unfiltered — FilePhase.applyFinalize reads it to tell
    // ignored from missed at FILE level — so the chunk-level policy has to be
    // applied here, at the dispatch. Without it this pass would stamp
    // `enrichedAt` over the `skippedAs` written at accumulation time and the
    // point would carry both terminal markers (bd tea-rags-mcp-okra9).
    //
    // A provider without a policy declines nothing, so its map is forwarded
    // untouched — the same shape policy.ts's filter helpers use.
    const scoped = ctx.provider.shouldEnrich ? this.filterByEnrichmentPolicy(chunkMap, ctx.provider, root) : chunkMap;
    if (scoped.size === 0) {
      state.deferredChunkMap.clear();
      return;
    }

    // Undefined for a provider that settles chunks explicitly: a chunk its
    // overlay map omits is one it could not settle, and stays owed rather than
    // stamped over no signals (bd tea-rags-mcp-39xca.2 / fxio5).
    const allChunkIds = bareStampableChunkIds(ctx.provider, scoped);

    if (state.chunkFirstStartAt === 0) state.chunkFirstStartAt = Date.now();
    try {
      const overlays = await this.executor.runChunkBatch(ctx.provider, root, scoped, {
        collectionName: physicalCollectionName,
        skipCache: true,
      });
      const applied = await this.applier.applyChunkSignals(
        physicalCollectionName,
        ctx.key,
        overlays,
        this.runStartedAt,
        allChunkIds,
      );
      state.chunkLastEndAt = Date.now();
      pipelineLog.enrichmentPhase("STREAMING_CHUNK_ENRICHMENT_COMPLETE", {
        provider: ctx.key,
        phase: "DEFERRED",
        files: scoped.size,
        overlaysApplied: applied,
      });
    } catch (error) {
      state.chunkLastEndAt = Date.now();
      state.chunkEnrichmentFailed = true;
      pipelineLog.enrichmentPhase("STREAMING_CHUNK_ENRICHMENT_FAILED", {
        provider: ctx.key,
        phase: "DEFERRED",
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      state.deferredChunkMap.clear();
    }
  }

  /**
   * Await all in-flight streaming chunk-work promises.
   *
   * Heartbeats are now fired at the applier apply-site (EnrichmentApplier.onApply)
   * — no per-settle callback needed here.
   */
  async drain(): Promise<void> {
    try {
      const all = [...this.states.values()].flatMap((s) => s.chunkWork);
      if (all.length === 0) return;
      await Promise.allSettled(all);
      for (const state of this.states.values()) state.chunkWork.length = 0;
    } finally {
      // kc93: tear down the run-scoped git reader once all chunk work for this
      // run has settled — leaving it open would pin an idle `git cat-file`
      // process for the daemon's lifetime (see git-cat-file-batch.md). Null
      // first so a re-drain or a late batch lazily opens a fresh one. Close
      // errors are swallowed: the process is ending regardless.
      // 7gnre: drop the run-scoped diff memo with it — nothing outlives the run.
      // 82va1: the commit-discovery matrix too — a later batch lazily creates
      // a fresh one (persistence, if any, lives in the provider's store).
      // iqpuu: close the churn-walk worker thread with them — an idle worker
      // thread must not outlive the run's chunk work.
      this.runDiffMemo = undefined;
      this.runCommitDiscovery = undefined;
      const walkThread = this.runChurnWalkThread;
      this.runChurnWalkThread = undefined;
      if (walkThread) await walkThread.close().catch(() => undefined);
      const reader = this.runBlobReader;
      if (reader) {
        this.runBlobReader = undefined;
        await reader.then(async (r) => r.close()).catch(() => undefined);
      }
    }
  }

  hasChunkEnrichmentFailed(providerKey: string): boolean {
    return this.states.get(providerKey)?.chunkEnrichmentFailed ?? false;
  }

  getMetrics(): ChunkPhaseMetrics {
    // bd tea-rags-mcp-iqpuu: per-provider wall spans, plus a churn total
    // computed ONLY over non-deferred providers — the deferred codegraph
    // resolve pass reports under its own key instead of stretching the
    // cross-provider min/max span.
    const providerDurationsMs: Record<string, number> = {};
    let firstStartAt = 0;
    let lastEndAt = 0;
    for (const [key, s] of this.states) {
      providerDurationsMs[key] =
        s.chunkFirstStartAt > 0 && s.chunkLastEndAt > 0 ? s.chunkLastEndAt - s.chunkFirstStartAt : 0;
      if (this.contexts.get(key)?.provider.defersChunkEnrichment) continue;
      if (s.chunkFirstStartAt > 0 && (firstStartAt === 0 || s.chunkFirstStartAt < firstStartAt)) {
        firstStartAt = s.chunkFirstStartAt;
      }
      if (s.chunkLastEndAt > lastEndAt) lastEndAt = s.chunkLastEndAt;
    }
    const total = firstStartAt > 0 && lastEndAt > 0 ? lastEndAt - firstStartAt : 0;
    return { totalChunkEnrichmentDurationMs: total, providerDurationsMs };
  }

  /** Single skeleton: build chunk signals, apply, log, track work. */
  private async runChunkSignals(
    ctx: ProviderContext,
    state: ChunkPhaseState,
    physicalCollectionName: PhysicalCollectionName,
    root: string,
    inputChunkMap: Map<string, ChunkLookupEntry[]>,
    useSemaphore: boolean,
  ): Promise<boolean> {
    // Per-file policy: only "full"-scope files get the chunk-churn walk.
    // Streaming batches arrive pre-filtered (and pre-marked) from
    // onBatchProvider — re-filtering them here is an idempotent no-op; the
    // post-flush path relies on this as its only policy chokepoint.
    const chunkMap = this.filterByEnrichmentPolicy(inputChunkMap, ctx.provider, root);
    const policyDropped = inputChunkMap.size - chunkMap.size;
    // bd tea-rags-mcp-7gnre: re-snapshot the remaining set immediately before
    // the post-flush mega-walk — drop files whose streaming batch arrived (and
    // marked coverage) after the caller built its snapshot; each is covered by
    // its own gated dispatch.
    let streamingCovered = 0;
    if (!useSemaphore) {
      for (const key of [...chunkMap.keys()]) {
        const rel = key.startsWith(root) ? key.slice(root.length + 1) : key;
        if (state.streamingEnrichedFiles.has(rel)) {
          chunkMap.delete(key);
          streamingCovered++;
        }
      }
    }
    // bd tea-rags-mcp-iqpuu: the policy filter used to drop files SILENTLY —
    // a fully-dropped batch (e.g. the 197-file post-flush mega-walk hitting
    // an all-generated set) left no log trace. Emit BEFORE the early return
    // so the all-dropped case is visible.
    if (policyDropped > 0 || streamingCovered > 0) {
      pipelineLog.enrichmentPhase("CHUNK_POLICY_FILTERED", {
        provider: ctx.key,
        inputFiles: inputChunkMap.size,
        policyDropped,
        streamingCovered,
        dispatched: chunkMap.size,
      });
    }
    if (chunkMap.size === 0) return Promise.resolve(true);

    // Same bare-stamp rule as the deferred pass (bd tea-rags-mcp-39xca.2).
    const allChunkIds = bareStampableChunkIds(ctx.provider, chunkMap);

    // Record wall-clock start: set once on the FIRST apply of this run so
    // concurrent batches don't overwrite the origin timestamp.
    const dispatchAt = Date.now();
    if (state.chunkFirstStartAt === 0) state.chunkFirstStartAt = dispatchAt;

    // kc93: lazily open ONE run-scoped git reader and share it across every
    // batch (streaming + post-flush) so the pack is opened once per run, not
    // once per batch. Created synchronously here (before any await) so
    // concurrent fire-and-forget batches never race to spawn two. Closed in
    // drain(). No factory ⇒ the git walk falls back to its own per-call reader.
    if (this.blobReaderFactory && !this.runBlobReader) {
      this.runBlobReader = Promise.resolve(this.blobReaderFactory(root));
    }
    // 7gnre: ONE run-scoped (commitSha, filePath) → hunks memo shared across
    // every batch walk (streaming + post-flush) — the same sweep commits are
    // otherwise re-diffed per batch. LRU-capped inside CommitDiffMemo (~50k
    // entries); dropped in drain(). Unlike the blobReader it needs no factory.
    this.runDiffMemo ??= new CommitDiffMemo();
    // 82va1: ONE run-scoped commit-discovery matrix shared by every batch walk
    // — created synchronously here (before any await) so concurrent
    // fire-and-forget batches never race to build two. The provider offering
    // the hook owns the window config; dropped in drain().
    if (!this.runCommitDiscovery && ctx.provider.createCommitDiscovery) {
      this.runCommitDiscovery = ctx.provider.createCommitDiscovery(root);
    }
    // iqpuu: ONE run-scoped churn-walk worker thread shared by every batch
    // walk — created synchronously here (before any await) so concurrent
    // fire-and-forget batches never race to spawn two. The provider offering
    // the hook owns the walk implementation; closed in drain().
    if (!this.runChurnWalkThread && ctx.provider.createChunkChurnWalkThread) {
      this.runChurnWalkThread = ctx.provider.createChunkChurnWalkThread();
    }

    // Carry the active collection on every chunk-signal call so codegraph
    // routes per-collection DuckDB lookups correctly. `physicalCollectionName` is the
    // ChunkPhase's bound collection name from `init`.
    const opts: ChunkSignalOptions = useSemaphore
      ? { concurrencySemaphore: this.semaphore, skipCache: true, collectionName: physicalCollectionName }
      : { skipCache: true, collectionName: physicalCollectionName };
    if (this.runBlobReader) opts.blobReader = await this.runBlobReader;
    opts.diffMemo = this.runDiffMemo;
    // 82va1: attach ONLY for providers that declare the hook — a provider
    // without it never sees another provider's discovery instance.
    if (this.runCommitDiscovery && ctx.provider.createCommitDiscovery) {
      opts.commitDiscovery = this.runCommitDiscovery;
    }
    // iqpuu: same hook guard for the walk thread — a provider without the
    // factory never sees another provider's thread.
    if (this.runChurnWalkThread && ctx.provider.createChunkChurnWalkThread) {
      opts.churnWalkThread = this.runChurnWalkThread;
    }
    // iqpuu: ONE [ChunkChurn] line per walk into the pipeline debug log —
    // pipelineLog.step appends from the ingest process main thread (the same
    // channel the GitEnrich PHASE events use), and the wall time finally
    // feeds the pre-existing but never-fed "chunkChurn" stage in STAGE
    // PROFILING.
    opts.onWalkStats = (stats) => {
      pipelineLog.step({ component: "ChunkChurn" }, "WALK", { provider: ctx.key, ...stats });
      pipelineLog.addStageTime("chunkChurn", stats.wallMs);
    };

    const work = this.executor
      .runChunkBatch(ctx.provider, root, chunkMap, opts)
      .then(async (overlays: Map<string, Map<string, ChunkSignalOverlay>>) => {
        const applied = await this.applier.applyChunkSignals(
          physicalCollectionName,
          ctx.key,
          overlays,
          this.runStartedAt,
          allChunkIds,
        );
        state.chunkLastEndAt = Date.now();
        pipelineLog.enrichmentPhase(
          useSemaphore ? "STREAMING_CHUNK_ENRICHMENT_COMPLETE" : "CHUNK_ENRICHMENT_COMPLETE",
          { provider: ctx.key, files: chunkMap.size, overlaysApplied: applied },
        );
        return true;
      })
      .catch((error: unknown) => {
        state.chunkLastEndAt = Date.now();
        if (!useSemaphore) state.chunkEnrichmentFailed = true;
        pipelineLog.enrichmentPhase(useSemaphore ? "STREAMING_CHUNK_ENRICHMENT_FAILED" : "CHUNK_ENRICHMENT_FAILED", {
          provider: ctx.key,
          error: error instanceof Error ? error.message : String(error),
        });
        return false;
      });

    state.chunkWork.push(work.then(() => undefined));
    return work;
  }

  /**
   * Write `<provider>.chunk.skippedAs` for the batch's policy-declined files.
   *
   * Mirrors `FilePhase.stampDeclinedFiles` at the other level. The declined set
   * here is wider: chunk level is declined by "file-only" as well as "none", so
   * a doc git still file-enriches lands in it.
   *
   * Best-effort — a failed write leaves those points in the next run's recovery
   * scan, which is the pre-fix behaviour rather than a regression. The promise
   * joins `chunkWork` so `drain` awaits it.
   */
  private stampDeclinedChunks(
    physicalCollectionName: PhysicalCollectionName,
    ctx: ProviderContext,
    state: ChunkPhaseState,
    map: ReadonlyMap<string, ChunkLookupEntry[]>,
    root: string,
  ): void {
    if (!ctx.provider.shouldEnrich) return;
    const stamps: { id: string; skippedAs: EnrichmentSkipReason }[] = [];
    for (const [rel, entries] of map) {
      // Per entry, not per file: a test chunk inside a file the provider
      // enriches is declined on its own (bd tea-rags-mcp-52wk3.7).
      for (const { entry, skippedAs } of partitionChunkEntries(ctx.provider, rel, entries, root).declined) {
        stamps.push({ id: entry.chunkId, skippedAs });
      }
    }
    if (stamps.length === 0) return;
    state.chunkWork.push(
      this.applier
        .applySkipStamps(physicalCollectionName, ctx.key, "chunk", stamps)
        .then(() => undefined)
        .catch((error: unknown) => {
          console.error(`[Enrichment:${ctx.key}] chunk skip-stamp write failed (${stamps.length} points):`, error);
        }),
    );
  }

  private filterByIgnore(
    map: Map<string, ChunkLookupEntry[]>,
    ignoreFilter: ProviderContext["ignoreFilter"],
    root: string,
  ): Map<string, ChunkLookupEntry[]> {
    if (!ignoreFilter) return map;
    const filtered = new Map<string, ChunkLookupEntry[]>();
    for (const [filePath, entries] of map) {
      const rel = filePath.startsWith(root) ? filePath.slice(root.length + 1) : filePath;
      if (!ignoreFilter.ignores(rel)) filtered.set(filePath, entries);
    }
    return filtered;
  }

  /**
   * Drop files whose provider scope is not "full" — both "none" and
   * "file-only" skip the expensive chunk-churn walk. Mirrors filterByIgnore
   * but keys off per-file enrichment policy instead of the ignore filter.
   */
  private filterByEnrichmentPolicy(
    map: Map<string, ChunkLookupEntry[]>,
    provider: ProviderContext["provider"],
    root: string,
  ): Map<string, ChunkLookupEntry[]> {
    const filtered = new Map<string, ChunkLookupEntry[]>();
    for (const [filePath, entries] of map) {
      const rel = filePath.startsWith(root) ? filePath.slice(root.length + 1) : filePath;
      // Declined entries — the whole file, or a test chunk inside it (bd
      // tea-rags-mcp-52wk3.7) — are stamped by stampDeclinedChunks, never walked.
      const { owed } = partitionChunkEntries(provider, rel, entries, root);
      if (owed.length > 0) filtered.set(filePath, owed);
    }
    return filtered;
  }
}
