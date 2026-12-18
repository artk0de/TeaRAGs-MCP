/**
 * `EnrichmentCoordinator.runCollectionCompletion` (bd tea-rags-mcp-l1ot.2).
 *
 * A reindex that takes an early return — nothing to chunk, or only deletions —
 * opens no enrichment run, so no provider finalize reaches the whole-collection
 * work a finalize ends with (codegraph's co-change rebuild). This seam is how
 * such a run still owes it: every provider that declares `completeCollection`
 * is asked once, with its own effective root and the physical collection.
 *
 * Invariants under test:
 *   - each declaring provider is called with `resolveRoot(absolutePath)` and the
 *     collection; a provider without the method is skipped;
 *   - a provider that throws is logged and never fails the call, and the next
 *     provider still runs.
 */

import { describe, expect, it, vi } from "vitest";

import { EnrichmentCoordinator } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/coordinator.js";

const qdrant = {} as never;

function makeProvider(key: string, overrides: Record<string, unknown> = {}) {
  return {
    key,
    signals: [],
    derivedSignals: [],
    filters: [],
    presets: [],
    resolveRoot: vi.fn((p: string) => `${p}/effective`),
    buildFileSignals: vi.fn().mockResolvedValue(new Map()),
    buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
    ...overrides,
  } as never;
}

function makeExecutor() {
  return {
    runFileBatch: vi.fn().mockResolvedValue(new Map()),
    runFileSignalsStreaming: vi.fn().mockResolvedValue(new Map()),
    runChunkSignals: vi.fn().mockResolvedValue(new Map()),
    runFinalize: vi.fn().mockResolvedValue(new Map()),
    releaseRun: vi.fn().mockResolvedValue(undefined),
  } as never;
}

describe("EnrichmentCoordinator.runCollectionCompletion (bd tea-rags-mcp-l1ot.2)", () => {
  it("asks every declaring provider once, with its effective root and the collection", async () => {
    const completeCollection = vi.fn().mockResolvedValue(undefined);
    const coordinator = new EnrichmentCoordinator(
      qdrant,
      [makeProvider("git"), makeProvider("codegraph.symbols", { completeCollection })],
      undefined,
      makeExecutor(),
    );

    await coordinator.runCollectionCompletion("/repo", "code_x_v3" as never);

    expect(completeCollection).toHaveBeenCalledTimes(1);
    expect(completeCollection).toHaveBeenCalledWith("/repo/effective", { collectionName: "code_x_v3" });
  });

  it("logs a failing provider and still runs the next one", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const after = vi.fn().mockResolvedValue(undefined);
    const coordinator = new EnrichmentCoordinator(
      qdrant,
      [
        makeProvider("codegraph.symbols", { completeCollection: vi.fn().mockRejectedValue(new Error("daemon gone")) }),
        makeProvider("other", { completeCollection: after }),
      ],
      undefined,
      makeExecutor(),
    );

    try {
      await expect(coordinator.runCollectionCompletion("/repo", "code_x_v3" as never)).resolves.toBeUndefined();
      expect(after).toHaveBeenCalledTimes(1);
      expect(stderr.mock.calls.map(([line]) => String(line)).join("")).toContain("daemon gone");
    } finally {
      stderr.mockRestore();
    }
  });
});

/**
 * A run's own completion (bd tea-rags-mcp-vtuu4). The co-change build used to
 * run from the codegraph finalize, i.e. INSIDE the enrichment worker, on top of
 * the whole-project `ts.Program` that worker still held — and on a 17k-file
 * TypeScript repository it pushed the worker past `ENRICHMENT_WORKER_MEMORY_LIMIT_MB`
 * right after the file finalize, losing every codegraph signal of the run.
 *
 * It now runs on the MAIN thread, through the same `completeCollection` seam a
 * reindex that finalized nothing uses, once the run's completion sequence has
 * settled and the executor has released the run's worker state.
 *
 * Invariants under test:
 *   - every run that reaches its completion asks each of ITS providers'
 *     `completeCollection` exactly once, after the provider's finalize and after
 *     the executor released the run;
 *   - a provider the run did not open is not asked (a `--force-enrichments git`
 *     recompute never touches the graph provider).
 */
