/**
 * `EnrichmentCoordinator#runRepairPass` dispatches its files in bounded batches
 * and sizes the extraction fan-out by its OWN file count (bd tea-rags-mcp-pb435).
 *
 * The repair runs before `beginRun`, the only seam that used to size the pass-1
 * fan-out and clear its already-dispatched paths. On a taxdome
 * `--force-enrichments codegraph` the repair therefore inherited the width of the
 * 29-file sync leg and parsed 11,418 files on one worker in 50 s; the main pass
 * parsed the same files fanned out in 16 s. Fanning the repair out makes the
 * batching matter: one call for the whole corpus would hold every extraction
 * record in memory at once, past the executor's in-flight bound.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { fixturePhysicalCollectionName } from "../../../../__helpers__/collection-identity.js";
import { QdrantUnavailableError } from "../../../../../../src/core/adapters/qdrant/errors.js";
import { EnrichmentCoordinator } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/coordinator.js";
import { WorkerPoolEnrichmentExecutor } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/executor/worker-pool.js";

const PROVIDER_KEY = "codegraph.symbols";
const COLLECTION = fixturePhysicalCollectionName("code_x_v1");
const MAX_BATCH_FILES = 500;

const qdrant = {} as never;

/** An empty store: every scanned file is owed a repair. */
function makeProvider(overrides: Record<string, unknown> = {}) {
  return {
    key: PROVIDER_KEY,
    signals: [],
    derivedSignals: [],
    filters: [],
    presets: [],
    resolveRoot: (p: string) => p,
    buildFileSignals: vi.fn().mockResolvedValue(new Map()),
    buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
    readPersistedFileHashes: vi.fn().mockResolvedValue(new Map()),
    ...overrides,
  } as never;
}

function makeExecutor(runFileBatch: unknown, overrides: Record<string, unknown> = {}) {
  return { runFileBatch, releaseRun: vi.fn().mockResolvedValue(undefined), ...overrides } as never;
}

function scannedFiles(count: number): Map<string, string> {
  return new Map(Array.from({ length: count }, (_, i) => [`src/f${i}.ts`, `h${i}`]));
}

const tick = async () => new Promise<void>((done) => setTimeout(done, 1));

describe("EnrichmentCoordinator.runRepairPass dispatches in bounded batches (pb435)", () => {
  it("covers every file exactly once, in order, over batches of a bounded size", async () => {
    const batches: string[][] = [];
    const runFileBatch = vi.fn(async (_provider: unknown, _root: string, paths: string[]) => {
      batches.push(paths);
      return new Map();
    });
    const scanned = scannedFiles(1201);
    const coordinator = new EnrichmentCoordinator(qdrant, makeProvider(), undefined, makeExecutor(runFileBatch));

    expect(await coordinator.runRepairPass(COLLECTION, "/repo", scanned)).toBe(1201);

    expect(Math.max(...batches.map((batch) => batch.length))).toBeLessThanOrEqual(MAX_BATCH_FILES);
    expect(batches.flat()).toEqual([...scanned.keys()]);
    // No runt tail: a batch below the executor's fan-out floor skips the absorb
    // queue and would reach the pinned worker ahead of the batches before it.
    expect(Math.min(...batches.map((batch) => batch.length))).toBeGreaterThan(MAX_BATCH_FILES / 2);
  });

  it("overlaps batches, so the executor's in-flight bound decides how many are resident", async () => {
    let active = 0;
    let peak = 0;
    const runFileBatch = vi.fn(async () => {
      active++;
      peak = Math.max(peak, active);
      await tick();
      active--;
      return new Map();
    });
    const coordinator = new EnrichmentCoordinator(qdrant, makeProvider(), undefined, makeExecutor(runFileBatch));

    await coordinator.runRepairPass(COLLECTION, "/repo", scannedFiles(6000));

    expect(peak).toBeGreaterThan(2);
    expect(peak).toBeLessThan(runFileBatch.mock.calls.length);
  });

  it("announces the repair's own file count to the executor before its first batch", async () => {
    const log: string[] = [];
    const executor = makeExecutor(
      vi.fn(async (_provider: unknown, _root: string, paths: string[]) => {
        log.push(`batch:${paths.length}`);
        return new Map();
      }),
      { beginRepairDispatch: (collection: string, fileCount: number) => log.push(`begin:${collection}:${fileCount}`) },
    );
    const coordinator = new EnrichmentCoordinator(qdrant, makeProvider(), undefined, executor);

    await coordinator.runRepairPass(COLLECTION, "/repo", scannedFiles(700));

    expect(log).toEqual(["begin:code_x_v1:700", "batch:350", "batch:350"]);
  });

  it("reports a failing provider once, counts none of its files, and stops dispatching", async () => {
    const log: string[] = [];
    const guard = {
      begin: vi.fn(async () => async () => {
        log.push("release");
      }),
    };
    const runFileBatch = vi.fn(async () => {
      const call = runFileBatch.mock.calls.length;
      await tick();
      if (call <= 2) throw new Error(`batch ${call} failed`);
      await tick();
      log.push("settled");
      return new Map();
    });
    const onProviderFailure = vi.fn();
    const coordinator = new EnrichmentCoordinator(qdrant, makeProvider(), undefined, makeExecutor(runFileBatch), guard);

    const repaired = await coordinator.runRepairPass(
      COLLECTION,
      "/repo",
      scannedFiles(10_000),
      undefined,
      undefined,
      undefined,
      undefined,
      onProviderFailure,
    );

    expect(repaired).toBe(0);
    expect(onProviderFailure).toHaveBeenCalledTimes(1);
    expect(onProviderFailure).toHaveBeenCalledWith(
      PROVIDER_KEY,
      expect.objectContaining({ message: "batch 1 failed" }),
    );
    // 20 batches were owed; a store that cannot be written is not parsed for to the end.
    expect(runFileBatch.mock.calls.length).toBeLessThan(10);
    // The daemon guard outlives every batch still in flight when the first one threw.
    expect(log.filter((entry) => entry === "settled").length).toBe(runFileBatch.mock.calls.length - 2);
    expect(log.at(-1)).toBe("release");
  });

  it("propagates a run-fatal error even when an ordinary batch failure came first", async () => {
    const runFileBatch = vi.fn(async () => {
      const call = runFileBatch.mock.calls.length;
      // Both are in flight before either fails; the ordinary one settles first.
      await tick();
      if (call === 1) throw new Error("ordinary");
      await tick();
      throw new QdrantUnavailableError("http://localhost:6333");
    });
    const onProviderFailure = vi.fn();
    const coordinator = new EnrichmentCoordinator(qdrant, makeProvider(), undefined, makeExecutor(runFileBatch));

    await expect(
      coordinator.runRepairPass(
        COLLECTION,
        "/repo",
        scannedFiles(2000),
        undefined,
        undefined,
        undefined,
        undefined,
        onProviderFailure,
      ),
    ).rejects.toBeInstanceOf(QdrantUnavailableError);
    expect(onProviderFailure).not.toHaveBeenCalled();
  });
});

