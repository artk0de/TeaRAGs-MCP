import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { QdrantClient } from "@qdrant/js-client-rest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QdrantAliasManager } from "../../../../src/core/adapters/qdrant/aliases.js";
import { QdrantManager } from "../../../../src/core/adapters/qdrant/client.js";
import {
  QdrantInvalidQueryParameterError,
  QdrantOperationError,
  QdrantOptimizationInProgressError,
  QdrantStartingError,
  QdrantUnavailableError,
} from "../../../../src/core/adapters/qdrant/errors.js";
// Every ranked query (search / query / queryGroups / hybridSearch) excludes the
// service points (bd tea-rags-mcp-xi2r9): the filter Qdrant receives is the
// caller's filter narrowed by this function.
// String point ids are mapped as a write maps them before a recommend query.
import { toQdrantPointId } from "../../../../src/core/adapters/qdrant/point-id.js";
import { withServicePointExclusions } from "../../../../src/core/adapters/qdrant/service-points.js";

// TurboQuant rescore params injected into every dense search path so quantized
// candidates are re-scored on the stored float vectors (keeps baseline recall).
const RESCORE_PARAMS = { quantization: { rescore: true, oversampling: 2.0 } };

const mockClient = {
  createCollection: vi.fn().mockResolvedValue({}),
  getCollection: vi.fn().mockResolvedValue({}),
  getCollections: vi.fn().mockResolvedValue({ collections: [] }),
  getAliases: vi.fn().mockResolvedValue({ aliases: [] }),
  deleteCollection: vi.fn().mockResolvedValue({}),
  upsert: vi.fn().mockResolvedValue({}),
  search: vi.fn().mockResolvedValue([]),
  retrieve: vi.fn().mockResolvedValue([]),
  delete: vi.fn().mockResolvedValue({}),
  query: vi.fn().mockResolvedValue({ points: [] }),
  createPayloadIndex: vi.fn().mockResolvedValue({}),
  updateCollection: vi.fn().mockResolvedValue({}),
  setPayload: vi.fn().mockResolvedValue({}),
  batchUpdate: vi.fn().mockResolvedValue({}),
  scroll: vi.fn().mockResolvedValue({ points: [] }),
  queryGroups: vi.fn().mockResolvedValue({ groups: [] }),
  count: vi.fn().mockResolvedValue({ count: 0 }),
  deletePayload: vi.fn().mockResolvedValue({}),
};

vi.mock("@qdrant/js-client-rest", () => ({
  QdrantClient: vi.fn().mockImplementation(function () {
    return mockClient;
  }),
}));

