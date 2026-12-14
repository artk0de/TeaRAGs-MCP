/**
 * `buildEmbeddingBinding` for a managed llama-server pool (bd tea-rags-mcp-lfs8e.8):
 * the pool is ensured eagerly in the background, the binding's `ready` never
 * waits on it, a failure is reported rather than thrown, and the model guard
 * is the one every other provider gets (spec §7).
 */

import { describe, expect, it, vi } from "vitest";

import { buildEmbeddingBinding } from "../../src/bootstrap/embedding-binding.js";
import { EmbeddingModelMismatchError } from "../../src/core/adapters/embeddings/errors.js";
import { LlamaServerPoolProvisionError } from "../../src/core/adapters/llama-server/pools/errors.js";
import { INDEXING_METADATA_ID } from "../../src/core/contracts/constants.js";
import type { EmbeddingConfig } from "../../src/core/contracts/types/config.js";

function mockQdrant(markerModel = "model-a") {
  return {
    getPoint: vi.fn().mockResolvedValue({ id: INDEXING_METADATA_ID, payload: { embeddingModel: markerModel } }),
    setPayload: vi.fn().mockResolvedValue(undefined),
    addPoints: vi.fn().mockResolvedValue(undefined),
    addPointsWithSparse: vi.fn().mockResolvedValue(undefined),
    getCollectionInfo: vi.fn().mockResolvedValue({ hybridEnabled: false }),
    collectionExists: vi.fn().mockResolvedValue(true),
  } as never;
}

function managed(model: string): EmbeddingConfig {
  return { provider: "llama-server", llamaServerManaged: true, model, dimensions: 768, tune: {} } as EmbeddingConfig;
}

const basePaths = { models: "/tmp/m", daemonSocket: "/tmp/s", daemonPid: "/tmp/p", dataDir: "/tmp/tea-rags-test" };

