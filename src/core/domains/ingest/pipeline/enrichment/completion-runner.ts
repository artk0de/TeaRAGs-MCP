/**
 * CompletionRunner — final sequence. Where a later step depends on an earlier
 * one, the earlier step RETURNS a value the later step REQUIRES, so a reorder
 * does not compile (bd tea-rags-mcp-39xca.5):
 *  1. drain fileWork (streaming file applies)
 *  2. finalize-file pass: provider.finalizeSignals → applyFinalize (codegraph)
 *  3. backfill per ctx (skips defer-providers), overlapping 2
 *     → `OutOfWindowBackfillOutcome`
 *  4. markFileFinal per ctx (degraded on residual file-unenriched)
 *     ← `OutOfWindowBackfillOutcome`
 *  5. aggregate metrics
 *  6. drain chunkWork (git streaming)
 *  7. deferred-chunk pass: chunkPhase.runDeferredChunk (codegraph)
 *     → `DeferredChunkPassOutcome`
 *  7b. codegraph payload heal: rewrite points OUTSIDE this run's chunk map
 *      whose derived signals moved (bd tea-rags-mcp-a2ddb)
 *      ← `DeferredChunkPassOutcome` → `CodegraphHealStepOutcome`
 *  8. markChunkFinal per ctx ← `CodegraphHealStepOutcome`
 *  9. re-fire stats callback if backfill wrote overlays
 * 10. codegraph storage compaction, after the run's last graph write (the
 *     heal's baseline refresh) ← `CodegraphHealStepOutcome` (bd tea-rags-mcp-dvzdm)
 *
 * A step that throws does not leave the run without a verdict: before the
 * original error is rethrown, every level whose terminal marker this run has
 * not yet written is settled as `failed` for every provider, carrying the
 * error's message (bd tea-rags-mcp-39xca.11). Which levels are already written
 * is `CompletionTerminalMarkerProgress`, returned by steps 4 and 8.
 */

import type {
  CodegraphPass1FileAggregates,
  CodegraphStorageCompactionOutcome,
} from "../../../../contracts/types/codegraph.js";
import type { PhysicalCollectionName } from "../../../../contracts/types/collection-identity.js";
import type { EnrichmentExecutor } from "../../../../contracts/types/enrichment-executor.js";
import type { FileSignalOverlay } from "../../../../contracts/types/provider.js";
import type { EnrichmentMetrics } from "../../../../types.js";
import { pipelineLog } from "../infra/debug-log/index.js";
import type { EnrichmentApplier } from "./applier.js";
import type { EnrichmentBackfiller } from "./backfiller.js";
import type { ChunkPhase, ChunkPhaseMetrics } from "./chunk-phase.js";
import type { CodegraphPayloadHealRunner } from "./codegraph-payload-heal.js";
import type { FilePhase } from "./file-phase.js";
import type { EnrichmentMarkerStore } from "./marker-store.js";
import { isRunFatalEnrichmentError } from "./provider-failure.js";
import { timeEnrichmentStep } from "./step-durations.js";
import type { ChunkFinalInput, EnrichmentProvider, ProviderContext } from "./types.js";

export interface CompletionRunnerDeps {
  filePhase: FilePhase;
  chunkPhase: ChunkPhase;
  backfiller: EnrichmentBackfiller;
  applier: EnrichmentApplier;
  markerStore: EnrichmentMarkerStore;
  executor: EnrichmentExecutor;
  /**
   * Rewrites `codegraph.symbols.*` for points this run never reached but whose
   * derived signals moved anyway (bd tea-rags-mcp-a2ddb). Undefined when
   * codegraph is disabled — the step is then skipped entirely, not stubbed.
   */
  codegraphHeal?: CodegraphPayloadHealRunner;
  /**
   * Reclaims the dead row versions the run's graph writes left in the
   * collection's graph file (bd tea-rags-mcp-dvzdm). Wired exactly when
   * `codegraphHeal` is; undefined skips the step.
   */
  codegraphCompaction?: CodegraphStorageCompactionRunner;
  /**
   * Providers whose per-file store could not be read before this run opened —
   * the recompute's forced repair (bd tea-rags-mcp-hw27k). Their store was never
   * reconciled, so the terminal FILE marker says `degraded`, as a failed pass-1
   * aggregate read does. Fixed for the run: the runner is built per run.
   */
  storeReadFailedProviderKeys?: ReadonlySet<string>;
}

/**
 * Compacts one collection's graph store when enough of it is dead. Built by the
 * composition root over the graph client, which owns the file and decides
 * whether it is worth it — the runner only says when.
 */
export interface CodegraphStorageCompactionRunner {
  run: (physicalCollectionName: PhysicalCollectionName) => Promise<CodegraphStorageCompactionOutcome>;
}

/** How the codegraph storage compaction (step 10) settled. Best-effort, like the heal. */
export type CodegraphCompactionStepOutcome =
  /** No compaction runner wired, or the run carried no codegraph (its heal did not apply). */
  | { readonly kind: "notApplicable" }
  | { readonly kind: "settled"; readonly outcome: CodegraphStorageCompactionOutcome }
  /** The store was left as it was; the next run tries again. */
  | { readonly kind: "failed"; readonly error: string };

/**
 * Reader for the per-provider, per-level "unenriched chunks" count persisted
 * with the final marker. Owned by Coordinator (which holds the optional
 * EnrichmentRecovery) — passed as a callback so CompletionRunner stays
 * decoupled from Recovery. Resolves to 0 when recovery is unavailable.
 */
export type UnenrichedReader = (
  physicalCollectionName: PhysicalCollectionName,
  provider: EnrichmentProvider,
  level: "file" | "chunk",
) => Promise<number>;

/**
 * What the out-of-window backfill (step 3) left behind. The terminal FILE
 * markers require it, because the unenriched counts they persist must reflect
 * post-backfill state.
 */
export interface OutOfWindowBackfillOutcome {
  /** Whether any provider's backfill attempted an overlay write — drives the post-backfill stats re-fire. */
  readonly writeAttempted: boolean;
}

