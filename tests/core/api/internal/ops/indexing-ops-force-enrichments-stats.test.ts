/**
 * IndexingOps — the statistics refresh a `--force-enrichments` operation owes
 * (bd tea-rags-mcp-pb435). Its enrichment runs fire no stats callback, so the
 * operation must refresh on EVERY way out, after the runs it started settled.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { IndexingOps, type IndexingOpsDeps } from "../../../../../src/core/api/internal/ops/indexing-ops.js";
import type { ChangeStats } from "../../../../../src/core/types.js";

const changeStats: ChangeStats = {
  filesAdded: 0,
  filesModified: 1,
  filesDeleted: 0,
  filesNewlyIgnored: 0,
  filesNewlyUnignored: 0,
  filesRetried: 0,
  chunksAdded: 1,
  chunksDeleted: 0,
  durationMs: 5,
  status: "completed",
};
const RECORDED_KEYS = ["language", "git.file.commitCount"];

describe("IndexingOps — statistics refresh of --force-enrichments", () => {
  let order: string[];
  let savedKeys: (string[] | undefined)[];
  let reindexChanges: ReturnType<typeof vi.fn>;
  let recomputeEnrichments: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    order = [];
    savedKeys = [];
    reindexChanges = vi.fn().mockResolvedValue(changeStats);
    recomputeEnrichments = vi.fn().mockResolvedValue(undefined);
  });

  function ops(): IndexingOps {
    // Bound per instance: the collection release a finished test left behind
    // must not log into the next test's order.
    const events = order;
    return new IndexingOps({
      qdrant: {
        collectionExists: vi.fn().mockResolvedValue(true),
        aliases: { listAliases: vi.fn().mockResolvedValue([]) },
        getPoint: vi.fn().mockResolvedValue(null),
        getPointOrThrow: vi.fn().mockResolvedValue(null),
        client: { scroll: vi.fn().mockResolvedValue({ points: [], next_page_offset: null }) },
      },
      embeddings: { embed: vi.fn().mockResolvedValue([0]), resolveModelInfo: vi.fn().mockResolvedValue(undefined) },
      config: { chunkSize: 1000, userSetChunkSize: false },
      indexing: { indexCodebase: vi.fn() },
      reindex: { reindexChanges },
      enrichment: {
        setEnrichmentProgress: vi.fn(),
        whenComplete: vi.fn().mockResolvedValue(undefined),
        whenCompletionsSettled: vi.fn(async () => {
          await new Promise((settle) => setImmediate(settle));
          events.push("settled");
        }),
        runRecovery: vi.fn().mockResolvedValue(undefined),
        recomputeEnrichments,
      },
      snapshotDir: "/tmp/snap",
      statsCache: {
        load: () => ({ payloadFieldKeys: RECORDED_KEYS }),
        save: (_name: string, _stats: unknown, keys?: string[]) => {
          events.push("stats");
          savedKeys.push(keys);
        },
      },
      allPayloadSignals: [{ key: "language", type: "string", description: "lang" }],
      statsAccumulators: [],
    } as unknown as IndexingOpsDeps);
  }

  it.each([
    ["the recompute throws", () => recomputeEnrichments.mockRejectedValue(new Error("boom"))],
    ["the sync leg throws after its run started", () => reindexChanges.mockRejectedValue(new Error("boom"))],
  ])("refreshes after the runs settled when %s, and rethrows", async (_case, fail) => {
    fail();

    await expect(ops().run("/repo", { forceEnrichments: ["git"] })).rejects.toThrow("boom");

    expect(order.slice(0, 2)).toEqual(["settled", "stats"]);
    expect(order.filter((event) => event === "stats")).toHaveLength(1);
  });

  it("keeps the recorded payload field keys after a failure, so the drift the recompute was to repair stays reported", async () => {
    recomputeEnrichments.mockRejectedValue(new Error("boom"));

    await expect(ops().run("/repo", { forceEnrichments: ["git"] })).rejects.toThrow("boom");

    expect(savedKeys).toEqual([RECORDED_KEYS]);
  });

  it("adds the refresh to the step durations the recompute reported", async () => {
    recomputeEnrichments.mockResolvedValue({ matchedFiles: 0, stepDurationsMs: { recomputeScroll: 7 } });

    const stats = await ops().run("/repo", { forceEnrichments: ["git"] });

    expect(stats.enrichmentMetrics?.stepDurationsMs).toEqual({ recomputeScroll: 7, statsRefresh: expect.any(Number) });
  });
});
