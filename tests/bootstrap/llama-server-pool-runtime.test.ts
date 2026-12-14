/**
 * The process-wide llama-server pool runtime (bd tea-rags-mcp-lfs8e.8): ONE
 * dispatcher per process shared by every embedding provider, and the
 * provisioning health `infraHealth` / `prime` report for a managed model.
 */

import { describe, expect, it, vi } from "vitest";

import type { AppConfig } from "../../src/bootstrap/config/index.js";
import { embeddingPathsOf, LlamaServerPoolRuntime } from "../../src/bootstrap/llama-server-pool-runtime.js";
import { EmbeddingProviderFactory } from "../../src/core/adapters/embeddings/factory.js";
import { LlamaServerPoolProvisionError } from "../../src/core/adapters/llama-server/pools/errors.js";
import type { LlamaServerPoolProvisionWarning } from "../../src/core/adapters/llama-server/pools/pool-provisioner.js";
import type { EmbeddingConfig } from "../../src/core/contracts/types/config.js";

type FakeDispatcher = {
  ensurePool: ReturnType<typeof vi.fn>;
  inFlight: ReturnType<typeof vi.fn>;
};

function fakeDispatcher(): FakeDispatcher {
  return {
    ensurePool: vi.fn(async () => ({ endpoints: ["http://127.0.0.1:41001"], outcome: "started", record: {} })),
    inFlight: vi.fn(() => undefined),
  };
}

function runtimeOver(dispatcher: FakeDispatcher) {
  let warn: ((w: LlamaServerPoolProvisionWarning) => void) | undefined;
  const buildDispatcher = vi.fn((spec: { onWarning: (w: LlamaServerPoolProvisionWarning) => void }) => {
    warn = spec.onWarning;
    return dispatcher as never;
  });
  const runtime = new LlamaServerPoolRuntime({ buildDispatcher, log: () => undefined });
  return { runtime, buildDispatcher, warn: (w: LlamaServerPoolProvisionWarning) => warn?.(w) };
}

const spec = { dataDir: "/tmp/tea-rags-test", instances: "auto" as const, idleSeconds: 300 };

const managed: EmbeddingConfig = {
  provider: "llama-server",
  llamaServerManaged: true,
  model: "model-b",
  tune: {},
} as EmbeddingConfig;

function appConfig(): AppConfig {
  return {
    paths: {
      appData: "/tmp/tea-rags-test",
      models: "/tmp/tea-rags-test/models",
      daemonSocket: "/tmp/tea-rags-test/onnx.sock",
      daemonPid: "/tmp/tea-rags-test/onnx-daemon.pid",
      embeddingEndpointHealth: "/tmp/tea-rags-test/embedding-endpoint-health.json",
    },
  } as AppConfig;
}

describe("LlamaServerPoolRuntime — one dispatcher per process", () => {
  it("hands every caller the same dispatcher and builds the real one once, on first ensure", async () => {
    const dispatcher = fakeDispatcher();
    const { runtime, buildDispatcher } = runtimeOver(dispatcher);

    const first = runtime.dispatcherFor(spec);
    const second = runtime.dispatcherFor({ ...spec, instances: 3 });
    expect(second).toBe(first);
    expect(buildDispatcher).not.toHaveBeenCalled();

    await first.ensurePool("model-a");
    await second.ensurePool("model-b");
    expect(buildDispatcher).toHaveBeenCalledTimes(1);
    expect(dispatcher.ensurePool.mock.calls.map((c) => c[0])).toEqual(["model-a", "model-b"]);
  });

  it("two provider-factory creates over embeddingPathsOf share one dispatcher instance", () => {
    const { runtime } = runtimeOver(fakeDispatcher());
    const pathsA = embeddingPathsOf(appConfig(), managed, runtime);
    const pathsB = embeddingPathsOf(appConfig(), { ...managed, model: "model-c" }, runtime);

    expect(pathsA.llamaServerDispatcher).toBeDefined();
    expect(pathsB.llamaServerDispatcher).toBe(pathsA.llamaServerDispatcher);
    expect(pathsA.dataDir).toBe("/tmp/tea-rags-test");
    expect(() => EmbeddingProviderFactory.create(managed, pathsA)).not.toThrow();
    expect(() => EmbeddingProviderFactory.create({ ...managed, model: "model-c" }, pathsB)).not.toThrow();
  });

  it("an explicit non-managed provider never builds a dispatcher", () => {
    const { runtime, buildDispatcher } = runtimeOver(fakeDispatcher());
    const paths = embeddingPathsOf(
      appConfig(),
      { provider: "openai", model: "m", openaiApiKey: "k", tune: {} } as EmbeddingConfig,
      runtime,
    );
    EmbeddingProviderFactory.create(
      { provider: "openai", model: "m", openaiApiKey: "k", tune: {} } as EmbeddingConfig,
      paths,
    );
    expect(buildDispatcher).not.toHaveBeenCalled();
  });
});