describe("EnrichmentCoordinator — a run's collection completion runs on the main thread (bd tea-rags-mcp-vtuu4)", () => {
  /** One stored chunk, so a recompute has something to walk and opens its run. */
  function qdrantStub(): Record<string, unknown> {
    return {
      scrollFiltered: vi
        .fn()
        .mockResolvedValue([{ id: "c1", payload: { relativePath: "src/a.ts", startLine: 1, endLine: 10 } }]),
      setPayload: vi.fn().mockResolvedValue(undefined),
      batchSetPayload: vi.fn().mockResolvedValue(undefined),
      countPoints: vi.fn().mockResolvedValue(0),
      getPoint: vi.fn().mockResolvedValue(null),
      upsertPoints: vi.fn().mockResolvedValue(undefined),
    };
  }

  function orderedExecutor(order: string[]) {
    return {
      runFileBatch: vi.fn().mockResolvedValue(new Map()),
      runFileSignalsStreaming: vi.fn().mockResolvedValue(new Map()),
      runChunkSignals: vi.fn().mockResolvedValue(new Map()),
      runChunkBatch: vi.fn().mockResolvedValue(new Map()),
      runFileSignalsRecovery: vi.fn().mockResolvedValue(new Map()),
      runFinalize: vi.fn(async (provider: { key: string }) => {
        order.push(`finalize:${provider.key}`);
        return new Map();
      }),
      releaseRun: vi.fn(async () => {
        order.push("release");
      }),
    } as never;
  }

  function graphProvider(order: string[]) {
    const completeCollection = vi.fn(async (root: string) => {
      order.push(`complete:${root}`);
    });
    return {
      provider: makeProvider("codegraph.symbols", {
        finalizeSignals: vi.fn().mockResolvedValue(new Map()),
        defersChunkEnrichment: true,
        completeCollection,
      }),
      completeCollection,
    };
  }

  it("a finalize-only run completes the collection once, after the finalize and the release", async () => {
    const order: string[] = [];
    const graph = graphProvider(order);
    const coordinator = new EnrichmentCoordinator(
      qdrantStub() as never,
      [graph.provider],
      undefined,
      orderedExecutor(order),
    );

    await coordinator.runFinalizeOnly("/repo", "code_x_v3" as never);

    expect(graph.completeCollection).toHaveBeenCalledTimes(1);
    expect(graph.completeCollection).toHaveBeenCalledWith("/repo/effective", { collectionName: "code_x_v3" });
    expect(order).toEqual(["finalize:codegraph.symbols", "release", "complete:/repo/effective"]);
  });

  it("a whole-corpus recompute of the graph provider completes the collection once", async () => {
    const order: string[] = [];
    const graph = graphProvider(order);
    const coordinator = new EnrichmentCoordinator(
      qdrantStub() as never,
      [graph.provider],
      undefined,
      orderedExecutor(order),
    );

    await coordinator.recomputeEnrichments("code_x_v3" as never, "/repo", ["codegraph"], ["typescript"]);

    expect(graph.completeCollection).toHaveBeenCalledTimes(1);
    expect(order.indexOf("complete:/repo/effective")).toBeGreaterThan(order.indexOf("finalize:codegraph.symbols"));
  });

  it("a recompute that did not open the graph provider does not ask it", async () => {
    const order: string[] = [];
    const graph = graphProvider(order);
    const coordinator = new EnrichmentCoordinator(
      qdrantStub() as never,
      [makeProvider("git"), graph.provider],
      undefined,
      orderedExecutor(order),
    );

    await coordinator.recomputeEnrichments("code_x_v3" as never, "/repo", ["git"], []);

    expect(graph.completeCollection).not.toHaveBeenCalled();
  });
});

/**
 * What a completion is told about the run it closes (bd tea-rags-mcp-kv08a):
 * the run's per-file content hashes and whether the run covered the whole
 * corpus. The doc-reference hook diffs doc files against the hashes, and
 * deletes a stored doc only when the run covered everything.
 */
