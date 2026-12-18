/**
 * Enrichment worker thread entry point — Phase 2 of the unified-enrichment-
 * worker-pool plan.
 *
 * A worker thread cannot receive the main process's DI graph (functions /
 * native handles are not structured-cloneable across `postMessage`), so each
 * provider is rebuilt in-thread from a serializable `WorkerEnrichmentDescriptor`
 * payload. The provider module is loaded via dynamic `import(modulePath)` where
 * `modulePath` arrives in the request envelope. A runtime variable path is
 * invisible to the eslint leaf-domain guard (`domains/ingest` MUST NOT import
 * `domains/trajectory`), so NO static import + NO exemption is needed. The same
 * pattern is used by `chunker/infra/worker.ts` (the precedent set during
 * domains/language consolidation, see `.claude/rules/domains-language.md`).
 *
 * Provider lifecycle per worker thread:
 *
 *   1. First `call` envelope for (providerModulePath, collectionName,
 *      affinityPartition) → dynamic-import the module, look up
 *      `providerFactoryExport`, await `factory(serializableConfig)`, cache the
 *      result. The partition is absent except under per-language affinity.
 *   2. Subsequent `call` envelopes with the SAME key → reuse the cached
 *      instance. What a call does with it is `./worker-invoke.ts`. `serializableConfig` of
 *      later envelopes is IGNORED — the descriptor carried it on the first
 *      build; mutating it across calls would break codegraph's per-run
 *      symbolTable accumulation.
 *   3. `release` envelope → `await provider.onRelease?.()` (swallow errors)
 *      then delete the cache entry. Idempotent: uncached entry returns
 *      `released: false` without error.
 *   4. `shutdown` envelope → release every cached entry the same way, then
 *      close the port, so the thread exits on its own (bd tea-rags-mcp-uxiz0).
 *
 * Protocol (`../executor/worker-protocol.ts`, type-only):
 *   Receives: EnrichmentWorkerRequest (call | release | shutdown)
 *   Returns:  EnrichmentWorkerResponse (fileOverlay | chunkOverlay | released | error)
 */

import { getHeapStatistics } from "node:v8";
import { parentPort, resourceLimits, workerData } from "node:worker_threads";

import type { EnrichmentWorkerHost } from "../../../../../contracts/types/pipeline-phase-log.js";
import type { EnrichmentProvider } from "../../../../../contracts/types/provider.js";
import { installDeclaredTestFiles } from "../../../../../primitives/paths/index.js";
import { createPipelinePhaseLog, pipelineLog } from "../../infra/debug-log/index.js";
import { applyWorkerDebug } from "../../infra/worker-dispatch/index.js";
import type { EnrichmentReleaseRequest, EnrichmentWorkerRequest, EnrichmentWorkerResponse } from "../executor/index.js";
import { chunkedCpuProfilerConfigFromEnv, startChunkedCpuProfiler } from "./chunked-cpu-profiler.js";
import { chunkedHeapProfilerConfigFromEnv, startChunkedHeapProfiler } from "./chunked-heap-profiler.js";
import { describeUnenforcedHeapCeiling } from "./heap-ceiling-enforcement.js";
import { enrichmentProviderCacheKey, invokeEnrichmentMethod } from "./worker-invoke.js";

// A worker thread starts with its own module registry, so the debug flag is
// false here until the pool's init payload says otherwise. Without this, every
// marker this thread emits — the whole codegraph pass-2 phase among them — is
// dropped silently, which is why that window was never measurable.
applyWorkerDebug(workerData);

/**
 * Say so — once, at boot — when this thread's heap ceiling is not actually in
 * force (bd tea-rags-mcp-6aytq). `ENRICHMENT_WORKER_MEMORY_LIMIT_MB` is the only
 * bound on this pool (its liveness timeout is disabled), and a process-wide
 * `NODE_OPTIONS --max_old_space_size` silently overrides it, so the machine most
 * likely to be developed on is the one least likely to observe the ceiling
 * working. Read here rather than in the pool because both readings are
 * per-ISOLATE: the parent thread's `resourceLimits` and `heap_size_limit`
 * describe the parent, not the worker doing the enrichment.
 *
 * Observation only — wrapped so a diagnostics read can never be the reason an
 * enrichment run fails, and silent whenever the two figures agree.
 */
function reportHeapCeilingEnforcement(): void {
  try {
    const warning = describeUnenforcedHeapCeiling({
      declaredMaxOldGenerationSizeMb: resourceLimits.maxOldGenerationSizeMb,
      declaredMaxYoungGenerationSizeMb: resourceLimits.maxYoungGenerationSizeMb,
      heapSizeLimitBytes: getHeapStatistics().heap_size_limit,
    });
    if (warning) process.stderr.write(`[enrichment-worker] ${warning}\n`);
  } catch {
    // A thread that cannot introspect its own limits still has enrichment to do.
  }
}

reportHeapCeilingEnforcement();

/**
 * Opt-in chunked CPU profile of THIS thread (bd tea-rags-mcp-6aytq). Resolves
 * to `undefined` unless `ENRICHMENT_WORKER_PROFILE_CHUNK_DIR` is set, so the
 * default worker allocates nothing. Started here rather than in the pool
 * because `inspector.Session` is per-isolate and the pool lives in another one.
 * Not awaited at module scope — the first envelope must not queue behind a
 * diagnostics session; `stop()` is awaited on shutdown for the final chunk.
 */
const chunkedCpuProfiler = startChunkedCpuProfiler(chunkedCpuProfilerConfigFromEnv());

/**
 * Opt-in sampling heap profile of THIS thread (bd tea-rags-mcp-vtuu4). Resolves
 * to `undefined` unless `ENRICHMENT_WORKER_HEAP_PROFILE_DIR` is set. Exists for
 * the heap-OOM kill, which no `catch` and no `--heap-prof` flush survives; see
 * `./chunked-heap-profiler.ts`. Same not-awaited start as the CPU profiler.
 */