/**
 * The out-of-window backfill (step 3) while it runs, overlapping the finalize
 * pass (step 2). A provider's `finalizeSignals` is its run-end seam — git closes
 * its blame pool and drops the run's blame single-flight there — so the finalize
 * pass REQUIRES this value and holds each provider's finalize until THAT
 * provider's own backfill settled (bd tea-rags-mcp-21sr5). Providers with no
 * backfill are absent from `settledByProvider` and finalize without waiting.
 */
interface OutOfWindowBackfillInFlight {
  /** Provider key → settles when that provider's backfill has finished. */
  readonly settledByProvider: ReadonlyMap<string, Promise<void>>;
  readonly outcome: Promise<OutOfWindowBackfillOutcome>;
}

/**
 * What the deferred chunk pass (step 7) took over this run. The codegraph heal
 * builds its skip set from this value and from nothing else.
 *
 * `noDeferringProvider` is not the same as an empty `wholeFileRelPaths`, and the
 * distinction is the heal's gate: a run carrying no codegraph provider (a
 * provider-scoped recompute of some other trajectory) has no business healing
 * codegraph payload, while a codegraph run that happened to change no file
 * still has a whole-graph diff worth applying — that is the entire defect.
 */
export type DeferredChunkPassOutcome =
  | { readonly kind: "noDeferringProvider" }
  | {
      readonly kind: "deferred";
      /**
       * Every relPath in a deferring provider's accumulated chunk map, read
       * before the pass clears that map — read after, it is empty, and the heal
       * would rewrite every file this run already wrote. Paths seeded from a
       * recovery handoff are excluded: they carry only the chunks recovery found
       * owed, so the pass does not rewrite the rest of that file and the heal
       * still has to (bd tea-rags-mcp-fxio5).
       */
      readonly wholeFileRelPaths: ReadonlySet<string>;
    };

/**
 * How the codegraph payload heal (step 7b) settled. The terminal CHUNK markers
 * require it: their step opens with the barrier draining the heal's
 * `wait: false` payload writes, so it must not run before the heal.
 */
export type CodegraphHealStepOutcome =
  /** No heal runner is wired (codegraph off), or no provider in the run defers chunk enrichment. */
  | { readonly kind: "notApplicable" }
  | { readonly kind: "healed"; readonly pointsRewritten: number; readonly filesTouched: number }
  /** Best-effort: the baseline was not refreshed, so the diff stands for the next run to retry. */
  | { readonly kind: "failed"; readonly error: string };

/**
 * Which terminal marker levels THIS run has written, as far as `run` got. A
 * completion that throws settles every level not covered here as `failed`
 * (bd tea-rags-mcp-39xca.11).
 *
 * A level counts as written only once its whole marker step returned. A marker
 * step that throws part-way (its unenriched read failed after an earlier
 * provider's write landed) leaves the level unwritten, so the failure settles
 * it `failed` for every provider — the run failed, and a marker set that is
 * terminal for some providers and absent for others would read as still running.
 */
type CompletionTerminalMarkerProgress =
  | { readonly kind: "noLevelWritten" }
  /** Step 4 returned; the chunk level (step 8) is still owed. */
  | { readonly kind: "fileLevelWritten" }
  /** Step 8 returned; nothing is owed. */
  | { readonly kind: "allLevelsWritten" };

/** Levels a failed completion still owes, in the order the success path writes them. */
function unwrittenTerminalLevels(progress: CompletionTerminalMarkerProgress): readonly ("file" | "chunk")[] {
  switch (progress.kind) {
    case "noLevelWritten":
      return ["file", "chunk"];
    case "fileLevelWritten":
      return ["chunk"];
    case "allLevelsWritten":
      return [];
  }
}

/**
 * How often a pending `runFinalize` keeps the run's liveness heartbeat going.
 * Below the 2 min enrichment stale threshold; the coordinator's own throttle
 * bounds the writes.
 */
export const FINALIZE_KEEPALIVE_INTERVAL_MS = 30_000;

export class CompletionRunner {
  /**
   * Heartbeat for the run while one provider's finalize is in flight (bd
   * s3i8m.6 R2b). Pass 2 applies nothing until it returns — a rustc call-site
   * acquisition (`cargo check`) can hold it for minutes — so the apply-site
   * heartbeat goes silent and the run would read as stalled. Wired by the
   * coordinator, like `EnrichmentApplier.onApply`.
   */
  finalizeKeepalive: ((physicalCollectionName: PhysicalCollectionName) => void) | undefined;

  /**
   * Provider keys whose persisted pass-1 aggregate read failed THIS run
   * (bd tea-rags-mcp-weno4). The read is best-effort, but without the injected
   * rows the codegraph barrier either reads the store itself or, when that read
   * fails too, resolves against a batch-scoped registry — a degraded run whose
   * terminal FILE marker must say so, not stderr alone. Per RUN: the coordinator
   * holds one runner across runs, so `run` clears this before anything adds to it.
   */
  private readonly pass1AggregateReadFailures = new Set<string>();
  /** Step durations of the run in progress; `run` allocates a new map each time. */
  private stepDurationsMs: Record<string, number> = {};

  constructor(private readonly deps: CompletionRunnerDeps) {}

  /**
   * Time one step of the serial tail and report it.
   *
   * This sequence is the last thing a run does, after every overlap has been
   * exhausted, so its cost is wall-clock one-for-one. It used to emit nothing:
   * two taxdome force-reindexes left 121 s and 261 s of silence between the
   * final DEFERRED pass and ALL_COMPLETE, unattributable to any step. Reported
   * on the failure path too — a step that threw still consumed its time.
   *
   * A step that REQUIRES an earlier step's outcome calls this from inside its
   * own body, so `run` hands it that outcome at a direct call site. Passed into
   * a `stepBody` closure instead, a reordered use still compiles — TypeScript
   * does not report use-before-declaration inside a nested function.
   */
  private async timedStep<T>(step: string, stepBody: () => Promise<T>): Promise<T> {
    const { stepDurationsMs } = this;
    try {
      return await timeEnrichmentStep(stepDurationsMs, step, stepBody);
    } finally {
      pipelineLog.enrichmentPhase("COMPLETION_STEP", { step, durationMs: stepDurationsMs[step] });
    }
  }