describe("EnrichmentCoordinator — completion carries the run's content hashes and coverage (bd tea-rags-mcp-kv08a)", () => {
  function qdrantStub(): Record<string, unknown> {
    return {
      scrollFiltered: vi
        .fn()
        .mockResolvedValue([{ id: "c1", payload: { relativePath: "src/a.ts", startLine: 1, endLine: 10 } }]),
      setPayload: vi.fn().mockResolvedValue(undefined),
      batchSetPayload: vi.fn().mockResolvedValue(undefined),
      countPoints: vi.fn().mockResolvedValue(0),
      getPoint: vi.fn().mockResolvedValue(null),
      upsertPoints: vi.fn().mockResolvedValue(undefined),
    };
  }

  function executor() {
    return {
      runFileBatch: vi.fn().mockResolvedValue(new Map()),
      runFileSignalsStreaming: vi.fn().mockResolvedValue(new Map()),
      runChunkSignals: vi.fn().mockResolvedValue(new Map()),
      runChunkBatch: vi.fn().mockResolvedValue(new Map()),
      runFileSignalsRecovery: vi.fn().mockResolvedValue(new Map()),
      runFinalize: vi.fn().mockResolvedValue(new Map()),
      releaseRun: vi.fn().mockResolvedValue(undefined),
    } as never;
  }

  /** Store-backed like the production graph provider, so a recompute force-repairs it. */
  function graphProvider() {
    const completeCollection = vi.fn().mockResolvedValue(undefined);
    return {
      provider: makeProvider("codegraph.symbols", {
        finalizeSignals: vi.fn().mockResolvedValue(new Map()),
        defersChunkEnrichment: true,
        readPersistedFileHashes: vi.fn().mockResolvedValue(new Map([["src/a.ts", "h-a"]])),
        completeCollection,
      }),
      completeCollection,
    };
  }

  it("an early-return completion forwards the hashes the repair pass scanned, never claiming full coverage", async () => {
    const graph = graphProvider();
    const coordinator = new EnrichmentCoordinator(qdrant, [graph.provider], undefined, makeExecutor());
    const scanned = new Map([
      ["docs/guide.md", "h-guide"],
      ["src/a.ts", "h-a"],
    ]);

    await coordinator.runRepairPass("code_x_v3" as never, "/repo", scanned);
    await coordinator.runCollectionCompletion("/repo", "code_x_v3" as never);

    expect(graph.completeCollection).toHaveBeenCalledTimes(1);
    const [, options] = graph.completeCollection.mock.calls[0] as [string, Record<string, unknown>];
    expect(options.fileContentHashes).toBe(scanned);
    expect(options.runCoversCorpus).toBeUndefined();
  });

  it("a whole-corpus recompute over every language forwards its hashes and claims full coverage", async () => {
    const graph = graphProvider();
    const coordinator = new EnrichmentCoordinator(qdrantStub() as never, [graph.provider], undefined, executor());

    await coordinator.recomputeEnrichments("code_x_v3" as never, "/repo", ["codegraph"], []);

    expect(graph.completeCollection).toHaveBeenCalledTimes(1);
    const [, options] = graph.completeCollection.mock.calls[0] as [string, Record<string, unknown>];
    expect([...((options.fileContentHashes as Map<string, string> | undefined)?.keys() ?? [])]).toContain("src/a.ts");
    expect(options.runCoversCorpus).toBe(true);
  });

  it("a language-restricted recompute does not claim full coverage", async () => {
    const graph = graphProvider();
    const coordinator = new EnrichmentCoordinator(qdrantStub() as never, [graph.provider], undefined, executor());

    await coordinator.recomputeEnrichments("code_x_v3" as never, "/repo", ["codegraph"], ["typescript"]);

    const [, options] = graph.completeCollection.mock.calls[0] as [string, Record<string, unknown>];
    expect(options.runCoversCorpus).toBeUndefined();
  });

  it("a finalize-only run (a subset) does not claim full coverage", async () => {
    const graph = graphProvider();
    const coordinator = new EnrichmentCoordinator(qdrantStub() as never, [graph.provider], undefined, executor());

    await coordinator.runFinalizeOnly("/repo", "code_x_v3" as never);

    const [, options] = graph.completeCollection.mock.calls[0] as [string, Record<string, unknown>];
    expect(options.runCoversCorpus).toBeUndefined();
  });
});

/**
 * Docs sub-collections (bd tea-rags-mcp-u7z8h): the project run tells the
 * parent's coordinator which files its docs sub-collections own, and every
 * completion of a run that began under that list forwards it unchanged, so the
 * parent's doc-reference hook covers the child's markdown.
 */
