import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EmbeddingProvider } from "../../../src/core/adapters/embeddings/base.js";
import type { QdrantManager } from "../../../src/core/adapters/qdrant/client.js";
import {
  createApp,
  type AppDeps,
  type ExploreFacade,
  type IngestFacade,
  type ProjectRegistryOps,
} from "../../../src/core/api/index.js";
import type { Reranker } from "../../../src/core/domains/explore/reranker.js";
import type { IndexDriftReport, IndexDriftReporter } from "../../../src/core/domains/maintenance/drift/index.js";
import { ConfigValueInvalidError } from "../../../src/core/primitives/errors/index.js";

// ---------------------------------------------------------------------------
// Mock factories
// ---------------------------------------------------------------------------

function createMockQdrant(): QdrantManager {
  return {
    createCollection: vi.fn().mockResolvedValue(undefined),
    listCollections: vi.fn().mockResolvedValue(["col1", "col2"]),
    getCollectionInfo: vi.fn().mockResolvedValue({
      name: "test",
      vectorSize: 384,
      pointsCount: 42,
      distance: "Cosine",
      hybridEnabled: false,
    }),
    deleteCollection: vi.fn().mockResolvedValue(undefined),
    collectionExists: vi.fn().mockResolvedValue(true),
    deletePoints: vi.fn().mockResolvedValue(undefined),
    addPoints: vi.fn().mockResolvedValue(undefined),
    addPointsWithSparse: vi.fn().mockResolvedValue(undefined),
  } as unknown as QdrantManager;
}

function createMockEmbeddings(dimensions = 384): EmbeddingProvider {
  return {
    getDimensions: vi.fn().mockReturnValue(dimensions),
    getModel: vi.fn().mockReturnValue("test-model"),
    embed: vi.fn().mockResolvedValue({ embedding: new Array(dimensions).fill(0) }),
    embedBatch: vi.fn().mockResolvedValue([{ embedding: new Array(dimensions).fill(0) }]),
  } as unknown as EmbeddingProvider;
}

function createMockExploreFacade(): ExploreFacade {
  return {
    semanticSearch: vi.fn().mockResolvedValue({ results: [], driftWarning: null }),
    hybridSearch: vi.fn().mockResolvedValue({ results: [], driftWarning: null }),
    rankChunks: vi.fn().mockResolvedValue({ results: [], driftWarning: null }),
    searchCode: vi.fn().mockResolvedValue({ results: [], driftWarning: null }),
    findSimilar: vi.fn().mockResolvedValue({ results: [], driftWarning: null }),
    findSymbol: vi.fn().mockResolvedValue({ results: [], driftWarning: null }),
    getIndexMetrics: vi.fn().mockResolvedValue({ total: 0, byLanguage: {}, byType: {}, signals: {} }),
  } as unknown as ExploreFacade;
}

function createMockIngestFacade(): IngestFacade {
  return {
    indexCodebase: vi.fn().mockResolvedValue({ totalFiles: 10, totalChunks: 50 }),
    reindexChanges: vi.fn().mockResolvedValue({ added: 1, updated: 2, deleted: 0 }),
    getIndexStatus: vi.fn().mockResolvedValue({ indexed: true, collectionName: "test" }),
    clearIndex: vi.fn().mockResolvedValue(undefined),
  } as unknown as IngestFacade;
}

function createMockReranker(): Reranker {
  return {
    getDescriptorInfo: vi.fn().mockReturnValue([
      { name: "recency", description: "How recently the code was modified" },
      { name: "stability", description: "How stable the code is" },
    ]),
    getPresetNames: vi.fn().mockImplementation((tool: string) => {
      if (tool === "rank_chunks") return ["relevance", "techDebt"];
      return ["relevance", "recent", "stable"];
    }),
    getPresetDetails: vi.fn().mockImplementation((tool: string) => {
      const names = tool === "rank_chunks" ? ["relevance", "techDebt"] : ["relevance", "recent", "stable"];
      return names.map((name) => ({
        name,
        description: `${name} preset`,
        weights: ["similarity"],
        tools: [tool],
      }));
    }),
    getPayloadSignals: vi
      .fn()
      .mockReturnValue([{ key: "git.file.ageDays", type: "number", description: "Days since last modification" }]),
  } as unknown as Reranker;
}

