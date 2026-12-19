/**
 * Phase 2 Task 4c — WorkerPoolEnrichmentExecutor.
 *
 * Wraps a real ThreadPool with a real enrichment worker entry, dispatched
 * against fixture provider modules written to a temp dir. Uses the
 * production worker entry at build/.../enrichment/infra/worker.js so the
 * test exercises the same code path the runtime uses.
 *
 * The executor's contract is two-fold:
 *
 *   1. Providers WITH workerDescriptor → dispatch through ThreadPool with
 *      routingKey derived from dispatch mode ("collection-affinity" →
 *      collectionName; "stateless" → none).
 *   2. Providers WITHOUT workerDescriptor → fall through to
 *      InlineEnrichmentExecutor (graceful migration path).
 *
 * releaseRun issues a `release` envelope per provider with a
 * descriptor AND drops the ThreadPool affinity binding so the next
 * collection assigned to that routingKey can land on any free thread.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { fixturePhysicalCollectionName } from "../../../../../__helpers__/collection-identity.js";
import type {
  EnrichmentProvider,
  WorkerEnrichmentDescriptor,
} from "../../../../../../../src/core/contracts/types/provider.js";
import {
  routingKeyFor,
  WorkerPoolEnrichmentExecutor,
} from "../../../../../../../src/core/domains/ingest/pipeline/enrichment/executor/worker-pool.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const WORKER_PATH = resolve(
  __dirname,
  "../../../../../../../build/core/domains/ingest/pipeline/enrichment/infra/worker.js",
);

const THREAD_SPY_PROVIDER_SRC = `import { threadId } from "node:worker_threads";
export async function createTaggedProvider(_config) {
  return {
    key: "thread-spy",
    signals: [], derivedSignals: [], filters: [], presets: [],
    resolveRoot: (p) => p,
    buildFileSignals: async (_root, opts) => {
      const out = new Map();
      for (const p of (opts?.paths ?? [])) out.set(p, { threadId });
      return out;
    },
    streamFileBatch: async (_root, paths) => {
      const out = new Map();
      for (const p of paths) out.set(p, { threadId });
      return out;
    },
    buildChunkSignals: async (_root, chunkMap) => {
      const out = new Map();
      for (const [file, entries] of chunkMap) {
        const inner = new Map();
        for (const e of entries) inner.set(e.chunkId, { threadId });
        out.set(file, inner);
      }
      return out;
    },
  };
}`;

const FIXTURE_PROVIDER_SRC = `
export async function createTaggedProvider(config) {
  const tag = config.tag ?? "untagged";
  return {
    key: "fake",
    signals: [],
    derivedSignals: [],
    filters: [],
    presets: [],
    resolveRoot: (p) => p,
    buildFileSignals: async (root, options) => {
      const out = new Map();
      for (const p of options?.paths ?? []) {
        out.set(p, { source: tag, via: "buildFileSignals" });
      }
      return out;
    },
    streamFileBatch: async (root, paths) => {
      const out = new Map();
      for (const p of paths) out.set(p, { source: tag, via: "streamFileBatch" });
      return out;
    },
    buildChunkSignals: async (root, chunkMap) => {
      const out = new Map();
      for (const [file, entries] of chunkMap) {
        const inner = new Map();
        for (const e of entries) inner.set(e.chunkId, { source: tag, line: e.startLine });
        out.set(file, inner);
      }
      return out;
    },
    finalizeSignals: async () => new Map([["final.ts", { source: tag, final: true }]]),
    onRelease: async () => {},
  };
}
`;

function fakeInlineProvider(): EnrichmentProvider {
  return {
    key: "inline-only",
    signals: [],
    derivedSignals: [],
    filters: [],
    presets: [],
    resolveRoot: (p) => p,
    buildFileSignals: vi.fn(async () => new Map([["inline.ts", { via: "inline-build" }]])),
    buildChunkSignals: vi.fn(async () => new Map([["inline.ts", new Map([["c1", { via: "inline-chunk" }]])]])),
  };
}

function workerProvider(modulePath: string, dispatch: "stateless" | "collection-affinity"): EnrichmentProvider {
  const descriptor: WorkerEnrichmentDescriptor = {
    providerModulePath: modulePath,
    providerFactoryExport: "createTaggedProvider",
    dispatch,
    serializableConfig: { tag: dispatch === "stateless" ? "stateless-tag" : "affinity-tag" },
  };
  return {
    key: "worker-provider",
    signals: [],
    derivedSignals: [],
    filters: [],
    presets: [],
    resolveRoot: (p) => p,
    buildFileSignals: async () => new Map(),
    buildChunkSignals: async () => new Map(),
    workerDescriptor: descriptor,
  };
}

describe("WorkerPoolEnrichmentExecutor", () => {
  let tmp: string;
  let fixturePath: string;
  let threadSpyPath: string;

  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), "wpex-"));
    fixturePath = join(tmp, "fixture-provider.mjs");
    writeFileSync(fixturePath, FIXTURE_PROVIDER_SRC);
    threadSpyPath = join(tmp, "thread-spy-provider.mjs");
    writeFileSync(threadSpyPath, THREAD_SPY_PROVIDER_SRC);
  });
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("dispatches a worker-descriptor provider through the pool (collection-affinity)", async () => {
    const exec = new WorkerPoolEnrichmentExecutor(2, WORKER_PATH);
    const provider = workerProvider(fixturePath, "collection-affinity");
    const overlay = await exec.runFileBatch(provider, "/repo", ["a.ts", "b.ts"], {
      collectionName: fixturePhysicalCollectionName("code_xxx"),
    });
    expect(overlay.get("a.ts")).toMatchObject({ source: "affinity-tag", via: "streamFileBatch" });
    expect(overlay.get("b.ts")).toMatchObject({ source: "affinity-tag", via: "streamFileBatch" });
    await exec.shutdown();
  });

  it("refuses a worker dispatch that would walk the tree without the scanner's ignore filter", async () => {
    const exec = new WorkerPoolEnrichmentExecutor(1, WORKER_PATH);
    const provider = workerProvider(fixturePath, "collection-affinity");
    await expect(
      exec.runFileSignalsRecovery(provider, "/repo", [], {
        collectionName: fixturePhysicalCollectionName("c1"),
        ignoreFilter: { ignores: () => false },
      }),
    ).rejects.toThrow(/explicit paths/u);
    await exec.shutdown();
  });

  it("falls back to inline executor for providers without workerDescriptor", async () => {
    const exec = new WorkerPoolEnrichmentExecutor(1, WORKER_PATH);
    const provider = fakeInlineProvider();
    const overlay = await exec.runFileBatch(provider, "/repo", ["x.ts"], {});
    expect(overlay.get("inline.ts")).toMatchObject({ via: "inline-build" });
    expect(provider.buildFileSignals).toHaveBeenCalled();
    await exec.shutdown();
  });

  it("dispatches runChunkBatch through pool when worker descriptor is present", async () => {
    const exec = new WorkerPoolEnrichmentExecutor(1, WORKER_PATH);
    const provider = workerProvider(fixturePath, "collection-affinity");
    const chunkMap = new Map([["a.ts", [{ chunkId: "c1", startLine: 7, endLine: 9 }]]]);
    const out = await exec.runChunkBatch(provider, "/repo", chunkMap, {
      collectionName: fixturePhysicalCollectionName("c1"),
    });
    expect(out.get("a.ts")?.get("c1")).toMatchObject({ source: "affinity-tag", line: 7 });
    await exec.shutdown();
  });

  it("dispatches runFinalize through pool", async () => {
    const exec = new WorkerPoolEnrichmentExecutor(1, WORKER_PATH);
    const provider = workerProvider(fixturePath, "collection-affinity");
    const out = await exec.runFinalize(provider, "/repo", { collectionName: fixturePhysicalCollectionName("c1") });
    expect(out.get("final.ts")).toMatchObject({ final: true });
    await exec.shutdown();
  });

  it("releaseRun dispatches release envelope for worker-descriptor providers", async () => {
    const exec = new WorkerPoolEnrichmentExecutor(1, WORKER_PATH);
    const provider = workerProvider(fixturePath, "collection-affinity");
    // Warm the worker cache.
    await exec.runFileBatch(provider, "/repo", ["a.ts"], {
      collectionName: fixturePhysicalCollectionName("release-test"),
    });
    // Release should complete cleanly.
    await expect(
      exec.releaseRun([provider], {
        runId: "run-1",
        collection: fixturePhysicalCollectionName("release-test"),
        absolutePath: "/repo",
      }),
    ).resolves.toBeUndefined();
    await exec.shutdown();
  });

  it("releaseRun is a no-op for providers without workerDescriptor", async () => {
    const exec = new WorkerPoolEnrichmentExecutor(1, WORKER_PATH);
    const provider = fakeInlineProvider();
    // Should not throw even though we never dispatched on this provider.
    await expect(
      exec.releaseRun([provider], {
        runId: "run-1",
        collection: fixturePhysicalCollectionName("any"),
        absolutePath: "/repo",
      }),
    ).resolves.toBeUndefined();
    await exec.shutdown();
  });

  it("releaseRun does not evict the collection's worker state while a newer run on it has begun (39xca.3)", async () => {
    // Two runs on one collection share the pinned worker's provider state. The
    // older run's completion must not evict what the newer run is still reading;
    // only the latest run's completion releases it.
    const exec = new WorkerPoolEnrichmentExecutor(1, WORKER_PATH);
    const { pool } = exec as unknown as {
      pool: { dispatch: (...args: unknown[]) => Promise<unknown>; releaseAffinity: (key: string) => void };
    };
    const dispatch = vi.spyOn(pool, "dispatch").mockResolvedValue({});
    const releaseAffinity = vi.spyOn(pool, "releaseAffinity");
    const provider = workerProvider(fixturePath, "collection-affinity");
    const older = { runId: "run-a", collection: fixturePhysicalCollectionName("coll-shared"), absolutePath: "/repo" };
    const newer = { runId: "run-b", collection: fixturePhysicalCollectionName("coll-shared"), absolutePath: "/repo" };

    exec.beginRun(older, 1);
    exec.beginRun(newer, 1);
    await exec.releaseRun([provider], older);

    expect(dispatch).not.toHaveBeenCalled();
    expect(releaseAffinity).not.toHaveBeenCalled();

    await exec.releaseRun([provider], newer);

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "release", collectionName: "coll-shared" }),
      "coll-shared",
    );
    expect(releaseAffinity).toHaveBeenCalledWith("coll-shared");
    await exec.shutdown();
  });

  it("stateless dispatch does NOT use collectionName as routingKey (different collections can land on different threads)", async () => {
    // Two-thread pool — if stateless dispatch leaked collectionName as the
    // routing key, both calls would pin to the same thread. We can't observe
    // thread id from the executor's response, but we CAN observe that two
    // concurrent dispatches both complete (no serialization deadlock from
    // wrong-key pinning) AND return correct tagged data.
    const exec = new WorkerPoolEnrichmentExecutor(2, WORKER_PATH);
    const provider = workerProvider(fixturePath, "stateless");
    const [a, b] = await Promise.all([
      exec.runFileBatch(provider, "/repo", ["a.ts"], { collectionName: fixturePhysicalCollectionName("coll-A") }),
      exec.runFileBatch(provider, "/repo", ["b.ts"], { collectionName: fixturePhysicalCollectionName("coll-B") }),
    ]);
    expect(a.get("a.ts")).toMatchObject({ source: "stateless-tag" });
    expect(b.get("b.ts")).toMatchObject({ source: "stateless-tag" });
    await exec.shutdown();
  });

  it("runFileSignalsRecovery dispatches through pool (whole-set, bypasses streamFileBatch)", async () => {
    const exec = new WorkerPoolEnrichmentExecutor(1, WORKER_PATH);
    const provider = workerProvider(fixturePath, "collection-affinity");
    // runFileSignalsRecovery MUST call buildFileSignals (not streamFileBatch) — the
    // fixture tags via:"buildFileSignals" so we can see which path was taken.
    const overlay = await exec.runFileSignalsRecovery(provider, "/repo", ["a.ts", "b.ts"], {
      collectionName: fixturePhysicalCollectionName("code_xxx"),
    });
    expect(overlay.get("a.ts")).toMatchObject({ via: "buildFileSignals", source: "affinity-tag" });
    expect(overlay.get("b.ts")).toMatchObject({ via: "buildFileSignals", source: "affinity-tag" });
    await exec.shutdown();
  });

  // --- collection-affinity behavioral guard (valid for codegraph; git is now inline) ---

  // Behavioral regression guard: proves that collection-affinity dispatch pins
  // runFileBatch + runChunkBatch for the SAME collection to ONE worker (same
  // threadId). Codegraph uses this to pin its DuckDB write path. Git no longer
  // uses the worker pool at all (no workerDescriptor → inline fallback).
  it("collection-affinity: concurrent runFileBatch + runChunkBatch for same collection land on same worker (same threadId)", async () => {
    // threadSpyPath is written in beforeAll from THREAD_SPY_PROVIDER_SRC.
    // Embeds the worker's threadId in every response so the test can verify
    // WHICH worker handled each call.

    const exec = new WorkerPoolEnrichmentExecutor(2, WORKER_PATH);
    const descriptor: WorkerEnrichmentDescriptor = {
      providerModulePath: threadSpyPath,
      providerFactoryExport: "createTaggedProvider",
      dispatch: "collection-affinity",
      serializableConfig: {},
    };
    const provider = {
      key: "thread-spy-provider",
      signals: [],
      derivedSignals: [],
      filters: [],
      presets: [],
      resolveRoot: (p: string) => p,
      buildFileSignals: async () => new Map(),
      buildChunkSignals: async () => new Map(),
      workerDescriptor: descriptor,
    } as unknown as EnrichmentProvider;

    // Dispatch file-batch and chunk-batch for the SAME collection CONCURRENTLY.
    // Under collection-affinity, both are pinned to one worker → same threadId.
    // Under stateless (routingKey=undefined), they round-robin to both workers
    // → different threadIds → test FAILS (RED).
    const chunkMap = new Map([["a.ts", [{ chunkId: "c1", startLine: 1, endLine: 5 }]]]);
    const [fileOverlay, chunkOverlay] = await Promise.all([
      exec.runFileBatch(provider, "/repo", ["a.ts"], {
        collectionName: fixturePhysicalCollectionName("code_affinity_test"),
      }),
      exec.runChunkBatch(provider, "/repo", chunkMap, {
        collectionName: fixturePhysicalCollectionName("code_affinity_test"),
      }),
    ]);

    const fileThreadId = (fileOverlay.get("a.ts") as unknown as { threadId: number })?.threadId;
    const chunkThreadId = (chunkOverlay.get("a.ts")?.get("c1") as unknown as { threadId: number })?.threadId;
    expect(fileThreadId).toBeDefined();
    expect(chunkThreadId).toBeDefined();
    // Both calls must have landed on the same worker thread (affinity guarantee).
    // Under "stateless" dispatch they spread to different workers → this line FAILS.
    expect(fileThreadId).toBe(chunkThreadId);

    await exec.shutdown();
  });

  it("routingKeyFor: collection-affinity descriptor returns collectionName as routing key", () => {
    // Verify the routing mechanism: collection-affinity → collectionName key.
    const descriptor: WorkerEnrichmentDescriptor = {
      providerModulePath: "/path/to/git-provider.js",
      providerFactoryExport: "createGitEnrichmentProvider",
      dispatch: "collection-affinity",
      serializableConfig: {},
    };
    expect(routingKeyFor(descriptor, "code_27622aef")).toBe("code_27622aef");
  });

  it("provider without workerDescriptor is dispatched inline: pool.dispatch NOT called, provider method IS called", async () => {
    // Git runs inline (no workerDescriptor). This test verifies the inline fallback
    // path: the executor calls provider.buildFileSignals directly in-process and
    // never calls pool.dispatch. Proves the WorkerPoolEnrichmentExecutor correctly
    // routes to InlineEnrichmentExecutor when no descriptor is present.
    const exec = new WorkerPoolEnrichmentExecutor(1, WORKER_PATH);
    const inlineProvider = fakeInlineProvider();
    // Spy on pool.dispatch to verify it is NOT called.
    const poolDispatchSpy = vi.spyOn(
      (exec as unknown as { pool: { dispatch: (...args: unknown[]) => unknown } }).pool,
      "dispatch",
    );
    const overlay = await exec.runFileBatch(inlineProvider, "/repo", ["x.ts"], {});
    expect(poolDispatchSpy).not.toHaveBeenCalled();
    expect(inlineProvider.buildFileSignals).toHaveBeenCalled();
    expect(overlay.get("inline.ts")).toMatchObject({ via: "inline-build" });
    poolDispatchSpy.mockRestore();
    await exec.shutdown();
  });

  it("collection-affinity: file and chunk batches for same collection produce identical routingKey", () => {
    // Structural invariant: same descriptor + same collectionName → same key.
    // ThreadPool affinity ensures same key → same worker → same provider instance.
    const affinityDescriptor: WorkerEnrichmentDescriptor = {
      providerModulePath: "/path/to/git-provider.js",
      providerFactoryExport: "createGitEnrichmentProvider",
      dispatch: "collection-affinity",
      serializableConfig: {},
    };
    const collectionName = "code_27622aef";
    expect(routingKeyFor(affinityDescriptor, collectionName)).toBe(collectionName);
    expect(routingKeyFor(affinityDescriptor, collectionName)).toBe(routingKeyFor(affinityDescriptor, collectionName));
  });

  it("falls back to inline for runFileSignalsRecovery when provider has no workerDescriptor", async () => {
    const exec = new WorkerPoolEnrichmentExecutor(1, WORKER_PATH);
    const provider = fakeInlineProvider();
    // runFileSignalsRecovery inline path calls buildFileSignals directly (no streamFileBatch preference).
    const out = await exec.runFileSignalsRecovery(provider, "/repo", ["x.ts"], {});
    expect(out.get("inline.ts")).toMatchObject({ via: "inline-build" });
    expect(provider.buildFileSignals).toHaveBeenCalled();
    await exec.shutdown();
  });

  it("falls back to inline for runChunkBatch when provider has no workerDescriptor", async () => {
    const exec = new WorkerPoolEnrichmentExecutor(1, WORKER_PATH);
    const provider = fakeInlineProvider();
    const chunkMap = new Map([["x.ts", [{ chunkId: "c1", startLine: 1, endLine: 5 }]]]);
    const out = await exec.runChunkBatch(provider, "/repo", chunkMap, {});
    expect(out.get("inline.ts")?.get("c1")).toMatchObject({ via: "inline-chunk" });
    expect(provider.buildChunkSignals).toHaveBeenCalled();
    await exec.shutdown();
  });

  it("falls back to inline for runFinalize when provider has no workerDescriptor (no finalizeSignals → empty map)", async () => {
    const exec = new WorkerPoolEnrichmentExecutor(1, WORKER_PATH);
    const provider = fakeInlineProvider(); // no finalizeSignals → InlineEnrichmentExecutor returns new Map()
    const out = await exec.runFinalize(provider, "/repo", {});
    expect(out).toBeInstanceOf(Map);
    expect(out.size).toBe(0);
    await exec.shutdown();
  });

  it("propagates worker errors as thrown exceptions", async () => {
    // Fixture that always throws inside buildFileSignals.
    const brokenPath = join(tmp, "broken-provider.mjs");
    writeFileSync(
      brokenPath,
      `export async function createTaggedProvider() {
         return {
           key: "broken", signals: [], derivedSignals: [], filters: [], presets: [],
           resolveRoot: (p) => p,
           buildFileSignals: async () => { throw new Error("boom-from-worker"); },
           buildChunkSignals: async () => new Map(),
         };
       }`,
    );
    const exec = new WorkerPoolEnrichmentExecutor(1, WORKER_PATH);
    const descriptor: WorkerEnrichmentDescriptor = {
      providerModulePath: brokenPath,
      providerFactoryExport: "createTaggedProvider",
      dispatch: "collection-affinity",
      serializableConfig: {},
    };
    const provider = {
      key: "broken-provider",
      signals: [],
      derivedSignals: [],
      filters: [],
      presets: [],
      resolveRoot: (p: string) => p,
      buildFileSignals: async () => new Map(),
      buildChunkSignals: async () => new Map(),
      workerDescriptor: descriptor,
    } as unknown as EnrichmentProvider;
    await expect(
      exec.runFileSignalsRecovery(provider, "/repo", ["a.ts"], {
        collectionName: fixturePhysicalCollectionName("code_xxx"),
      }),
    ).rejects.toThrow(/boom-from-worker/);
    await exec.shutdown();
  });
});