  /**
   * Time one stage INSIDE `fileFinalize` and report it as `FILE_FINALIZE_STEP`
   * (bd tea-rags-mcp-4ybh4). A separate event from `COMPLETION_STEP`, so the
   * serial tail's top-level step sequence stays the stable list readers and
   * tests pin, and the sub-steps nest under `fileFinalize` rather than
   * interleaving with its siblings. `provider` is absent for stages that span
   * every provider.
   */
  private async timedFinalizeSubstep<T>(step: string, stepBody: () => Promise<T>, provider?: string): Promise<T> {
    const startedAt = Date.now();
    try {
      return await stepBody();
    } finally {
      pipelineLog.enrichmentPhase("FILE_FINALIZE_STEP", {
        step,
        ...(provider !== undefined && { provider }),
        durationMs: Date.now() - startedAt,
      });
    }
  }

  async run(
    physicalCollectionName: PhysicalCollectionName,
    contexts: ReadonlyMap<string, ProviderContext>,
    startTime: number,
    unenrichedReader?: UnenrichedReader,
    runStartedAt = "",
    runId = "",
  ): Promise<EnrichmentMetrics> {
    const { filePhase, chunkPhase } = this.deps;
    const readUnenriched: UnenrichedReader = unenrichedReader ?? (async () => 0);
    // Run-scoped, and this is the only run-start seam the runner has — run 2 must
    // not inherit run 1's failed read (bd tea-rags-mcp-weno4).
    this.pass1AggregateReadFailures.clear();
    this.stepDurationsMs = {};

    // Which terminal levels are already written — read only by the failure path
    // below (bd tea-rags-mcp-39xca.11).
    let terminalMarkers: CompletionTerminalMarkerProgress = { kind: "noLevelWritten" };
    try {
      // 1. drain prefetch (no-op) + drain streaming fileWork
      await timeEnrichmentStep(this.stepDurationsMs, "fileDrain", async () => {
        await filePhase.awaitPrefetch();
        await filePhase.drain();
      });

      // 2‖3 OVERLAP: the out-of-window file backfill (re-enrich of files the 12mo
      // streaming window missed — the serial tail's dominant cost) depends only on
      // the missed set, now stable after the drain above, and writes a DISJOINT
      // payload subtree (`git.*`) to Qdrant — independent of the codegraph finalize
      // below (DuckDB `cg_*` + `codegraph.*` Qdrant keys) and of the shared applier
      // state (only git miss-tracks; codegraph defers, so `markBackfilled` races
      // nothing the finalize pass touches). Kick it off HERE so its git-blame runs
      // concurrently with the codegraph resolve/SCC/PageRank finalize, collapsing
      // the tail from finalize+backfill to max(finalize, backfill). Awaited below,
      // before the terminal file markers read post-backfill unenriched counts.
      // `backfiller.runFor` is internally try/caught (never rejects), so the
      // in-flight promise can't surface an unhandled rejection before the await.
      const backfillInFlight = this.startBackfills(physicalCollectionName, contexts, runStartedAt);

      // 2. finalize-file pass — deferred whole-repo FILE overlays (codegraph graph
      //    metrics) read back after the run sink finishes, applied by the
      //    accumulated chunkMap. git's finalizeSignals returns an empty map but
      //    tears down the run's blame pool, so it waits for git's own backfill.
      await this.timedStep("fileFinalize", async () =>
        this.applyFileFinalize(physicalCollectionName, contexts, backfillInFlight),
      );

      // 3. await the backfill kicked off before the finalize pass (see 2‖3 above).
      const backfill = await this.timedStep("backfillAwait", async () => backfillInFlight.outcome);

      // 4. markFileFinal per ctx — reconcile to degraded on residual file-unenriched.
      //    Requires the backfill's outcome, so it cannot read pre-backfill counts.
      terminalMarkers = await this.markFileTerminals(physicalCollectionName, contexts, readUnenriched, runId, backfill);

      // 5. aggregate metrics
      const metrics = this.buildMetrics(contexts, startTime);

      // 6. drain chunkWork (git streaming)
      // Heartbeats now fire at the applier apply-site (EnrichmentApplier.onApply →
      // coordinator.maybeHeartbeat), covering every apply path uniformly. The plain
      // drain() here no longer needs to thread onProgress per-settle.
      await this.timedStep("chunkDrain", async () => chunkPhase.drain());

      // 7. deferred-chunk pass — codegraph buildChunkSignals against the finished
      //    graph with the full accumulated chunkMap, applied via applyChunkSignals.
      //    Returns the paths it owned; that value is the heal's only skip-set input.
      //
      // applyChunkSignals fires onApply → maybeHeartbeat when batches land, so
      // lastProgressAt advances during the deferred pass without a separate seam
      // here. The previously-tracked limitation (tea-rags-mcp-xlhu) about the
      // codegraph.chunk phase potentially reporting "stalled" during a long
      // PageRank/resolve pass is resolved: the applier-site hook covers it.
      const deferredPass = await this.timedStep("deferredChunk", async () =>
        this.runDeferredChunkPass(physicalCollectionName, contexts),
      );

      // 7b. codegraph payload heal — the run's chunk map covers the files that
      //     CHANGED; these are the ones that did not, and whose fanIn / fanOut /
      //     pageRank moved because the graph around them did. Times itself, and
      //     only when it applies.
      const codegraphHeal = await this.runCodegraphHeal(physicalCollectionName, deferredPass, runStartedAt);

      const finalChunkMetrics = chunkPhase.getMetrics();
      metrics.chunkChurnDurationMs = finalChunkMetrics.totalChunkEnrichmentDurationMs;

      // 8. markChunkFinal per ctx — requires the heal's outcome (see 7b).
      terminalMarkers = await this.markChunkTerminals(
        physicalCollectionName,
        contexts,
        readUnenriched,
        runId,
        finalChunkMetrics,
        codegraphHeal,
      );

      // 9. Re-fire stats callback if the backfill attempted to write overlays.
      // First fire (streaming end inside ChunkPhase) preserves the 896f343c
      // contract; this is a strictly-later second fire so listeners (StatsCache)
      // reflect the backfilled overlays. Missed files alone are no reason: a
      // backfill that found nothing for them changed no payload, and the re-fire
      // is a full collection scroll (bd tea-rags-mcp-pb435). Without it, what
      // the finalize, deferred chunk and heal steps wrote after the first fire
      // waits for the next refresh (bd tea-rags-mcp-0vgrv). Listeners must be
      // idempotent.
      if (backfill.writeAttempted) {
        // bd tea-rags-mcp-61gt2: this re-fire carried ~98 s on taxdome with no
        // log line of its own — it was the unlogged gap between chunkMarkers
        // and codegraphCompaction.
        await this.timedStep("statsRefire", async () => chunkPhase.fireOnComplete(physicalCollectionName));
      }

      // 10. codegraph storage compaction — after every graph write of the run,
      //     the heal's baseline refresh last. After the terminal markers too: it
      //     changes no payload, and a multi-second file rewrite on a large graph
      //     must not hold the run's verdict back. Times itself when it applies.
      await this.runCodegraphStorageCompaction(physicalCollectionName, codegraphHeal);

      metrics.stepDurationsMs = this.stepDurationsMs;
      pipelineLog.enrichmentPhase("ALL_COMPLETE", { ...metrics });
      return metrics;
    } catch (error) {
      await this.settleUnwrittenTerminalsAsFailed(
        physicalCollectionName,
        contexts,
        readUnenriched,
        runId,
        terminalMarkers,
        error,
      );
      throw error;
    }
  }

