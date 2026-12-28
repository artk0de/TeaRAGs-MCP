import { describe, expect, it, vi } from "vitest";

import { MockQdrantManager } from "../../__helpers__/test-helpers.js";
import { fixturePhysicalCollectionName } from "../../../../__helpers__/collection-identity.js";
import { INDEXING_METADATA_ID } from "../../../../../../src/core/contracts/constants.js";
import type { PhysicalCollectionName } from "../../../../../../src/core/contracts/types/collection-identity.js";
import { EnrichmentApplier } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/applier.js";
import { EnrichmentBackfiller } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/backfiller.js";
import { ChunkPhase } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/chunk-phase.js";
import { CompletionRunner } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/completion-runner.js";
import { InlineEnrichmentExecutor } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/executor/index.js";
import { FilePhase } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/file-phase.js";
import { mapMarkerToHealth } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/health-mapper.js";
import { EnrichmentMarkerStore } from "../../../../../../src/core/domains/ingest/pipeline/enrichment/marker-store.js";
import type {
  EnrichmentMarkerMap,
  EnrichmentProvider,
} from "../../../../../../src/core/domains/ingest/pipeline/enrichment/types.js";
import { pipelineLog } from "../../../../../../src/core/domains/ingest/pipeline/infra/debug-log/debug-logger.js";

// Real Qdrant set_payload requires the point to exist; mirror production seed
// (storeIndexingMarker) so EnrichmentMarkerStore writes are visible to read().
async function seedMarkerPoint(qdrant: MockQdrantManager, coll: string): Promise<void> {
  await qdrant.createCollection(coll, 384);
  await qdrant.addPoints(coll, [{ id: INDEXING_METADATA_ID, vector: new Array(384).fill(0), payload: {} }]);
}