describe("EnrichmentCoordinator — completion carries the docs sub-collection files (bd tea-rags-mcp-u7z8h)", () => {
  function qdrantStub(): Record<string, unknown> {
    return {
      scrollFiltered: vi.fn().mockResolvedValue([]),
      setPayload: vi.fn().mockResolvedValue(undefined),
      batchSetPayload: vi.fn().mockResolvedValue(undefined),
      countPoints: vi.fn().mockResolvedValue(0),
      getPoint: vi.fn().mockResolvedValue(null),
      upsertPoints: vi.fn().mockResolvedValue(undefined),
    };
  }

  function graphProvider() {
    const completeCollection = vi.fn().mockResolvedValue(undefined);
    return {
      provider: makeProvider("codegraph.symbols", {
        finalizeSignals: vi.fn().mockResolvedValue(new Map()),
        completeCollection,
      }),
      completeCollection,
    };
  }

  const CHILD_FILES = ["handbook/billing.md", "handbook/intro.md"];

  it("an early-return completion forwards the list it was given", async () => {
    const graph = graphProvider();
    const coordinator = new EnrichmentCoordinator(qdrant, [graph.provider], undefined, makeExecutor());

    coordinator.setSubCollectionDocFiles("/repo", CHILD_FILES);
    await coordinator.runCollectionCompletion("/repo", "code_x_v3" as never);

    expect(graph.completeCollection).toHaveBeenCalledWith("/repo/effective", {
      collectionName: "code_x_v3",
      subCollectionDocFiles: CHILD_FILES,
    });
  });

  it("a run's own completion forwards the list the run began under", async () => {
    const graph = graphProvider();
    const coordinator = new EnrichmentCoordinator(qdrantStub() as never, [graph.provider], undefined, makeExecutor());

    coordinator.setSubCollectionDocFiles("/repo", CHILD_FILES);
    await coordinator.runFinalizeOnly("/repo", "code_x_v3" as never);

    const [, options] = graph.completeCollection.mock.calls[0] as [string, Record<string, unknown>];
    expect(options.subCollectionDocFiles).toBe(CHILD_FILES);
  });

  it("a cleared list is not forwarded", async () => {
    const graph = graphProvider();
    const coordinator = new EnrichmentCoordinator(qdrant, [graph.provider], undefined, makeExecutor());

    coordinator.setSubCollectionDocFiles("/repo", CHILD_FILES);
    coordinator.setSubCollectionDocFiles("/repo", undefined);
    await coordinator.runCollectionCompletion("/repo", "code_x_v3" as never);

    expect(graph.completeCollection).toHaveBeenCalledWith("/repo/effective", { collectionName: "code_x_v3" });
  });

  it("another project's list never reaches this project's completion", async () => {
    const graph = graphProvider();
    const coordinator = new EnrichmentCoordinator(qdrant, [graph.provider], undefined, makeExecutor());

    coordinator.setSubCollectionDocFiles("/other", CHILD_FILES);
    await coordinator.runCollectionCompletion("/repo", "code_x_v3" as never);

    expect(graph.completeCollection).toHaveBeenCalledWith("/repo/effective", { collectionName: "code_x_v3" });
  });
});

/**
 * Whether the forwarded file map is the whole project tree (bd
 * tea-rags-mcp-onfsj) — the positive signal a completion hook deletes on,
 * distinct from `runCoversCorpus`. An incremental reindex's repair pass hashes
 * the whole working tree, so its map is complete although the run is a subset;
 * a recompute with no sync leg hands its finalize a synthetic map of the
 * selected stored files, which is not.
 */