  /**
   * Failure path of `run` — write a terminal `failed` marker, carrying the
   * completion error's message, for every provider at every level
   * `terminalMarkers` says this run still owes (bd tea-rags-mcp-39xca.11).
   *
   * Without it a completion that threw left only `enrichment._run` behind, and
   * the health mapper read the collection as in_progress / stalled with no cause.
   *
   * Best-effort on every axis, because the caller rethrows the completion error
   * and nothing here may replace it: an unenriched read that throws counts 0, and
   * a write that throws is logged and swallowed, so one bad write does not cost
   * the other providers their marker. Durations are the ones the success path
   * reports (prefetch per provider for file, the per-provider chunk span for
   * chunk), whatever they had reached when the step threw.
   */
  private async settleUnwrittenTerminalsAsFailed(
    physicalCollectionName: PhysicalCollectionName,
    contexts: ReadonlyMap<string, ProviderContext>,
    readUnenriched: UnenrichedReader,
    runId: string,
    terminalMarkers: CompletionTerminalMarkerProgress,
    completionError: unknown,
  ): Promise<void> {
    const { filePhase, chunkPhase, applier, markerStore } = this.deps;
    const errorMessage = completionError instanceof Error ? completionError.message : String(completionError);
    for (const level of unwrittenTerminalLevels(terminalMarkers)) {
      for (const ctx of contexts.values()) {
        try {
          const unenrichedChunks = await this.readUnenrichedOrZero(
            readUnenriched,
            physicalCollectionName,
            ctx.provider,
            level,
          );
          if (level === "file") {
            await markerStore.markFileFinal(physicalCollectionName, ctx.key, {
              runId,
              status: "failed",
              durationMs: filePhase.getPrefetchDurationMs(ctx.key),
              unenrichedChunks,
              matchedFiles: applier.matchedFiles,
              missedFiles: applier.missedFiles,
              ignoredFiles: applier.ignoredFiles,
              errorMessage,
            });
          } else {
            await markerStore.markChunkFinal(physicalCollectionName, ctx.key, {
              runId,
              status: "failed",
              durationMs: chunkPhase.getMetrics().providerDurationsMs[ctx.key] ?? 0,
              unenrichedChunks,
              errorMessage,
            });
          }
        } catch (err) {
          pipelineLog.enrichmentPhase("COMPLETION_FAILURE_MARKER_FAILED", {
            collection: physicalCollectionName,
            provider: ctx.key,
            level,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
  }

  /** The failure path's unenriched count: 0 when the read throws, synchronously or not. */
  private async readUnenrichedOrZero(
    readUnenriched: UnenrichedReader,
    physicalCollectionName: PhysicalCollectionName,
    provider: EnrichmentProvider,
    level: "file" | "chunk",
  ): Promise<number> {
    try {
      return await readUnenriched(physicalCollectionName, provider, level);
    } catch {
      return 0;
    }
  }

  /**
   * Step 2 — read back each provider's deferred whole-repo FILE overlays and
   * apply them through the accumulated chunkMap. Runs CONCURRENTLY with the
   * out-of-window backfill; see the 2‖3 note in `run`.
   *
   * A provider's finalize is its run-end seam, so it waits for that provider's
   * own backfill (bd tea-rags-mcp-21sr5): git's closes the blame pool the
   * backfill is still blaming on. Providers with a backfill in flight finalize
   * LAST, so the ones without (codegraph) still overlap it.
   */
  private async applyFileFinalize(
    physicalCollectionName: PhysicalCollectionName,
    contexts: ReadonlyMap<string, ProviderContext>,
    backfillInFlight: OutOfWindowBackfillInFlight,
  ): Promise<void> {
    const { filePhase, chunkPhase } = this.deps;
    const { settledByProvider } = backfillInFlight;
    // Stable sort: registration order holds within each group.
    const finalizeOrder = [...contexts.values()].sort(
      (a, b) => Number(settledByProvider.has(a.key)) - Number(settledByProvider.has(b.key)),
    );
    // The first provider finalize this pass isolated — rethrown only when no
    // provider of the run is left standing (bd tea-rags-mcp-xvik1).
    let isolatedFinalizeError: { readonly error: unknown } | undefined;
    for (const ctx of finalizeOrder) {
      // Method-existence is no longer guarded here: runFinalize returns an
      // empty map when the provider has no finalizeSignals (executor smooths
      // over the optional method), and the size-zero branch below skips the
      // apply step — equivalent to the old `if (!finalizeSignals) continue`.
      if (filePhase.hasPrefetchFailed(ctx.key)) continue;
      await settledByProvider.get(ctx.key);
      let fileOverlays: Map<string, FileSignalOverlay>;
      try {
        fileOverlays = await this.finalizeProvider(physicalCollectionName, ctx);
      } catch (error) {
        // A provider's finalize failing is that provider's outcome: a codegraph
        // daemon that cannot start must not cost git, which never touches it,
        // its finalize and its `completed` markers (bd tea-rags-mcp-xvik1).
        if (isRunFatalEnrichmentError(error)) throw error;
        isolatedFinalizeError ??= { error };
        await filePhase.markProviderFailed(ctx.key, error);
        continue;
      }
      // Apply whenever there is something to settle, not only when the graph
      // returned overlays: the apply is also what bare-stamps (and miss-tracks)
      // a file the graph holds nothing for. An incremental run that touched only
      // such files — two markdown files re-ingested by a recompute's sync leg —
      // gets an EMPTY overlay map, and skipping on it left every point of those
      // files with neither terminal marker (bd tea-rags-mcp-vnmj1). A provider
      // that accumulates no chunk map (git) still skips on an empty map.
      const chunkMap = chunkPhase.getDeferredChunkMap(ctx.key);
      if (fileOverlays.size > 0 || chunkMap.size > 0) {
        await this.timedFinalizeSubstep(
          "applyFinalize",
          async () => filePhase.applyFinalize(physicalCollectionName, ctx, fileOverlays, chunkMap),
          ctx.key,
        );
      }
    }
    // Nothing survived: the run as a whole failed, and says so the way every
    // completion failure does (`settleUnwrittenTerminalsAsFailed`).
    if (isolatedFinalizeError && [...contexts.keys()].every((key) => filePhase.hasPrefetchFailed(key))) {
      throw isolatedFinalizeError.error;
    }
    await this.timedFinalizeSubstep("drain", async () => filePhase.drain());
  }

  /**
   * One provider's finalize proper — the main-instance flush, the pass-1
   * aggregate read and the executor's `runFinalize` — returning its deferred
   * FILE overlays. Its throw is the caller's to isolate (see `applyFileFinalize`).
   */
  private async finalizeProvider(
    physicalCollectionName: PhysicalCollectionName,
    ctx: ProviderContext,
  ): Promise<Map<string, FileSignalOverlay>> {
    const { filePhase, executor } = this.deps;
    const root = ctx.effectiveRoot ?? "";
    // Cross-pass end-of-file-phase flush: the MAIN-thread provider instance
    // buffered node defs via `acceptExtraction` and flushed only complete
    // cadence batches during embedding — its `N mod cadence` remainder is still
    // buffered. `runFinalize` dispatches to a SEPARATE worker instance whose own
    // buffer is empty, so flush the MAIN remainder HERE (on `ctx.provider`, the
    // main instance) and await it BEFORE the worker resolves + upserts edges —
    // nodes-before-edges across the instance boundary. Mirrors the cross-pass
    // `beginExtractionRun` call in `coordinator.beginRun`. No-op off cross-pass
    // (incremental finalize runs on this same instance and owns its own flush)
    // and for providers without the seam (git omits it).
    if (filePhase.crossPassEnabled) {
      await this.timedFinalizeSubstep(
        "endExtractionRun",
        async () => ctx.provider.endExtractionRun?.(physicalCollectionName || undefined),
        ctx.key,
      );
    }
    // bd tea-rags-mcp-weno4 — read the persisted pass-1 aggregate slices HERE,
    // on the MAIN instance, and inject them into the finalize below. This
    // instance's pool replaces a daemon from another build or one lacking a
    // required op; the worker `runFinalize` dispatches to cannot respawn and,
    // since 39xca.4, refuses such a daemon with `CodegraphDaemonBuildSkewError`
    // rather than silently degrading the znxg8 repair. Providers with no
    // pass-1 store (git) omit the method.
    const pass1Aggregates = await this.timedFinalizeSubstep(
      "readPass1Aggregates",
      async () => this.readPass1Aggregates(physicalCollectionName, ctx),
      ctx.key,
    );
    // yl9tv Task 5b — thread crossPass so the codegraph worker's finalize
    // drains the main-written input spill (pass-1) before resolving (pass-2),
    // instead of relying on a streamFileBatch that no-opped. Other providers
    // (git) ignore the flag.
    return this.timedFinalizeSubstep(
      "runFinalize",
      async () =>
        this.keptAlive(physicalCollectionName, async () =>
          executor.runFinalize(ctx.provider, root, {
            collectionName: physicalCollectionName || undefined,
            crossPass: filePhase.crossPassEnabled,
            // bd tea-rags-mcp-xpmwg — always explicit on this path, so a pipeline
            // run can never fall back to the provider's direct-caller default.
            runCoverage: filePhase.runCoverage,
            // The run's per-file hashes, stamped onto the rows pass-2 writes (bd
            // tea-rags-mcp-o317j). Finalize is the one dispatch every ingest path
            // makes, and pass-2 — the only writer of those rows — runs inside it, so
            // this is what keeps a first index / `--force` from persisting NULL and
            // making the next run repair the whole corpus. Providers that keep no
            // per-file store (git) ignore it.
            contentHashes: filePhase.runContentHashes,
            ...(pass1Aggregates ? { pass1Aggregates } : {}),
          }),
        ),
      ctx.key,
    );
  }

  /** Run `work` with {@link finalizeKeepalive} ticking until it settles. */
  private async keptAlive<T>(physicalCollectionName: PhysicalCollectionName, work: () => Promise<T>): Promise<T> {
    const keepalive = this.finalizeKeepalive;
    if (keepalive === undefined) return work();
    const timer = setInterval(() => {
      keepalive(physicalCollectionName);
    }, FINALIZE_KEEPALIVE_INTERVAL_MS);
    try {
      return await work();
    } finally {
      clearInterval(timer);
    }
  }

  /**
   * Step 7b — diff the derived codegraph signals against the previous run's
   * baseline, rewrite the points that moved, record the new baseline.
   *
   * The skip set is exactly `deferredPass.wholeFileRelPaths`: the files this
   * run's deferred chunk pass already rewrote with the same builders. Not
   * applicable — and not timed or logged — when no heal runner is wired or no
   * provider in the run defers chunk enrichment.
   *
   * Best-effort, like the out-of-window backfill and the pass-1 aggregate read:
   * a payload repair that fails is a run that healed nothing, not a run that
   * failed. The baseline is refreshed only on success (inside the runner), so an
   * unhealed diff still stands for the next run to retry.
   */
  async runCodegraphHeal(
    physicalCollectionName: PhysicalCollectionName,
    deferredPass: DeferredChunkPassOutcome,
    runStartedAt: string,
  ): Promise<CodegraphHealStepOutcome> {
    const healer = this.deps.codegraphHeal;
    if (!healer || deferredPass.kind === "noDeferringProvider") return { kind: "notApplicable" };
    const skipRelPaths = deferredPass.wholeFileRelPaths;
    return this.timedStep("codegraphHeal", async (): Promise<CodegraphHealStepOutcome> => {
      try {
        const { pointsRewritten, filesTouched } = await healer.run(
          physicalCollectionName,
          skipRelPaths,
          runStartedAt || undefined,
        );
        if (pointsRewritten > 0 || filesTouched > 0) {
          pipelineLog.enrichmentPhase("CODEGRAPH_PAYLOAD_HEAL", {
            collection: physicalCollectionName,
            pointsRewritten,
            filesTouched,
          });
        }
        return { kind: "healed", pointsRewritten, filesTouched };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        pipelineLog.enrichmentPhase("CODEGRAPH_PAYLOAD_HEAL_FAILED", { collection: physicalCollectionName, error });
        return { kind: "failed", error };
      }
    });
  }

  /**
   * Step 10 — let the graph store reclaim the dead row versions this run's
   * writes left behind (bd tea-rags-mcp-dvzdm). The store measures itself and
   * compacts only past its threshold, so a small project pays one catalog read.
   *
   * Applies exactly when the heal did: the heal runs whenever the run carried
   * the codegraph, whether it then healed, found nothing, or failed — and a
   * failed heal does not make the file any smaller.
   *
   * Best-effort: a compaction that throws left the previous file in place, so
   * the run completes and the next run retries.
   */
  async runCodegraphStorageCompaction(
    physicalCollectionName: PhysicalCollectionName,
    codegraphHeal: CodegraphHealStepOutcome,
  ): Promise<CodegraphCompactionStepOutcome> {
    const compaction = this.deps.codegraphCompaction;
    if (!compaction || codegraphHeal.kind === "notApplicable") return { kind: "notApplicable" };
    return this.timedStep("codegraphCompaction", async (): Promise<CodegraphCompactionStepOutcome> => {
      try {
        const outcome = await compaction.run(physicalCollectionName);
        if (outcome.kind === "compacted") {
          pipelineLog.enrichmentPhase("CODEGRAPH_STORAGE_COMPACTED", {
            collection: physicalCollectionName,
            ...outcome,
          });
        }
        return { kind: "settled", outcome };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        pipelineLog.enrichmentPhase("CODEGRAPH_STORAGE_COMPACTION_FAILED", {
          collection: physicalCollectionName,
          error,
        });
        return { kind: "failed", error };
      }
    });
  }

  /**
   * Read one provider's persisted pass-1 aggregate slices for this run, or
   * record the failure and return undefined (bd tea-rags-mcp-weno4).
   *
   * Modelled on `EnrichmentCoordinator#runRepairPass`'s handling of
   * `readPersistedFileHashes`: a store we cannot read must not abort the run, and
   * staying quiet about it would hide a permanently broken provider, so it goes
   * to the pipeline log. Unlike the repair, the loss is also folded into the
   * terminal FILE marker — see `pass1AggregateReadFailures`.
   *
   * A provider that offers no such store (git) returns undefined with nothing
   * recorded: absence is not a failure.
   */
  private async readPass1Aggregates(
    physicalCollectionName: PhysicalCollectionName,
    ctx: ProviderContext,
  ): Promise<readonly CodegraphPass1FileAggregates[] | undefined> {
    const read = ctx.provider.readPersistedPass1Aggregates;
    if (!read) return undefined;
    try {
      return await read.call(ctx.provider, physicalCollectionName, this.deps.filePhase.runLanguages);
    } catch (err) {
      this.pass1AggregateReadFailures.add(ctx.key);
      pipelineLog.enrichmentPhase("PASS1_AGGREGATE_READ_FAILED", {
        provider: ctx.key,
        collection: physicalCollectionName,
        error: err instanceof Error ? err.message : String(err),
      });
      return undefined;
    }
  }

  /**
   * Report a marker step's three parts apart.
   *
   * A marker step drains the payload writes the preceding apply steps queued,
   * scans for residual unenriched points, and writes the terminal marker. The
   * drain is where a marker step's wall clock goes — it waits out every
   * `wait: false` write before it (11.6s and 11.4s on taxdome, against ~6ms
   * scans since the v14 payload indexes); without this split that gap is
   * unattributable and invites re-optimising a scan that is already free.
   */
  private reportMarkerSplit(step: string, drainMs: number, scanMs: number, writeMs: number): void {
    pipelineLog.enrichmentPhase("COMPLETION_MARKER_SPLIT", { step, drainMs, scanMs, writeMs });
  }

  /**
   * Wait until every payload write this run queued is visible to the unenriched
   * scan, and return how long that took (bd tea-rags-mcp-vnmj1).
   *
   * The scan decides the terminal status, and the payload writes before it are
   * `wait: false` — acknowledged, not yet applied. Scanned before they land, a
   * point whose FIRST stamp is still queued counts as unenriched: on taxdome
   * the file marker recorded `degraded / 92` for points the index showed
   * stamped a minute later, because the marker's own `wait: true` write — the
   * barrier that drained 37.9s of queue — came after the scan. Only the scan
   * needs the barrier; the marker write that follows stays `wait: true` for
   * durability.
   *
   * `undrained` is true when the barrier spent its budget on Qdrant
   * `wait_timeout` rounds (bd tea-rags-mcp-yf4je): the scan would then read
   * writes still in flight, so the marker steps skip it and report
   * `degraded / barrier-timeout` instead.
   */
  private async drainQueuedPayloadWrites(
    physicalCollectionName: PhysicalCollectionName,
  ): Promise<{ readonly drainMs: number; readonly undrained: boolean }> {
    const startedAt = Date.now();
    const barrier = await this.deps.markerStore.awaitQueuedPayloadWrites(physicalCollectionName);
    return { drainMs: Date.now() - startedAt, undrained: barrier?.kind === "timedOut" };
  }

  /**
   * Step 4 — terminal FILE marker per provider. Reads post-backfill unenriched
   * counts, after draining the queued payload writes so the count sees them.
   * `_backfill` is not read: requiring it is what keeps this step from running
   * before the backfill settles. Times itself (see `timedStep`).
   */
  private async markFileTerminals(
    physicalCollectionName: PhysicalCollectionName,
    contexts: ReadonlyMap<string, ProviderContext>,
    readUnenriched: UnenrichedReader,
    runId: string,
    _backfill: OutOfWindowBackfillOutcome,
  ): Promise<{ readonly kind: "fileLevelWritten" }> {
    await this.timedStep("fileMarkers", async () => {
      const { filePhase, applier, markerStore } = this.deps;
      const { drainMs, undrained } = await this.drainQueuedPayloadWrites(physicalCollectionName);
      let scanMs = 0;
      let writeMs = 0;
      for (const ctx of contexts.values()) {
        const scanStartedAt = Date.now();
        // Behind an undrained queue the scan counts writes still in flight (yf4je) — not run.
        const fileUnenriched = undrained ? 0 : await readUnenriched(physicalCollectionName, ctx.provider, "file");
        scanMs += Date.now() - scanStartedAt;
        const writeStartedAt = Date.now();
        // A failed pass-1 aggregate read (bd tea-rags-mcp-weno4) degrades the run
        // exactly as residual unenriched points do: everything was written, but the
        // codegraph barrier resolved against a batch-scoped registry, so the entry
        // edges this run produced are not the ones a healthy run would produce. It
        // ranks BELOW `failed` — the prefetch failure is still the stronger verdict.
        const fileStatus = filePhase.hasPrefetchFailed(ctx.key)
          ? "failed"
          : undrained ||
              fileUnenriched > 0 ||
              this.pass1AggregateReadFailures.has(ctx.key) ||
              this.deps.storeReadFailedProviderKeys?.has(ctx.key) === true
            ? "degraded"
            : "completed";
        await markerStore.markFileFinal(physicalCollectionName, ctx.key, {
          runId,
          status: fileStatus,
          durationMs: filePhase.getPrefetchDurationMs(ctx.key),
          unenrichedChunks: fileUnenriched,
          matchedFiles: applier.matchedFiles,
          missedFiles: applier.missedFiles,
          ignoredFiles: applier.ignoredFiles,
          // Carry the prefetch failure cause into the TERMINAL marker — this
          // write used to overwrite markPrefetchFailed's errorMessage, leaving
          // `failed` with no cause anywhere (worker stderr is detached).
          ...(fileStatus === "failed" ? { errorMessage: filePhase.getPrefetchError(ctx.key) } : {}),
          ...(fileStatus === "degraded" && undrained ? { degradedReason: "barrier-timeout" as const } : {}),
        });
        writeMs += Date.now() - writeStartedAt;
      }
      this.reportMarkerSplit("fileMarkers", drainMs, scanMs, writeMs);
    });
    return { kind: "fileLevelWritten" };
  }

  /**
   * Step 5 (+5b) — snapshot the run's counters. Top-level fields stay
   * coordinator-owned and git-historical for back-compat; provider-specific
   * counters (codegraph extractedFiles, etc.) go under `byProvider`.
   *
   * `chunkChurnDurationMs` is a PRELIMINARY read here — the deferred-chunk pass
   * (step 7) still has to run, and `run` overwrites the field afterwards.
   */
  private buildMetrics(contexts: ReadonlyMap<string, ProviderContext>, startTime: number): EnrichmentMetrics {
    const { filePhase, chunkPhase, applier } = this.deps;
    const fileMetrics = filePhase.getMetrics();
    const chunkMetrics = chunkPhase.getMetrics();
    const metrics: EnrichmentMetrics = {
      prefetchDurationMs: fileMetrics.maxPrefetchDurationMs,
      streamingApplies: fileMetrics.totalStreamingApplies,
      flushApplies: fileMetrics.totalFlushApplies,
      chunkChurnDurationMs: chunkMetrics.totalChunkEnrichmentDurationMs,
      totalDurationMs: Date.now() - (startTime || Date.now()),
      matchedFiles: applier.matchedFiles,
      missedFiles: applier.missedFiles,
      missedPathSamples: [...applier.missedPathSamples],
    };

    let byProvider: Record<string, Record<string, unknown>> | undefined;
    for (const ctx of contexts.values()) {
      const providerMetrics = ctx.provider.getRunMetrics?.();
      if (!providerMetrics) continue;
      byProvider ??= {};
      byProvider[ctx.key] = providerMetrics;
    }
    if (byProvider) metrics.byProvider = byProvider;
    return metrics;
  }

  /**
   * Step 7 — codegraph buildChunkSignals against the finished graph, keyed by
   * the full accumulated chunkMap, and the paths that map covered.
   *
   * A provider's paths are read in the same iteration, BEFORE its
   * `runDeferredChunk` clears the map, and a prefetch-failed provider's paths
   * count even though its pass is skipped. See `DeferredChunkPassOutcome`.
   */
  async runDeferredChunkPass(
    physicalCollectionName: PhysicalCollectionName,
    contexts: ReadonlyMap<string, ProviderContext>,
  ): Promise<DeferredChunkPassOutcome> {
    const { filePhase, chunkPhase } = this.deps;
    let wholeFileRelPaths: Set<string> | undefined;
    for (const ctx of contexts.values()) {
      if (!ctx.provider.defersChunkEnrichment) continue;
      wholeFileRelPaths ??= new Set<string>();
      const cm = chunkPhase.getDeferredChunkMap(ctx.key);
      const seeded = chunkPhase.getSeededDeferredPaths(ctx.key);
      for (const relPath of cm.keys()) {
        if (!seeded.has(relPath)) wholeFileRelPaths.add(relPath);
      }
      if (filePhase.hasPrefetchFailed(ctx.key)) continue;
      if (cm.size > 0) {
        await chunkPhase.runDeferredChunk(physicalCollectionName, ctx, ctx.effectiveRoot ?? "", cm);
      }
    }
    return wholeFileRelPaths ? { kind: "deferred", wholeFileRelPaths } : { kind: "noDeferringProvider" };
  }

  /**
   * Step 8 — terminal CHUNK marker per provider. `_codegraphHeal` is not read:
   * requiring it is what keeps this step's drain — the barrier on the heal's
   * `wait: false` payload writes — from running before the heal settles.
   * Times itself (see `timedStep`).
   */
  private async markChunkTerminals(
    physicalCollectionName: PhysicalCollectionName,
    contexts: ReadonlyMap<string, ProviderContext>,
    readUnenriched: UnenrichedReader,
    runId: string,
    finalChunkMetrics: ChunkPhaseMetrics,
    _codegraphHeal: CodegraphHealStepOutcome,
  ): Promise<{ readonly kind: "allLevelsWritten" }> {
    await this.timedStep("chunkMarkers", async () => {
      const { filePhase, chunkPhase, markerStore } = this.deps;
      const { drainMs, undrained } = await this.drainQueuedPayloadWrites(physicalCollectionName);
      let scanMs = 0;
      let writeMs = 0;
      for (const ctx of contexts.values()) {
        const scanStartedAt = Date.now();
        // Behind an undrained queue the scan counts writes still in flight (yf4je) — not run.
        const chunkUnenriched = undrained ? 0 : await readUnenriched(physicalCollectionName, ctx.provider, "chunk");
        scanMs += Date.now() - scanStartedAt;
        const writeStartedAt = Date.now();
        let chunkStatus: ChunkFinalInput["status"];
        if (filePhase.hasPrefetchFailed(ctx.key) || chunkPhase.hasChunkEnrichmentFailed(ctx.key)) {
          chunkStatus = "failed";
        } else if (undrained || chunkUnenriched > 0) {
          chunkStatus = "degraded";
        } else {
          chunkStatus = "completed";
        }
        await markerStore.markChunkFinal(physicalCollectionName, ctx.key, {
          runId,
          status: chunkStatus,
          // iqpuu: per-provider wall span — the marker no longer inherits the
          // cross-provider span (deferred codegraph used to stretch git's).
          durationMs: finalChunkMetrics.providerDurationsMs[ctx.key] ?? 0,
          unenrichedChunks: chunkUnenriched,
          ...(chunkStatus === "failed" ? { errorMessage: filePhase.getPrefetchError(ctx.key) } : {}),
          ...(chunkStatus === "degraded" && undrained ? { degradedReason: "barrier-timeout" as const } : {}),
        });
        writeMs += Date.now() - writeStartedAt;
      }
      this.reportMarkerSplit("chunkMarkers", drainMs, scanMs, writeMs);
    });
    return { kind: "allLevelsWritten" };
  }

  /**
   * Backfill file+chunk signals for every non-deferring provider's missed files.
   * Extracted so the completion sequence can OVERLAP it with the codegraph
   * finalize pass (see `run` step 2‖3). Skips defer-providers (codegraph) — they
   * have no miss-tracking; their overlays come from `applyFinalize`. Reports
   * whether any provider attempted an overlay write (drives the post-backfill
   * stats re-fire), and when each provider's own backfill settled — the finalize
   * pass waits on that per provider (bd tea-rags-mcp-21sr5). Providers still
   * backfill one after another. `backfiller.runFor` is internally try/caught, so this never
   * rejects.
   */
  private startBackfills(
    physicalCollectionName: PhysicalCollectionName,
    contexts: ReadonlyMap<string, ProviderContext>,
    runStartedAt: string,
  ): OutOfWindowBackfillInFlight {
    const { filePhase, backfiller, applier } = this.deps;
    const settledByProvider = new Map<string, Promise<void>>();
    if (applier.getMissedFileChunks().size === 0) {
      return { settledByProvider, outcome: Promise.resolve({ writeAttempted: false }) };
    }
    let writeAttempted = false;
    let previous: Promise<void> = Promise.resolve();
    for (const ctx of contexts.values()) {
      if (filePhase.hasPrefetchFailed(ctx.key) || ctx.provider.defersChunkEnrichment) continue;
      const settled = previous.then(async () => {
        if (await backfiller.runFor(physicalCollectionName, ctx, runStartedAt)) writeAttempted = true;
      });
      settledByProvider.set(ctx.key, settled);
      previous = settled;
    }
    return { settledByProvider, outcome: previous.then(() => ({ writeAttempted })) };
  }
}