describe("CompletionRunner", () => {
  it("runs the 7-step sequence and writes both file and chunk markers", async () => {
    const qdrant = new MockQdrantManager();
    await seedMarkerPoint(qdrant, "coll");

    const applier = new EnrichmentApplier(qdrant as any);
    const marker = new EnrichmentMarkerStore(qdrant as any);
    const filePhase = new FilePhase(applier, marker, new InlineEnrichmentExecutor());
    const chunkPhase = new ChunkPhase(applier, new InlineEnrichmentExecutor());
    const backfiller = new EnrichmentBackfiller(applier, qdrant as any, new InlineEnrichmentExecutor());
    const runner = new CompletionRunner({
      filePhase,
      chunkPhase,
      backfiller,
      applier,
      markerStore: marker,
      executor: new InlineEnrichmentExecutor(),
    });

    const ctx = {
      key: "git",
      provider: {
        key: "git",
        buildFileSignals: vi.fn().mockResolvedValue(new Map()),
        buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
        resolveRoot: (p: string) => p,
        fileSignalTransform: undefined,
      } as any,
      effectiveRoot: "/repo",
      ignoreFilter: null,
    };
    const contexts = new Map([[ctx.key, ctx]]);
    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-1", "ts");
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "ts");
    await marker.markRunStart("coll", ["git"], "run-1", "ts");

    const m = await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now() - 1000);
    expect(m.totalDurationMs).toBeGreaterThanOrEqual(0);

    const final = (await marker.read("coll"))!.git as any;
    expect(final.file.status).toBe("completed");
    expect(final.chunk.status).toBe("completed");
  });

  it("preserves the prefetch failure errorMessage in the FINAL file+chunk markers (2nfdm diagnostics)", async () => {
    // markPrefetchFailed writes the cause, but the terminal markFileFinal /
    // markChunkFinal used to OVERWRITE the marker without it — the taxdome
    // git-enrichment failure left `status: failed` with no message anywhere
    // (worker stderr is detached). The final markers must carry the cause.
    const qdrant = new MockQdrantManager();
    await seedMarkerPoint(qdrant, "coll");

    const applier = new EnrichmentApplier(qdrant as any);
    const marker = new EnrichmentMarkerStore(qdrant as any);
    const filePhase = new FilePhase(applier, marker, new InlineEnrichmentExecutor());
    const chunkPhase = new ChunkPhase(applier, new InlineEnrichmentExecutor());
    filePhase.bindChunkPhase(chunkPhase);
    const backfiller = new EnrichmentBackfiller(applier, qdrant as any, new InlineEnrichmentExecutor());
    const runner = new CompletionRunner({
      filePhase,
      chunkPhase,
      backfiller,
      applier,
      markerStore: marker,
      executor: new InlineEnrichmentExecutor(),
    });

    const ctx = {
      key: "git",
      provider: {
        key: "git",
        buildFileSignals: vi.fn().mockRejectedValue(new Error("es-git walk exploded on commit deadbeef")),
        buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
        resolveRoot: (p: string) => p,
        fileSignalTransform: undefined,
      } as any,
      effectiveRoot: "/repo",
      ignoreFilter: null,
    };
    const contexts = new Map([[ctx.key, ctx]]);
    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-err", "ts");
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "ts");
    await marker.markRunStart("coll", ["git"], "run-err", "ts");

    // Drive one streaming batch — the provider's file work rejects and the
    // phase records the prefetch failure.
    const work = filePhase.onBatch(fixturePhysicalCollectionName("coll"), "/repo", [
      { chunk: { metadata: { filePath: "/repo/a.ts" } } } as any,
    ]);
    await Promise.all(work.values());
    expect(filePhase.hasPrefetchFailed("git")).toBe(true);

    await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now() - 1000);

    const final = (await marker.read("coll"))!.git as any;
    expect(final.file.status).toBe("failed");
    expect(final.file.errorMessage).toContain("es-git walk exploded");
    expect(final.chunk.status).toBe("failed");
    expect(final.chunk.errorMessage).toContain("es-git walk exploded");
  });

  it("reports a codegraph run whose every prefetch failed as FAILED health, never healthy (bd tea-rags-mcp-r4z09)", async () => {
    // The taxdome incident: a stale MCP process's worker pools met no daemon for
    // their build, every codegraph.symbols batch failed, and the run still
    // completed. Pins that the loss is not silent — the terminal markers say
    // `failed` with the cause, and the health the status report (and the CLI's
    // `outcome.failed`, via `deriveEnrichmentOutcome`) is built from says so too.
    const qdrant = new MockQdrantManager();
    await seedMarkerPoint(qdrant, "coll");

    const applier = new EnrichmentApplier(qdrant as any);
    const marker = new EnrichmentMarkerStore(qdrant as any);
    const filePhase = new FilePhase(applier, marker, new InlineEnrichmentExecutor());
    const chunkPhase = new ChunkPhase(applier, new InlineEnrichmentExecutor());
    filePhase.bindChunkPhase(chunkPhase);
    const backfiller = new EnrichmentBackfiller(applier, qdrant as any, new InlineEnrichmentExecutor());
    const runner = new CompletionRunner({
      filePhase,
      chunkPhase,
      backfiller,
      applier,
      markerStore: marker,
      executor: new InlineEnrichmentExecutor(),
    });

    const daemonError = "No codegraph daemon is running for this process's build (key b-fc73b71a)";
    const buildChunkSignals = vi.fn().mockResolvedValue(new Map());
    const ctx = {
      key: "codegraph.symbols",
      provider: {
        key: "codegraph.symbols",
        defersChunkEnrichment: true,
        finalizeSignals: vi.fn().mockResolvedValue(new Map()),
        buildChunkSignals,
        buildFileSignals: vi.fn().mockResolvedValue(new Map()),
        streamFileBatch: vi.fn().mockRejectedValue(new Error(daemonError)),
        resolveRoot: (p: string) => p,
      } as any,
      effectiveRoot: "/repo",
      ignoreFilter: null,
    };
    const contexts = new Map([[ctx.key, ctx]]);
    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-stale", "ts");
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "ts");
    await marker.markRunStart("coll", ["codegraph.symbols"], "run-stale", "ts");

    for (const file of ["/repo/a.ts", "/repo/b.ts"]) {
      const items = [
        { chunkId: `c-${file}`, chunk: { metadata: { filePath: file }, startLine: 1, endLine: 5 } } as any,
      ];
      chunkPhase.onBatch(fixturePhysicalCollectionName("coll"), "/repo", items);
      const work = filePhase.onBatch(fixturePhysicalCollectionName("coll"), "/repo", items);
      await Promise.all(work.values());
    }
    expect(filePhase.hasPrefetchFailed("codegraph.symbols")).toBe(true);

    // runStartedAt + runId as the coordinator passes them, so the terminal
    // markers belong to the run the `_run` pointer names.
    await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now() - 1000, undefined, "ts", "run-stale");

    const markers = (await marker.read("coll"))! as EnrichmentMarkerMap;
    const final = (markers.codegraph as any).symbols;
    expect(final.file.status).toBe("failed");
    expect(final.chunk.status).toBe("failed");
    expect(final.file.errorMessage).toContain("No codegraph daemon");
    // The deferred chunk pass never ran over a failed provider.
    expect(buildChunkSignals).not.toHaveBeenCalled();

    const health = mapMarkerToHealth(markers, ["codegraph.symbols"])!;
    expect(health["codegraph.symbols"].file.status).toBe("failed");
    expect(health["codegraph.symbols"].chunk.status).toBe("failed");
    expect(health["codegraph.symbols"].file.message).toContain("No codegraph daemon");
  });

  it("uses unenrichedReader callback for unenrichedChunks counts when provided", async () => {
    const qdrant = new MockQdrantManager();
    await seedMarkerPoint(qdrant, "coll");

    const applier = new EnrichmentApplier(qdrant as any);
    const marker = new EnrichmentMarkerStore(qdrant as any);
    const filePhase = new FilePhase(applier, marker, new InlineEnrichmentExecutor());
    const chunkPhase = new ChunkPhase(applier, new InlineEnrichmentExecutor());
    const backfiller = new EnrichmentBackfiller(applier, qdrant as any, new InlineEnrichmentExecutor());
    const runner = new CompletionRunner({
      filePhase,
      chunkPhase,
      backfiller,
      applier,
      markerStore: marker,
      executor: new InlineEnrichmentExecutor(),
    });

    const ctx = {
      key: "git",
      provider: {
        key: "git",
        buildFileSignals: vi.fn().mockResolvedValue(new Map()),
        buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
        resolveRoot: (p: string) => p,
        fileSignalTransform: undefined,
      } as any,
      effectiveRoot: "/repo",
      ignoreFilter: null,
    };
    const contexts = new Map([[ctx.key, ctx]]);
    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-2", "ts");
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "ts");
    await marker.markRunStart("coll", ["git"], "run-2", "ts");

    const reader = vi.fn(
      async (_coll: PhysicalCollectionName, _provider: EnrichmentProvider, level: "file" | "chunk") =>
        level === "file" ? 3 : 17,
    );

    await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now() - 100, reader);

    const final = (await marker.read("coll"))!.git as any;
    expect(final.file.unenrichedChunks).toBe(3);
    // chunk count > 0 → degraded
    expect(final.chunk.status).toBe("degraded");
    expect(final.chunk.unenrichedChunks).toBe(17);
    expect(reader).toHaveBeenCalledWith("coll", expect.objectContaining({ key: "git" }), "file");
    expect(reader).toHaveBeenCalledWith("coll", expect.objectContaining({ key: "git" }), "chunk");
  });

  it("re-fires chunkPhase.onComplete after backfill produces overlays", async () => {
    const qdrant = new MockQdrantManager();
    await seedMarkerPoint(qdrant, "coll");

    const applier = new EnrichmentApplier(qdrant as any);
    const marker = new EnrichmentMarkerStore(qdrant as any);
    const filePhase = new FilePhase(applier, marker, new InlineEnrichmentExecutor());
    const chunkPhase = new ChunkPhase(applier, new InlineEnrichmentExecutor());
    const backfiller = new EnrichmentBackfiller(applier, qdrant as any, new InlineEnrichmentExecutor());
    const runner = new CompletionRunner({
      filePhase,
      chunkPhase,
      backfiller,
      applier,
      markerStore: marker,
      executor: new InlineEnrichmentExecutor(),
    });

    const ctx = {
      key: "git",
      provider: {
        key: "git",
        // Empty prefetch — applier.getMissedFileChunks() will be non-empty — then
        // a backfill read that finds the file, so the backfill writes an overlay.
        buildFileSignals: vi
          .fn()
          .mockResolvedValueOnce(new Map())
          .mockResolvedValue(new Map([["missed.ts", { commitCount: 1 }]])),
        buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
        resolveRoot: (p: string) => p,
        fileSignalTransform: undefined,
      } as any,
      effectiveRoot: "/repo",
      ignoreFilter: null,
    };
    const contexts = new Map([[ctx.key, ctx]]);

    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-3", "ts");
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "ts");
    await marker.markRunStart("coll", ["git"], "run-3", "ts");

    // Stream a batch for a path that streamFileBatch/buildFileSignals returns no
    // overlay for — populates _missedFileChunks so step 3 (backfill) runs and
    // writes the overlay its own read returns.
    filePhase.onBatch(fixturePhysicalCollectionName("coll"), "/repo", [
      { chunkId: "c-missed", chunk: { metadata: { filePath: "/repo/missed.ts" }, startLine: 1, endLine: 5 } } as any,
    ]);
    await filePhase.drain();

    const cb = vi.fn().mockResolvedValue(undefined);
    chunkPhase.setOnComplete(cb);

    await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now());

    // Backfill wrote an overlay → fireOnComplete invoked once with collectionName.
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith("coll");
  });

  it("does NOT re-fire chunkPhase.onComplete when backfill is skipped", async () => {
    const qdrant = new MockQdrantManager();
    await seedMarkerPoint(qdrant, "coll");

    const applier = new EnrichmentApplier(qdrant as any);
    const marker = new EnrichmentMarkerStore(qdrant as any);
    const filePhase = new FilePhase(applier, marker, new InlineEnrichmentExecutor());
    const chunkPhase = new ChunkPhase(applier, new InlineEnrichmentExecutor());
    const backfiller = new EnrichmentBackfiller(applier, qdrant as any, new InlineEnrichmentExecutor());
    const runner = new CompletionRunner({
      filePhase,
      chunkPhase,
      backfiller,
      applier,
      markerStore: marker,
      executor: new InlineEnrichmentExecutor(),
    });

    const ctx = {
      key: "git",
      provider: {
        key: "git",
        buildFileSignals: vi.fn().mockResolvedValue(new Map()),
        buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
        resolveRoot: (p: string) => p,
        fileSignalTransform: undefined,
      } as any,
      effectiveRoot: "/repo",
      ignoreFilter: null,
    };
    const contexts = new Map([[ctx.key, ctx]]);

    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-4", "ts");
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "ts");
    await marker.markRunStart("coll", ["git"], "run-4", "ts");

    // No onBatch call — _missedFileChunks stays empty, backfill skipped.
    const cb = vi.fn().mockResolvedValue(undefined);
    chunkPhase.setOnComplete(cb);

    await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now());

    // No backfill → no second fire. Callback may have been invoked by streaming
    // (runner.run drains chunkPhase but no chunkWork was queued either), so
    // strict assertion: the post-backfill fire MUST NOT have fired.
    expect(cb).not.toHaveBeenCalled();
  });

  describe("the post-backfill statistics re-fire follows the write, not the miss (bd tea-rags-mcp-pb435)", () => {
    /**
     * Run a completion over `missed.ts`, which every provider's streaming read
     * missed; each provider's backfill read then returns its entry in
     * `backfillReads`. Returns how often the statistics callback fired.
     */
    async function statsFiresAfterBackfill(
      backfillReads: Record<string, Map<string, Record<string, unknown>>>,
      breakOverlayWrites = false,
    ): Promise<{ fires: number; backfillRead: boolean }> {
      const qdrant = new MockQdrantManager();
      await seedMarkerPoint(qdrant, "coll");
      const applier = new EnrichmentApplier(qdrant as any);
      const marker = new EnrichmentMarkerStore(qdrant as any);
      const filePhase = new FilePhase(applier, marker, new InlineEnrichmentExecutor());
      const chunkPhase = new ChunkPhase(applier, new InlineEnrichmentExecutor());
      const runner = new CompletionRunner({
        filePhase,
        chunkPhase,
        backfiller: new EnrichmentBackfiller(applier, qdrant as any, new InlineEnrichmentExecutor()),
        applier,
        markerStore: marker,
        executor: new InlineEnrichmentExecutor(),
      });
      const keys = Object.keys(backfillReads);
      const contexts = new Map(
        keys.map((key) => [
          key,
          {
            key,
            provider: {
              key,
              buildFileSignals: vi.fn().mockResolvedValueOnce(new Map()).mockResolvedValue(backfillReads[key]),
              buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
              resolveRoot: (p: string) => p,
            } as any,
            effectiveRoot: "/repo",
            ignoreFilter: null,
          },
        ]),
      );
      filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-refire", "ts");
      chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "ts");
      await marker.markRunStart("coll", keys, "run-refire", "ts");
      filePhase.onBatch(fixturePhysicalCollectionName("coll"), "/repo", [
        { chunkId: "c-missed", chunk: { metadata: { filePath: "/repo/missed.ts" }, startLine: 1, endLine: 5 } } as any,
      ]);
      await filePhase.drain();
      if (breakOverlayWrites) {
        const write = qdrant.batchSetPayload.bind(qdrant);
        vi.spyOn(qdrant, "batchSetPayload").mockImplementation(async (coll, ops, options) => {
          if (ops.some((op) => op.key === `${keys[0]}.file`)) throw new Error("qdrant blip");
          return write(coll, ops, options);
        });
      }
      const cb = vi.fn().mockResolvedValue(undefined);
      chunkPhase.setOnComplete(cb);

      await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now());

      return {
        fires: cb.mock.calls.length,
        backfillRead: [...contexts.values()].every((ctx) => ctx.provider.buildFileSignals.mock.calls.length === 2),
      };
    }

    it("backfill ran, wrote nothing, no refire", async () => {
      expect(await statsFiresAfterBackfill({ git: new Map() })).toEqual({ fires: 0, backfillRead: true });
    });

    it("re-fires when only one of two providers had something to write", async () => {
      const overlay = new Map([["missed.ts", { commitCount: 1 }]]);
      expect(await statsFiresAfterBackfill({ git: overlay, other: new Map() })).toEqual({
        fires: 1,
        backfillRead: true,
      });
    });

    it("re-fires after a write that failed — part of it may have landed", async () => {
      const overlay = new Map([["missed.ts", { commitCount: 1 }]]);
      expect((await statsFiresAfterBackfill({ git: overlay }, true)).fires).toBe(1);
    });
  });

  it("finalize file pass applies finalizeSignals overlays via applyFinalize", async () => {
    const qdrant = new MockQdrantManager();
    await seedMarkerPoint(qdrant, "coll");

    const applier = new EnrichmentApplier(qdrant as any);
    const marker = new EnrichmentMarkerStore(qdrant as any);
    const filePhase = new FilePhase(applier, marker, new InlineEnrichmentExecutor());
    const chunkPhase = new ChunkPhase(applier, new InlineEnrichmentExecutor());
    const backfiller = new EnrichmentBackfiller(applier, qdrant as any, new InlineEnrichmentExecutor());
    const runner = new CompletionRunner({
      filePhase,
      chunkPhase,
      backfiller,
      applier,
      markerStore: marker,
      executor: new InlineEnrichmentExecutor(),
    });

    const finalizeSignals = vi.fn().mockResolvedValue(new Map([["a.ts", { fanIn: 2 }]]));
    const buildChunkSignals = vi.fn().mockResolvedValue(new Map([["a.ts", new Map([["c1", { fanIn: 1 }]])]]));
    const ctx = {
      key: "codegraph.symbols",
      provider: {
        key: "codegraph.symbols",
        defersChunkEnrichment: true,
        finalizeSignals,
        buildChunkSignals,
        buildFileSignals: vi.fn().mockResolvedValue(new Map()),
        streamFileBatch: vi.fn().mockResolvedValue(new Map()),
        resolveRoot: (p: string) => p,
      } as any,
      effectiveRoot: "/repo",
      ignoreFilter: null,
    };
    const contexts = new Map([[ctx.key, ctx]]);

    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-fin", "ts");
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "ts");
    await marker.markRunStart("coll", ["codegraph.symbols"], "run-fin", "ts");

    // Accumulate a deferred chunkMap (deferred provider — onBatch only accumulates).
    chunkPhase.onBatch(fixturePhysicalCollectionName("coll"), "/repo", [
      { chunkId: "c1", chunk: { metadata: { filePath: "/repo/a.ts" }, startLine: 1, endLine: 10 } } as any,
    ]);

    await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now());

    expect(finalizeSignals).toHaveBeenCalledWith("/repo", expect.objectContaining({ collectionName: "coll" }));
    // file overlay applied via applyFinalizeFile (key codegraph.symbols.file)
    const ops = qdrant.batchSetPayloadCalls.flatMap((c) => c.operations);
    expect(ops.some((op: any) => op.key === "codegraph.symbols.file" && op.payload.fanIn === 2)).toBe(true);
    // deferred chunk pass ran
    expect(buildChunkSignals).toHaveBeenCalled();
    expect(ops.some((op: any) => op.key === "codegraph.symbols.chunk")).toBe(true);
  });

  it("runs the deferred chunk pass for a defersChunkEnrichment provider", async () => {
    const qdrant = new MockQdrantManager();
    await seedMarkerPoint(qdrant, "coll");

    const applier = new EnrichmentApplier(qdrant as any);
    const marker = new EnrichmentMarkerStore(qdrant as any);
    const filePhase = new FilePhase(applier, marker, new InlineEnrichmentExecutor());
    const chunkPhase = new ChunkPhase(applier, new InlineEnrichmentExecutor());
    const backfiller = new EnrichmentBackfiller(applier, qdrant as any, new InlineEnrichmentExecutor());
    const runner = new CompletionRunner({
      filePhase,
      chunkPhase,
      backfiller,
      applier,
      markerStore: marker,
      executor: new InlineEnrichmentExecutor(),
    });

    const buildChunkSignals = vi.fn().mockResolvedValue(new Map([["a.ts", new Map([["c1", { fanIn: 3 }]])]]));
    const ctx = {
      key: "codegraph.symbols",
      provider: {
        key: "codegraph.symbols",
        defersChunkEnrichment: true,
        finalizeSignals: vi.fn().mockResolvedValue(new Map()),
        buildChunkSignals,
        buildFileSignals: vi.fn().mockResolvedValue(new Map()),
        streamFileBatch: vi.fn().mockResolvedValue(new Map()),
        resolveRoot: (p: string) => p,
      } as any,
      effectiveRoot: "/repo",
      ignoreFilter: null,
    };
    const contexts = new Map([[ctx.key, ctx]]);

    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-def", "ts");
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "ts");
    await marker.markRunStart("coll", ["codegraph.symbols"], "run-def", "ts");

    chunkPhase.onBatch(fixturePhysicalCollectionName("coll"), "/repo", [
      { chunkId: "c1", chunk: { metadata: { filePath: "/repo/a.ts" }, startLine: 1, endLine: 10 } } as any,
    ]);

    await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now());

    expect(buildChunkSignals).toHaveBeenCalledWith(
      "/repo",
      expect.any(Map),
      expect.objectContaining({ skipCache: true, collectionName: "coll" }),
    );
    // Dotted provider key is stored NESTED (enrichment.codegraph.symbols.chunk),
    // not as a literal "codegraph.symbols" property.
    const final = ((await marker.read("coll"))!.codegraph as any).symbols;
    expect(final.chunk.status).toBe("completed");
  });

  it("marks file degraded when file-level unenriched remain after finalize", async () => {
    const qdrant = new MockQdrantManager();
    await seedMarkerPoint(qdrant, "coll");

    const applier = new EnrichmentApplier(qdrant as any);
    const marker = new EnrichmentMarkerStore(qdrant as any);
    const filePhase = new FilePhase(applier, marker, new InlineEnrichmentExecutor());
    const chunkPhase = new ChunkPhase(applier, new InlineEnrichmentExecutor());
    const backfiller = new EnrichmentBackfiller(applier, qdrant as any, new InlineEnrichmentExecutor());
    const runner = new CompletionRunner({
      filePhase,
      chunkPhase,
      backfiller,
      applier,
      markerStore: marker,
      executor: new InlineEnrichmentExecutor(),
    });

    const ctx = {
      key: "git",
      provider: {
        key: "git",
        buildFileSignals: vi.fn().mockResolvedValue(new Map()),
        buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
        resolveRoot: (p: string) => p,
        fileSignalTransform: undefined,
      } as any,
      effectiveRoot: "/repo",
      ignoreFilter: null,
    };
    const contexts = new Map([[ctx.key, ctx]]);

    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-deg", "ts");
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "ts");
    await marker.markRunStart("coll", ["git"], "run-deg", "ts");

    const reader = vi.fn(async (_c: PhysicalCollectionName, _provider: EnrichmentProvider, level: "file" | "chunk") =>
      level === "file" ? 2 : 0,
    );
    await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now(), reader);

    const final = (await marker.read("coll"))!.git as any;
    expect(final.file.status).toBe("degraded");
    expect(final.file.unenrichedChunks).toBe(2);
  });

  it("does not include vestigial bulk-prefetch overlap fields in returned metrics", async () => {
    const qdrant = new MockQdrantManager();
    await seedMarkerPoint(qdrant, "coll");

    const applier = new EnrichmentApplier(qdrant as any);
    const marker = new EnrichmentMarkerStore(qdrant as any);
    const filePhase = new FilePhase(applier, marker, new InlineEnrichmentExecutor());
    const chunkPhase = new ChunkPhase(applier, new InlineEnrichmentExecutor());
    const backfiller = new EnrichmentBackfiller(applier, qdrant as any, new InlineEnrichmentExecutor());
    const runner = new CompletionRunner({
      filePhase,
      chunkPhase,
      backfiller,
      applier,
      markerStore: marker,
      executor: new InlineEnrichmentExecutor(),
    });

    const ctx = {
      key: "git",
      provider: {
        key: "git",
        buildFileSignals: vi.fn().mockResolvedValue(new Map()),
        buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
        resolveRoot: (p: string) => p,
        fileSignalTransform: undefined,
      } as any,
      effectiveRoot: "/repo",
      ignoreFilter: null,
    };
    const contexts = new Map([[ctx.key, ctx]]);
    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-overlap", "ts");
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "ts");
    await marker.markRunStart("coll", ["git"], "run-overlap", "ts");

    const metrics = await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now() - 100);

    // Dead fields from the old bulk-prefetch model must not be present
    expect(metrics).not.toHaveProperty("overlapMs");
    expect(metrics).not.toHaveProperty("overlapRatio");
    expect(metrics).not.toHaveProperty("estimatedSavedMs");
    expect(metrics).not.toHaveProperty("gitLogFileCount");
  });

  // bd tea-rags-mcp-weno4 — a failed pass-1 aggregate read must show up in the RUN
  // OUTCOME, not only on stderr.
  //
  // The runner reads the persisted pass-1 slices on the MAIN-thread provider
  // instance and injects them into finalize, because the codegraph worker's own
  // read can hit a daemon that predates the op. When that main-thread read fails
  // the injection is absent, the worker falls back to the read that cannot work,
  // and the znxg8 repair is a no-op — a run that resolves entry calls against a
  // batch-scoped registry while every marker says `completed`. It is a degraded
  // run and has to be reported as one.
  it("marks the file terminal degraded when the pass-1 aggregate read throws", async () => {
    const qdrant = new MockQdrantManager();
    await seedMarkerPoint(qdrant, "coll");

    const applier = new EnrichmentApplier(qdrant as any);
    const marker = new EnrichmentMarkerStore(qdrant as any);
    const filePhase = new FilePhase(applier, marker, new InlineEnrichmentExecutor());
    const chunkPhase = new ChunkPhase(applier, new InlineEnrichmentExecutor());
    const backfiller = new EnrichmentBackfiller(applier, qdrant as any, new InlineEnrichmentExecutor());
    const runner = new CompletionRunner({
      filePhase,
      chunkPhase,
      backfiller,
      applier,
      markerStore: marker,
      executor: new InlineEnrichmentExecutor(),
    });

    const finalizeSignals = vi.fn().mockResolvedValue(new Map());
    const ctx = {
      key: "codegraph.symbols",
      provider: {
        key: "codegraph.symbols",
        buildFileSignals: vi.fn().mockResolvedValue(new Map()),
        buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
        finalizeSignals,
        readPersistedPass1Aggregates: vi.fn().mockRejectedValue(new Error("unknown daemon op: listPass1Aggregates")),
        resolveRoot: (p: string) => p,
        fileSignalTransform: undefined,
      } as any,
      effectiveRoot: "/repo",
      ignoreFilter: null,
    };
    const contexts = new Map([[ctx.key, ctx]]);
    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-weno4", "rb");
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "rb");
    await marker.markRunStart("coll", ["codegraph.symbols"], "run-weno4", "rb");

    const phases = vi.spyOn(pipelineLog, "enrichmentPhase");
    let failures: { provider: string; collection: string; error: string }[];
    try {
      await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now(), async () => 0, "", "run-weno4");
      // Snapshot before restoring — mockRestore also clears `mock.calls`.
      failures = phases.mock.calls
        .filter(([name]) => name === "PASS1_AGGREGATE_READ_FAILED")
        .map(([, payload]) => payload as { provider: string; collection: string; error: string });
    } finally {
      phases.mockRestore();
    }

    // The run continues — a store we cannot read is not a reason to abort it.
    expect(finalizeSignals).toHaveBeenCalledTimes(1);
    // …and it says so where the outcome is read, not only on stderr. A dotted
    // provider key is stored NESTED (`enrichment.codegraph.symbols`).
    const final = ((await marker.read("coll"))!.codegraph as any).symbols;
    expect(final.file.status).toBe("degraded");
    expect(failures).toHaveLength(1);
    expect(failures[0].provider).toBe("codegraph.symbols");
    expect(failures[0].collection).toBe("coll");
    expect(failures[0].error).toContain("unknown daemon op");
  });

  // The failure is per RUN. A runner instance outlives the run (the coordinator
  // holds one), so run 1's broken read must not keep run 2 degraded.
  it("does not carry a pass-1 aggregate read failure into the next run", async () => {
    const qdrant = new MockQdrantManager();
    await seedMarkerPoint(qdrant, "coll");

    const applier = new EnrichmentApplier(qdrant as any);
    const marker = new EnrichmentMarkerStore(qdrant as any);
    const filePhase = new FilePhase(applier, marker, new InlineEnrichmentExecutor());
    const chunkPhase = new ChunkPhase(applier, new InlineEnrichmentExecutor());
    const backfiller = new EnrichmentBackfiller(applier, qdrant as any, new InlineEnrichmentExecutor());
    const runner = new CompletionRunner({
      filePhase,
      chunkPhase,
      backfiller,
      applier,
      markerStore: marker,
      executor: new InlineEnrichmentExecutor(),
    });

    const readPersistedPass1Aggregates = vi
      .fn()
      .mockRejectedValueOnce(new Error("unknown daemon op: listPass1Aggregates"))
      .mockResolvedValue([]);
    const ctx = {
      key: "codegraph.symbols",
      provider: {
        key: "codegraph.symbols",
        buildFileSignals: vi.fn().mockResolvedValue(new Map()),
        buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
        finalizeSignals: vi.fn().mockResolvedValue(new Map()),
        readPersistedPass1Aggregates,
        resolveRoot: (p: string) => p,
        fileSignalTransform: undefined,
      } as any,
      effectiveRoot: "/repo",
      ignoreFilter: null,
    };
    const contexts = new Map([[ctx.key, ctx]]);

    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-1", "rb");
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "rb");
    await marker.markRunStart("coll", ["codegraph.symbols"], "run-1", "rb");
    await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now(), async () => 0, "", "run-1");
    expect(((await marker.read("coll"))!.codegraph as any).symbols.file.status).toBe("degraded");

    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-2", "rb");
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "rb");
    await marker.markRunStart("coll", ["codegraph.symbols"], "run-2", "rb");
    await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now(), async () => 0, "", "run-2");

    expect(((await marker.read("coll"))!.codegraph as any).symbols.file.status).toBe("completed");
  });

  // bd tea-rags-mcp-21sr5 — a provider's finalizeSignals is its run-end seam:
  // git closes its blame pool and drops the run's blame single-flight there. The
  // out-of-window backfill blames on that pool, so the provider's finalize must
  // wait for ITS OWN backfill. Another provider's finalize (codegraph) must still
  // overlap the backfill — that overlap is the whole point of step 2‖3.
  it("finalizes a provider only after its own backfill settled, still overlapping other providers' finalize", async () => {
    const qdrant = new MockQdrantManager();
    await seedMarkerPoint(qdrant, "coll");

    const applier = new EnrichmentApplier(qdrant as any);
    const marker = new EnrichmentMarkerStore(qdrant as any);
    const filePhase = new FilePhase(applier, marker, new InlineEnrichmentExecutor());
    const chunkPhase = new ChunkPhase(applier, new InlineEnrichmentExecutor());
    const backfiller = new EnrichmentBackfiller(applier, qdrant as any, new InlineEnrichmentExecutor());
    const runner = new CompletionRunner({
      filePhase,
      chunkPhase,
      backfiller,
      applier,
      markerStore: marker,
      executor: new InlineEnrichmentExecutor(),
    });

    let backfillInFlight = false;
    let releaseBackfill!: () => void;
    const backfillGate = new Promise<void>((resolve) => (releaseBackfill = resolve));
    // Streaming goes through streamFileBatch; buildFileSignals is the backfill's
    // whole-set read only.
    const gitBuildFileSignals = vi.fn(async (_root: string, _options?: { paths?: string[] }) => {
      backfillInFlight = true;
      await backfillGate;
      backfillInFlight = false;
      return new Map();
    });
    const gitFinalizeSawBackfillInFlight: boolean[] = [];
    const codegraphFinalizeSawBackfillInFlight: boolean[] = [];
    const gitCtx = {
      key: "git",
      provider: {
        key: "git",
        buildFileSignals: gitBuildFileSignals,
        streamFileBatch: vi.fn().mockResolvedValue(new Map()),
        buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
        finalizeSignals: vi.fn(async () => {
          gitFinalizeSawBackfillInFlight.push(backfillInFlight);
          return new Map();
        }),
        resolveRoot: (p: string) => p,
        fileSignalTransform: undefined,
      } as any,
      effectiveRoot: "/repo",
      ignoreFilter: null,
    };
    const codegraphCtx = {
      key: "codegraph.symbols",
      provider: {
        key: "codegraph.symbols",
        defersChunkEnrichment: true,
        buildFileSignals: vi.fn().mockResolvedValue(new Map()),
        streamFileBatch: vi.fn().mockResolvedValue(new Map()),
        buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
        finalizeSignals: vi.fn(async () => {
          codegraphFinalizeSawBackfillInFlight.push(backfillInFlight);
          // The git backfill can only settle once codegraph's finalize ran:
          // a runner that serializes backfill before every finalize deadlocks
          // here instead of passing.
          releaseBackfill();
          return new Map();
        }),
        resolveRoot: (p: string) => p,
      } as any,
      effectiveRoot: "/repo",
      ignoreFilter: null,
    };
    // git registered first, as in production.
    const contexts = new Map<string, any>([
      [gitCtx.key, gitCtx],
      [codegraphCtx.key, codegraphCtx],
    ]);

    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-21sr5", "ts");
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "ts");
    await marker.markRunStart("coll", ["git", "codegraph.symbols"], "run-21sr5", "ts");

    // A streamed chunk whose file got no overlay — the out-of-window miss the
    // backfill re-enriches.
    filePhase.onBatch(fixturePhysicalCollectionName("coll"), "/repo", [
      { chunkId: "c-missed", chunk: { metadata: { filePath: "/repo/missed.ts" }, startLine: 1, endLine: 5 } } as any,
    ]);
    await filePhase.drain();

    await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now());

    expect(gitBuildFileSignals).toHaveBeenCalledWith("/repo", expect.objectContaining({ paths: ["missed.ts"] }));
    expect(codegraphFinalizeSawBackfillInFlight).toEqual([true]);
    expect(gitFinalizeSawBackfillInFlight).toEqual([false]);
  });

  // A `--languages typescript` recompute on taxdome read 9,184 Ruby slices on the
  // main thread and cloned them into the TypeScript worker. The read has to know
  // the run's restriction; an unrestricted run hands the provider an empty list.
  it("hands the provider's pass-1 aggregate read the run's language restriction", async () => {
    const qdrant = new MockQdrantManager();
    await seedMarkerPoint(qdrant, "coll");

    const applier = new EnrichmentApplier(qdrant as any);
    const marker = new EnrichmentMarkerStore(qdrant as any);
    const filePhase = new FilePhase(applier, marker, new InlineEnrichmentExecutor());
    const chunkPhase = new ChunkPhase(applier, new InlineEnrichmentExecutor());
    const backfiller = new EnrichmentBackfiller(applier, qdrant as any, new InlineEnrichmentExecutor());
    const runner = new CompletionRunner({
      filePhase,
      chunkPhase,
      backfiller,
      applier,
      markerStore: marker,
      executor: new InlineEnrichmentExecutor(),
    });

    const readPersistedPass1Aggregates = vi.fn().mockResolvedValue([]);
    const ctx = {
      key: "codegraph.symbols",
      provider: {
        key: "codegraph.symbols",
        buildFileSignals: vi.fn().mockResolvedValue(new Map()),
        buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
        finalizeSignals: vi.fn().mockResolvedValue(new Map()),
        readPersistedPass1Aggregates,
        resolveRoot: (p: string) => p,
        fileSignalTransform: undefined,
      } as any,
      effectiveRoot: "/repo",
      ignoreFilter: null,
    };
    const contexts = new Map([[ctx.key, ctx]]);

    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-ts", "ts", false, undefined, "wholeCorpus", [
      "typescript",
    ]);
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "ts");
    await marker.markRunStart("coll", ["codegraph.symbols"], "run-ts", "ts");
    await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now(), async () => 0, "", "run-ts");
    expect(readPersistedPass1Aggregates).toHaveBeenLastCalledWith("coll", ["typescript"]);

    filePhase.init(contexts, fixturePhysicalCollectionName("coll"), "run-all", "ts");
    chunkPhase.init(contexts, fixturePhysicalCollectionName("coll"), "ts");
    await marker.markRunStart("coll", ["codegraph.symbols"], "run-all", "ts");
    await runner.run(fixturePhysicalCollectionName("coll"), contexts, Date.now(), async () => 0, "", "run-all");
    expect(readPersistedPass1Aggregates).toHaveBeenLastCalledWith("coll", []);
  });
});