describe("QdrantManager", () => {
  let manager: QdrantManager;

  beforeEach(() => {
    // Reset mocks and restore default implementations
    mockClient.createCollection.mockReset().mockResolvedValue({});
    mockClient.getCollection.mockReset().mockResolvedValue({});
    mockClient.getCollections.mockReset().mockResolvedValue({ collections: [] });
    mockClient.deleteCollection.mockReset().mockResolvedValue({});
    mockClient.upsert.mockReset().mockResolvedValue({});
    mockClient.search.mockReset().mockResolvedValue([]);
    mockClient.retrieve.mockReset().mockResolvedValue([]);
    mockClient.delete.mockReset().mockResolvedValue({});
    mockClient.query.mockReset().mockResolvedValue({ points: [] });
    mockClient.createPayloadIndex.mockReset().mockResolvedValue({});
    mockClient.updateCollection.mockReset().mockResolvedValue({});
    mockClient.setPayload.mockReset().mockResolvedValue({});
    mockClient.batchUpdate.mockReset().mockResolvedValue({});
    mockClient.queryGroups.mockReset().mockResolvedValue({ groups: [] });
    mockClient.scroll.mockReset().mockResolvedValue({ points: [], next_page_offset: null });
    mockClient.deletePayload.mockReset().mockResolvedValue({});
    vi.mocked(QdrantClient).mockClear();
    manager = new QdrantManager("http://localhost:6333");
  });

  /**
   * The Qdrant client library probes the server for version compatibility from
   * inside its own constructor, unawaited. This package already owns that
   * decision: `.qdrant-required-version` is the single source of truth, the
   * embedded daemon runs exactly that version, and `checkExternalQdrantVersion`
   * validates an external server at startup. The library's probe is therefore a
   * duplicate that fires a network call from a constructor and outlives whatever
   * built it — it logs "Failed to obtain server version" every time a manager is
   * constructed before the server is up, and in a test worker the still-pending
   * console write lands during teardown as an EnvironmentTeardownError that
   * fails the whole run while every test passes.
   */
  describe("server-version compatibility probe", () => {
    it("is disabled — this package validates the server version itself", () => {
      expect(vi.mocked(QdrantClient)).toHaveBeenCalledWith(expect.objectContaining({ checkCompatibility: false }));
    });
  });

  describe("aliases", () => {
    it("returns a QdrantAliasManager instance", () => {
      expect(manager.aliases).toBeInstanceOf(QdrantAliasManager);
    });

    it("returns the same instance on repeated access", () => {
      expect(manager.aliases).toBe(manager.aliases);
    });
  });

  describe("url", () => {
    it("returns the Qdrant URL passed to constructor", () => {
      expect(manager.url).toBe("http://localhost:6333");
    });
  });

  describe("constructor", () => {
    it("should pass apiKey to QdrantClient when provided", () => {
      new QdrantManager("http://localhost:6333", "test-api-key");

      expect(QdrantClient).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "http://localhost:6333",
          apiKey: "test-api-key",
        }),
      );
    });

    it("should work without apiKey for unauthenticated instances", () => {
      new QdrantManager("http://localhost:6333");

      expect(QdrantClient).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "http://localhost:6333",
          apiKey: undefined,
        }),
      );
    });
  });

  describe("corrupt-collection self-heal (embedded daemon bricked by a killed reindex)", () => {
    let storage: string;

    afterEach(() => {
      if (storage) rmSync(storage, { recursive: true, force: true });
    });

    it("quarantines the panicking collection, respawns, and surfaces a RETRYABLE QdrantStartingError (not a fatal fetch-failed)", async () => {
      storage = mkdtempSync(join(tmpdir(), "qdrant-corrupt-heal-"));
      const shard = join(storage, "collections", "code_bad_v9", "0");
      mkdirSync(shard, { recursive: true });
      const neighbour = join(storage, "collections", "code_good_v1");
      mkdirSync(neighbour, { recursive: true });
      writeFileSync(
        join(storage, "qdrant-crash.log"),
        `ERROR qdrant::startup: Panic: Failed to load local shard "${shard}": Service internal error: elements range out of bounds`,
      );

      // Daemon is DEAD until the respawn (reconnect) flips it to "starting".
      let respawned = false;
      const reconnect = vi.fn(async () => {
        respawned = true;
        return "http://127.0.0.1:59999";
      });
      const daemon = {
        pid: 4242,
        storagePath: storage,
        startupPhase: () => (respawned ? ("starting" as const) : null),
      };
      const mgr = new QdrantManager("http://127.0.0.1:6333", undefined, reconnect, daemon);
      mockClient.createCollection.mockRejectedValue(new Error("fetch failed"));

      // Old behaviour was a bare QdrantUnavailableError that failed the run.
      await expect(mgr.createCollection("t", 384)).rejects.toBeInstanceOf(QdrantStartingError);

      expect(reconnect).toHaveBeenCalledTimes(1); // respawned against cleaned storage
      expect(existsSync(join(storage, "collections", "code_bad_v9"))).toBe(false); // moved aside
      expect(existsSync(join(storage, ".corrupt"))).toBe(true); // preserved, not deleted
      expect(existsSync(neighbour)).toBe(true); // healthy neighbour untouched
    });

    it("does NOT quarantine when the dead daemon's crash log is a plain connection error (no false positive)", async () => {
      storage = mkdtempSync(join(tmpdir(), "qdrant-nofalse-"));
      mkdirSync(join(storage, "collections", "code_v1"), { recursive: true });
      writeFileSync(join(storage, "qdrant-crash.log"), "ERROR qdrant: address already in use (os error 48)");

      const reconnect = vi.fn(async () => null); // respawn does not recover
      const daemon = { pid: 1, storagePath: storage, startupPhase: () => null };
      const mgr = new QdrantManager("http://127.0.0.1:6333", undefined, reconnect, daemon);
      mockClient.createCollection.mockRejectedValue(new Error("fetch failed"));

      await expect(mgr.createCollection("t", 384)).rejects.toBeInstanceOf(QdrantUnavailableError);
      expect(existsSync(join(storage, "collections", "code_v1"))).toBe(true); // untouched
      expect(existsSync(join(storage, ".corrupt"))).toBe(false);
    });
  });

  describe("createCollection", () => {
    it("should create a collection with default distance metric", async () => {
      await manager.createCollection("test-collection", 1536);

      expect(mockClient.createCollection).toHaveBeenCalledWith("test-collection", {
        vectors: {
          size: 1536,
          distance: "Cosine",
        },
        optimizers_config: { default_segment_number: 1 },
      });
    });

    it("creates every collection with a single segment so fixed per-segment index storage is paid once", async () => {
      await manager.createCollection("plain", 384);
      await manager.createCollection("hybrid", 384, "Cosine", true, true);

      for (const name of ["plain", "hybrid"]) {
        expect(mockClient.createCollection).toHaveBeenCalledWith(
          name,
          expect.objectContaining({ optimizers_config: { default_segment_number: 1 } }),
        );
      }
    });

    it("should create a collection with custom distance metric", async () => {
      await manager.createCollection("test-collection", 1536, "Euclid");

      expect(mockClient.createCollection).toHaveBeenCalledWith("test-collection", {
        vectors: {
          size: 1536,
          distance: "Euclid",
        },
        optimizers_config: { default_segment_number: 1 },
      });
    });

    it("should create a hybrid collection with sparse vectors enabled", async () => {
      await manager.createCollection("test-collection", 1536, "Cosine", true);

      expect(mockClient.createCollection).toHaveBeenCalledWith("test-collection", {
        vectors: {
          dense: {
            size: 1536,
            distance: "Cosine",
          },
        },
        sparse_vectors: {
          text: {
            modifier: "idf",
          },
        },
        optimizers_config: { default_segment_number: 1 },
      });
    });

    it("should create collection with quantization when scalar flag is true", async () => {
      await manager.createCollection("test-collection", 384, "Cosine", false, true);

      expect(mockClient.createCollection).toHaveBeenCalledWith(
        "test-collection",
        expect.objectContaining({
          quantization_config: { scalar: { type: "int8", always_ram: true } },
        }),
      );
    });

    it("stores collection metadata in the create request when given", async () => {
      await manager.createCollection("typed", 384, "Cosine", false, false, false, undefined, {
        documentMetadataSchema: { type: "object" },
      });

      expect(mockClient.createCollection).toHaveBeenCalledWith("typed", {
        vectors: { size: 384, distance: "Cosine" },
        optimizers_config: { default_segment_number: 1 },
        metadata: { documentMetadataSchema: { type: "object" } },
      });
    });

    it("should throw CollectionAlreadyExistsError on 409 Conflict", async () => {
      const conflictError = Object.assign(new Error("Conflict"), { status: 409 });
      mockClient.createCollection.mockRejectedValue(conflictError);

      const { CollectionAlreadyExistsError } = await import("../../../../src/core/adapters/qdrant/errors.js");
      await expect(manager.createCollection("existing", 384)).rejects.toThrow(CollectionAlreadyExistsError);
    });

    it("should throw CollectionAlreadyExistsError when error message contains 'already exists'", async () => {
      mockClient.createCollection.mockRejectedValue(new Error("Collection already exists"));

      const { CollectionAlreadyExistsError } = await import("../../../../src/core/adapters/qdrant/errors.js");
      await expect(manager.createCollection("existing", 384)).rejects.toThrow(CollectionAlreadyExistsError);
    });

    it("should rethrow non-conflict errors from createCollection", async () => {
      const error = Object.assign(new Error("Internal server error"), { status: 500 });
      mockClient.createCollection.mockRejectedValue(error);

      await expect(manager.createCollection("test", 384)).rejects.toThrow("Internal server error");
    });

    it("should throw QdrantUnavailableError on connection failure", async () => {
      mockClient.createCollection.mockRejectedValue(new Error("fetch failed"));

      const { QdrantUnavailableError } = await import("../../../../src/core/adapters/qdrant/errors.js");
      await expect(manager.createCollection("test", 384)).rejects.toThrow(QdrantUnavailableError);
    });
  });

  describe("collectionExists", () => {
    it("should return true if collection exists", async () => {
      mockClient.getCollection.mockResolvedValue({ collection_name: "test" });

      const exists = await manager.collectionExists("test");

      expect(exists).toBe(true);
      expect(mockClient.getCollection).toHaveBeenCalledWith("test");
    });

    it("should return false if collection does not exist (404)", async () => {
      const notFoundError = Object.assign(new Error("Not found"), { status: 404 });
      mockClient.getCollection.mockRejectedValue(notFoundError);

      const exists = await manager.collectionExists("test");

      expect(exists).toBe(false);
    });

    it("should throw QdrantUnavailableError on connection failure", async () => {
      mockClient.getCollection.mockRejectedValue(new Error("fetch failed"));

      await expect(manager.collectionExists("test")).rejects.toThrow("Qdrant is not reachable");
    });

    it("should rethrow non-connection non-404 errors", async () => {
      const serverError = Object.assign(new Error("Internal server error"), { status: 500 });
      mockClient.getCollection.mockRejectedValue(serverError);

      await expect(manager.collectionExists("test")).rejects.toThrow("Internal server error");
    });
  });

  describe("listCollections", () => {
    it("should return list of collection names", async () => {
      mockClient.getCollections.mockResolvedValue({
        collections: [{ name: "collection1" }, { name: "collection2" }, { name: "collection3" }],
      });

      const collections = await manager.listCollections();

      expect(collections).toEqual(["collection1", "collection2", "collection3"]);
    });

    it("should return empty array when no collections exist", async () => {
      mockClient.getCollections.mockResolvedValue({
        collections: [],
      });

      const collections = await manager.listCollections();

      expect(collections).toEqual([]);
    });
  });

  describe("getCollectionInfo", () => {
    it("should return collection info with vector configuration", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "test-collection",
        points_count: 100,
        config: {
          params: {
            vectors: {
              size: 1536,
              distance: "Cosine",
            },
          },
        },
      });

      const info = await manager.getCollectionInfo("test-collection");

      expect(info).toEqual({
        name: "test-collection",
        vectorSize: 1536,
        pointsCount: 100,
        distance: "Cosine",
        hybridEnabled: false,
        status: "green",
        optimizerStatus: "unknown",
        quantization: "none",
      });
    });

    it("returns the collection metadata when the server reports one", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "typed",
        points_count: 1,
        config: {
          params: { vectors: { size: 384, distance: "Cosine" } },
          metadata: { documentMetadataSchema: { type: "object" } },
        },
      });

      const info = await manager.getCollectionInfo("typed");

      expect(info.metadata).toEqual({ documentMetadataSchema: { type: "object" } });
    });

    it("leaves metadata absent when the collection has none", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "plain",
        config: { params: { vectors: { size: 384, distance: "Cosine" } } },
      });

      const info = await manager.getCollectionInfo("plain");

      expect(info).not.toHaveProperty("metadata");
    });

    it("should handle missing points_count", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "test-collection",
        config: {
          params: {
            vectors: {
              size: 1536,
              distance: "Dot",
            },
          },
        },
      });

      const info = await manager.getCollectionInfo("test-collection");

      expect(info.pointsCount).toBe(0);
    });

    it("should return hybrid collection info with named vectors", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "hybrid-collection",
        points_count: 50,
        config: {
          params: {
            vectors: {
              dense: {
                size: 768,
                distance: "Cosine",
              },
            },
            sparse_vectors: {
              text: {
                modifier: "idf",
              },
            },
          },
        },
      });

      const info = await manager.getCollectionInfo("hybrid-collection");

      expect(info).toEqual({
        name: "hybrid-collection",
        vectorSize: 768,
        pointsCount: 50,
        distance: "Cosine",
        hybridEnabled: true,
        status: "green",
        optimizerStatus: "unknown",
        quantization: "none",
      });
    });

    it("should handle null/non-object vectorConfig gracefully", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "no-vectors",
        points_count: 0,
        config: {
          params: {
            vectors: null,
          },
        },
      });

      const info = await manager.getCollectionInfo("no-vectors");

      expect(info).toEqual({
        name: "no-vectors",
        vectorSize: 0,
        pointsCount: 0,
        distance: "Cosine",
        hybridEnabled: false,
        status: "green",
        optimizerStatus: "unknown",
        quantization: "none",
      });
    });

    it("should handle named vector config with non-number size", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "bad-dense",
        points_count: 10,
        config: {
          params: {
            vectors: {
              dense: {
                size: "not-a-number",
                distance: "Euclid",
              },
            },
          },
        },
      });

      const info = await manager.getCollectionInfo("bad-dense");

      expect(info).toEqual({
        name: "bad-dense",
        vectorSize: 0,
        pointsCount: 10,
        distance: "Euclid",
        hybridEnabled: false,
        status: "green",
        optimizerStatus: "unknown",
        quantization: "none",
      });
    });

    it("should handle unnamed vector config with non-number size", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "bad-unnamed",
        points_count: 5,
        config: {
          params: {
            vectors: {
              size: "invalid",
              distance: "Dot",
            },
          },
        },
      });

      const info = await manager.getCollectionInfo("bad-unnamed");

      expect(info).toEqual({
        name: "bad-unnamed",
        vectorSize: 0,
        pointsCount: 5,
        distance: "Dot",
        hybridEnabled: false,
        status: "green",
        optimizerStatus: "unknown",
        quantization: "none",
      });
    });

    it("should handle vectorConfig object with neither size nor dense keys", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "unknown-config",
        points_count: 3,
        config: {
          params: {
            vectors: {
              someOtherKey: { size: 512 },
            },
          },
        },
      });

      const info = await manager.getCollectionInfo("unknown-config");

      expect(info).toEqual({
        name: "unknown-config",
        vectorSize: 0,
        pointsCount: 3,
        distance: "Cosine",
        hybridEnabled: false,
        status: "green",
        optimizerStatus: "unknown",
        quantization: "none",
      });
    });

    it("returns status and optimizerStatus from Qdrant metadata", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "yellow-col",
        points_count: 100,
        status: "yellow",
        optimizer_status: "ok",
        config: {
          params: {
            vectors: { size: 384, distance: "Cosine" },
          },
        },
      });

      const info = await manager.getCollectionInfo("yellow-col");

      expect(info.status).toBe("yellow");
      expect(info.optimizerStatus).toBe("ok");
    });

    it("defaults optimizerStatus to 'unknown' when Qdrant omits it", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "minimal",
        points_count: 0,
        status: "green",
        config: { params: { vectors: { size: 384, distance: "Cosine" } } },
      });

      const info = await manager.getCollectionInfo("minimal");

      expect(info.status).toBe("green");
      expect(info.optimizerStatus).toBe("unknown");
    });

    // bd tea-rags-mcp-ye5o — Qdrant reports a failed optimizer as the OBJECT
    // arm of OptimizersStatus (`{ error: string }`), not a string. That is the
    // degraded state an operator has to see, so it must not read as "unknown".
    it("surfaces an optimizer failure and its message instead of 'unknown'", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "degraded",
        points_count: 10,
        status: "red",
        optimizer_status: { error: "Service internal error: segment optimization failed" },
        config: { params: { vectors: { size: 384, distance: "Cosine" } } },
      });

      const info = await manager.getCollectionInfo("degraded");

      expect(info.status).toBe("red");
      expect(info.optimizerStatus).toBe("error: Service internal error: segment optimization failed");
    });

    // bd tea-rags-mcp-4ybh4 — the pending-update queue is what a drain waits out.
    it("surfaces the update-queue length, and omits it when the server reports none", async () => {
      const config = { params: { vectors: { size: 384, distance: "Cosine" } } };
      mockClient.getCollection.mockResolvedValueOnce({
        collection_name: "queued",
        points_count: 10,
        update_queue: { length: 17 },
        config,
      });
      mockClient.getCollection.mockResolvedValueOnce({ collection_name: "plain", points_count: 10, config });

      expect((await manager.getCollectionInfo("queued")).updateQueueLength).toBe(17);
      expect(await manager.getCollectionInfo("plain")).not.toHaveProperty("updateQueueLength");
    });

    it("maps quantization to 'turbo' when the config carries a turbo block", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "turbo-col",
        points_count: 10,
        config: {
          params: { vectors: { size: 384, distance: "Cosine" } },
          quantization_config: { turbo: { bits: "bits4", always_ram: true } },
        },
      });

      const info = await manager.getCollectionInfo("turbo-col");

      expect(info.quantization).toBe("turbo");
    });

    it("maps quantization to 'scalar' when the config carries a scalar block", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "scalar-col",
        points_count: 10,
        config: {
          params: { vectors: { size: 384, distance: "Cosine" } },
          quantization_config: { scalar: { type: "int8", always_ram: true } },
        },
      });

      const info = await manager.getCollectionInfo("scalar-col");

      expect(info.quantization).toBe("scalar");
    });

    it("maps quantization to 'none' when no quantization_config is present", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "plain-col",
        points_count: 10,
        config: { params: { vectors: { size: 384, distance: "Cosine" } } },
      });

      const info = await manager.getCollectionInfo("plain-col");

      expect(info.quantization).toBe("none");
    });
  });

  describe("getCollectionStatus", () => {
    it("returns the live collection health status", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "migrating",
        points_count: 10,
        status: "yellow",
        config: { params: { vectors: { size: 384, distance: "Cosine" } } },
      });

      await expect(manager.getCollectionStatus("migrating")).resolves.toBe("yellow");
    });

    it("returns 'unknown' on any failure (status poll must never throw)", async () => {
      mockClient.getCollection.mockRejectedValue(new Error("collection gone"));

      await expect(manager.getCollectionStatus("missing")).resolves.toBe("unknown");
    });
  });

  describe("deleteCollection", () => {
    it("should delete a collection", async () => {
      await manager.deleteCollection("test-collection");

      expect(mockClient.deleteCollection).toHaveBeenCalledWith("test-collection");
    });
  });

  describe("addPoints", () => {
    it("should add points to a collection", async () => {
      const points = [
        { id: 1, vector: [0.1, 0.2, 0.3], payload: { text: "test" } },
        { id: 2, vector: [0.4, 0.5, 0.6], payload: { text: "test2" } },
      ];

      await manager.addPoints("test-collection", points);

      expect(mockClient.upsert).toHaveBeenCalledWith("test-collection", {
        wait: true,
        points,
      });
    });

    it("should add points without payload", async () => {
      const points = [{ id: 1, vector: [0.1, 0.2, 0.3] }];

      await manager.addPoints("test-collection", points);

      expect(mockClient.upsert).toHaveBeenCalledWith("test-collection", {
        wait: true,
        points,
      });
    });

    it("should normalize string IDs to UUID format", async () => {
      const points = [
        {
          id: "my-custom-id",
          vector: [0.1, 0.2, 0.3],
          payload: { text: "test" },
        },
      ];

      await manager.addPoints("test-collection", points);

      // Verify the ID was normalized to UUID format
      const { calls } = mockClient.upsert.mock;
      expect(calls).toHaveLength(1);
      expect(calls[0][0]).toBe("test-collection");

      const normalizedId = calls[0][1].points[0].id;
      // Check that it's a valid UUID format
      expect(normalizedId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      // Ensure it's not the original ID
      expect(normalizedId).not.toBe("my-custom-id");
    });

    it("should preserve UUID format IDs without modification", async () => {
      const uuidId = "123e4567-e89b-12d3-a456-426614174000";
      const points = [{ id: uuidId, vector: [0.1, 0.2, 0.3], payload: { text: "test" } }];

      await manager.addPoints("test-collection", points);

      // UUID should remain unchanged
      expect(mockClient.upsert).toHaveBeenCalledWith("test-collection", {
        wait: true,
        points: [
          {
            id: uuidId,
            vector: [0.1, 0.2, 0.3],
            payload: { text: "test" },
          },
        ],
      });
    });

    it("should throw error with error.data.status.error message", async () => {
      const points = [{ id: 1, vector: [0.1, 0.2, 0.3] }];

      mockClient.upsert.mockRejectedValue({
        data: {
          status: {
            error: "Payload key not indexed",
          },
        },
      });

      await expect(manager.addPoints("test-collection", points)).rejects.toThrow(QdrantOperationError);
    });

    it("names the width conflict when Qdrant rejects a wrong-sized vector", async () => {
      // A width conflict is a configuration problem with an exact remedy, not an
      // opaque infra failure. Reported as "check Qdrant logs" it costs a full
      // debugging session — the numbers Qdrant already gave us must survive into
      // the message, and the hint must say what to actually do.
      const points = [{ id: 1, vector: [0.1, 0.2, 0.3] }];
      mockClient.upsert.mockRejectedValue({
        data: {
          status: { error: "Wrong input: Vector dimension error: expected dim: 1024, got 768 for vector 'dense'" },
        },
      });

      await expect(manager.addPoints("test-collection", points)).rejects.toMatchObject({
        code: "INFRA_QDRANT_VECTOR_DIMENSION_MISMATCH",
        message: expect.stringMatching(/1024.*768|768.*1024/),
        hint: expect.stringContaining("EMBEDDING_DIMENSIONS"),
      });
    });

    it("should throw error with error.message fallback", async () => {
      const points = [{ id: 1, vector: [0.1, 0.2, 0.3] }];

      const error = Object.assign(new Error("Payload validation failed"), { status: 422 });
      mockClient.upsert.mockRejectedValue(error);

      await expect(manager.addPoints("test-collection", points)).rejects.toThrow(QdrantOperationError);
    });

    it("should throw QdrantUnavailableError on connection failure", async () => {
      const points = [{ id: 1, vector: [0.1, 0.2, 0.3] }];

      mockClient.upsert.mockRejectedValue(new Error("fetch failed"));

      const { QdrantUnavailableError } = await import("../../../../src/core/adapters/qdrant/errors.js");
      await expect(manager.addPoints("test-collection", points)).rejects.toThrow(QdrantUnavailableError);
    });

    it("should throw error with String(error) fallback", async () => {
      const points = [{ id: 1, vector: [0.1, 0.2, 0.3] }];

      mockClient.upsert.mockRejectedValue("Unknown error");

      await expect(manager.addPoints("test-collection", points)).rejects.toThrow(QdrantOperationError);
    });

    it("should handle empty points array gracefully", async () => {
      await manager.addPoints("test-collection", []);

      // Should not call upsert for empty arrays
      expect(mockClient.upsert).not.toHaveBeenCalled();
    });
  });

  describe("addPointsOptimized", () => {
    it("should add points with optimized settings", async () => {
      const points = [{ id: 1, vector: [0.1, 0.2, 0.3], payload: { text: "test" } }];

      await manager.addPointsOptimized("test-collection", points, {
        wait: false,
        ordering: "weak",
      });

      expect(mockClient.upsert).toHaveBeenCalledWith("test-collection", {
        wait: false,
        ordering: "weak",
        points: [{ id: 1, vector: [0.1, 0.2, 0.3], payload: { text: "test" } }],
      });
    });

    it("should use default options when not provided", async () => {
      const points = [{ id: 1, vector: [0.1, 0.2, 0.3] }];

      await manager.addPointsOptimized("test-collection", points);

      expect(mockClient.upsert).toHaveBeenCalledWith("test-collection", {
        wait: false,
        ordering: "weak",
        points: expect.any(Array),
      });
    });

    it("should handle empty points array gracefully", async () => {
      await manager.addPointsOptimized("test-collection", []);

      // Should not call upsert for empty arrays
      expect(mockClient.upsert).not.toHaveBeenCalled();
    });

    it("should normalize string IDs to UUID format", async () => {
      const points = [{ id: "my-optimized-id", vector: [0.1, 0.2, 0.3], payload: { text: "test" } }];

      await manager.addPointsOptimized("test-collection", points);

      const { calls } = mockClient.upsert.mock;
      expect(calls).toHaveLength(1);

      const normalizedId = calls[0][1].points[0].id;
      expect(normalizedId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      expect(normalizedId).not.toBe("my-optimized-id");
    });

    it("should throw error with error.data.status.error message", async () => {
      const points = [{ id: 1, vector: [0.1, 0.2, 0.3] }];

      mockClient.upsert.mockRejectedValue({
        data: {
          status: {
            error: "Dimension mismatch",
          },
        },
      });

      await expect(manager.addPointsOptimized("test-collection", points)).rejects.toThrow(QdrantOperationError);
    });

    it("should throw error with error.message fallback", async () => {
      const points = [{ id: 1, vector: [0.1, 0.2, 0.3] }];

      mockClient.upsert.mockRejectedValue(new Error("Connection lost"));

      await expect(manager.addPointsOptimized("test-collection", points)).rejects.toThrow(QdrantOperationError);
    });

    it("should throw error with String(error) fallback", async () => {
      const points = [{ id: 1, vector: [0.1, 0.2, 0.3] }];

      mockClient.upsert.mockRejectedValue("Server error");

      await expect(manager.addPointsOptimized("test-collection", points)).rejects.toThrow(QdrantOperationError);
    });
  });

  describe("pauseOptimizer and resumeOptimizer", () => {
    beforeEach(() => {
      mockClient.updateCollection = vi.fn().mockResolvedValue({});
    });

    it("pauses both HNSW indexing and segment vacuum", async () => {
      await manager.pauseOptimizer("test-collection");

      // deleted_threshold: 0.99 is the key — without it, bulk deletes trigger
      // vacuum mid-reindex which blocks upserts for minutes.
      // prevent_unoptimized: true defers optimization so a single pass runs at
      // finalize instead of mid-bulk (Qdrant 1.18).
      expect(mockClient.updateCollection).toHaveBeenCalledWith("test-collection", {
        optimizers_config: {
          indexing_threshold: 0,
          deleted_threshold: 0.99,
          prevent_unoptimized: true,
        },
      });
    });

    it("resumes with Qdrant defaults when no options provided", async () => {
      await manager.resumeOptimizer("test-collection");

      expect(mockClient.updateCollection).toHaveBeenCalledWith("test-collection", {
        optimizers_config: {
          indexing_threshold: 20000,
          deleted_threshold: 0.2,
          prevent_unoptimized: false,
        },
      });
    });

    it("resumes with custom thresholds", async () => {
      await manager.resumeOptimizer("test-collection", {
        indexingThreshold: 50000,
        deletedThreshold: 0.3,
      });

      expect(mockClient.updateCollection).toHaveBeenCalledWith("test-collection", {
        optimizers_config: {
          indexing_threshold: 50000,
          deleted_threshold: 0.3,
          prevent_unoptimized: false,
        },
      });
    });
  });

  // bd tea-rags-mcp-ye5o — Qdrant 1.18 (#8767) recreates a collection's
  // optimizer on a collection update and clears its recorded error. The
  // recovery update must be a pure echo of the LIVE optimizer config: a
  // collection left paused by a crashed reindex stays paused, and nothing the
  // server did not report is sent back.
  describe("reapplyOptimizerConfig", () => {
    it("re-sends the live optimizer config with every value unchanged", async () => {
      mockClient.getCollection.mockResolvedValue({
        status: "red",
        optimizer_status: { error: "segment optimization failed" },
        config: {
          params: { vectors: { size: 384, distance: "Cosine" } },
          optimizer_config: {
            deleted_threshold: 0.99,
            vacuum_min_vector_number: 1000,
            default_segment_number: 0,
            max_segment_size: null,
            memmap_threshold: null,
            indexing_threshold: 0,
            flush_interval_sec: 5,
            max_optimization_threads: null,
            prevent_unoptimized: true,
          },
        },
      });

      await manager.reapplyOptimizerConfig("code_abc_v2");

      expect(mockClient.updateCollection).toHaveBeenCalledTimes(1);
      expect(mockClient.updateCollection).toHaveBeenCalledWith("code_abc_v2", {
        optimizers_config: {
          deleted_threshold: 0.99,
          vacuum_min_vector_number: 1000,
          default_segment_number: 0,
          indexing_threshold: 0,
          flush_interval_sec: 5,
          prevent_unoptimized: true,
        },
      });
    });

    it("sends an empty optimizer diff when the server reports no optimizer config", async () => {
      mockClient.getCollection.mockResolvedValue({
        config: { params: { vectors: { size: 384, distance: "Cosine" } } },
      });

      await manager.reapplyOptimizerConfig("code_abc");

      expect(mockClient.updateCollection).toHaveBeenCalledWith("code_abc", { optimizers_config: {} });
    });
  });

  describe("updateCollectionQuantization", () => {
    it("PATCHes turbo config via update_collection", async () => {
      await manager.updateCollectionQuantization("col");

      expect(mockClient.updateCollection).toHaveBeenCalledWith("col", {
        quantization_config: { turbo: { bits: "bits4", always_ram: true } },
      });
    });
  });

  describe("getQuantizationConfig", () => {
    it("returns the live quantization_config from getCollection", async () => {
      mockClient.getCollection.mockResolvedValue({
        config: { quantization_config: { turbo: { bits: "bits4", always_ram: true } } },
      });

      const config = await manager.getQuantizationConfig("col");

      expect(config).toEqual({ turbo: { bits: "bits4", always_ram: true } });
    });

    it("returns undefined when the collection has no quantization_config", async () => {
      mockClient.getCollection.mockResolvedValue({ config: {} });

      const config = await manager.getQuantizationConfig("col");

      expect(config).toBeUndefined();
    });
  });

  describe("updateCollectionStrictMode", () => {
    it("PATCHes the memory percent via update_collection", async () => {
      await manager.updateCollectionStrictMode("col", { maxResidentMemoryPercent: 90 });

      expect(mockClient.updateCollection).toHaveBeenCalledWith("col", {
        strict_mode_config: { enabled: true, max_resident_memory_percent: 90 },
      });
    });

    it("PATCHes the search batch cap via update_collection", async () => {
      await manager.updateCollectionStrictMode("col", { searchMaxBatchsize: 256 });

      expect(mockClient.updateCollection).toHaveBeenCalledWith("col", {
        strict_mode_config: { enabled: true, search_max_batchsize: 256 },
      });
    });

    it("PATCHes both strict-mode fields together", async () => {
      await manager.updateCollectionStrictMode("col", {
        maxResidentMemoryPercent: 80,
        searchMaxBatchsize: 128,
      });

      expect(mockClient.updateCollection).toHaveBeenCalledWith("col", {
        strict_mode_config: {
          enabled: true,
          max_resident_memory_percent: 80,
          search_max_batchsize: 128,
        },
      });
    });
  });

  describe("getStrictModeConfig", () => {
    it("returns the live strict_mode_config from getCollection", async () => {
      mockClient.getCollection.mockResolvedValue({
        config: { strict_mode_config: { enabled: true, max_resident_memory_percent: 90 } },
      });

      const config = await manager.getStrictModeConfig("col");

      expect(config).toEqual({ enabled: true, max_resident_memory_percent: 90 });
    });

    it("returns undefined when the collection has no strict_mode_config", async () => {
      mockClient.getCollection.mockResolvedValue({ config: {} });

      const config = await manager.getStrictModeConfig("col");

      expect(config).toBeUndefined();
    });
  });

  describe("quantization rescore params (all dense paths)", () => {
    beforeEach(() => {
      // query/queryGroups/search read collection info first — give them a valid
      // standard (non-hybrid) collection config so the dense path is exercised.
      mockClient.getCollection.mockResolvedValue({
        config: { params: { vectors: { size: 384, distance: "Cosine" } } },
      });
    });

    it("query injects quantization rescore params", async () => {
      await manager.query("col", { positive: ["id1"], limit: 5 });

      expect(mockClient.query.mock.calls.at(-1)![1]).toMatchObject({ params: RESCORE_PARAMS });
    });

    it("queryGroups injects quantization rescore params", async () => {
      await manager.queryGroups("col", [0.1, 0.2, 0.3], { groupBy: "relativePath", limit: 5 });

      expect(mockClient.queryGroups.mock.calls.at(-1)![1]).toMatchObject({ params: RESCORE_PARAMS });
    });

    it("search injects quantization rescore params", async () => {
      await manager.search("col", [0.1, 0.2, 0.3], 5);

      expect(mockClient.search.mock.calls.at(-1)![1]).toMatchObject({ params: RESCORE_PARAMS });
    });

    it("hybridSearch injects rescore params on the dense prefetch leg only", async () => {
      mockClient.query.mockResolvedValue({ points: [] });

      await manager.hybridSearch("col", [0.1, 0.2, 0.3], { indices: [1], values: [0.5] }, 10);

      const body = mockClient.query.mock.calls.at(-1)![1];
      expect(body.prefetch[0]).toMatchObject({ using: "dense", params: RESCORE_PARAMS });
      expect(body.prefetch[1].params).toBeUndefined();
    });
  });

  describe("search", () => {
    beforeEach(() => {
      // Mock getCollection for standard collection by default
      mockClient.getCollection.mockResolvedValue({
        collection_name: "test-collection",
        points_count: 100,
        config: {
          params: {
            vectors: {
              size: 768,
              distance: "Cosine",
            },
          },
        },
      });
    });

    it("should search for similar vectors", async () => {
      mockClient.search.mockResolvedValue([
        { id: 1, score: 0.95, payload: { text: "result1" } },
        { id: 2, score: 0.85, payload: { text: "result2" } },
      ]);

      const results = await manager.search("test-collection", [0.1, 0.2, 0.3], 5);

      expect(results).toEqual([
        { id: 1, score: 0.95, payload: { text: "result1" } },
        { id: 2, score: 0.85, payload: { text: "result2" } },
      ]);
      expect(mockClient.search).toHaveBeenCalledWith("test-collection", {
        vector: [0.1, 0.2, 0.3],
        limit: 5,
        filter: withServicePointExclusions(undefined),
        with_payload: true,
        params: RESCORE_PARAMS,
      });
    });

    it("should search with custom limit", async () => {
      mockClient.search.mockResolvedValue([]);

      await manager.search("test-collection", [0.1, 0.2, 0.3], 10);

      expect(mockClient.search).toHaveBeenCalledWith("test-collection", {
        vector: [0.1, 0.2, 0.3],
        limit: 10,
        filter: withServicePointExclusions(undefined),
        with_payload: true,
        params: RESCORE_PARAMS,
      });
    });

    it("should search with Qdrant format filter (must)", async () => {
      mockClient.search.mockResolvedValue([]);

      const filter = { must: [{ key: "category", match: { value: "test" } }] };
      await manager.search("test-collection", [0.1, 0.2, 0.3], 5, filter);

      expect(mockClient.search).toHaveBeenCalledWith("test-collection", {
        vector: [0.1, 0.2, 0.3],
        limit: 5,
        filter: withServicePointExclusions(filter),
        with_payload: true,
        params: RESCORE_PARAMS,
      });
    });

    it("should convert simple key-value filter to Qdrant format", async () => {
      mockClient.search.mockResolvedValue([]);

      const simpleFilter = { category: "database", type: "document" };
      await manager.search("test-collection", [0.1, 0.2, 0.3], 5, simpleFilter);

      expect(mockClient.search).toHaveBeenCalledWith("test-collection", {
        vector: [0.1, 0.2, 0.3],
        limit: 5,
        filter: withServicePointExclusions({
          must: [
            { key: "category", match: { value: "database" } },
            { key: "type", match: { value: "document" } },
          ],
        }),
        with_payload: true,
        params: RESCORE_PARAMS,
      });
    });

    it("should handle empty filter object", async () => {
      mockClient.search.mockResolvedValue([]);

      await manager.search("test-collection", [0.1, 0.2, 0.3], 5, {});

      expect(mockClient.search).toHaveBeenCalledWith("test-collection", {
        vector: [0.1, 0.2, 0.3],
        limit: 5,
        filter: withServicePointExclusions(undefined),
        with_payload: true,
        params: RESCORE_PARAMS,
      });
    });

    it("should search with Qdrant format filter (should)", async () => {
      mockClient.search.mockResolvedValue([]);

      const filter = {
        should: [{ key: "tag", match: { value: "important" } }],
      };
      await manager.search("test-collection", [0.1, 0.2, 0.3], 5, filter);

      expect(mockClient.search).toHaveBeenCalledWith("test-collection", {
        vector: [0.1, 0.2, 0.3],
        limit: 5,
        filter: withServicePointExclusions(filter),
        with_payload: true,
        params: RESCORE_PARAMS,
      });
    });

    it("should search with Qdrant format filter (must_not)", async () => {
      mockClient.search.mockResolvedValue([]);

      const filter = {
        must_not: [{ key: "status", match: { value: "deleted" } }],
      };
      await manager.search("test-collection", [0.1, 0.2, 0.3], 5, filter);

      expect(mockClient.search).toHaveBeenCalledWith("test-collection", {
        vector: [0.1, 0.2, 0.3],
        limit: 5,
        filter: withServicePointExclusions(filter),
        with_payload: true,
        params: RESCORE_PARAMS,
      });
    });

    it("should handle null payload in results", async () => {
      mockClient.search.mockResolvedValue([{ id: 1, score: 0.95, payload: null }]);

      const results = await manager.search("test-collection", [0.1, 0.2, 0.3]);

      expect(results).toEqual([{ id: 1, score: 0.95, payload: undefined }]);
    });

    it("should use named vector for hybrid-enabled collections", async () => {
      // Mock getCollectionInfo to return hybrid enabled collection
      mockClient.getCollection.mockResolvedValue({
        collection_name: "hybrid-collection",
        points_count: 10,
        config: {
          params: {
            vectors: {
              dense: {
                size: 768,
                distance: "Cosine",
              },
            },
            sparse_vectors: {
              text: {
                modifier: "idf",
              },
            },
          },
        },
      });

      mockClient.search.mockResolvedValue([{ id: 1, score: 0.95, payload: { text: "result1" } }]);

      const results = await manager.search("hybrid-collection", [0.1, 0.2, 0.3], 5);

      expect(results).toEqual([{ id: 1, score: 0.95, payload: { text: "result1" } }]);
      expect(mockClient.search).toHaveBeenCalledWith("hybrid-collection", {
        vector: { name: "dense", vector: [0.1, 0.2, 0.3] },
        limit: 5,
        filter: withServicePointExclusions(undefined),
        with_payload: true,
        params: RESCORE_PARAMS,
      });
    });

    it("should use unnamed vector for standard collections", async () => {
      // Mock getCollectionInfo to return standard collection (no sparse vectors)
      mockClient.getCollection.mockResolvedValue({
        collection_name: "standard-collection",
        points_count: 10,
        config: {
          params: {
            vectors: {
              size: 768,
              distance: "Cosine",
            },
          },
        },
      });

      mockClient.search.mockResolvedValue([{ id: 1, score: 0.95, payload: { text: "result1" } }]);

      const results = await manager.search("standard-collection", [0.1, 0.2, 0.3], 5);

      expect(results).toEqual([{ id: 1, score: 0.95, payload: { text: "result1" } }]);
      expect(mockClient.search).toHaveBeenCalledWith("standard-collection", {
        vector: [0.1, 0.2, 0.3],
        limit: 5,
        filter: withServicePointExclusions(undefined),
        with_payload: true,
        params: RESCORE_PARAMS,
      });
    });

    it("should search with complex filters and return matching results", async () => {
      mockClient.search.mockResolvedValue([{ id: "1", score: 0.95, payload: { category: "test", priority: 1 } }]);

      const results = await manager.search("test-collection", [0.1, 0.2, 0.3], 10, {
        must: [{ key: "category", match: { value: "test" } }],
      });

      expect(results.length).toBe(1);
      expect(results[0].id).toBe("1");
      expect(results[0].payload).toEqual({ category: "test", priority: 1 });
      expect(mockClient.search).toHaveBeenCalledWith("test-collection", {
        vector: [0.1, 0.2, 0.3],
        limit: 10,
        filter: withServicePointExclusions({
          must: [{ key: "category", match: { value: "test" } }],
        }),
        with_payload: true,
        params: RESCORE_PARAMS,
      });
    });
  });

  describe("getPoint", () => {
    it("should retrieve a point by id", async () => {
      mockClient.retrieve.mockResolvedValue([{ id: 1, payload: { text: "test" } }]);

      const point = await manager.getPoint("test-collection", 1);

      expect(point).toEqual({ id: 1, payload: { text: "test" } });
      expect(mockClient.retrieve).toHaveBeenCalledWith("test-collection", {
        ids: [1],
      });
    });

    it("should return null if point not found", async () => {
      mockClient.retrieve.mockResolvedValue([]);

      const point = await manager.getPoint("test-collection", 1);

      expect(point).toBeNull();
    });

    it("should handle errors gracefully", async () => {
      mockClient.retrieve.mockRejectedValue(new Error("Not found"));

      const point = await manager.getPoint("test-collection", 1);

      expect(point).toBeNull();
    });

    it("should handle null payload", async () => {
      mockClient.retrieve.mockResolvedValue([{ id: 1, payload: null }]);

      const point = await manager.getPoint("test-collection", 1);

      expect(point).toEqual({ id: 1, payload: undefined });
    });
  });

  // A lean superset scroll hydrates the rows it kept through one retrieve
  // (bd tea-rags-mcp-4qdj0): full payload, request order, absent ids dropped.
  describe("getPoints", () => {
    it("answers full payloads in request order and leaves absent ids out", async () => {
      mockClient.retrieve.mockResolvedValue([
        { id: 3, payload: null },
        { id: 1, payload: { text: "one" } },
      ]);

      const points = await manager.getPoints("test-collection", [1, 2, 3]);

      expect(points).toEqual([
        { id: 1, payload: { text: "one" } },
        { id: 3, payload: {} },
      ]);
      expect(mockClient.retrieve).toHaveBeenCalledWith(
        "test-collection",
        expect.objectContaining({ with_payload: true, with_vector: false }),
      );
    });

    it("answers an empty id list without reaching Qdrant", async () => {
      await expect(manager.getPoints("test-collection", [])).resolves.toEqual([]);
      expect(mockClient.retrieve).not.toHaveBeenCalled();
    });
  });

  // The working tree's dense floor reads base points WITH their dense vector
  // through the manager (bd tea-rags-mcp-xi2r9); the manager must reach Qdrant
  // with the narrowed payload and hand back the dense vector of a hybrid point.
  describe("retrieveDenseVectors", () => {
    it("reads the points with the named payload and answers each point's dense vector", async () => {
      mockClient.retrieve.mockResolvedValue([
        { id: 1, payload: { content: "a" }, vector: [0.1, 0.2] },
        { id: 2, payload: { content: "b" }, vector: { dense: [0.3, 0.4], sparse: { indices: [1], values: [1] } } },
      ]);

      const points = await manager.retrieveDenseVectors("test-collection", [1, 2], ["content"]);

      expect(mockClient.retrieve).toHaveBeenCalledWith("test-collection", {
        ids: [1, 2],
        with_payload: { include: ["content"] },
        with_vector: true,
      });
      expect(points).toEqual([
        { id: 1, payload: { content: "a" }, vector: [0.1, 0.2] },
        { id: 2, payload: { content: "b" }, vector: [0.3, 0.4] },
      ]);
    });

    it("asks Qdrant nothing for an empty id list", async () => {
      await expect(manager.retrieveDenseVectors("test-collection", [], ["content"])).resolves.toEqual([]);
      expect(mockClient.retrieve).not.toHaveBeenCalled();
    });
  });

  describe("deletePoints", () => {
    it("should delete points by ids", async () => {
      await manager.deletePoints("test-collection", [1, 2, 3]);

      expect(mockClient.delete).toHaveBeenCalledWith("test-collection", {
        wait: true,
        points: [1, 2, 3],
      });
    });

    it("should delete single point", async () => {
      await manager.deletePoints("test-collection", ["doc-1"]);

      expect(mockClient.delete).toHaveBeenCalledWith("test-collection", {
        wait: true,
        points: ["bb0e4f49-4437-94d9-01e8-969ff11bd112"], // Normalized UUID from 'doc-1'
      });
    });
  });

  describe("deletePointsByFilter", () => {
    it("should delete points matching filter", async () => {
      const filter = {
        must: [{ key: "relativePath", match: { value: "src/test.ts" } }],
      };
      await manager.deletePointsByFilter("test-collection", filter);

      expect(mockClient.delete).toHaveBeenCalledWith("test-collection", {
        wait: true,
        filter,
      });
    });

    it("should delete points with complex filter", async () => {
      const filter = {
        must: [
          { key: "relativePath", match: { value: "src/utils.ts" } },
          { key: "language", match: { value: "typescript" } },
        ],
      };
      await manager.deletePointsByFilter("test-collection", filter);

      expect(mockClient.delete).toHaveBeenCalledWith("test-collection", {
        wait: true,
        filter,
      });
    });

    it("should handle delete operation failures gracefully", async () => {
      const filter = {
        must: [{ key: "category", match: { value: "test" } }],
      };

      mockClient.delete.mockRejectedValueOnce(new Error("Delete failed"));

      await expect(manager.deletePointsByFilter("test-collection", filter)).rejects.toThrow("Delete failed");

      expect(mockClient.delete).toHaveBeenCalledWith("test-collection", {
        wait: true,
        filter,
      });
    });
  });

  describe("query (recommend)", () => {
    it("should return results from query API with recommend sub-query", async () => {
      mockClient.getCollection.mockResolvedValue({
        config: { params: { vectors: { size: 3, distance: "Cosine" } } },
        points_count: 10,
      });
      mockClient.query.mockResolvedValue({
        points: [{ id: "abc-123", score: 0.95, payload: { relativePath: "test.ts" } }],
      });

      const results = await manager.query("test-col", {
        positive: ["seed-id"],
        limit: 5,
      });

      expect(results).toHaveLength(1);
      expect(results[0].id).toBe("abc-123");
      expect(results[0].score).toBe(0.95);
      expect(mockClient.query).toHaveBeenCalledWith(
        "test-col",
        expect.objectContaining({
          query: { recommend: { positive: [toQdrantPointId("seed-id")] } },
          limit: 5,
        }),
      );
    });

    it("should pass filter and offset when provided", async () => {
      mockClient.getCollection.mockResolvedValue({
        config: { params: { vectors: { size: 3, distance: "Cosine" } } },
        points_count: 10,
      });
      mockClient.query.mockResolvedValue({ points: [] });

      await manager.query("test-col", {
        positive: ["seed-id"],
        negative: ["neg-id"],
        strategy: "best_score",
        limit: 10,
        offset: 5,
        filter: { must: [{ key: "language", match: { value: "typescript" } }] },
      });

      expect(mockClient.query).toHaveBeenCalledWith(
        "test-col",
        expect.objectContaining({
          query: {
            recommend: {
              positive: [toQdrantPointId("seed-id")],
              negative: [toQdrantPointId("neg-id")],
              strategy: "best_score",
            },
          },
          limit: 10,
          offset: 5,
          filter: withServicePointExclusions({ must: [{ key: "language", match: { value: "typescript" } }] }),
        }),
      );
    });

    it("should throw QdrantPointNotFoundError when recommend API returns 404", async () => {
      const { QdrantPointNotFoundError } = await import("../../../../src/core/adapters/qdrant/errors.js");
      mockClient.getCollection.mockResolvedValue({
        config: { params: { vectors: { size: 3, distance: "Cosine" } } },
        points_count: 10,
      });
      const notFoundError = Object.assign(new Error("Not Found"), { status: 404 });
      mockClient.query.mockRejectedValue(notFoundError);

      await expect(manager.query("test-col", { positive: ["non-existent-id"], limit: 5 })).rejects.toThrow(
        QdrantPointNotFoundError,
      );
    });
  });

  describe("fusedSearch (query variants, bd tea-rags-mcp-2vuz)", () => {
    const hybridCollection = {
      config: {
        params: { vectors: { dense: { size: 3, distance: "Cosine" } }, sparse_vectors: { text: { modifier: "idf" } } },
      },
    };
    const denseCollection = { config: { params: { vectors: { size: 3, distance: "Cosine" } } } };
    const filter = { must: [{ key: "language", match: { value: "typescript" } }] };
    const a = [0.1, 0.2, 0.3];
    const b = [0.4, 0.5, 0.6];
    const sparseA = { indices: [1], values: [0.5] };
    const sparseB = { indices: [2], values: [0.7] };

    it("sends ONE query with a dense + sparse prefetch per variant, fused by plain RRF", async () => {
      mockClient.getCollection.mockResolvedValue(hybridCollection);
      mockClient.query.mockResolvedValue({ points: [] });

      await manager.fusedSearch(
        "col",
        [
          { dense: a, sparse: sparseA },
          { dense: b, sparse: sparseB },
        ],
        20,
        filter,
      );

      expect(mockClient.query).toHaveBeenCalledTimes(1);
      const [collectionName, body] = mockClient.query.mock.calls[0];
      const qdrantFilter = withServicePointExclusions(filter);
      expect(collectionName).toBe("col");
      expect(body.prefetch).toEqual([
        { query: a, using: "dense", limit: 20, filter: qdrantFilter, params: RESCORE_PARAMS },
        { query: sparseA, using: "text", limit: 20, filter: qdrantFilter },
        { query: b, using: "dense", limit: 20, filter: qdrantFilter, params: RESCORE_PARAMS },
        { query: sparseB, using: "text", limit: 20, filter: qdrantFilter },
      ]);
      expect(body).toMatchObject({ query: { fusion: "rrf" }, limit: 20, filter: qdrantFilter, with_payload: true });
    });

    it("fuses dense-only legs on an unnamed-vector collection without a `using`", async () => {
      mockClient.getCollection.mockResolvedValue(denseCollection);
      mockClient.query.mockResolvedValue({ points: [] });

      await manager.fusedSearch("col", [{ dense: a }, { dense: b }], 10);

      const body = mockClient.query.mock.calls[0][1];
      expect(body.prefetch).toEqual([
        { query: a, limit: 10, filter: withServicePointExclusions(undefined), params: RESCORE_PARAMS },
        { query: b, limit: 10, filter: withServicePointExclusions(undefined), params: RESCORE_PARAMS },
      ]);
      expect(body.query).toEqual({ fusion: "rrf" });
    });

    it("returns the fused points in the order Qdrant ranked them", async () => {
      mockClient.getCollection.mockResolvedValue(hybridCollection);
      mockClient.query.mockResolvedValue({
        points: [
          { id: "both", score: 0.033, payload: { relativePath: "both.ts" } },
          { id: "only-a", score: 0.016, payload: { relativePath: "a.ts" } },
          { id: "only-b", score: 0.015 },
        ],
      });

      const results = await manager.fusedSearch("col", [{ dense: a }, { dense: b }], 10);

      expect(results.map((r) => [r.id, r.score])).toEqual([
        ["both", 0.033],
        ["only-a", 0.016],
        ["only-b", 0.015],
      ]);
    });
  });

  describe("hybridSearch", () => {
    const denseVector = [0.1, 0.2, 0.3];
    const sparseVector = { indices: [1, 5, 10], values: [0.5, 0.3, 0.2] };

    it("sends a single client.query call with dense + sparse prefetch and fusion:'rrf' when semanticWeight is omitted", async () => {
      mockClient.query.mockResolvedValue({
        points: [{ id: "a", score: 0.0322, payload: { path: "a.ts" } }],
      });

      await manager.hybridSearch("test-collection", denseVector, sparseVector, 20);

      expect(mockClient.query).toHaveBeenCalledTimes(1);
      expect(mockClient.search).not.toHaveBeenCalled();
      const [collectionName, payload] = mockClient.query.mock.calls[0];
      expect(collectionName).toBe("test-collection");
      expect(payload).toMatchObject({
        prefetch: [
          { query: denseVector, using: "dense", limit: 20 },
          { query: sparseVector, using: "text", limit: 20 },
        ],
        query: { fusion: "rrf" },
        limit: 20,
        with_payload: true,
      });
    });

    it("emits weighted RRF when semanticWeight is provided", async () => {
      mockClient.query.mockResolvedValue({ points: [] });

      await manager.hybridSearch("test-collection", denseVector, sparseVector, 20, undefined, 0.7);

      const [, payload] = mockClient.query.mock.calls[0];
      expect(payload.query).toEqual({ rrf: { weights: [0.7, 1 - 0.7] } });
    });

    it("supports boundary semanticWeight=0 (sparse-only) and =1 (dense-only)", async () => {
      mockClient.query.mockResolvedValue({ points: [] });

      await manager.hybridSearch("test-collection", denseVector, sparseVector, 20, undefined, 0);
      expect(mockClient.query.mock.calls[0][1].query).toEqual({ rrf: { weights: [0, 1] } });

      mockClient.query.mockClear();
      await manager.hybridSearch("test-collection", denseVector, sparseVector, 20, undefined, 1);
      expect(mockClient.query.mock.calls[0][1].query).toEqual({ rrf: { weights: [1, 0] } });
    });

    it("fuses the sparse prefetch alone when there is no dense vector (embedding provider down)", async () => {
      mockClient.query.mockResolvedValue({ points: [{ id: "a", score: 0.5, payload: { path: "a.ts" } }] });
      const filter = { must: [{ key: "language", match: { value: "typescript" } }] };

      const results = await manager.hybridSearch("test-collection", undefined, sparseVector, 20, filter, 0.7, {
        must: [{ key: "symbolId", match: { value: "Foo" } }],
      });

      const [, payload] = mockClient.query.mock.calls[0];
      expect(payload.prefetch).toEqual([
        { query: sparseVector, using: "text", limit: 20, filter: withServicePointExclusions(filter) },
      ]);
      expect(payload.query).toEqual({ fusion: "rrf" });
      expect(payload.filter).toEqual(withServicePointExclusions(filter));
      expect(results.map((r) => r.id)).toEqual(["a"]);
    });

    it("rejects invalid semanticWeight with QdrantInvalidQueryParameterError", async () => {
      for (const invalid of [Number.NaN, Infinity, -0.1, 1.1, -Infinity]) {
        await expect(
          manager.hybridSearch("test-collection", denseVector, sparseVector, 20, undefined, invalid),
        ).rejects.toThrow(QdrantInvalidQueryParameterError);
      }
      expect(mockClient.query).not.toHaveBeenCalled();
    });

    it("forwards a pre-shaped Qdrant filter to both prefetch entries and the outer query", async () => {
      mockClient.query.mockResolvedValue({ points: [] });
      const filter = { must: [{ key: "language", match: { value: "typescript" } }] };

      await manager.hybridSearch("test-collection", denseVector, sparseVector, 20, filter);

      const [, payload] = mockClient.query.mock.calls[0];
      expect(payload.filter).toEqual(withServicePointExclusions(filter));
      expect(payload.prefetch[0].filter).toEqual(withServicePointExclusions(filter));
      expect(payload.prefetch[1].filter).toEqual(withServicePointExclusions(filter));
    });

    it("normalizes a plain key-value filter into Qdrant must-form before forwarding", async () => {
      mockClient.query.mockResolvedValue({ points: [] });

      await manager.hybridSearch("test-collection", denseVector, sparseVector, 20, { language: "typescript" });

      const [, payload] = mockClient.query.mock.calls[0];
      expect(payload.filter).toEqual(
        withServicePointExclusions({
          must: [{ key: "language", match: { value: "typescript" } }],
        }),
      );
    });

    // tea-rags-mcp-2fefq: the identity leg. The explore strategy decides whether
    // it exists; the adapter only sends it as a third dense prefetch.
    describe("identity prefetch", () => {
      const quantization = { quantization: { rescore: true, oversampling: 2.0 } };
      const identityPrefetchFilter = {
        should: [
          {
            must: [
              { key: "parentSymbolId", match: { text: "Worker" } },
              { key: "parentSymbolId", match: { value: "A::Worker" } },
            ],
          },
          {
            must: [
              { key: "symbolId", match: { text: "Worker" } },
              { key: "symbolId", match: { value: "A::Worker" } },
            ],
          },
        ],
      };

      it("sends exactly two prefetches and nothing else when no identity prefetch filter is given", async () => {
        mockClient.query.mockResolvedValue({ points: [] });
        const filter = { must: [{ key: "language", match: { value: "ruby" } }] };
        const sent = withServicePointExclusions(filter);

        await manager.hybridSearch("test-collection", denseVector, sparseVector, 20, filter);

        expect(mockClient.query.mock.calls[0][1]).toEqual({
          prefetch: [
            { query: denseVector, using: "dense", limit: 20, filter: sent, params: quantization },
            { query: sparseVector, using: "text", limit: 20, filter: sent },
          ],
          query: { fusion: "rrf" },
          limit: 20,
          filter: sent,
          with_payload: true,
        });
      });

      it("adds a third dense prefetch narrowed to the request filter AND the identity filter", async () => {
        mockClient.query.mockResolvedValue({ points: [] });
        const filter = {
          must: [{ key: "isTest", match: { value: true } }],
          should: [{ key: "language", match: { value: "ruby" } }],
        };

        await manager.hybridSearch(
          "test-collection",
          denseVector,
          sparseVector,
          20,
          filter,
          undefined,
          identityPrefetchFilter,
        );

        const [, payload] = mockClient.query.mock.calls[0];
        expect(payload.prefetch).toHaveLength(3);
        expect(payload.prefetch[2]).toEqual({
          query: denseVector,
          using: "dense",
          limit: 20,
          filter: { must: [withServicePointExclusions(filter), identityPrefetchFilter] },
          params: quantization,
        });
        // Boost only: the fused result set keeps the request filter alone.
        expect(payload.filter).toEqual(withServicePointExclusions(filter));
        expect(payload.prefetch[0].filter).toEqual(withServicePointExclusions(filter));
        expect(payload.prefetch[1].filter).toEqual(withServicePointExclusions(filter));
        expect(payload.query).toEqual({ fusion: "rrf" });
        expect(payload.limit).toBe(20);
      });

      it("narrows the identity prefetch by the identity filter and the service-point exclusion when the request has no filter", async () => {
        mockClient.query.mockResolvedValue({ points: [] });

        await manager.hybridSearch(
          "test-collection",
          denseVector,
          sparseVector,
          20,
          undefined,
          undefined,
          identityPrefetchFilter,
        );

        const [, payload] = mockClient.query.mock.calls[0];
        expect(payload.prefetch[2].filter).toEqual({
          must: [withServicePointExclusions(undefined), identityPrefetchFilter],
        });
        expect(payload.filter).toEqual(withServicePointExclusions(undefined));
      });

      it("gives the identity prefetch the dense weight in weighted RRF", async () => {
        mockClient.query.mockResolvedValue({ points: [] });

        await manager.hybridSearch(
          "test-collection",
          denseVector,
          sparseVector,
          20,
          undefined,
          0.7,
          identityPrefetchFilter,
        );

        expect(mockClient.query.mock.calls[0][1].query).toEqual({ rrf: { weights: [0.7, 1 - 0.7, 0.7] } });
      });
    });

    it("returns SearchResult[] preserving id, score, and payload from response.points", async () => {
      mockClient.query.mockResolvedValue({
        points: [
          { id: "p1", score: 0.0322, payload: { path: "a.ts" } },
          { id: "p2", score: 0.0311, payload: { path: "b.ts" } },
          { id: "p3", score: 0.0298, payload: null },
        ],
      });

      const results = await manager.hybridSearch("test-collection", denseVector, sparseVector, 20);

      expect(results).toEqual([
        { id: "p1", score: 0.0322, payload: { path: "a.ts" } },
        { id: "p2", score: 0.0311, payload: { path: "b.ts" } },
        { id: "p3", score: 0.0298, payload: undefined },
      ]);
    });

    it("returns empty array when response.points is missing", async () => {
      mockClient.query.mockResolvedValue({});

      const results = await manager.hybridSearch("test-collection", denseVector, sparseVector, 20);

      expect(results).toEqual([]);
    });

    it("wraps non-Unavailable errors in QdrantOperationError tagged 'hybridSearch'", async () => {
      mockClient.query.mockRejectedValue(
        Object.assign(new Error("rrf weights size mismatch"), {
          data: { status: { error: "rrf weights size mismatch" } },
        }),
      );

      await expect(manager.hybridSearch("test-collection", denseVector, sparseVector, 20)).rejects.toThrow(
        QdrantOperationError,
      );
    });

    it("propagates QdrantUnavailableError without wrapping", async () => {
      mockClient.query.mockRejectedValue(
        new QdrantUnavailableError("http://localhost:6333", new Error("ECONNREFUSED")),
      );

      await expect(manager.hybridSearch("test-collection", denseVector, sparseVector, 20)).rejects.toThrow(
        QdrantUnavailableError,
      );
    });
  });

  describe("addPointsWithSparse", () => {
    it("should add points with dense and sparse vectors", async () => {
      const points = [
        {
          id: 1,
          vector: [0.1, 0.2, 0.3],
          sparseVector: { indices: [1, 5], values: [0.5, 0.3] },
          payload: { text: "test" },
        },
        {
          id: 2,
          vector: [0.4, 0.5, 0.6],
          sparseVector: { indices: [2, 8], values: [0.4, 0.6] },
          payload: { text: "test2" },
        },
      ];

      await manager.addPointsWithSparse("test-collection", points);

      expect(mockClient.upsert).toHaveBeenCalledWith("test-collection", {
        wait: true,
        points: [
          {
            id: 1,
            vector: {
              dense: [0.1, 0.2, 0.3],
              text: { indices: [1, 5], values: [0.5, 0.3] },
            },
            payload: { text: "test" },
          },
          {
            id: 2,
            vector: {
              dense: [0.4, 0.5, 0.6],
              text: { indices: [2, 8], values: [0.4, 0.6] },
            },
            payload: { text: "test2" },
          },
        ],
      });
    });

    it("should add points without payload", async () => {
      const points = [
        {
          id: 1,
          vector: [0.1, 0.2, 0.3],
          sparseVector: { indices: [1], values: [0.5] },
        },
      ];

      await manager.addPointsWithSparse("test-collection", points);

      expect(mockClient.upsert).toHaveBeenCalledWith("test-collection", {
        wait: true,
        points: [
          {
            id: 1,
            vector: {
              dense: [0.1, 0.2, 0.3],
              text: { indices: [1], values: [0.5] },
            },
            payload: undefined,
          },
        ],
      });
    });

    it("should normalize string IDs to UUID format", async () => {
      const points = [
        {
          id: "my-doc-id",
          vector: [0.1, 0.2, 0.3],
          sparseVector: { indices: [1], values: [0.5] },
          payload: { text: "test" },
        },
      ];

      await manager.addPointsWithSparse("test-collection", points);

      const { calls } = mockClient.upsert.mock;
      expect(calls).toHaveLength(1);
      expect(calls[0][0]).toBe("test-collection");

      const normalizedId = calls[0][1].points[0].id;
      // Check that it's a valid UUID format
      expect(normalizedId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      expect(normalizedId).not.toBe("my-doc-id");
    });

    it("should preserve UUID format IDs without modification", async () => {
      const uuidId = "123e4567-e89b-12d3-a456-426614174000";
      const points = [
        {
          id: uuidId,
          vector: [0.1, 0.2, 0.3],
          sparseVector: { indices: [1], values: [0.5] },
          payload: { text: "test" },
        },
      ];

      await manager.addPointsWithSparse("test-collection", points);

      expect(mockClient.upsert).toHaveBeenCalledWith("test-collection", {
        wait: true,
        points: [
          {
            id: uuidId,
            vector: {
              dense: [0.1, 0.2, 0.3],
              text: { indices: [1], values: [0.5] },
            },
            payload: { text: "test" },
          },
        ],
      });
    });

    it("should throw error with error.data.status.error message", async () => {
      const points = [
        {
          id: 1,
          vector: [0.1, 0.2, 0.3],
          sparseVector: { indices: [1], values: [0.5] },
        },
      ];

      mockClient.upsert.mockRejectedValue({
        data: {
          status: {
            error: "Sparse vector not configured",
          },
        },
      });

      await expect(manager.addPointsWithSparse("test-collection", points)).rejects.toThrow(QdrantOperationError);
    });

    it("should throw error with error.message fallback", async () => {
      const points = [
        {
          id: 1,
          vector: [0.1, 0.2, 0.3],
          sparseVector: { indices: [1], values: [0.5] },
        },
      ];

      mockClient.upsert.mockRejectedValue(new Error("Connection refused"));

      await expect(manager.addPointsWithSparse("test-collection", points)).rejects.toThrow(QdrantOperationError);
    });

    it("should throw error with String(error) fallback", async () => {
      const points = [
        {
          id: 1,
          vector: [0.1, 0.2, 0.3],
          sparseVector: { indices: [1], values: [0.5] },
        },
      ];

      mockClient.upsert.mockRejectedValue("Unexpected error");

      await expect(manager.addPointsWithSparse("test-collection", points)).rejects.toThrow(QdrantOperationError);
    });

    it("should handle empty points array gracefully", async () => {
      await manager.addPointsWithSparse("test-collection", []);

      // Should not call upsert for empty arrays
      expect(mockClient.upsert).not.toHaveBeenCalled();
    });
  });

  describe("addPointsWithSparseOptimized", () => {
    it("should add points with optimized settings (wait=false)", async () => {
      const points = [
        {
          id: 1,
          vector: [0.1, 0.2, 0.3],
          sparseVector: { indices: [1, 5], values: [0.5, 0.3] },
          payload: { text: "test" },
        },
      ];

      await manager.addPointsWithSparseOptimized("test-collection", points, {
        wait: false,
        ordering: "weak",
      });

      expect(mockClient.upsert).toHaveBeenCalledWith("test-collection", {
        wait: false,
        ordering: "weak",
        points: [
          {
            id: 1,
            vector: {
              dense: [0.1, 0.2, 0.3],
              text: { indices: [1, 5], values: [0.5, 0.3] },
            },
            payload: { text: "test" },
          },
        ],
      });
    });

    it("should use default options when not provided", async () => {
      const points = [
        {
          id: 1,
          vector: [0.1, 0.2, 0.3],
          sparseVector: { indices: [1], values: [0.5] },
          payload: { text: "test" },
        },
      ];

      await manager.addPointsWithSparseOptimized("test-collection", points);

      expect(mockClient.upsert).toHaveBeenCalledWith("test-collection", {
        wait: false,
        ordering: "weak",
        points: expect.any(Array),
      });
    });

    it("should handle empty points array gracefully", async () => {
      await manager.addPointsWithSparseOptimized("test-collection", []);

      // Should not call upsert for empty arrays
      expect(mockClient.upsert).not.toHaveBeenCalled();
    });

    it("should normalize string IDs to UUID format", async () => {
      const points = [
        {
          id: "my-optimized-doc",
          vector: [0.1, 0.2, 0.3],
          sparseVector: { indices: [1], values: [0.5] },
          payload: { text: "test" },
        },
      ];

      await manager.addPointsWithSparseOptimized("test-collection", points);

      const { calls } = mockClient.upsert.mock;
      expect(calls).toHaveLength(1);
      expect(calls[0][0]).toBe("test-collection");

      const normalizedId = calls[0][1].points[0].id;
      // Check that it's a valid UUID format
      expect(normalizedId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      expect(normalizedId).not.toBe("my-optimized-doc");
    });

    it("should throw error with error.data.status.error message", async () => {
      const points = [
        {
          id: 1,
          vector: [0.1, 0.2, 0.3],
          sparseVector: { indices: [1], values: [0.5] },
        },
      ];

      mockClient.upsert.mockRejectedValue({
        data: {
          status: {
            error: "Sparse vector not configured for this collection",
          },
        },
      });

      await expect(manager.addPointsWithSparseOptimized("test-collection", points)).rejects.toThrow(
        QdrantOperationError,
      );
    });

    it("should throw error with error.message fallback", async () => {
      const points = [
        {
          id: 1,
          vector: [0.1, 0.2, 0.3],
          sparseVector: { indices: [1], values: [0.5] },
        },
      ];

      mockClient.upsert.mockRejectedValue(new Error("Network timeout"));

      await expect(manager.addPointsWithSparseOptimized("test-collection", points)).rejects.toThrow(
        QdrantOperationError,
      );
    });

    it("should throw error with String(error) fallback", async () => {
      const points = [
        {
          id: 1,
          vector: [0.1, 0.2, 0.3],
          sparseVector: { indices: [1], values: [0.5] },
        },
      ];

      mockClient.upsert.mockRejectedValue("Unknown error occurred");

      await expect(manager.addPointsWithSparseOptimized("test-collection", points)).rejects.toThrow(
        QdrantOperationError,
      );
    });
  });

  // bd tea-rags-mcp-ivp12 — these asserted a `should` of BARE `match.value`
  // conditions. `relativePath` is text-indexed, so each of those was a full
  // collection scan (677–1002 ms apiece on the live self-index, 33,597 ms for
  // fifty). The invariant is unchanged — one delete request, OR over the paths,
  // exact per path — and each branch of the OR now carries the indexed text
  // condition that makes it index-served.
  describe("deletePointsByPaths", () => {
    it("should delete points with OR filter for multiple paths", async () => {
      mockClient.delete.mockResolvedValue({});

      const paths = ["src/file1.ts", "src/file2.ts", "src/file3.ts"];
      await manager.deletePointsByPaths("test-collection", paths);

      expect(mockClient.delete).toHaveBeenCalledWith("test-collection", {
        wait: true,
        filter: {
          should: paths.map((path) => ({
            must: [
              { key: "relativePath", match: { text: path } },
              { key: "relativePath", match: { value: path } },
            ],
          })),
        },
      });
    });

    it("should do nothing for empty paths array", async () => {
      await manager.deletePointsByPaths("test-collection", []);
      expect(mockClient.delete).not.toHaveBeenCalled();
    });

    it("should handle single path", async () => {
      mockClient.delete.mockResolvedValue({});

      await manager.deletePointsByPaths("test-collection", ["single.ts"]);

      expect(mockClient.delete).toHaveBeenCalledWith("test-collection", {
        wait: true,
        filter: {
          should: [
            {
              must: [
                { key: "relativePath", match: { text: "single.ts" } },
                { key: "relativePath", match: { value: "single.ts" } },
              ],
            },
          ],
        },
      });
    });

    /**
     * The same bound the scroll path carries, for the same reason: one branch
     * per path means an unbounded `should`, and ~1000 branches is what returned
     * 500s from embedded Qdrant under concurrent load (bd tea-rags-mcp-ivp12).
     * This is the L1 fallback, reached exactly when the collection is already
     * unhappy, so it is the worst place to send the request that tips it over.
     *
     * One delete per group, and the groups must partition the path set — a path
     * missing from every group is a file whose chunks survive the delete.
     */
    it("partitions a path set larger than one group across deletes", async () => {
      mockClient.delete.mockResolvedValue({});

      const paths = Array.from({ length: 450 }, (_, i) => `file${i}.ts`);
      await manager.deletePointsByPaths("test-collection", paths);

      expect(mockClient.delete).toHaveBeenCalledTimes(3); // ceil(450 / 200)

      const groups = mockClient.delete.mock.calls.map((call: unknown[]) =>
        (call[1] as { filter: { should: { must: { match: { value?: string } }[] }[] } }).filter.should.map(
          (branch) => branch.must.find((c) => c.match.value !== undefined)?.match.value,
        ),
      );

      expect(groups.map((g) => g.length)).toEqual([200, 200, 50]);
      expect(groups.flat()).toEqual(paths);
      // Every group is its own barrier: the delete is the operation, not a
      // phase of one, so none of them may return before Qdrant applied it.
      for (const call of mockClient.delete.mock.calls) expect((call[1] as { wait: boolean }).wait).toBe(true);
    });
  });

  describe("deletePointsByPathsBatched", () => {
    /**
     * Helper: make `scroll` return a fixed set of point IDs for a filter,
     * paginating when the result exceeds the page limit.
     */
    function mockScrollReturning(ids: (string | number)[]): void {
      let callIndex = 0;
      const pageSize = 1000;
      mockClient.scroll.mockImplementation(async () => {
        const start = callIndex * pageSize;
        const slice = ids.slice(start, start + pageSize);
        callIndex++;
        const hasMore = start + pageSize < ids.length;
        return {
          points: slice.map((id) => ({ id, payload: null })),
          next_page_offset: hasMore ? `offset-${callIndex}` : null,
        };
      });
    }

    it("should return immediately for empty paths", async () => {
      const result = await manager.deletePointsByPathsBatched("test-collection", [], {
        batchSize: 500,
        concurrency: 8,
      });

      expect(result.deletedPaths).toBe(0);
      expect(result.batchCount).toBe(0);
      expect(result.durationMs).toBe(0);
      expect(mockClient.scroll).not.toHaveBeenCalled();
      expect(mockClient.delete).not.toHaveBeenCalled();
    });

    it("uses scroll + delete-by-IDs instead of filter-based delete", async () => {
      mockScrollReturning(["id1", "id2", "id3"]);
      mockClient.delete.mockResolvedValue({});

      const paths = ["src/a.ts", "src/b.ts", "src/c.ts"];
      const result = await manager.deletePointsByPathsBatched("test-collection", paths, {
        batchSize: 500,
        concurrency: 1,
      });

      // one scroll per path, each with a filter + metadata-only projection
      expect(mockClient.scroll).toHaveBeenCalledTimes(3);
      for (const call of mockClient.scroll.mock.calls) {
        expect(call[1].with_payload).toBe(false);
        expect(call[1].with_vector).toBe(false);
      }
      // Membership over a TEXT-indexed key: one exact text+value pair per
      // request, not a MatchAny (a full collection scan on a text index,
      // bd tea-rags-mcp-ivp12) and not a wide `should` (~6 ms per branch at
      // 150k points, bd tea-rags-mcp-b4drg).
      const filters = mockClient.scroll.mock.calls.map((call: unknown[]) => (call[1] as { filter: unknown }).filter);
      expect(filters).toEqual(
        ["src/a.ts", "src/b.ts", "src/c.ts"].map((path) => ({
          must: [
            { key: "relativePath", match: { text: path } },
            { key: "relativePath", match: { value: path } },
          ],
        })),
      );

      // delete called with {points: ids}, NOT with filter
      expect(mockClient.delete).toHaveBeenCalledTimes(1);
      const deleteArgs = mockClient.delete.mock.calls[0][1];
      expect([...deleteArgs.points].sort()).toEqual(["id1", "id2", "id3"]);
      expect(deleteArgs.filter).toBeUndefined();

      expect(result.deletedPaths).toBe(3);
      expect(result.batchCount).toBe(1);
    });

    it("paginates scroll across multiple pages", async () => {
      const ids = Array.from({ length: 2500 }, (_, i) => `p${i}`);
      mockScrollReturning(ids);
      mockClient.delete.mockResolvedValue({});

      await manager.deletePointsByPathsBatched("test-collection", ["src/big.ts"], {
        batchSize: 500,
        concurrency: 1,
      });

      // 2500 IDs / 1000 per page = 3 scroll calls
      expect(mockClient.scroll).toHaveBeenCalledTimes(3);

      // 2nd+ calls carry offset; first does not
      expect(mockClient.scroll.mock.calls[0][1].offset).toBeUndefined();
      expect(mockClient.scroll.mock.calls[1][1].offset).toBe("offset-1");
      expect(mockClient.scroll.mock.calls[2][1].offset).toBe("offset-2");
    });

    it("splits IDs into chunks of `batchSize` for delete-by-IDs calls", async () => {
      // 5000 IDs, batchSize=2000 → 3 delete calls (2000 + 2000 + 1000)
      const ids = Array.from({ length: 5000 }, (_, i) => `p${i}`);
      mockScrollReturning(ids);
      mockClient.delete.mockResolvedValue({});

      await manager.deletePointsByPathsBatched("test-collection", ["src/huge.ts"], {
        batchSize: 2000,
        concurrency: 1,
      });

      expect(mockClient.delete).toHaveBeenCalledTimes(3);
      expect(mockClient.delete.mock.calls[0][1].points).toHaveLength(2000);
      expect(mockClient.delete.mock.calls[1][1].points).toHaveLength(2000);
      expect(mockClient.delete.mock.calls[2][1].points).toHaveLength(1000);

      // only the very last delete uses wait=true
      expect(mockClient.delete.mock.calls[0][1].wait).toBe(false);
      expect(mockClient.delete.mock.calls[1][1].wait).toBe(false);
      expect(mockClient.delete.mock.calls[2][1].wait).toBe(true);
    });

    it("skips delete call entirely when scroll returns no matches", async () => {
      mockScrollReturning([]);

      const result = await manager.deletePointsByPathsBatched("test-collection", ["src/missing.ts"], {
        batchSize: 500,
        concurrency: 1,
      });

      expect(mockClient.scroll).toHaveBeenCalledTimes(1);
      expect(mockClient.delete).not.toHaveBeenCalled();
      // deletedPaths reflects paths processed; batchCount=0 because no deletes fired.
      expect(result.deletedPaths).toBe(1);
      expect(result.batchCount).toBe(0);
    });

    it("scrolls once per path, never per group of paths", async () => {
      // Phase 1 is a read-only scroll pass with one exact pair per request
      // (bd tea-rags-mcp-b4drg) — no wide `should`, no per-path-batch chunking.
      // Reads are cheap; interleaving them with writes is what saturated
      // embedded Qdrant.
      mockScrollReturning(["id-a", "id-b"]);
      mockClient.delete.mockResolvedValue({});

      const paths = Array.from({ length: 25 }, (_, i) => `file${i}.ts`);
      await manager.deletePointsByPathsBatched("test-collection", paths, {
        batchSize: 10,
        concurrency: 2,
      });

      expect(mockClient.scroll).toHaveBeenCalledTimes(25);
    });

    /**
     * What must hold is a partition: every path asked for appears in exactly one
     * scroll — a path silently dropped here is a file whose chunks are never
     * deleted, which surfaces later as duplicate search hits rather than as an
     * error. Concurrency means the ORDER of requests is not part of the contract.
     */
    it("scrolls every path of a large set exactly once", async () => {
      mockScrollReturning(["id-a"]);
      mockClient.delete.mockResolvedValue({});

      const paths = Array.from({ length: 450 }, (_, i) => `file${i}.ts`);
      await manager.deletePointsByPathsBatched("test-collection", paths, {
        batchSize: 500,
        concurrency: 1,
      });

      expect(mockClient.scroll).toHaveBeenCalledTimes(450);

      const scrolled = mockClient.scroll.mock.calls.map(
        (call: unknown[]) =>
          (call[1] as { filter: { must: { match: { value?: string } }[] } }).filter.must.find(
            (c) => c.match.value !== undefined,
          )?.match.value,
      );

      expect([...scrolled].sort()).toEqual([...paths].sort());
    });

    it("parallelizes delete-by-IDs calls under concurrency limit", async () => {
      // 50 IDs / batchSize=10 → 5 delete calls; concurrency=2 caps parallel writes.
      const ids = Array.from({ length: 50 }, (_, i) => `p${i}`);
      mockScrollReturning(ids);
      let activeDeletes = 0;
      let maxActiveDeletes = 0;
      mockClient.delete.mockImplementation(async () => {
        activeDeletes++;
        maxActiveDeletes = Math.max(maxActiveDeletes, activeDeletes);
        await new Promise((r) => setTimeout(r, 10));
        activeDeletes--;
        return {};
      });

      const result = await manager.deletePointsByPathsBatched("test-collection", ["a.ts"], {
        batchSize: 10,
        concurrency: 2,
      });

      expect(mockClient.delete).toHaveBeenCalledTimes(5);
      expect(result.batchCount).toBe(5);
      // Concurrency cap: never more than `concurrency + 1` in flight (final chunk races).
      expect(maxActiveDeletes).toBeLessThanOrEqual(3);
    });

    it("reports cumulative progress per delete chunk", async () => {
      const ids = Array.from({ length: 10 }, (_, i) => `p${i}`);
      mockScrollReturning(ids);
      mockClient.delete.mockResolvedValue({});

      const paths = Array.from({ length: 15 }, (_, i) => `file${i}.ts`);
      const progressCalls: [number, number][] = [];

      // 10 IDs / batchSize=5 → 2 delete chunks → 2 progress calls.
      await manager.deletePointsByPathsBatched("test-collection", paths, {
        batchSize: 5,
        concurrency: 1,
        onProgress: (deleted, total) => {
          progressCalls.push([deleted, total]);
        },
      });

      expect(progressCalls.length).toBeGreaterThan(0);
      expect(progressCalls[progressCalls.length - 1]).toEqual([15, 15]);
    });

    it("propagates scroll errors", async () => {
      mockClient.scroll.mockRejectedValue(new Error("Scroll failed"));

      await expect(
        manager.deletePointsByPathsBatched("test-collection", ["a.ts"], {
          batchSize: 500,
          concurrency: 1,
        }),
      ).rejects.toThrow("Scroll failed");

      expect(mockClient.delete).not.toHaveBeenCalled();
    });

    it("propagates delete errors", async () => {
      mockScrollReturning(["id1"]);
      mockClient.delete.mockRejectedValue(new Error("Delete failed"));

      await expect(
        manager.deletePointsByPathsBatched("test-collection", ["a.ts"], {
          batchSize: 500,
          concurrency: 1,
        }),
      ).rejects.toThrow("Delete failed");
    });

    it("calculates duration correctly", async () => {
      mockScrollReturning(["id1"]);
      mockClient.delete.mockImplementation(async () => {
        await new Promise((r) => setTimeout(r, 10));
        return {};
      });

      const result = await manager.deletePointsByPathsBatched("test-collection", ["a.ts"], {
        batchSize: 500,
        concurrency: 1,
      });

      expect(result.durationMs).toBeGreaterThan(0);
    });
  });

  describe("createPayloadIndex", () => {
    it("should create a keyword payload index", async () => {
      await manager.createPayloadIndex("test-collection", "relativePath", "keyword");

      expect(mockClient.createPayloadIndex).toHaveBeenCalledWith("test-collection", {
        field_name: "relativePath",
        field_schema: "keyword",
        wait: true,
      });
    });

    it("should create an integer payload index", async () => {
      await manager.createPayloadIndex("test-collection", "startLine", "integer");

      expect(mockClient.createPayloadIndex).toHaveBeenCalledWith("test-collection", {
        field_name: "startLine",
        field_schema: "integer",
        wait: true,
      });
    });

    it("should create a text payload index for full-text search", async () => {
      await manager.createPayloadIndex("test-collection", "content", "text");

      expect(mockClient.createPayloadIndex).toHaveBeenCalledWith("test-collection", {
        field_name: "content",
        field_schema: "text",
        wait: true,
      });
    });
  });

  describe("hasPayloadIndex", () => {
    it("should return true if index exists", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "test-collection",
        payload_schema: {
          relativePath: { data_type: "keyword", points: 1000 },
        },
        config: { params: { vectors: { size: 768, distance: "Cosine" } } },
      });

      const exists = await manager.hasPayloadIndex("test-collection", "relativePath");

      expect(exists).toBe(true);
    });

    it("should return false if index does not exist", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "test-collection",
        payload_schema: {},
        config: { params: { vectors: { size: 768, distance: "Cosine" } } },
      });

      const exists = await manager.hasPayloadIndex("test-collection", "relativePath");

      expect(exists).toBe(false);
    });

    it("should return false if payload_schema is undefined", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "test-collection",
        config: { params: { vectors: { size: 768, distance: "Cosine" } } },
      });

      const exists = await manager.hasPayloadIndex("test-collection", "relativePath");

      expect(exists).toBe(false);
    });

    it("should return false on error", async () => {
      mockClient.getCollection.mockRejectedValue(new Error("Collection not found"));

      const exists = await manager.hasPayloadIndex("test-collection", "relativePath");

      expect(exists).toBe(false);
    });
  });

  describe("ensurePayloadIndex", () => {
    it("should create index if it does not exist", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "test-collection",
        payload_schema: {},
        config: { params: { vectors: { size: 768, distance: "Cosine" } } },
      });

      const created = await manager.ensurePayloadIndex("test-collection", "relativePath", "keyword");

      expect(created).toBe(true);
      expect(mockClient.createPayloadIndex).toHaveBeenCalledWith("test-collection", {
        field_name: "relativePath",
        field_schema: "keyword",
        wait: true,
      });
    });

    it("should not create index if it already exists", async () => {
      mockClient.getCollection.mockResolvedValue({
        collection_name: "test-collection",
        payload_schema: {
          relativePath: { data_type: "keyword", points: 1000 },
        },
        config: { params: { vectors: { size: 768, distance: "Cosine" } } },
      });

      const created = await manager.ensurePayloadIndex("test-collection", "relativePath", "keyword");

      expect(created).toBe(false);
      expect(mockClient.createPayloadIndex).not.toHaveBeenCalled();
    });
  });

  describe("setPayload", () => {
    it("should call client.setPayload with normalized IDs and defaults", async () => {
      await manager.setPayload(
        "test-collection",
        { git: { ageDays: 5 } },
        {
          points: ["point-1", "point-2"],
        },
      );

      expect(mockClient.setPayload).toHaveBeenCalledWith("test-collection", {
        payload: { git: { ageDays: 5 } },
        points: [expect.any(String), expect.any(String)],
        filter: undefined,
        wait: false,
        ordering: "weak",
      });
    });

    it("should pass custom wait and ordering options", async () => {
      await manager.setPayload(
        "test-collection",
        { key: "value" },
        {
          points: ["id-1"],
          wait: true,
          ordering: "strong",
        },
      );

      expect(mockClient.setPayload).toHaveBeenCalledWith("test-collection", {
        payload: { key: "value" },
        points: [expect.any(String)],
        filter: undefined,
        wait: true,
        ordering: "strong",
      });
    });

    it("should support filter-based payload update", async () => {
      const filter = { must: [{ key: "language", match: { value: "typescript" } }] };
      await manager.setPayload("test-collection", { reviewed: true }, { filter });

      expect(mockClient.setPayload).toHaveBeenCalledWith("test-collection", {
        payload: { reviewed: true },
        points: undefined,
        filter,
        wait: false,
        ordering: "weak",
      });
    });
  });

  describe("batchSetPayload", () => {
    it("reports the waited write's wait_timeout status (yf4je)", async () => {
      mockClient.batchUpdate.mockResolvedValueOnce([{ operation_id: 3, status: "wait_timeout" }]);

      await expect(
        manager.batchSetPayload("test-collection", [{ payload: { a: 1 }, points: ["id-1"] }], { wait: true }),
      ).resolves.toBe("wait_timeout");
    });

    it("should early return on empty operations", async () => {
      await manager.batchSetPayload("test-collection", []);

      expect(mockClient.batchUpdate).not.toHaveBeenCalled();
    });

    it("should call batchUpdate with set_payload operations", async () => {
      const operations = [
        { payload: { git: { ageDays: 1 } }, points: ["id-1"] as (string | number)[] },
        { payload: { git: { ageDays: 2 } }, points: ["id-2"] as (string | number)[] },
      ];

      await manager.batchSetPayload("test-collection", operations);

      expect(mockClient.batchUpdate).toHaveBeenCalledWith("test-collection", {
        operations: [
          { set_payload: { payload: { git: { ageDays: 1 } }, points: [expect.any(String)] } },
          { set_payload: { payload: { git: { ageDays: 2 } }, points: [expect.any(String)] } },
        ],
        wait: false,
        ordering: "weak",
      });
    });

    it("should split into sub-batches of 100", async () => {
      const operations = Array.from({ length: 150 }, (_, i) => ({
        payload: { index: i },
        points: [`id-${i}`] as (string | number)[],
      }));

      await manager.batchSetPayload("test-collection", operations);

      // Should have been called twice: batch of 100 + batch of 50
      expect(mockClient.batchUpdate).toHaveBeenCalledTimes(2);

      // First batch: 100 operations, wait=false (not last)
      const firstCall = mockClient.batchUpdate.mock.calls[0];
      expect(firstCall[1].operations).toHaveLength(100);
      expect(firstCall[1].wait).toBe(false);

      // Second batch: 50 operations, wait=false (default)
      const secondCall = mockClient.batchUpdate.mock.calls[1];
      expect(secondCall[1].operations).toHaveLength(50);
    });

    it("should pass custom wait option to last batch", async () => {
      const operations = Array.from({ length: 150 }, (_, i) => ({
        payload: { index: i },
        points: [`id-${i}`] as (string | number)[],
      }));

      await manager.batchSetPayload("test-collection", operations, { wait: true });

      // Last batch should have wait=true
      const lastCall = mockClient.batchUpdate.mock.calls[1];
      expect(lastCall[1].wait).toBe(true);

      // Non-last batch should have wait=false
      const firstCall = mockClient.batchUpdate.mock.calls[0];
      expect(firstCall[1].wait).toBe(false);
    });

    it("should include key in set_payload when op.key is provided", async () => {
      const operations = [{ payload: { git: { ageDays: 1 } }, points: ["id-1"] as (string | number)[], key: "git" }];

      await manager.batchSetPayload("test-collection", operations);

      expect(mockClient.batchUpdate).toHaveBeenCalledWith("test-collection", {
        operations: [
          {
            set_payload: {
              payload: { git: { ageDays: 1 } },
              points: [expect.any(String)],
              key: "git",
            },
          },
        ],
        wait: false,
        ordering: "weak",
      });
    });
  });

  describe("batchDeletePayload", () => {
    it("should early return on empty operations", async () => {
      await manager.batchDeletePayload("test-collection", []);

      expect(mockClient.batchUpdate).not.toHaveBeenCalled();
    });

    it("folds every delete into ONE batchUpdate of delete_payload operations addressed by point", async () => {
      await manager.batchDeletePayload("test-collection", [
        { keys: ["git.chunk.ageDays"], points: ["id-1", "id-2"] },
        { keys: ["git.file.lastModifiedAt", "git.file.ageDays"], points: ["id-3"] },
      ]);

      expect(mockClient.batchUpdate).toHaveBeenCalledTimes(1);
      expect(mockClient.batchUpdate).toHaveBeenCalledWith("test-collection", {
        operations: [
          { delete_payload: { keys: ["git.chunk.ageDays"], points: [expect.any(String), expect.any(String)] } },
          { delete_payload: { keys: ["git.file.lastModifiedAt", "git.file.ageDays"], points: [expect.any(String)] } },
        ],
        wait: false,
        ordering: "weak",
      });
    });

    it("splits into sub-batches of 100 operations", async () => {
      const operations = Array.from({ length: 150 }, (_, i) => ({ keys: [`k${i}`], points: [`id-${i}`] }));

      await manager.batchDeletePayload("test-collection", operations);

      expect(mockClient.batchUpdate).toHaveBeenCalledTimes(2);
      expect(mockClient.batchUpdate.mock.calls[0][1].operations).toHaveLength(100);
      expect(mockClient.batchUpdate.mock.calls[1][1].operations).toHaveLength(50);
    });
  });

  describe("awaitQueuedUpdates", () => {
    // bd tea-rags-mcp-vnmj1 — a read issued after `wait: false` updates does not
    // see them until they are applied; a `wait: true` update is sequenced behind
    // them. The barrier must be such an update while changing nothing: a filter
    // matching no point, so it also needs no point to exist.
    it("sends one wait:true update whose filter selects no point", async () => {
      await manager.awaitQueuedUpdates("test-collection");

      expect(mockClient.batchUpdate).toHaveBeenCalledTimes(1);
      const [collection, request] = mockClient.batchUpdate.mock.calls[0];
      expect(collection).toBe("test-collection");
      expect(request.wait).toBe(true);
      expect(request.operations).toHaveLength(1);
      expect(request.operations[0].delete_payload.filter).toEqual({ must: [{ has_id: [] }] });
      expect(request.operations[0].delete_payload.points).toBeUndefined();
    });

    // bd tea-rags-mcp-yf4je — Qdrant answers a wait:true update that outlives its
    // server-side wait with a SUCCESSFUL response carrying `wait_timeout`.
    it("reports wait_timeout when Qdrant's wait ran out before the queue drained", async () => {
      mockClient.batchUpdate.mockResolvedValueOnce([{ operation_id: 7, status: "wait_timeout" }]);

      await expect(manager.awaitQueuedUpdates("test-collection")).resolves.toBe("wait_timeout");
    });

    it("reports completed when Qdrant applied the barrier", async () => {
      mockClient.batchUpdate.mockResolvedValueOnce([{ operation_id: 7, status: "completed" }]);

      await expect(manager.awaitQueuedUpdates("test-collection")).resolves.toBe("completed");
    });
  });

  describe("deletePayloadKeys", () => {
    it("should call client.deletePayload with keys and empty filter by default", async () => {
      await manager.deletePayloadKeys("test-collection", ["parentName"]);

      expect(mockClient.deletePayload).toHaveBeenCalledWith("test-collection", {
        keys: ["parentName"],
        filter: {},
        wait: true,
      });
    });

    it("should pass filter when provided", async () => {
      const filter = { must: [{ key: "language", match: { value: "typescript" } }] };
      await manager.deletePayloadKeys("test-collection", ["parentName", "oldField"], filter);

      expect(mockClient.deletePayload).toHaveBeenCalledWith("test-collection", {
        keys: ["parentName", "oldField"],
        filter,
        wait: true,
      });
    });
  });

  describe("scrollOrdered", () => {
    it("should scroll points ordered by payload field", async () => {
      mockClient.scroll.mockResolvedValueOnce({
        points: [
          { id: "a", payload: { methodLines: 200 } },
          { id: "b", payload: { methodLines: 100 } },
        ],
      });

      const results = await manager.scrollOrdered("test", { key: "methodLines", direction: "desc" }, 10);

      expect(results).toEqual([
        { id: "a", payload: { methodLines: 200 } },
        { id: "b", payload: { methodLines: 100 } },
      ]);
      expect(mockClient.scroll).toHaveBeenCalledWith("test", {
        limit: 10,
        with_payload: true,
        with_vector: false,
        order_by: { key: "methodLines", direction: "desc" },
      });
    });

    it("should pass filter when provided", async () => {
      mockClient.scroll.mockResolvedValueOnce({ points: [] });

      await manager.scrollOrdered("test", { key: "methodLines", direction: "desc" }, 5, {
        must: [{ key: "language", match: { value: "typescript" } }],
      });

      expect(mockClient.scroll).toHaveBeenCalledWith("test", expect.objectContaining({ filter: expect.any(Object) }));
    });

    it("should filter out points with null payload", async () => {
      mockClient.scroll.mockResolvedValueOnce({
        points: [
          { id: "a", payload: { methodLines: 200 } },
          { id: "b", payload: null },
          { id: "c", payload: undefined },
        ],
      });

      const results = await manager.scrollOrdered("test", { key: "methodLines", direction: "desc" }, 10);
      expect(results).toHaveLength(1);
      expect(results[0].id).toBe("a");
    });

    it("should throw with descriptive error on failure", async () => {
      mockClient.scroll.mockRejectedValueOnce(new Error("connection refused"));

      await expect(manager.scrollOrdered("test", { key: "methodLines", direction: "desc" }, 10)).rejects.toThrow(
        QdrantOperationError,
      );
    });
  });

  describe("queryGroups", () => {
    it("should group results by payload field, one hit per group at groupSize 1", async () => {
      mockClient.getCollection.mockResolvedValueOnce({
        config: { params: { vectors: { size: 384, distance: "Cosine" } } },
        points_count: 100,
      });
      mockClient.queryGroups.mockResolvedValueOnce({
        groups: [
          {
            id: "src/auth.ts",
            hits: [{ id: "id1", score: 0.9, payload: { relativePath: "src/auth.ts" } }],
          },
          {
            id: "src/db.ts",
            hits: [{ id: "id2", score: 0.8, payload: { relativePath: "src/db.ts" } }],
          },
        ],
      });

      const results = await manager.queryGroups("test", [0.1, 0.2], {
        groupBy: "relativePath",
        groupSize: 1,
        limit: 10,
      });

      expect(results).toHaveLength(2);
      expect(results[0]).toEqual({ id: "id1", score: 0.9, payload: { relativePath: "src/auth.ts" } });
      expect(results[1]).toEqual({ id: "id2", score: 0.8, payload: { relativePath: "src/db.ts" } });
    });

    // tea-rags-mcp-zrma: group_size is forwarded to Qdrant, so the server sends
    // that many hits per group — the adapter used to keep only the first,
    // making the parameter a no-op for every caller above it.
    it("returns every hit of each group in group order when groupSize exceeds 1", async () => {
      mockClient.getCollection.mockResolvedValueOnce({
        config: { params: { vectors: { size: 384, distance: "Cosine" } } },
        points_count: 100,
      });
      mockClient.queryGroups.mockResolvedValueOnce({
        groups: [
          {
            id: "src/auth.ts",
            hits: [{ id: "id1", score: 0.9, payload: { relativePath: "src/auth.ts" } }],
          },
          {
            id: "src/db.ts",
            hits: [
              { id: "id2", score: 0.8, payload: { relativePath: "src/db.ts" } },
              { id: "id3", score: 0.7, payload: { relativePath: "src/db.ts" } },
            ],
          },
        ],
      });

      const results = await manager.queryGroups("test", [0.1, 0.2], {
        groupBy: "relativePath",
        groupSize: 3,
        limit: 10,
      });

      expect(results.map((r) => r.id)).toEqual(["id1", "id2", "id3"]);
      expect(mockClient.queryGroups.mock.calls.at(-1)?.[1]).toMatchObject({ group_size: 3 });
    });

    it("should pass filter to queryGroups", async () => {
      mockClient.getCollection.mockResolvedValueOnce({
        config: { params: { vectors: { size: 384, distance: "Cosine" } } },
        points_count: 10,
      });
      mockClient.queryGroups.mockResolvedValueOnce({ groups: [] });

      const filter = { must: [{ key: "language", match: { value: "typescript" } }] };
      await manager.queryGroups("test", [0.1], { groupBy: "relativePath", limit: 5, filter });

      expect(mockClient.queryGroups).toHaveBeenCalledWith(
        "test",
        expect.objectContaining({
          filter: withServicePointExclusions(filter),
          group_by: "relativePath",
          group_size: 1,
          limit: 5,
        }),
      );
    });

    it("should use named vector for hybrid collections", async () => {
      mockClient.getCollection.mockResolvedValueOnce({
        config: {
          params: {
            vectors: {
              dense: { size: 384, distance: "Cosine" },
            },
            sparse_vectors: { bm25: {} },
          },
        },
        points_count: 10,
      });
      mockClient.queryGroups.mockResolvedValueOnce({ groups: [] });

      await manager.queryGroups("hybrid-col", [0.1], { groupBy: "relativePath", limit: 5 });

      expect(mockClient.queryGroups).toHaveBeenCalledWith(
        "hybrid-col",
        expect.objectContaining({ query: [0.1], using: "dense" }),
      );
    });

    it("should handle empty groups", async () => {
      mockClient.getCollection.mockResolvedValueOnce({
        config: { params: { vectors: { size: 384, distance: "Cosine" } } },
        points_count: 0,
      });
      mockClient.queryGroups.mockResolvedValueOnce({ groups: [] });

      const results = await manager.queryGroups("test", [0.1], { groupBy: "relativePath", limit: 10 });
      expect(results).toHaveLength(0);
    });
  });

  describe("scrollFieldValues", () => {
    it("should return unique field values from all pages", async () => {
      mockClient.scroll
        .mockResolvedValueOnce({
          points: [
            { payload: { relativePath: "src/a.ts" } },
            { payload: { relativePath: "src/b.ts" } },
            { payload: { relativePath: "src/a.ts" } }, // duplicate
          ],
          next_page_offset: "page2",
        })
        .mockResolvedValueOnce({
          points: [{ payload: { relativePath: "src/c.ts" } }],
          next_page_offset: null,
        });

      const values = await manager.scrollFieldValues("test-col", "relativePath");
      expect(values).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
      expect(mockClient.scroll).toHaveBeenCalledTimes(2);
      expect(mockClient.scroll).toHaveBeenCalledWith("test-col", {
        limit: 1000,
        offset: undefined,
        with_payload: { include: ["relativePath"] },
        with_vector: false,
      });
    });

    it("should handle empty collection", async () => {
      mockClient.scroll.mockResolvedValueOnce({ points: [], next_page_offset: null });

      const values = await manager.scrollFieldValues("test-col", "relativePath");
      expect(values).toEqual([]);
    });

    it("should skip non-string values", async () => {
      mockClient.scroll.mockResolvedValueOnce({
        points: [{ payload: { relativePath: "src/a.ts" } }, { payload: { relativePath: 123 } }, { payload: {} }],
        next_page_offset: null,
      });

      const values = await manager.scrollFieldValues("test-col", "relativePath");
      expect(values).toEqual(["src/a.ts"]);
    });
  });

  describe("updateCollectionSparseConfig", () => {
    it("calls updateCollection with sparse_vectors idf config", async () => {
      await manager.updateCollectionSparseConfig("my-collection");

      expect(mockClient.updateCollection).toHaveBeenCalledWith("my-collection", {
        sparse_vectors: { text: { modifier: "idf" } },
      });
    });
  });

  describe("scrollWithVectors", () => {
    it("yields a batch with id, payload, and vector", async () => {
      mockClient.scroll.mockResolvedValueOnce({
        points: [
          { id: "abc", payload: { lang: "ts" }, vector: [0.1, 0.2] },
          { id: "def", payload: { lang: "js" }, vector: [0.3, 0.4] },
        ],
        next_page_offset: null,
      });

      const batches: { id: string | number; payload: Record<string, unknown>; vector: unknown }[][] = [];
      for await (const batch of manager.scrollWithVectors("test-col")) {
        batches.push(batch);
      }

      expect(batches).toHaveLength(1);
      expect(batches[0]).toEqual([
        { id: "abc", payload: { lang: "ts" }, vector: [0.1, 0.2] },
        { id: "def", payload: { lang: "js" }, vector: [0.3, 0.4] },
      ]);
      expect(mockClient.scroll).toHaveBeenCalledWith("test-col", {
        limit: 100,
        offset: undefined,
        with_payload: true,
        with_vector: true,
      });
    });

    it("handles pagination across multiple pages", async () => {
      mockClient.scroll
        .mockResolvedValueOnce({
          points: [{ id: 1, payload: { x: "a" }, vector: [0.1] }],
          next_page_offset: "cursor-1",
        })
        .mockResolvedValueOnce({
          points: [{ id: 2, payload: { x: "b" }, vector: [0.2] }],
          next_page_offset: null,
        });

      const batches: { id: string | number; payload: Record<string, unknown>; vector: unknown }[][] = [];
      for await (const batch of manager.scrollWithVectors("test-col", 50)) {
        batches.push(batch);
      }

      expect(batches).toHaveLength(2);
      expect(batches[0][0].id).toBe(1);
      expect(batches[1][0].id).toBe(2);
      expect(mockClient.scroll).toHaveBeenCalledTimes(2);
      expect(mockClient.scroll).toHaveBeenNthCalledWith(1, "test-col", {
        limit: 50,
        offset: undefined,
        with_payload: true,
        with_vector: true,
      });
      expect(mockClient.scroll).toHaveBeenNthCalledWith(2, "test-col", {
        limit: 50,
        offset: "cursor-1",
        with_payload: true,
        with_vector: true,
      });
    });

    it("handles named vectors ({ dense: [...] })", async () => {
      mockClient.scroll.mockResolvedValueOnce({
        points: [{ id: "x", payload: { a: 1 }, vector: { dense: [0.5, 0.6] } }],
        next_page_offset: null,
      });

      const batches: { id: string | number; payload: Record<string, unknown>; vector: unknown }[][] = [];
      for await (const batch of manager.scrollWithVectors("test-col")) {
        batches.push(batch);
      }

      expect(batches[0][0].vector).toEqual({ dense: [0.5, 0.6] });
    });

    it("skips points missing payload or vector", async () => {
      mockClient.scroll.mockResolvedValueOnce({
        points: [
          { id: 1, payload: null, vector: [0.1] },
          { id: 2, payload: { a: 1 }, vector: null },
          { id: 3, payload: { b: 2 }, vector: [0.3] },
        ],
        next_page_offset: null,
      });

      const batches: { id: string | number; payload: Record<string, unknown>; vector: unknown }[][] = [];
      for await (const batch of manager.scrollWithVectors("test-col")) {
        batches.push(batch);
      }

      expect(batches).toHaveLength(1);
      expect(batches[0]).toHaveLength(1);
      expect(batches[0][0].id).toBe(3);
    });
  });

  describe("connection error propagation via call() guard", () => {
    const connectionErrors = [
      "fetch failed",
      "connect ECONNREFUSED 127.0.0.1:6333",
      "getaddrinfo ENOTFOUND qdrant",
      "socket hang up",
      "network error",
      "connect ECONNRESET",
      "connect ETIMEDOUT",
    ];

    for (const msg of connectionErrors) {
      it(`converts "${msg}" to QdrantUnavailableError across methods`, async () => {
        const { QdrantUnavailableError } = await import("../../../../src/core/adapters/qdrant/errors.js");
        const error = new Error(msg);

        // listCollections
        mockClient.getCollections.mockRejectedValueOnce(error);
        await expect(manager.listCollections()).rejects.toThrow(QdrantUnavailableError);

        // deleteCollection
        mockClient.deleteCollection.mockRejectedValueOnce(error);
        await expect(manager.deleteCollection("col")).rejects.toThrow(QdrantUnavailableError);
      });
    }

    it("does NOT treat non-Error non-object thrown values as connection errors", async () => {
      mockClient.getCollections.mockRejectedValueOnce("string error");

      await expect(manager.listCollections()).rejects.toBe("string error");
    });

    it("does NOT convert HTTP business errors (status > 0) to QdrantUnavailableError", async () => {
      const httpError = Object.assign(new Error("Bad Request"), { status: 400 });
      mockClient.getCollections.mockRejectedValueOnce(httpError);

      // Should throw the original error, not QdrantUnavailableError
      await expect(manager.listCollections()).rejects.toThrow("Bad Request");
    });

    it("propagates connection errors through search", async () => {
      const { QdrantUnavailableError } = await import("../../../../src/core/adapters/qdrant/errors.js");
      mockClient.getCollection.mockResolvedValueOnce({
        config: { params: { vectors: { size: 3, distance: "Cosine" } } },
        points_count: 0,
      });
      mockClient.search.mockRejectedValueOnce(new Error("fetch failed"));

      await expect(manager.search("col", [0.1, 0.2, 0.3])).rejects.toThrow(QdrantUnavailableError);
    });

    it("propagates connection errors through scroll operations", async () => {
      const { QdrantUnavailableError } = await import("../../../../src/core/adapters/qdrant/errors.js");
      mockClient.scroll.mockRejectedValueOnce(new Error("ECONNREFUSED"));

      await expect(manager.scrollFieldValues("col", "field")).rejects.toThrow(QdrantUnavailableError);
    });

    it("propagates connection errors through setPayload", async () => {
      const { QdrantUnavailableError } = await import("../../../../src/core/adapters/qdrant/errors.js");
      mockClient.setPayload.mockRejectedValueOnce(new Error("fetch failed"));

      await expect(manager.setPayload("col", { key: "value" }, { points: ["id1"], wait: true })).rejects.toThrow(
        QdrantUnavailableError,
      );
    });

    it("propagates connection errors through updateCollection", async () => {
      const { QdrantUnavailableError } = await import("../../../../src/core/adapters/qdrant/errors.js");
      mockClient.updateCollection.mockRejectedValueOnce(new Error("ECONNREFUSED"));

      await expect(manager.pauseOptimizer("col")).rejects.toThrow(QdrantUnavailableError);
    });

    it("propagates connection errors through deletePoints", async () => {
      const { QdrantUnavailableError } = await import("../../../../src/core/adapters/qdrant/errors.js");
      mockClient.delete.mockRejectedValueOnce(new Error("socket hang up"));

      await expect(manager.deletePoints("col", ["id1"])).rejects.toThrow(QdrantUnavailableError);
    });

    it("propagates connection errors through batchUpdate", async () => {
      const { QdrantUnavailableError } = await import("../../../../src/core/adapters/qdrant/errors.js");
      mockClient.batchUpdate.mockRejectedValueOnce(new Error("ETIMEDOUT"));

      await expect(manager.batchSetPayload("col", [{ payload: { k: "v" }, points: ["id1"] }])).rejects.toThrow(
        QdrantUnavailableError,
      );
    });

    it("throws QdrantStartingError when daemon phase is 'starting'", async () => {
      const { QdrantStartingError } = await import("../../../../src/core/adapters/qdrant/errors.js");
      const { QdrantManager } = await import("../../../../src/core/adapters/qdrant/client.js");

      const startingManager = new QdrantManager("http://127.0.0.1:6333", undefined, undefined, {
        startupPhase: () => "starting",
        pid: 99999,
        storagePath: "/tmp/qdrant-test",
      });

      (startingManager as any).client = mockClient;
      mockClient.getCollections.mockRejectedValueOnce(new Error("fetch failed"));

      await expect(startingManager.listCollections()).rejects.toThrow(QdrantStartingError);
    });

    it("throws QdrantRecoveringError when daemon phase is 'recovering'", async () => {
      const { QdrantRecoveringError } = await import("../../../../src/core/adapters/qdrant/errors.js");
      const { QdrantManager } = await import("../../../../src/core/adapters/qdrant/client.js");

      const recoveringManager = new QdrantManager("http://127.0.0.1:6333", undefined, undefined, {
        startupPhase: () => "recovering",
        pid: 99999,
        storagePath: "/tmp/qdrant-test",
      });

      (recoveringManager as any).client = mockClient;
      mockClient.getCollections.mockRejectedValueOnce(new Error("ECONNREFUSED"));

      await expect(recoveringManager.listCollections()).rejects.toThrow(QdrantRecoveringError);
    });

    it("throws QdrantUnavailableError when daemon phase is null (dead or external)", async () => {
      const { QdrantUnavailableError, QdrantStartingError, QdrantRecoveringError } =
        await import("../../../../src/core/adapters/qdrant/errors.js");
      const { QdrantManager } = await import("../../../../src/core/adapters/qdrant/client.js");

      const deadManager = new QdrantManager("http://127.0.0.1:6333", undefined, undefined, {
        startupPhase: () => null,
        pid: 99999,
        storagePath: "/tmp/qdrant-test",
      });

      (deadManager as any).client = mockClient;
      mockClient.getCollections.mockRejectedValueOnce(new Error("ECONNREFUSED"));

      await expect(deadManager.listCollections()).rejects.toThrow(QdrantUnavailableError);
      mockClient.getCollections.mockRejectedValueOnce(new Error("ECONNREFUSED"));
      const p = deadManager.listCollections();
      await expect(p).rejects.not.toThrow(QdrantStartingError);
      mockClient.getCollections.mockRejectedValueOnce(new Error("ECONNREFUSED"));
      await expect(deadManager.listCollections()).rejects.not.toThrow(QdrantRecoveringError);
    });

    it("throws QdrantUnavailableError when no daemon probe provided (external Qdrant)", async () => {
      const { QdrantUnavailableError } = await import("../../../../src/core/adapters/qdrant/errors.js");
      const { QdrantManager } = await import("../../../../src/core/adapters/qdrant/client.js");

      const externalManager = new QdrantManager("http://127.0.0.1:6333");

      (externalManager as any).client = mockClient;
      mockClient.getCollections.mockRejectedValueOnce(new Error("ECONNREFUSED"));

      await expect(externalManager.listCollections()).rejects.toThrow(QdrantUnavailableError);
    });

    it("isEmbedded is true when constructed with an embedded daemon probe", () => {
      const mgr = new QdrantManager("http://127.0.0.1:57331", undefined, undefined, {
        startupPhase: () => "recovering",
        pid: 99999,
        storagePath: "/tmp/qdrant-test",
      });
      expect(mgr.isEmbedded).toBe(true);
    });

    it("isEmbedded is false when constructed without a daemon probe (external Qdrant)", () => {
      const mgr = new QdrantManager("http://127.0.0.1:6333");
      expect(mgr.isEmbedded).toBe(false);
    });
  });

  describe("countPoints", () => {
    it("returns count with filter", async () => {
      mockClient.count.mockResolvedValueOnce({ count: 5 });

      const result = await manager.countPoints("col", {
        should: [{ key: "relativePath", match: { value: "src/foo.ts" } }],
      });

      expect(result).toBe(5);
      expect(mockClient.count).toHaveBeenCalledWith("col", {
        filter: { should: [{ key: "relativePath", match: { value: "src/foo.ts" } }] },
        exact: true,
      });
    });

    it("returns count without filter", async () => {
      mockClient.count.mockResolvedValueOnce({ count: 42 });

      const result = await manager.countPoints("col");

      expect(result).toBe(42);
      expect(mockClient.count).toHaveBeenCalledWith("col", { filter: undefined, exact: true });
    });

    it("wraps non-connection errors in QdrantOperationError", async () => {
      const rawError = Object.assign(new Error("Internal Server Error"), {
        data: { status: { error: "too many filter conditions" } },
      });
      mockClient.count.mockRejectedValueOnce(rawError);

      const err = await manager.countPoints("col", { should: [] }).catch((e) => e);
      expect(err).toBeInstanceOf(QdrantOperationError);
      expect(err.message).toContain("too many filter conditions");
    });

    it("throws QdrantOptimizationInProgressError when count fails and collection is yellow", async () => {
      const rawError = new Error("This operation was aborted");
      // Two rejections: the count hangs on the first client AND on the fresh
      // one the transport retry installs — both attempts must time out for the
      // yellow probe to matter.
      mockClient.count.mockRejectedValueOnce(rawError).mockRejectedValueOnce(rawError);
      mockClient.getCollection.mockResolvedValueOnce({
        collection_name: "col",
        status: "yellow",
        optimizer_status: "ok",
        config: { params: { vectors: { size: 384, distance: "Cosine" } } },
        points_count: 100,
      });

      const callsBefore = mockClient.count.mock.calls.length;
      const err = await manager.countPoints("col").catch((e) => e);

      expect(err).toBeInstanceOf(QdrantOptimizationInProgressError);
      expect(err.cause).toBe(rawError);
      expect(mockClient.count.mock.calls.length - callsBefore).toBe(2);
    });

    it("keeps a persistent hang typed as unavailability when the probe cannot answer either", async () => {
      const { QdrantUnavailableError: Unavailable } = await import("../../../../src/core/adapters/qdrant/errors.js");
      const rawError = new Error("This operation was aborted");
      mockClient.count.mockRejectedValueOnce(rawError).mockRejectedValueOnce(rawError);
      mockClient.getCollection.mockRejectedValueOnce(new Error("fetch failed"));

      const err = await manager.countPoints("col").catch((e) => e);

      expect(err).toBeInstanceOf(Unavailable);
      expect(err.cause).toBe(rawError);
    });

    it("falls through to QdrantOperationError when count fails but collection is green", async () => {
      const rawError = Object.assign(new Error("boom"), {
        data: { status: { error: "transient" } },
      });
      mockClient.count.mockRejectedValueOnce(rawError);
      mockClient.getCollection.mockResolvedValueOnce({
        collection_name: "col",
        status: "green",
        optimizer_status: "ok",
        config: { params: { vectors: { size: 384, distance: "Cosine" } } },
        points_count: 100,
      });

      const err = await manager.countPoints("col").catch((e) => e);

      expect(err).toBeInstanceOf(QdrantOperationError);
      expect(err.message).toContain("transient");
    });

    it("falls through to QdrantOperationError when probe itself fails", async () => {
      const rawError = new Error("aborted");
      mockClient.count.mockRejectedValueOnce(rawError);
      mockClient.getCollection.mockRejectedValueOnce(new Error("probe failed"));

      const err = await manager.countPoints("col").catch((e) => e);

      expect(err).toBeInstanceOf(QdrantOperationError);
    });
  });

  describe("reconnect on connection error", () => {
    it("retries with new URL when reconnect returns a new URL", async () => {
      const reconnect = vi.fn().mockReturnValue("http://127.0.0.1:99999");
      const mgr = new QdrantManager("http://127.0.0.1:11111", undefined, reconnect);

      // First call fails, second succeeds (after reconnect recreates client)
      mockClient.getCollections
        .mockRejectedValueOnce(new Error("ECONNREFUSED"))
        .mockResolvedValueOnce({ collections: [{ name: "test" }] });

      const result = await mgr.listCollections();

      expect(reconnect).toHaveBeenCalledOnce();
      expect(mgr.url).toBe("http://127.0.0.1:99999");
      expect(result).toEqual(["test"]);
    });

    it("awaits an async reconnect that re-resolves to a respawned daemon", async () => {
      // Embedded re-resolve respawns a fresh daemon — an async operation.
      const reconnect = vi.fn().mockResolvedValue("http://127.0.0.1:88888");
      const mgr = new QdrantManager("http://127.0.0.1:11111", undefined, reconnect);

      mockClient.getCollections
        .mockRejectedValueOnce(new Error("ECONNREFUSED"))
        .mockResolvedValueOnce({ collections: [{ name: "respawned" }] });

      const result = await mgr.listCollections();

      expect(reconnect).toHaveBeenCalledOnce();
      expect(mgr.url).toBe("http://127.0.0.1:88888");
      expect(result).toEqual(["respawned"]);
    });

    it("throws QdrantUnavailableError when reconnect returns null", async () => {
      const { QdrantUnavailableError } = await import("../../../../src/core/adapters/qdrant/errors.js");
      const reconnect = vi.fn().mockReturnValue(null);
      const mgr = new QdrantManager("http://127.0.0.1:11111", undefined, reconnect);

      mockClient.getCollections.mockRejectedValueOnce(new Error("ECONNREFUSED"));

      await expect(mgr.listCollections()).rejects.toThrow(QdrantUnavailableError);
      expect(reconnect).toHaveBeenCalledOnce();
    });

    it("throws QdrantUnavailableError without reconnect callback", async () => {
      const { QdrantUnavailableError } = await import("../../../../src/core/adapters/qdrant/errors.js");

      mockClient.getCollections.mockRejectedValueOnce(new Error("ECONNREFUSED"));

      await expect(manager.listCollections()).rejects.toThrow(QdrantUnavailableError);
    });
  });

  describe("checkHealth", () => {
    it("should return true when Qdrant is reachable", async () => {
      mockClient.getCollections.mockResolvedValueOnce({ collections: [] });

      const result = await manager.checkHealth();

      expect(result).toBe(true);
      expect(mockClient.getCollections).toHaveBeenCalled();
    });

    it("should return false when Qdrant is unreachable", async () => {
      mockClient.getCollections.mockRejectedValueOnce(new TypeError("fetch failed"));

      const result = await manager.checkHealth();

      expect(result).toBe(false);
    });
  });

  describe("getServerVersion", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("returns the daemon's reported version from GET /", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({ ok: true, json: async () => ({ title: "qdrant", version: "1.18.2" }) }),
      );

      await expect(manager.getServerVersion()).resolves.toBe("1.18.2");
    });

    it("returns undefined when the root probe rejects", async () => {
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));

      await expect(manager.getServerVersion()).resolves.toBeUndefined();
    });

    it("returns undefined on a non-ok response", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503, json: async () => ({}) }));

      await expect(manager.getServerVersion()).resolves.toBeUndefined();
    });

    it("returns undefined when the version field is absent", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ title: "qdrant" }) }));

      await expect(manager.getServerVersion()).resolves.toBeUndefined();
    });
  });
});