describe("the repair's fan-out through the real enrichment pool (pb435)", () => {
  const WORKER_PATH = resolve(
    fileURLToPath(new URL(".", import.meta.url)),
    "../../../../../../build/core/domains/ingest/pipeline/enrichment/infra/worker.js",
  );
  const PROVIDER_SRC = `import { threadId } from "node:worker_threads";
const absorbed = [];
export async function createSpy() {
  return {
    key: "${PROVIDER_KEY}", signals: [], derivedSignals: [], filters: [], presets: [],
    resolveRoot: (p) => p,
    buildFileSignals: async () => new Map(),
    buildChunkSignals: async () => new Map(),
    streamFileBatch: async (_root, paths) => {
      for (const relPath of paths) absorbed.push({ relPath, extractThread: "pinned" });
      return new Map();
    },
    extractFileBatch: async (_root, paths) => ({
      extractions: paths.map((relPath) => ({
        relPath, language: String(threadId), imports: [], chunks: [], fileScope: [],
      })),
      pass1ByLanguage: {},
    }),
    absorbExtractedFiles: async (_root, extractions) => {
      for (const e of extractions) absorbed.push({ relPath: e.relPath, extractThread: e.language });
    },
    finalizeSignals: async () => new Map([["report", { absorbed }]]),
  };
}`;
  let tmp: string | undefined;
  let executor: WorkerPoolEnrichmentExecutor | undefined;

  afterEach(async () => {
    await executor?.shutdown();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it("fans out by its own size and re-extracts what an earlier, unreleased run dispatched", async () => {
    tmp = mkdtempSync(join(tmpdir(), "repair-fanout-"));
    const providerModulePath = join(tmp, "spy-provider.mjs");
    writeFileSync(providerModulePath, PROVIDER_SRC);
    // Four files per thread: the 3-file run below earns no extra worker, the
    // 40-file repair earns the whole pool.
    executor = new WorkerPoolEnrichmentExecutor(4, WORKER_PATH, 4);
    const provider = makeProvider({
      streamFileBatch: async () => new Map(),
      workerDescriptor: {
        providerModulePath,
        providerFactoryExport: "createSpy",
        dispatch: "collection-affinity",
        extractionFanout: true,
        serializableConfig: {},
      },
    });
    const scanned = scannedFiles(40);
    const earlier = [...scanned.keys()].slice(0, 3);
    executor.beginRun({ runId: "sync-leg", collection: COLLECTION, absolutePath: "/repo" }, earlier.length);
    await executor.runFileBatch(provider, "/repo", earlier, { collectionName: COLLECTION });

    const coordinator = new EnrichmentCoordinator(qdrant, provider, undefined, executor);
    expect(await coordinator.runRepairPass(COLLECTION, "/repo", scanned)).toBe(40);

    const overlays = await executor.runFinalize(provider, "/repo", { collectionName: COLLECTION });
    const { absorbed } = overlays.get("report") as unknown as {
      absorbed: { relPath: string; extractThread: string }[];
    };
    const repaired = absorbed.slice(earlier.length);
    expect(repaired.map((file) => file.relPath)).toEqual([...scanned.keys()]);
    expect(new Set(repaired.map((file) => file.extractThread)).size).toBeGreaterThan(1);
  });
});
