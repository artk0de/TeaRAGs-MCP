/**
 * bd tea-rags-mcp-ay678 — the process pool runtime forwards the read-only
 * `servingEndpoints` to its dispatcher, so a managed provider built over it can
 * report the live pool from a health probe without ensuring one.
 */

import { describe, expect, it, vi } from "vitest";

import { LlamaServerPoolRuntime } from "../../src/bootstrap/llama-server-pool-runtime.js";

const spec = { dataDir: "/tmp/tea-rags-test", instances: "auto" as const, idleSeconds: 300 };

describe("LlamaServerPoolRuntime — servingEndpoints (ay678)", () => {
  it("reads the dispatcher's serving endpoints and ensures nothing", async () => {
    const dispatcher = {
      ensurePool: vi.fn(),
      inFlight: vi.fn(() => undefined),
      servingEndpoints: vi.fn(async () => ["http://127.0.0.1:42001"]),
    };
    const runtime = new LlamaServerPoolRuntime({ buildDispatcher: () => dispatcher, log: () => undefined });

    const port = runtime.dispatcherFor(spec);

    expect(await port.servingEndpoints?.("model-b")).toEqual(["http://127.0.0.1:42001"]);
    expect(dispatcher.servingEndpoints).toHaveBeenCalledWith("model-b");
    expect(dispatcher.ensurePool).not.toHaveBeenCalled();
    expect(runtime.readLlamaServerPoolHealth("model-b")).toBeUndefined();
  });

  it("a dispatcher without the read reports no serving pool (negative)", async () => {
    const dispatcher = { ensurePool: vi.fn(), inFlight: vi.fn(() => undefined) };
    const runtime = new LlamaServerPoolRuntime({ buildDispatcher: () => dispatcher, log: () => undefined });

    expect(await runtime.dispatcherFor(spec).servingEndpoints?.("model-b")).toEqual([]);
    expect(dispatcher.ensurePool).not.toHaveBeenCalled();
  });
});
