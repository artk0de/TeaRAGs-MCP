/**
 * bd tea-rags-mcp-ay678 — `LlamaServerPoolDispatcher#servingEndpoints` reads the
 * pool already serving a model without starting, healing or provisioning one,
 * so a status probe can name the live pool and never launch servers.
 */

import { describe, expect, it, vi } from "vitest";

import {
  LlamaServerPoolDispatcher,
  type LlamaServerPoolDispatcherDeps,
} from "../../../../../src/core/adapters/llama-server/pools/pool-dispatcher.js";
import type { LlamaServerPoolRecord } from "../../../../../src/core/adapters/llama-server/pools/pool-registry.js";

const MODEL = "brokkai/Muninn-small";

function recordFor(model: string, ports: number[]): LlamaServerPoolRecord {
  return {
    model,
    ggufPath: `/models/${model}.gguf`,
    binary: "/bin/llama-server",
    instances: ports.map((port, i) => ({ pid: 100 + i, port, logPath: `/logs/${port}.log` })),
    args: ["-m", `/models/${model}.gguf`],
    startedAt: "2026-12-17T00:00:00.000Z",
  };
}

function dispatcherOver(records: LlamaServerPoolRecord[], accepts: (url: string) => boolean) {
  const start = vi.fn();
  const restart = vi.fn();
  const provision = vi.fn();
  const deps = {
    dataDir: "/nonexistent",
    pools: {
      start,
      restart,
      endpointsFor: (record: LlamaServerPoolRecord) =>
        record.instances.map((instance) => `http://127.0.0.1:${instance.port}`),
    },
    provisioner: { provision },
    readRecords: vi.fn(async () => records),
    portAcceptsConnection: vi.fn(async (url: string) => accepts(url)),
    bench: vi.fn(async () => 2),
    lock: { pid: process.pid, isAlive: () => true, now: () => 0, sleep: async () => {} },
    instances: 2,
    idleSeconds: 300,
    launch: { slots: 4, gpuLayers: 999, flashAttention: true },
    build: "b12032",
  } as unknown as LlamaServerPoolDispatcherDeps;
  return { dispatcher: new LlamaServerPoolDispatcher(deps), start, restart, provision };
}

describe("LlamaServerPoolDispatcher#servingEndpoints (ay678)", () => {
  it("returns the endpoints of the recorded pool whose instances all accept", async () => {
    const { dispatcher, start, restart, provision } = dispatcherOver([recordFor(MODEL, [42001, 42002])], () => true);

    expect(await dispatcher.servingEndpoints(MODEL)).toEqual(["http://127.0.0.1:42001", "http://127.0.0.1:42002"]);
    expect(start).not.toHaveBeenCalled();
    expect(restart).not.toHaveBeenCalled();
    expect(provision).not.toHaveBeenCalled();
  });

  it("no record for the model → none, nothing provisioned (negative)", async () => {
    const { dispatcher, provision } = dispatcherOver([recordFor("other/model", [42001])], () => true);

    expect(await dispatcher.servingEndpoints(MODEL)).toEqual([]);
    expect(provision).not.toHaveBeenCalled();
  });

  it("a recorded pool with a dead instance → none, nothing restarted (negative)", async () => {
    const { dispatcher, restart } = dispatcherOver(
      [recordFor(MODEL, [42001, 42002])],
      (url) => url !== "http://127.0.0.1:42002",
    );

    expect(await dispatcher.servingEndpoints(MODEL)).toEqual([]);
    expect(restart).not.toHaveBeenCalled();
  });
});
