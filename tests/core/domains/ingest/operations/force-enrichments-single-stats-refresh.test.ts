/**
 * `--force-enrichments` computes the collection statistics ONCE, at the end
 * (bd tea-rags-mcp-pb435).
 *
 * A refresh is a full collection scroll. On taxdome 2026-12-28 the sync leg's
 * run fired it from its completion (51 s of the 79 s the recompute then waited
 * for that leg), and the operation threw the result away: it refreshes the
 * statistics itself once the recompute is done. Pinned through the wired
 * facade:
 * - neither the sync leg's run nor the recompute's fires the stats callback;
 *   the operation's own refresh is the only one, and it comes last;
 * - a recompute that throws still leaves refreshed statistics;
 * - a plain incremental keeps firing its callback.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  cleanupTempDir,
  createTempTestDir,
  createTestFile,
  defaultTestConfig,
  defaultTrajectoryConfig,
  MockEmbeddingProvider,
  MockQdrantManager,
} from "../__helpers__/test-helpers.js";
import { warmChunkerPoolFactory } from "../__helpers__/warm-chunker-pool.js";
import { IngestFacade } from "../../../../../src/core/api/index.js";
import { IndexingOps } from "../../../../../src/core/api/internal/ops/indexing-ops.js";
import type { EnrichmentProvider } from "../../../../../src/core/contracts/types/provider.js";
import { CompletionRunner } from "../../../../../src/core/domains/ingest/pipeline/enrichment/completion-runner.js";
import { EnrichmentCoordinator } from "../../../../../src/core/domains/ingest/pipeline/enrichment/coordinator.js";

vi.mock("tree-sitter", () => ({
  default: class MockParser {
    setLanguage() {}
    parse() {
      return {
        rootNode: {
          type: "program",
          startPosition: { row: 0, column: 0 },
          endPosition: { row: 0, column: 0 },
          children: [],
          text: "",
          namedChildren: [],
        },
      };
    }
  },
}));
vi.mock("tree-sitter-bash", () => ({ default: {} }));
vi.mock("tree-sitter-go", () => ({ default: {} }));
vi.mock("tree-sitter-java", () => ({ default: {} }));
vi.mock("tree-sitter-javascript", () => ({ default: {} }));
vi.mock("tree-sitter-python", () => ({ default: {} }));
vi.mock("tree-sitter-ruby", () => ({ default: {} }));
vi.mock("tree-sitter-rust", () => ({ default: {} }));
vi.mock("tree-sitter-typescript", () => ({ default: { typescript: {}, tsx: {} } }));

const originalRecomputeEnrichments = EnrichmentCoordinator.prototype.recomputeEnrichments;

/** `RECOMPUTE` / `RECOMPUTE_DONE` around the recompute leg, `STATS` per statistics refresh. */
const events: string[] = [];

function provider(key: string, extra: Partial<EnrichmentProvider> = {}): EnrichmentProvider {
  return {
    key,
    signals: [],
    derivedSignals: [],
    filters: [],
    presets: [],
    resolveRoot: (p: string) => p,
    buildFileSignals: vi.fn().mockResolvedValue(new Map()),
    buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
    ...extra,
  };
}

function sourceOf(name: string): string {
  return Array.from({ length: 60 }, (_, i) => `export const ${name}Value${i} = ${i};`).join("\n");
}