describe("buildEmbeddingBinding — managed llama-server pool", () => {
  it("fires ensurePool once in the background and ready does not await it", async () => {
    let release: (() => void) | undefined;
    const ensurePool = vi.fn(
      async () =>
        new Promise<never>((_resolve, reject) => {
          release = () => {
            reject(new Error("never settles in this test"));
          };
        }),
    );
    const dispatcher = { ensurePool, inFlight: vi.fn(() => ({ phase: "downloading" as const })) };

    const { ready } = buildEmbeddingBinding(managed("model-b"), {
      qdrant: mockQdrant(),
      paths: { ...basePaths, llamaServerDispatcher: dispatcher },
    });

    // Fired synchronously by the binding itself, before anything embeds.
    expect(ensurePool).toHaveBeenCalledWith("model-b");
    await expect(ready).resolves.toBeUndefined();
    expect(new Set(ensurePool.mock.calls.map((c) => (c as unknown[])[0]))).toEqual(new Set(["model-b"]));
    release?.();
  });

  it("a failed eager ensure is logged, never thrown and never an unhandled rejection", async () => {
    const error = new LlamaServerPoolProvisionError("model-b", "network", new Error("offline"), "Check the network");
    const dispatcher = { ensurePool: vi.fn(async () => Promise.reject(error)), inFlight: vi.fn(() => undefined) };
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const { ready } = buildEmbeddingBinding(managed("model-b"), {
        qdrant: mockQdrant(),
        paths: { ...basePaths, llamaServerDispatcher: dispatcher },
      });
      await expect(ready).resolves.toBeUndefined();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(unhandled).not.toHaveBeenCalled();
      expect(stderr.mock.calls.map((c) => String(c[0])).join("")).toContain("model-b");
    } finally {
      process.off("unhandledRejection", unhandled);
      stderr.mockRestore();
    }
  });

  it("the eager ensure asks for the configured (new) model, not a previously served one", () => {
    const ensurePool = vi.fn(async () => Promise.reject(new Error("x")));
    const dispatcher = { ensurePool, inFlight: vi.fn(() => undefined) };
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      buildEmbeddingBinding(managed("model-a"), {
        qdrant: mockQdrant(),
        paths: { ...basePaths, llamaServerDispatcher: dispatcher },
      });
      const callsBefore = ensurePool.mock.calls.length;
      buildEmbeddingBinding(managed("model-b"), {
        qdrant: mockQdrant(),
        paths: { ...basePaths, llamaServerDispatcher: dispatcher },
      });
      // The switched binding asks for model-b only — never model-a again.
      const switched = ensurePool.mock.calls.slice(callsBefore).map((c) => (c as unknown[])[0]);
      expect(switched.length).toBeGreaterThan(0);
      expect(new Set(switched)).toEqual(new Set(["model-b"]));
    } finally {
      stderr.mockRestore();
    }
  });

  it("an explicit non-managed provider never touches the dispatcher (negative)", async () => {
    const dispatcher = { ensurePool: vi.fn(), inFlight: vi.fn() };
    const { ready } = buildEmbeddingBinding(
      { provider: "openai", model: "text-embedding-3-small", openaiApiKey: "k", tune: {} } as EmbeddingConfig,
      { qdrant: mockQdrant(), paths: { ...basePaths, llamaServerDispatcher: dispatcher } },
    );
    await ready.catch(() => undefined);
    expect(dispatcher.ensurePool).not.toHaveBeenCalled();
    expect(dispatcher.inFlight).not.toHaveBeenCalled();
  });

  it("the model-mismatch guard still fires in managed mode: same type, message and no write (spec §7)", async () => {
    const qdrant = mockQdrant("model-a") as unknown as {
      addPoints: ReturnType<typeof vi.fn>;
      setPayload: ReturnType<typeof vi.fn>;
    };
    const dispatcher = {
      ensurePool: vi.fn(async () => new Promise<never>(() => undefined)),
      inFlight: vi.fn(() => undefined),
    };
    const {
      binding: { modelGuard },
    } = buildEmbeddingBinding(managed("model-b"), {
      qdrant: qdrant as never,
      paths: { ...basePaths, llamaServerDispatcher: dispatcher },
    });

    await expect(modelGuard.ensureMatch("code_indexed_with_a")).rejects.toThrow(EmbeddingModelMismatchError);
    await expect(modelGuard.ensureMatch("code_indexed_with_a")).rejects.toThrow(/model-a.*model-b/);
    expect(qdrant.addPoints).not.toHaveBeenCalled();
    expect(qdrant.setPayload).not.toHaveBeenCalled();
  });
});

describe("buildEmbeddingBinding — deferred managed pool start (one-shot process)", () => {
  it("neither ensures the pool nor probes model info at startup; the first embed provisions it", async () => {
    const ensurePool = vi.fn(async () => Promise.reject(new Error("offline in this test")));
    const dispatcher = { ensurePool, inFlight: vi.fn(() => undefined) };

    const {
      binding: { embeddings },
      ready,
    } = buildEmbeddingBinding(managed("model-b"), {
      qdrant: mockQdrant(),
      paths: { ...basePaths, llamaServerDispatcher: dispatcher },
      deferManagedPoolStart: true,
    });

    await expect(ready).resolves.toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 10));
    // A one-shot command that never embeds must never start a pool.
    expect(ensurePool).not.toHaveBeenCalled();

    // Lazy provisioning stays: the first real embed asks the dispatcher.
    await embeddings.embed("hello").catch(() => undefined);
    expect(ensurePool).toHaveBeenCalledWith("model-b");
  });

  it("a non-managed provider is untouched by the defer decision (negative)", async () => {
    const dispatcher = { ensurePool: vi.fn(), inFlight: vi.fn() };
    const { ready } = buildEmbeddingBinding(
      { provider: "openai", model: "text-embedding-3-small", openaiApiKey: "k", tune: {} } as EmbeddingConfig,
      { qdrant: mockQdrant(), paths: { ...basePaths, llamaServerDispatcher: dispatcher }, deferManagedPoolStart: true },
    );
    await ready.catch(() => undefined);
    expect(dispatcher.ensurePool).not.toHaveBeenCalled();
  });
});