function createMockDriftReporter(): IndexDriftReporter {
  return {
    checkAndConsume: vi.fn().mockResolvedValue(null),
    checkAndConsumeByCollectionName: vi.fn().mockReturnValue(null),
    checkByPath: vi.fn().mockResolvedValue(null),
    checkByCollectionName: vi.fn().mockReturnValue(null),
    reset: vi.fn(),
  } as unknown as IndexDriftReporter;
}

/** One payload-key finding whose remedy is the full reindex. */
const payloadKeyReport: IndexDriftReport = {
  findings: [
    { axis: "payloadKeys", subject: "navigation", indexed: "absent", current: "declared", remedy: { kind: "force" } },
  ],
  remedy: { kind: "force" },
};
const payloadKeyReportText = "Payload keys:\n  navigation: absent → declared\nRun: tea-rags index-codebase --force";

function createMockProjectRegistryOps(): ProjectRegistryOps {
  return {
    register: vi.fn().mockResolvedValue({ collectionName: "code_test", alreadyIndexed: false }),
    list: vi.fn().mockResolvedValue({ projects: [] }),
    listing: vi.fn().mockResolvedValue({ projects: [] }),
    unregister: vi.fn().mockResolvedValue({ removed: false }),
  } as unknown as ProjectRegistryOps;
}