describe("LlamaServerPoolRuntime — provisioning health", () => {
  it("reports nothing for a healthy model (negative)", async () => {
    const { runtime } = runtimeOver(fakeDispatcher());
    expect(runtime.readLlamaServerPoolHealth("model-b")).toBeUndefined();
    await runtime.dispatcherFor(spec).ensurePool("model-b");
    expect(runtime.readLlamaServerPoolHealth("model-b")).toBeUndefined();
  });

  it("reports provisioning with phase and percent while an ensure is in flight", () => {
    const dispatcher = fakeDispatcher();
    dispatcher.inFlight.mockReturnValue({ phase: "downloading", percent: 42 });
    const { runtime } = runtimeOver(dispatcher);
    void runtime.dispatcherFor(spec).ensurePool("model-b");

    expect(runtime.readLlamaServerPoolHealth("model-b")).toMatchObject({
      model: "model-b",
      state: "provisioning",
      phase: "downloading",
      percent: 42,
    });
  });

  it("reports degraded with the warning cause while a retried download is in flight", () => {
    const dispatcher = fakeDispatcher();
    dispatcher.inFlight.mockReturnValue({ phase: "downloading", percent: 10 });
    const { runtime, warn } = runtimeOver(dispatcher);
    void runtime.dispatcherFor(spec).ensurePool("model-b");
    warn({ model: "model-b", attempt: 1, maxAttempts: 3, cause: "ECONNRESET" });

    const health = runtime.readLlamaServerPoolHealth("model-b");
    expect(health).toMatchObject({ model: "model-b", state: "degraded", phase: "downloading" });
    expect(health?.message).toContain("ECONNRESET");
    expect(health?.message).toContain("model-b");
  });

  it("reports failed with the model, the failure kind and the typed error's hint", async () => {
    const dispatcher = fakeDispatcher();
    const error = new LlamaServerPoolProvisionError("model-b", "checksum", new Error("sha mismatch"), "Re-run ensure");
    dispatcher.ensurePool.mockRejectedValue(error);
    const { runtime } = runtimeOver(dispatcher);

    await expect(runtime.dispatcherFor(spec).ensurePool("model-b")).rejects.toBe(error);
    const health = runtime.readLlamaServerPoolHealth("model-b");
    expect(health).toMatchObject({ model: "model-b", state: "failed", failure: "checksum", hint: "Re-run ensure" });
    expect(health?.message).toContain("model-b");
    expect(health?.message).toContain("checksum");
  });

  it("a later successful ensure clears the recorded failure", async () => {
    const dispatcher = fakeDispatcher();
    dispatcher.ensurePool.mockRejectedValueOnce(
      new LlamaServerPoolProvisionError("model-b", "network", new Error("offline"), "Check the network"),
    );
    const { runtime } = runtimeOver(dispatcher);
    const port = runtime.dispatcherFor(spec);
    await expect(port.ensurePool("model-b")).rejects.toThrow();
    await port.ensurePool("model-b");
    expect(runtime.readLlamaServerPoolHealth("model-b")).toBeUndefined();
  });
});

describe("LlamaServerPoolRuntime — model switch", () => {
  it("a failed ensure of the new model does not fall back to the old model's pool (negative)", async () => {
    const dispatcher = fakeDispatcher();
    const { runtime } = runtimeOver(dispatcher);
    const port = runtime.dispatcherFor(spec);
    await port.ensurePool("model-a");
    dispatcher.ensurePool.mockRejectedValueOnce(
      new LlamaServerPoolProvisionError("model-b", "no-asset", new Error("404"), "Pick another model"),
    );

    await expect(port.ensurePool("model-b")).rejects.toThrow(LlamaServerPoolProvisionError);
    expect(dispatcher.ensurePool.mock.calls.map((c) => c[0])).toEqual(["model-a", "model-b"]);
    expect(runtime.readLlamaServerPoolHealth("model-b")?.state).toBe("failed");
    expect(runtime.readLlamaServerPoolHealth("model-a")).toBeUndefined();
  });
});
