/**
 * A children-only run of a docs sub-collection refreshes the PARENT's doc
 * references without indexing main (bd tea-rags-mcp-j4osh).
 *
 * A docs child usually runs with codegraph off, so the parent's doc-reference
 * hook covers its markdown — but only main's own run reached that hook, and a
 * `--collection <docs child>` run never runs main. The refresh asks the same
 * seam main's run ends with — `EnrichmentProvider#completeCollection` — over
 * main's STORED snapshot hashes (main is not re-scanned) plus the docs-child
 * files, and writes nothing to main's Qdrant collection.
 */

import { realpathSync } from "node:fs";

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
import type { IndexCollectionRun } from "../../../../../src/core/contracts/types/collection-run.js";
import type { EnrichmentExecutor } from "../../../../../src/core/contracts/types/enrichment-executor.js";
import type {
  EnrichmentCollectionCompletionOptions,
  EnrichmentProvider,
} from "../../../../../src/core/contracts/types/provider.js";
import { resolveCollectionName } from "../../../../../src/core/primitives/ids/index.js";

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

const GRAPH_KEY = "codegraph.symbols";

/** Every collection completion the graph provider was asked, with its options. */
const completions: { root: string; options: EnrichmentCollectionCompletionOptions }[] = [];

function baseProvider(key: string): EnrichmentProvider {
  return {
    key,
    signals: [],
    derivedSignals: [],
    filters: [],
    presets: [],
    resolveRoot: (p: string) => p,
    buildFileSignals: vi.fn().mockResolvedValue(new Map()),
    buildChunkSignals: vi.fn().mockResolvedValue(new Map()),
  };
}

function graphProvider(): EnrichmentProvider {
  return {
    ...baseProvider(GRAPH_KEY),
    streamFileBatch: vi.fn().mockResolvedValue(new Map()),
    finalizeSignals: vi.fn().mockResolvedValue(new Map()),
    completeCollection: vi.fn(async (root: string, options: EnrichmentCollectionCompletionOptions) => {
      completions.push({ root, options });
    }),
  };
}

function executor(): EnrichmentExecutor {
  return {
    runFileBatch: vi.fn().mockResolvedValue(new Map()),
    runFileSignalsRecovery: vi.fn().mockResolvedValue(new Map()),
    runChunkBatch: vi.fn().mockResolvedValue(new Map()),
    runFinalize: vi.fn().mockResolvedValue(new Map()),
    releaseRun: vi.fn().mockResolvedValue(undefined),
    shutdown: vi.fn().mockResolvedValue(undefined),
  };
}

function sourceOf(name: string): string {
  return Array.from({ length: 60 }, (_, i) => `export const ${name}Value${i} = ${i};`).join("\n");
}