describe("QdrantManager.getCollectionDiskBytes", () => {
  let storageRoot: string | undefined;

  afterEach(() => {
    if (storageRoot) rmSync(storageRoot, { recursive: true, force: true });
    storageRoot = undefined;
  });

  function embeddedManager(storagePath: string): QdrantManager {
    const daemon = { startupPhase: () => null, pid: 4321, storagePath };
    return new QdrantManager("http://localhost:6333", undefined, undefined, daemon);
  }

  it("sums actual on-disk size (allocated blocks) recursively under <storagePath>/collections/<name>", async () => {
    storageRoot = mkdtempSync(join(tmpdir(), "tea-rags-disk-"));
    const collectionDir = join(storageRoot, "collections", "code_abc");
    mkdirSync(join(collectionDir, "0", "segments"), { recursive: true });
    const metaPath = join(collectionDir, "meta.json");
    const vecPath = join(collectionDir, "0", "segments", "vectors.bin");
    writeFileSync(metaPath, "x".repeat(100));
    writeFileSync(vecPath, Buffer.alloc(400));
    // Qdrant preallocates sparse files: getCollectionDiskBytes accounts allocated
    // blocks (× 512), not logical size — compute the expected sum the same way.
    const expected = statSync(metaPath).blocks * 512 + statSync(vecPath).blocks * 512;

    const manager = embeddedManager(storageRoot);

    await expect(manager.getCollectionDiskBytes("code_abc")).resolves.toBe(expected);
  });

  it("resolves an alias to the active physical collection dir before sizing", async () => {
    storageRoot = mkdtempSync(join(tmpdir(), "tea-rags-disk-"));
    // On disk the data lives under the PHYSICAL name (`code_8b243ffe_v30`); the
    // caller passes the ALIAS (`code_8b243ffe`). Sizing the alias path directly
    // would miss the dir entirely → undefined. resolveActive must redirect it.
    const physicalDir = join(storageRoot, "collections", "code_8b243ffe_v30");
    mkdirSync(physicalDir, { recursive: true });
    const metaPath = join(physicalDir, "meta.json");
    writeFileSync(metaPath, Buffer.alloc(250));
    const expected = statSync(metaPath).blocks * 512;
    mockClient.getAliases.mockResolvedValueOnce({
      aliases: [{ alias_name: "code_8b243ffe", collection_name: "code_8b243ffe_v30" }],
    });

    const manager = embeddedManager(storageRoot);

    await expect(manager.getCollectionDiskBytes("code_8b243ffe")).resolves.toBe(expected);
  });

  it("returns undefined for external Qdrant (no daemon probe, no filesystem access)", async () => {
    const manager = new QdrantManager("http://localhost:6333");

    await expect(manager.getCollectionDiskBytes("code_abc")).resolves.toBeUndefined();
  });

  it("returns undefined when the collection directory is missing (error swallowed)", async () => {
    storageRoot = mkdtempSync(join(tmpdir(), "tea-rags-disk-"));
    const manager = embeddedManager(storageRoot);

    await expect(manager.getCollectionDiskBytes("never_indexed")).resolves.toBeUndefined();
  });
});