const chunkedHeapProfiler = startChunkedHeapProfiler(chunkedHeapProfilerConfigFromEnv());

/**
 * Factory shape — providers expose this as the named export referenced by
 * `WorkerEnrichmentDescriptor.providerFactoryExport`. Worker calls it once per
 * cache key (`enrichmentProviderCacheKey`) and caches the result.
 */
type EnrichmentProviderFactory = (
  config: unknown,
  descriptor: undefined,
  host: EnrichmentWorkerHost,
) => Promise<EnrichmentProvider>;

/**
 * This thread's half of the PHASE-record channel (bd tea-rags-mcp-msbg7): every
 * provider built here records into this thread's `pipelineLog`, which appends
 * to the main thread's file once `handle` has adopted the envelope's session.
 */
const workerHost: EnrichmentWorkerHost = { phaseLog: createPipelinePhaseLog() };

/** Per-thread provider cache. Survives across calls within the worker lifetime. */
const providerCache = new Map<string, Promise<EnrichmentProvider>>();

/**
 * Lazily build (or reuse) the provider for the given cache key. Returns a
 * Promise so concurrent calls for the same key share one build.
 */
async function getProvider(
  modulePath: string,
  factoryExport: string,
  serializableConfig: unknown,
  collectionName?: string,
  affinityPartition?: string,
): Promise<EnrichmentProvider> {
  const key = enrichmentProviderCacheKey(modulePath, collectionName, affinityPartition);
  const existing = providerCache.get(key);
  if (existing) return existing;

  const pending = (async (): Promise<EnrichmentProvider> => {
    const mod = (await import(modulePath)) as Record<string, unknown>;
    const factory = mod[factoryExport];
    if (typeof factory !== "function") {
      throw new Error(
        `enrichment worker: providerFactoryExport "${factoryExport}" not found (or not a function) in ${modulePath}`,
      );
    }
    return (factory as EnrichmentProviderFactory)(serializableConfig, undefined, workerHost);
  })();

  // Cache the PROMISE so the second concurrent caller awaits the same build.
  // If the build rejects, evict the entry so the next call retries with a
  // fresh attempt (caching a rejected promise would poison the slot forever).
  providerCache.set(key, pending);
  pending.catch(() => providerCache.delete(key));
  return pending;
}

/**
 * Release the cached provider entry for (modulePath, collectionName,
 * affinityPartition). Invokes `provider.onRelease?.()` first; swallows any throw
 * (bounded memory wins over perfect cleanup — spec section 5). Idempotent:
 * returns `released: false` when the entry was not in the cache.
 */
async function releaseEntry(request: EnrichmentReleaseRequest): Promise<EnrichmentWorkerResponse> {
  const key = enrichmentProviderCacheKey(request.providerModulePath, request.collectionName, request.affinityPartition);
  return { released: await releaseCachedProvider(key) };
}

/**
 * Evict `key` and run its provider's `onRelease`; false when nothing was cached.
 * The entry is deleted BEFORE the await, so a throw still bounds memory.
 */
async function releaseCachedProvider(key: string): Promise<boolean> {
  const pending = providerCache.get(key);
  if (!pending) return false;
  providerCache.delete(key);
  try {
    const provider = await pending;
    if (provider.onRelease) await provider.onRelease();
  } catch (err) {
    // Failure during release is non-fatal — see spec section 5. The next index
    // pass rebuilds the provider from scratch; the daemon DuckDB connection is
    // multi-client by design so a stale handle is harmless.
    process.stderr.write(`[enrichment-worker] onRelease failed for ${key}: ${(err as Error).message}\n`);
  }
  return true;
}

/**
 * Release every provider still cached — the graceful shutdown's first step. A
 * provider can hold ref'd handles (codegraph's daemon sockets) that only its
 * `onRelease` frees; left open, they keep this thread's event loop alive after
 * the port closes, and the pool's terminate fallback kills the thread instead
 * of letting it exit (bd tea-rags-mcp-uxiz0).
 */
async function releaseAllCachedProviders(): Promise<void> {
  await Promise.all([...providerCache.keys()].map(async (key) => releaseCachedProvider(key)));
}

async function handle(request: EnrichmentWorkerRequest): Promise<EnrichmentWorkerResponse | "exit"> {
  if (request.type === "shutdown") {
    await releaseAllCachedProviders();
    return "exit";
  }
  if (request.type === "release") return releaseEntry(request);
  // request.type === "call"
  // The main thread's declared test files for this root, before any classify().
  installDeclaredTestFiles(request.root, request.declaredTestFiles ?? []);
  // The main thread's debug-log session, so this call's PHASE records land in its file.
  if (request.pipelineLogSession) pipelineLog.adoptSession(request.pipelineLogSession);
  const provider = await getProvider(
    request.providerModulePath,
    request.providerFactoryExport,
    request.serializableConfig,
    request.collectionName,
    request.affinityPartition,
  );
  return invokeEnrichmentMethod(provider, request);
}

if (parentPort) {
  parentPort.on("message", (request: EnrichmentWorkerRequest) => {
    void (async () => {
      try {
        const result = await handle(request);
        if (result === "exit") {
          // Final profile chunk before the port closes — a graceful shutdown is
          // the one exit where the last window is not already lost.
          await (await chunkedCpuProfiler)?.stop();
          await (await chunkedHeapProfiler)?.stop();
          parentPort?.close();
          return;
        }
        parentPort?.postMessage(result satisfies EnrichmentWorkerResponse);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        parentPort?.postMessage({ error: message } satisfies EnrichmentWorkerResponse);
      }
    })();
  });
}