describe("IngestFacade#refreshSubCollectionDocReferences (bd tea-rags-mcp-j4osh)", () => {
  let ingest: IngestFacade;
  let qdrant: MockQdrantManager;
  let embeddings: MockEmbeddingProvider;
  let tempDir: string;
  let codebaseDir: string;

  function mainRun(subCollectionDocFiles: string[]): IndexCollectionRun {
    return {
      // Main's alias is the hash of the CANONICAL root, as the project run names it.
      targetCollection: resolveCollectionName(realpathSync(codebaseDir)),
      route: { kind: "remainder", childScopes: [{ include: ["docs/**"], exclude: [] }] },
      subCollectionDocFiles,
    };
  }

  beforeEach(async () => {
    completions.length = 0;
    ({ tempDir, codebaseDir } = await createTempTestDir());
    qdrant = new MockQdrantManager();
    embeddings = new MockEmbeddingProvider();
    ingest = new IngestFacade({
      qdrant: qdrant as never,
      embeddings,
      config: { ...defaultTestConfig(), supportedExtensions: [".ts"] },
      trajectoryConfig: defaultTrajectoryConfig(),
      createChunkerPool: warmChunkerPoolFactory,
      enrichmentProviders: [baseProvider("vcs"), graphProvider()],
      enrichmentExecutor: executor(),
    } as never);
    await createTestFile(codebaseDir, "app.ts", sourceOf("app"));
    await createTestFile(codebaseDir, "util.ts", sourceOf("util"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupTempDir(tempDir);
  });

  it("completes main's collection over its stored snapshot hashes plus the docs-child files", async () => {
    await ingest.indexCodebase(codebaseDir);
    await ingest.whenEnrichmentComplete();
    const indexRunCompletion = completions.at(-1);
    completions.length = 0;

    const outcome = await ingest.refreshSubCollectionDocReferences(codebaseDir, mainRun(["docs/guide.md"]));

    expect(outcome).toEqual({ status: "refreshed" });
    expect(completions).toHaveLength(1);
    const [{ root, options }] = completions;
    expect(root).toBe(indexRunCompletion?.root);
    expect(options.collectionName).toBe(indexRunCompletion?.options.collectionName);
    expect(options.subCollectionDocFiles).toEqual(["docs/guide.md"]);
    // The snapshot's hashes are the ones main's run stamped: the same files, the same values.
    expect(options.fileContentHashes).toEqual(indexRunCompletion?.options.fileContentHashes);
    expect([...(options.fileContentHashes?.keys() ?? [])].sort()).toEqual(["app.ts", "util.ts"]);
    expect(options.fileContentHashesComplete).toBe(true);
    expect(options).not.toHaveProperty("runCoversCorpus");
  });

  it("reads the STORED snapshot: a main file edited since main's run keeps its indexed hash", async () => {
    await ingest.indexCodebase(codebaseDir);
    await ingest.whenEnrichmentComplete();
    const stamped = completions.at(-1)?.options.fileContentHashes?.get("util.ts");
    completions.length = 0;
    await createTestFile(codebaseDir, "util.ts", sourceOf("edited"));

    await ingest.refreshSubCollectionDocReferences(codebaseDir, mainRun(["docs/guide.md"]));

    expect(stamped).toBeDefined();
    expect(completions[0].options.fileContentHashes?.get("util.ts")).toBe(stamped);
  });

  it("embeds nothing and writes no point or payload to main's collection", async () => {
    await ingest.indexCodebase(codebaseDir);
    await ingest.whenEnrichmentComplete();
    const embed = vi.spyOn(embeddings, "embedBatch");
    const embedOne = vi.spyOn(embeddings, "embed");
    const writes = [
      vi.spyOn(qdrant, "addPoints"),
      vi.spyOn(qdrant, "addPointsOptimized"),
      vi.spyOn(qdrant, "addPointsWithSparse"),
      vi.spyOn(qdrant, "addPointsWithSparseOptimized"),
      vi.spyOn(qdrant, "setPayload"),
      vi.spyOn(qdrant, "batchSetPayload"),
      vi.spyOn(qdrant, "deletePoints"),
      vi.spyOn(qdrant, "deletePointsByPaths"),
      vi.spyOn(qdrant, "deletePointsByFilter"),
    ];

    await ingest.refreshSubCollectionDocReferences(codebaseDir, mainRun(["docs/guide.md"]));

    expect(embed).not.toHaveBeenCalled();
    expect(embedOne).not.toHaveBeenCalled();
    for (const write of writes) expect(write).not.toHaveBeenCalled();
  });

  it("main not indexed → skipped, no completion asked", async () => {
    const outcome = await ingest.refreshSubCollectionDocReferences(codebaseDir, mainRun(["docs/guide.md"]));

    expect(outcome).toEqual({ status: "skipped", reason: "notIndexed" });
    expect(completions).toHaveLength(0);
  });

  it("holds the codegraph daemon keep-alive around the completion and releases it", async () => {
    const events: string[] = [];
    const guarded = new IngestFacade({
      qdrant: qdrant as never,
      embeddings,
      config: { ...defaultTestConfig(), supportedExtensions: [".ts"] },
      trajectoryConfig: defaultTrajectoryConfig(),
      createChunkerPool: warmChunkerPoolFactory,
      enrichmentProviders: [baseProvider("vcs"), graphProvider()],
      enrichmentExecutor: executor(),
      indexRunDaemonGuard: {
        begin: async () => {
          events.push("begin");
          return async () => {
            events.push("release");
          };
        },
      },
    } as never);
    await guarded.indexCodebase(codebaseDir);
    await guarded.whenEnrichmentComplete();
    events.length = 0;
    completions.length = 0;

    await guarded.refreshSubCollectionDocReferences(codebaseDir, mainRun(["docs/guide.md"]));

    expect(completions).toHaveLength(1);
    expect(events).toEqual(["begin", "release"]);
  });

  it("the docs-child list does not leak into main's next unrouted run", async () => {
    await ingest.indexCodebase(codebaseDir);
    await ingest.whenEnrichmentComplete();
    await ingest.refreshSubCollectionDocReferences(codebaseDir, mainRun(["docs/guide.md"]));
    completions.length = 0;

    await ingest.indexCodebase(codebaseDir);
    await ingest.whenEnrichmentComplete();

    expect(completions.at(-1)?.options).not.toHaveProperty("subCollectionDocFiles");
  });
});