function createMockDeps(): AppDeps {
  return {
    qdrant: createMockQdrant(),
    embeddings: createMockEmbeddings(),
    explore: createMockExploreFacade(),
    ingest: createMockIngestFacade(),
    reranker: createMockReranker(),
    driftReporter: createMockDriftReporter(),
    projectRegistryOps: createMockProjectRegistryOps(),
    quantizationScalar: true,
    turboQuant: true,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("createApp", () => {
  let deps: AppDeps;

  beforeEach(() => {
    deps = createMockDeps();
  });

  it("should return an object implementing all App methods", () => {
    const app = createApp(deps);

    // Search
    expect(app.semanticSearch).toBeDefined();
    expect(app.hybridSearch).toBeDefined();
    expect(app.rankChunks).toBeDefined();
    expect(app.searchCode).toBeDefined();

    // Indexing
    expect(app.indexCodebase).toBeDefined();
    expect(app.getIndexStatus).toBeDefined();
    expect(app.clearIndex).toBeDefined();

    // Collections
    expect(app.createCollection).toBeDefined();
    expect(app.listCollections).toBeDefined();
    expect(app.getCollectionInfo).toBeDefined();
    expect(app.deleteCollection).toBeDefined();

    // Documents
    expect(app.addDocuments).toBeDefined();
    expect(app.deleteDocuments).toBeDefined();

    // Schema
    expect(app.getSchemaDescriptors).toBeDefined();

    // Drift
    expect(app.checkIndexDrift).toBeDefined();
  });

  // =========================================================================
  // Search delegation
  // =========================================================================

  describe("search delegation", () => {
    it("delegates semanticSearch to ExploreFacade", async () => {
      const app = createApp(deps);
      const req = { query: "test", path: "/foo" };
      await app.semanticSearch(req);

      expect(deps.explore.semanticSearch).toHaveBeenCalledWith(req);
    });

    it("delegates hybridSearch to ExploreFacade", async () => {
      const app = createApp(deps);
      const req = { query: "test", collection: "col1" };
      await app.hybridSearch(req);

      expect(deps.explore.hybridSearch).toHaveBeenCalledWith(req);
    });

    it("delegates rankChunks to ExploreFacade", async () => {
      const app = createApp(deps);
      const req = { rerank: "techDebt", level: "chunk" as const, collection: "col1" };
      await app.rankChunks(req);

      expect(deps.explore.rankChunks).toHaveBeenCalledWith(req);
    });

    it("delegates searchCode to ExploreFacade.searchCode", async () => {
      const app = createApp(deps);
      const req = { path: "/foo", query: "test" };
      await app.searchCode(req);

      expect(deps.explore.searchCode).toHaveBeenCalledWith(req);
    });

    it("delegates findSimilar to ExploreFacade", async () => {
      const app = createApp(deps);
      const req = { positive: ["x"], collection: "c" };
      await app.findSimilar(req);
      expect(deps.explore.findSimilar).toHaveBeenCalledWith(req);
    });

    it("delegates findSymbol to ExploreFacade", async () => {
      const app = createApp(deps);
      const req = { symbol: "Foo.bar", collection: "c" };
      await app.findSymbol(req);
      expect(deps.explore.findSymbol).toHaveBeenCalledWith(req);
    });

    it("delegates getIndexMetrics to ExploreFacade", async () => {
      const app = createApp(deps);
      await app.getIndexMetrics("/foo");
      expect(deps.explore.getIndexMetrics).toHaveBeenCalledWith("/foo", undefined, undefined);
    });

    it("forwards the metrics read options to ExploreFacade (bd o4p5l)", async () => {
      const app = createApp(deps);
      await app.getIndexMetrics("/foo", { workingTreeMarker: false });
      expect(deps.explore.getIndexMetrics).toHaveBeenCalledWith("/foo", undefined, { workingTreeMarker: false });
    });
  });

  // =========================================================================
  // Project registry delegation
  // =========================================================================

  describe("project registry delegation", () => {
    it("delegates registerProject to ProjectRegistryOps", async () => {
      const app = createApp(deps);
      const out = await app.registerProject({ path: "/repo", name: "alpha" });
      expect(deps.projectRegistryOps.register).toHaveBeenCalledWith({ path: "/repo", name: "alpha" });
      expect(out.collectionName).toBe("code_test");
    });

    it("delegates listProjects to ProjectRegistryOps", async () => {
      const app = createApp(deps);
      const out = await app.listProjects();
      expect(deps.projectRegistryOps.list).toHaveBeenCalled();
      expect(out.projects).toEqual([]);
    });

    it("delegates getProjectListing to ProjectRegistryOps#listing", async () => {
      const app = createApp(deps);
      await app.getProjectListing({ project: "alpha" });
      expect(deps.projectRegistryOps.listing).toHaveBeenCalledWith({ project: "alpha" });
    });

    it("delegates unregisterProject to ProjectRegistryOps", async () => {
      const app = createApp(deps);
      const out = await app.unregisterProject({ name: "alpha" });
      expect(deps.projectRegistryOps.unregister).toHaveBeenCalledWith({ name: "alpha" });
      expect(out.removed).toBe(false);
    });

    it("delegates registerGroup / unregisterGroup to ProjectRegistryOps", async () => {
      const registerGroup = vi.fn().mockResolvedValue({ name: "stack", projects: ["alpha"] });
      const unregisterGroup = vi.fn().mockResolvedValue({ name: "stack", removed: true });
      const app = createApp({
        ...deps,
        projectRegistryOps: {
          ...deps.projectRegistryOps,
          registerGroup,
          unregisterGroup,
        } as unknown as typeof deps.projectRegistryOps,
      });
      await expect(app.registerGroup({ name: "stack", projects: ["alpha"] })).resolves.toEqual({
        name: "stack",
        projects: ["alpha"],
      });
      await expect(app.unregisterGroup({ name: "stack" })).resolves.toEqual({ name: "stack", removed: true });
      expect(registerGroup).toHaveBeenCalledWith({ name: "stack", projects: ["alpha"] });
      expect(unregisterGroup).toHaveBeenCalledWith({ name: "stack" });
    });
  });

  // =========================================================================
  // Indexing delegation
  // =========================================================================

  describe("indexing delegation", () => {
    it("delegates indexCodebase to IngestFacade", async () => {
      const app = createApp(deps);
      const opts = { forceReindex: true };
      const progress = vi.fn();
      await app.indexCodebase("/foo", opts, progress);

      // App forwards the optional 4th enrichmentProgress arg (undefined here).
      expect(deps.ingest.indexCodebase).toHaveBeenCalledWith("/foo", opts, progress, undefined);
    });

    // bd tea-rags-mcp-fl2q.1.4: the run's mode reaches the facade lookup.
    it("resolves a forced index run's facade in rebuild mode", async () => {
      const ingestForPath = vi.fn().mockResolvedValue(deps.ingest);
      const app = createApp({ ...deps, ingestForPath });

      await app.indexCodebase("/foo", { forceReindex: true });

      expect(ingestForPath).toHaveBeenCalledWith("/foo", { mode: "rebuild" });
    });

    it.each([
      ["an incremental run", {}],
      ["a --force-enrichments run without --force", { forceEnrichments: ["git"] }],
    ])("leaves %s on the default (live) mode", async (_label, opts) => {
      const ingestForPath = vi.fn().mockResolvedValue(deps.ingest);
      const app = createApp({ ...deps, ingestForPath });

      await app.indexCodebase("/foo", opts);

      expect(ingestForPath).toHaveBeenCalledWith("/foo");
    });

    it("attaches project-config identity drift to the run result and drops env drift", async () => {
      const identityDriftForPath = vi.fn().mockReturnValue([
        { key: "EMBEDDING_MODEL", declared: "server-model", indexed: "jina", source: "env" },
        { key: "EMBEDDING_MODEL", declared: "model-b", indexed: "jina", source: "config.yml" },
      ]);
      const app = createApp({ ...deps, identityDriftForPath });

      const stats = await app.indexCodebase("/foo", {});

      expect(identityDriftForPath).toHaveBeenCalledWith("/foo");
      expect(stats.envDrift).toEqual([
        { key: "EMBEDDING_MODEL", declared: "model-b", indexed: "jina", source: "config.yml" },
      ]);
    });

    it("leaves the run result untouched when there is no project-config drift", async () => {
      const app = createApp({
        ...deps,
        identityDriftForPath: () => [{ key: "EMBEDDING_MODEL", declared: "s", indexed: "j", source: "env" }],
      });

      const stats = await app.indexCodebase("/foo", {});

      expect(stats).not.toHaveProperty("envDrift");
    });

    // bd tea-rags-mcp-fl2q.2.7: a project with sub-collections runs through the orchestrator.
    describe("project with sub-collections", () => {
      const mockIndexStats = () => ({
        filesScanned: 1,
        filesIndexed: 1,
        chunksCreated: 1,
        durationMs: 1,
        status: "completed" as const,
      });

      function collectionsOps(applies: boolean) {
        return {
          appliesTo: vi.fn().mockReturnValue(applies),
          run: vi.fn().mockResolvedValue({ ...mockIndexStats(), collections: [] }),
          whenEnrichmentComplete: vi.fn().mockResolvedValue(undefined),
        };
      }

      it("keeps today's single-collection path when nothing is declared or registered", async () => {
        const projectCollectionsIndexOps = collectionsOps(false);
        const app = createApp({ ...deps, projectCollectionsIndexOps });

        await app.indexCodebase("/foo", {});

        expect(projectCollectionsIndexOps.run).not.toHaveBeenCalled();
        expect(deps.ingest.indexCodebase).toHaveBeenCalledWith("/foo", {}, undefined, undefined);
      });

      it("delegates the run to the orchestrator and keeps the project-config drift", async () => {
        const projectCollectionsIndexOps = collectionsOps(true);
        const app = createApp({
          ...deps,
          projectCollectionsIndexOps,
          identityDriftForPath: () => [{ key: "EMBEDDING_MODEL", declared: "b", indexed: "j", source: "config.yml" }],
        } as unknown as AppDeps);
        const progress = vi.fn();

        const stats = await app.indexCodebase("/foo", { collection: "docs" }, progress);

        expect(projectCollectionsIndexOps.run).toHaveBeenCalledWith(
          "/foo",
          { collection: "docs" },
          progress,
          undefined,
        );
        expect(deps.ingest.indexCodebase).not.toHaveBeenCalled();
        expect(stats.collections).toEqual([]);
        expect(stats.envDrift).toHaveLength(1);
      });

      it("whenEnrichmentComplete waits for the orchestrator's facades and the per-path facade", async () => {
        const projectCollectionsIndexOps = collectionsOps(false);
        const perPath = {
          ...deps.ingest,
          indexCodebase: vi.fn().mockResolvedValue(mockIndexStats()),
          whenEnrichmentComplete: vi.fn().mockResolvedValue(undefined),
        };
        const app = createApp({
          ...deps,
          ingest: { ...deps.ingest, whenEnrichmentComplete: vi.fn().mockResolvedValue(undefined) },
          projectCollectionsIndexOps,
          ingestForPath: vi.fn().mockResolvedValue(perPath),
        } as unknown as AppDeps);

        await app.indexCodebase("/foo", {});
        await app.whenEnrichmentComplete();

        expect(projectCollectionsIndexOps.whenEnrichmentComplete).toHaveBeenCalled();
        expect(perPath.whenEnrichmentComplete).toHaveBeenCalled();
      });
    });

    it("delegates getIndexStatus to IngestFacade", async () => {
      const app = createApp(deps);
      await app.getIndexStatus("/foo");

      expect(deps.ingest.getIndexStatus).toHaveBeenCalledWith("/foo");
    });

    // bd tea-rags-mcp-ov19c: the status read is how an operator SEES a broken
    // stamp (`infraHealth.embeddingStamp`), so the stamp must not kill it.
    it("reads status through the process facade when the project's registry stamp does not parse", async () => {
      const ingestForPath = vi
        .fn()
        .mockRejectedValue(new ConfigValueInvalidError("embedding.dimensions", "abc", "dimensions: expected number"));
      const app = createApp({ ...deps, ingestForPath });

      const status = await app.getIndexStatus("/foo");

      expect(ingestForPath).toHaveBeenCalledWith("/foo");
      expect(deps.ingest.getIndexStatus).toHaveBeenCalledWith("/foo");
      expect(status).toEqual({ indexed: true, collectionName: "test" });
    });

    it("still refuses an index run over a registry stamp that does not parse", async () => {
      const refusal = new ConfigValueInvalidError("embedding.dimensions", "abc", "dimensions: expected number");
      const app = createApp({ ...deps, ingestForPath: vi.fn().mockRejectedValue(refusal) });

      await expect(app.indexCodebase("/foo", {})).rejects.toBe(refusal);
      expect(deps.ingest.indexCodebase).not.toHaveBeenCalled();
    });

    it("propagates a status-read facade failure that is not a config value refusal", async () => {
      const app = createApp({ ...deps, ingestForPath: vi.fn().mockRejectedValue(new RangeError("qdrant gone")) });

      await expect(app.getIndexStatus("/foo")).rejects.toThrow("qdrant gone");
    });

    it("delegates clearIndex to IngestFacade", async () => {
      const app = createApp(deps);
      await app.clearIndex("/foo");

      expect(deps.ingest.clearIndex).toHaveBeenCalledWith("/foo");
    });
  });

  // =========================================================================
  // Collection delegation
  // =========================================================================

  describe("collection delegation", () => {
    it("delegates createCollection to CollectionOps", async () => {
      const app = createApp(deps);
      await app.createCollection({ name: "test" });

      expect(deps.qdrant.createCollection).toHaveBeenCalled();
    });

    it("delegates listCollections to CollectionOps", async () => {
      const app = createApp(deps);
      const result = await app.listCollections();

      expect(deps.qdrant.listCollections).toHaveBeenCalled();
      expect(result).toEqual(["col1", "col2"]);
    });

    it("delegates getCollectionInfo to CollectionOps", async () => {
      const app = createApp(deps);
      const result = await app.getCollectionInfo("test");

      expect(deps.qdrant.getCollectionInfo).toHaveBeenCalledWith("test");
      expect(result.name).toBe("test");
    });

    it("delegates getCollectionMemory to CollectionOps, null when the server reports none", async () => {
      const getCollectionMemoryUsage = vi.fn().mockResolvedValue(undefined);
      Object.assign(deps.qdrant, { getCollectionMemoryUsage });
      const app = createApp(deps);

      const result = await app.getCollectionMemory("test");

      expect(getCollectionMemoryUsage).toHaveBeenCalledWith("test");
      expect(result).toBeNull();
    });

    it("delegates deleteCollection to CollectionOps", async () => {
      const app = createApp(deps);
      await app.deleteCollection("test");

      expect(deps.qdrant.deleteCollection).toHaveBeenCalledWith("test");
    });
  });

  // =========================================================================
  // Document delegation
  // =========================================================================

  describe("document delegation", () => {
    it("delegates addDocuments to DocumentOps", async () => {
      const app = createApp(deps);
      const req = { collection: "test", documents: [{ id: "1", text: "hello" }] };
      const result = await app.addDocuments(req);

      expect(result.count).toBe(1);
    });

    it("delegates deleteDocuments to DocumentOps", async () => {
      const app = createApp(deps);
      const req = { collection: "test", ids: ["1", "2"] };
      const result = await app.deleteDocuments(req);

      expect(deps.qdrant.deletePoints).toHaveBeenCalledWith("test", ["1", "2"]);
      expect(result.count).toBe(2);
    });
  });

  // =========================================================================
  // Schema descriptors
  // =========================================================================

  describe("getSchemaDescriptors", () => {
    it("returns preset names from reranker for all tools", () => {
      const app = createApp(deps);
      const descriptors = app.getSchemaDescriptors();

      expect(descriptors.presetNames).toHaveProperty("semantic_search");
      expect(descriptors.presetNames).toHaveProperty("hybrid_search");
      expect(descriptors.presetNames).toHaveProperty("search_code");
      expect(descriptors.presetNames).toHaveProperty("rank_chunks");
    });

    it("returns signal descriptors from reranker", () => {
      const app = createApp(deps);
      const descriptors = app.getSchemaDescriptors();

      expect(descriptors.signalDescriptors).toHaveLength(2);
      expect(descriptors.signalDescriptors[0]).toEqual({
        name: "recency",
        description: "How recently the code was modified",
      });
    });

    it("returns payload signals from reranker", () => {
      const app = createApp(deps);
      const descriptors = app.getSchemaDescriptors();

      expect(descriptors.payloadSignals).toHaveLength(1);
      expect(descriptors.payloadSignals[0].key).toBe("git.file.ageDays");
    });
  });

  // =========================================================================
  // Drift monitoring
  // =========================================================================

  describe("checkIndexDrift", () => {
    it("routes a path to the consuming check when consume is true", async () => {
      const app = createApp(deps);
      await app.checkIndexDrift({ path: "/foo", consume: true });

      expect(deps.driftReporter.checkAndConsume).toHaveBeenCalledWith("/foo");
      expect(deps.driftReporter.checkByPath).not.toHaveBeenCalled();
    });

    it("routes a path to the non-consuming check when consume is false", async () => {
      (deps.driftReporter.checkByPath as ReturnType<typeof vi.fn>).mockResolvedValue(payloadKeyReport);

      const app = createApp(deps);
      const result = await app.checkIndexDrift({ path: "/foo", consume: false });

      expect(deps.driftReporter.checkByPath).toHaveBeenCalledWith("/foo");
      expect(deps.driftReporter.checkAndConsume).not.toHaveBeenCalled();
      expect(result).toBe(payloadKeyReportText);
    });

    it("delegates to checkByCollectionName when the request has a collection", async () => {
      const app = createApp(deps);
      await app.checkIndexDrift({ collection: "col1", consume: false });

      expect(deps.driftReporter.checkByCollectionName).toHaveBeenCalledWith("col1");
    });

    // Invariant CHANGED by the whole-branch review: a collection used to be
    // unconditionally non-consuming, which made `consume: true` a lie on that
    // branch — the search path addresses its collection directly, so its
    // warning was rendered and never marked as shown. `consume` now decides it
    // on both branches.
    it("consumes for a collection when asked to", async () => {
      const app = createApp(deps);
      await app.checkIndexDrift({ collection: "col1", consume: true });

      expect(deps.driftReporter.checkAndConsumeByCollectionName).toHaveBeenCalledWith("col1");
      expect(deps.driftReporter.checkByCollectionName).not.toHaveBeenCalled();
      expect(deps.driftReporter.checkAndConsume).not.toHaveBeenCalled();
    });

    it("renders the report from a path-based check", async () => {
      (deps.driftReporter.checkAndConsume as ReturnType<typeof vi.fn>).mockResolvedValue({
        report: payloadKeyReport,
        repeat: false,
      });

      const app = createApp(deps);
      const result = await app.checkIndexDrift({ path: "/foo", consume: true });

      expect(result).toBe(payloadKeyReportText);
    });

    it("renders the report from a collection-based check", async () => {
      (deps.driftReporter.checkByCollectionName as ReturnType<typeof vi.fn>).mockReturnValue(payloadKeyReport);

      const app = createApp(deps);
      const result = await app.checkIndexDrift({ collection: "col1", consume: false });

      expect(result).toBe(payloadKeyReportText);
    });

    it("returns null when the request names neither a path nor a collection", async () => {
      const app = createApp(deps);

      await expect(app.checkIndexDrift({ consume: false })).resolves.toBeNull();
      expect(deps.driftReporter.checkAndConsume).not.toHaveBeenCalled();
      expect(deps.driftReporter.checkByCollectionName).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // tracePath delegation
  // =========================================================================

  describe("App.tracePath", () => {
    it("delegates to tracePathOps when wired", async () => {
      const tracePathOps = { tracePath: vi.fn(async () => ({ paths: [], truncated: false })) };
      const app = createApp({ ...deps, tracePathOps } as never);
      await app.tracePath({ collection: "c", from: "A", to: "B" });
      expect(tracePathOps.tracePath).toHaveBeenCalledWith({ collection: "c", from: "A", to: "B" });
    });

    it("returns empty result when codegraph (tracePathOps) is absent", async () => {
      const app = createApp({ ...deps, tracePathOps: undefined });
      const res = await app.tracePath({ collection: "c", from: "A", to: "B" });
      expect(res).toEqual({ paths: [], truncated: false });
    });
  });

  // bd tea-rags-mcp-4p3sb.12
  describe("App.getNamingLexicon", () => {
    it("delegates to namingLexiconOps when wired", async () => {
      const answer = { scope: "", byType: [], names: [] };
      const namingLexiconOps = { getNamingLexicon: vi.fn(async () => answer) };
      const app = createApp({ ...deps, namingLexiconOps } as never);
      expect(await app.getNamingLexicon({ collection: "c", types: ["Doc"] })).toBe(answer);
      expect(namingLexiconOps.getNamingLexicon).toHaveBeenCalledWith({ collection: "c", types: ["Doc"] });
    });

    it("returns an empty answer when codegraph (namingLexiconOps) is absent", async () => {
      const app = createApp({ ...deps, namingLexiconOps: undefined });
      expect(await app.getNamingLexicon({ collection: "c", types: ["Doc"] })).toEqual({
        scope: "",
        byType: [],
        names: [],
      });
    });
  });
});

describe("createApp — getIndexStatus of a named sub-collection (k40h7)", () => {
  const parent = { collectionName: "code_p", path: "/repo", name: "proj" };
  const child = { collectionName: "code_p__docs", path: "/repo", parent: "code_p", childName: "docs" };
  const binding = { entry: child, parent, declarationEnv: { EMBEDDING_MODEL: "docs-model" } };
  const childStatus = { status: "indexed", isIndexed: true, collectionName: "code_p__docs", chunksCount: 300 };

  function childDeps() {
    const deps = createMockDeps();
    const childIngest = { getIndexStatus: vi.fn().mockResolvedValue(childStatus) };
    const ingestForCollection = vi.fn().mockResolvedValue(childIngest);
    const projectCollectionsStatusOps = {
      statusOf: vi.fn().mockResolvedValue({ alias: "proj", children: [], orphans: [], routingChanged: false }),
      subCollectionTargetOf: vi.fn((_path: string, selector: string) =>
        selector === "main" ? undefined : { collectionName: "code_p__docs", binding },
      ),
    };
    const app = createApp({ ...deps, ingestForCollection, projectCollectionsStatusOps } as unknown as AppDeps);
    return { app, deps, childIngest, ingestForCollection, projectCollectionsStatusOps };
  }

  it("reads the child's collection through the facade built from the child's env, without the catalog", async () => {
    const { app, deps, childIngest, ingestForCollection, projectCollectionsStatusOps } = childDeps();

    const status = await app.getIndexStatus("/repo", { collection: "docs" });

    expect(ingestForCollection).toHaveBeenCalledWith(binding);
    expect(childIngest.getIndexStatus).toHaveBeenCalledWith("/repo", { collectionName: "code_p__docs" });
    expect(deps.ingest.getIndexStatus).not.toHaveBeenCalled();
    expect(status).toEqual(childStatus);
    expect(projectCollectionsStatusOps.statusOf).not.toHaveBeenCalled();
  });

  it("main keeps the project's own status with its catalog", async () => {
    const { app, deps, ingestForCollection, projectCollectionsStatusOps } = childDeps();
    vi.mocked(deps.ingest.getIndexStatus).mockResolvedValue({ status: "indexed", collectionName: "code_p" } as never);

    const status = await app.getIndexStatus("/repo", { collection: "main" });

    expect(ingestForCollection).not.toHaveBeenCalled();
    expect(deps.ingest.getIndexStatus).toHaveBeenCalledWith("/repo");
    expect(projectCollectionsStatusOps.statusOf).toHaveBeenCalledWith("/repo", "main");
    expect(status).toMatchObject({ collectionName: "code_p", subCollections: { alias: "proj" } });
  });

  it("a linked worktree's catalog is read at the tree, its status at the base index (gigc2)", async () => {
    const { deps, projectCollectionsStatusOps } = childDeps();
    vi.mocked(deps.ingest.getIndexStatus).mockResolvedValue({ status: "indexed", collectionName: "code_p" } as never);
    const workingTreeIndexOf = vi.fn(async (path: string) => (path === "/wt" ? { indexPath: "/repo" } : undefined));
    const linkedApp = createApp({
      ...deps,
      projectCollectionsStatusOps,
      workingTreeIndexOf,
    } as unknown as AppDeps);

    await linkedApp.getIndexStatus("/wt");

    expect(deps.ingest.getIndexStatus).toHaveBeenCalledWith("/repo");
    expect(projectCollectionsStatusOps.statusOf).toHaveBeenCalledWith("/wt", undefined);
  });

  it("'*' answers the list-not-supported error, not an unknown sub-collection", async () => {
    const { app } = childDeps();
    await expect(app.getIndexStatus("/repo", { collection: "*" })).rejects.toMatchObject({
      code: "INPUT_COLLECTION_LIST_NOT_SUPPORTED",
      message: expect.stringContaining("get_index_status"),
    });
  });
});