describe("EnrichmentCoordinator — completion says whether its file map is the whole tree (bd tea-rags-mcp-onfsj)", () => {
  function qdrantStub(): Record<string, unknown> {
    return {
      scrollFiltered: vi
        .fn()
        .mockResolvedValue([{ id: "c1", payload: { relativePath: "src/a.ts", startLine: 1, endLine: 10 } }]),
      setPayload: vi.fn().mockResolvedValue(undefined),
      batchSetPayload: vi.fn().mockResolvedValue(undefined),
      countPoints: vi.fn().mockResolvedValue(0),
      getPoint: vi.fn().mockResolvedValue(null),
      upsertPoints: vi.fn().mockResolvedValue(undefined),
    };
  }

  function executor() {
    return {
      runFileBatch: vi.fn().mockResolvedValue(new Map()),
      runFileSignalsStreaming: vi.fn().mockResolvedValue(new Map()),
      runChunkSignals: vi.fn().mockResolvedValue(new Map()),
      runChunkBatch: vi.fn().mockResolvedValue(new Map()),
      runFileSignalsRecovery: vi.fn().mockResolvedValue(new Map()),
      runFinalize: vi.fn().mockResolvedValue(new Map()),
      releaseRun: vi.fn().mockResolvedValue(undefined),
    } as never;
  }

  function graphProvider() {
    const completeCollection = vi.fn().mockResolvedValue(undefined);
    return {
      provider: makeProvider("codegraph.symbols", {
        finalizeSignals: vi.fn().mockResolvedValue(new Map()),
        defersChunkEnrichment: true,
        readPersistedFileHashes: vi.fn().mockResolvedValue(new Map([["src/a.ts", "h-a"]])),
        completeCollection,
      }),
      completeCollection,
    };
  }

  const scanned = new Map([
    ["docs/guide.md", "h-guide"],
    ["src/a.ts", "h-a"],
  ]);

  function lastOptions(completeCollection: ReturnType<typeof vi.fn>): Record<string, unknown> {
    const calls = completeCollection.mock.calls as [string, Record<string, unknown>][];
    return calls[calls.length - 1][1];
  }

  it("an early return after the repair pass's working-tree scan forwards a complete map", async () => {
    const graph = graphProvider();
    const coordinator = new EnrichmentCoordinator(qdrant, [graph.provider], undefined, makeExecutor());

    await coordinator.runRepairPass("code_x_v3" as never, "/repo", scanned);
    await coordinator.runCollectionCompletion("/repo", "code_x_v3" as never);

    const options = lastOptions(graph.completeCollection);
    expect(options.fileContentHashes).toBe(scanned);
    expect(options.fileContentHashesComplete).toBe(true);
  });

  it("a finalize-only run after the repair pass forwards a complete map without claiming corpus coverage", async () => {
    const graph = graphProvider();
    const coordinator = new EnrichmentCoordinator(qdrantStub() as never, [graph.provider], undefined, executor());

    await coordinator.runRepairPass("code_x_v3" as never, "/repo", scanned);
    await coordinator.runFinalizeOnly("/repo", "code_x_v3" as never);

    const options = lastOptions(graph.completeCollection);
    expect(options.fileContentHashesComplete).toBe(true);
    expect(options.runCoversCorpus).toBeUndefined();
  });

  it("a language-restricted recompute after its sync leg forwards the sync scan as complete", async () => {
    const graph = graphProvider();
    const coordinator = new EnrichmentCoordinator(qdrantStub() as never, [graph.provider], undefined, executor());

    await coordinator.runRepairPass("code_x_v3" as never, "/repo", scanned);
    await coordinator.recomputeEnrichments("code_x_v3" as never, "/repo", ["codegraph"], ["typescript"]);

    const options = lastOptions(graph.completeCollection);
    expect(options.fileContentHashes).toBe(scanned);
    expect(options.fileContentHashesComplete).toBe(true);
    expect(options.runCoversCorpus).toBeUndefined();
  });

  it("a recompute with no sync leg forwards its synthetic map as partial", async () => {
    const graph = graphProvider();
    const coordinator = new EnrichmentCoordinator(qdrantStub() as never, [graph.provider], undefined, executor());

    await coordinator.recomputeEnrichments("code_x_v3" as never, "/repo", ["codegraph"], ["typescript"]);

    expect(lastOptions(graph.completeCollection).fileContentHashesComplete).toBeUndefined();
  });

  it("a completion with no map claims nothing", async () => {
    const graph = graphProvider();
    const coordinator = new EnrichmentCoordinator(qdrant, [graph.provider], undefined, makeExecutor());

    await coordinator.runCollectionCompletion("/repo", "code_x_v3" as never);

    expect(lastOptions(graph.completeCollection).fileContentHashesComplete).toBeUndefined();
  });
});