describe("--force-enrichments — one statistics refresh per operation (bd tea-rags-mcp-pb435)", () => {
  let ingest: IngestFacade;
  let tempDir: string;
  let codebaseDir: string;
  let git: EnrichmentProvider;

  beforeEach(async () => {
    ({ tempDir, codebaseDir } = await createTempTestDir());
    vi.spyOn(IndexingOps.prototype, "refreshStatsByCollection").mockImplementation(async () => {
      events.push("STATS");
      return Promise.resolve();
    });
    git = provider("git");
    ingest = new IngestFacade({
      qdrant: new MockQdrantManager() as never,
      embeddings: new MockEmbeddingProvider(),
      config: { ...defaultTestConfig(), enableGitMetadata: true, supportedExtensions: [".ts"] },
      trajectoryConfig: defaultTrajectoryConfig(),
      createChunkerPool: warmChunkerPoolFactory,
      statsCache: { load: () => null, save: () => undefined, lastWrittenAt: () => undefined },
      allPayloadSignals: [],
      enrichmentProviders: [
        git,
        provider("codegraph.symbols", {
          defersChunkEnrichment: true,
          streamFileBatch: vi.fn().mockResolvedValue(new Map()),
          finalizeSignals: vi.fn().mockResolvedValue(new Map()),
        }),
      ],
    } as never);
    await createTestFile(codebaseDir, "app.ts", sourceOf("app"));
    await createTestFile(codebaseDir, "util.ts", sourceOf("util"));
    await ingest.indexCodebase(codebaseDir);
    await ingest.whenEnrichmentComplete();
    events.length = 0;
    await createTestFile(codebaseDir, "util.ts", sourceOf("changed"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupTempDir(tempDir);
  });

  function markRecomputeBoundaries(): void {
    vi.spyOn(EnrichmentCoordinator.prototype, "recomputeEnrichments").mockImplementation(async function (
      this: EnrichmentCoordinator,
      ...args: Parameters<EnrichmentCoordinator["recomputeEnrichments"]>
    ) {
      events.push("RECOMPUTE");
      const metrics = await originalRecomputeEnrichments.apply(this, args);
      events.push("RECOMPUTE_DONE");
      return metrics;
    });
  }

  it.each([["codegraph"], ["git"], ["all"]])(
    "refreshes the statistics once, after the recompute (selector %s)",
    async (selector) => {
      markRecomputeBoundaries();

      await ingest.indexCodebase(codebaseDir, { forceEnrichments: [selector] });
      await ingest.whenEnrichmentComplete();

      expect(events).toEqual(["RECOMPUTE", "RECOMPUTE_DONE", "STATS"]);
    },
  );

  it("refreshes the statistics when the recompute throws", async () => {
    vi.spyOn(EnrichmentCoordinator.prototype, "recomputeEnrichments").mockImplementation(async () => {
      events.push("RECOMPUTE");
      return Promise.reject(new Error("scroll failed"));
    });

    await expect(ingest.indexCodebase(codebaseDir, { forceEnrichments: ["codegraph"] })).rejects.toThrow(
      "scroll failed",
    );

    expect(events).toEqual(["RECOMPUTE", "STATS"]);
  });

  it("refreshes after the sync leg settled when the recompute matches no provider", async () => {
    vi.mocked(git.buildChunkSignals).mockImplementation(async () => {
      await new Promise((settle) => setTimeout(settle, 100));
      events.push("CHUNKS");
      return new Map();
    });
    // The facade rejects such a selection, so it is swapped in behind it.
    vi.spyOn(EnrichmentCoordinator.prototype, "recomputeEnrichments").mockImplementation(async function (
      this: EnrichmentCoordinator,
      collection,
      root,
    ) {
      return originalRecomputeEnrichments.call(this, collection, root, ["nothing"], undefined, new Set());
    });

    await ingest.indexCodebase(codebaseDir, { forceEnrichments: ["codegraph"] });

    expect(events).toEqual(["CHUNKS", "STATS"]);
  });

  it("refreshes after the chunk writes of a completion that threw before draining them", async () => {
    vi.mocked(git.buildChunkSignals).mockImplementation(async () => {
      await new Promise((settle) => setTimeout(settle, 100));
      events.push("CHUNKS");
      return new Map();
    });
    vi.spyOn(CompletionRunner.prototype, "run").mockRejectedValue(new Error("finalize failed"));

    await expect(ingest.indexCodebase(codebaseDir, { forceEnrichments: ["git"] })).rejects.toThrow("finalize failed");

    expect(events).toContain("CHUNKS");
    expect(events.filter((event) => event === "STATS")).toHaveLength(1);
    expect(events.at(-1)).toBe("STATS");
    await new Promise((settle) => setTimeout(settle, 200));
    expect(events.at(-1)).toBe("STATS");
  });

  it("leaves a plain incremental alone — its run still fires the callback beside the run's own refresh", async () => {
    await ingest.indexCodebase(codebaseDir);
    await ingest.whenEnrichmentComplete();

    expect(events).toEqual(["STATS", "STATS"]);
  });
});
