import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LlamaServerPoolDispatcher,
  type LlamaServerPoolDispatcherDeps,
} from "../../../../../src/core/adapters/llama-server/pools/pool-dispatcher.js";
import type { LlamaServerPoolRecord } from "../../../../../src/core/adapters/llama-server/pools/pool-registry.js";

const MODEL = "nomic-ai/CodeRankEmbed";
const PORTS = [41001, 41002, 41003, 41004];

function poolRecord(): LlamaServerPoolRecord {
  return {
    model: MODEL,
    ggufPath: `/models/${MODEL}.gguf`,
    binary: "/bin/llama-server",
    instances: PORTS.map((port, i) => ({ pid: 100 + i, port, logPath: `/logs/${port}.log` })),
    args: ["-m", `/models/${MODEL}.gguf`],
    startedAt: "2026-12-14T00:00:00.000Z",
  };
}

/** Partial heal (bd tea-rags-mcp-yu6le): a pool with some dead instances restarts only those. */
describe("LlamaServerPoolDispatcher#ensurePool — partially dead pool", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "pool-dispatcher-heal-"));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  function deps(record: LlamaServerPoolRecord, accepting: (port: number) => boolean) {
    const restartInstances = vi.fn(async (r: LlamaServerPoolRecord, ports: readonly number[]) => ({
      ...r,
      instances: r.instances.map((instance, i) =>
        ports.includes(instance.port) ? { ...instance, pid: 900 + i } : instance,
      ),
    }));
    const d: LlamaServerPoolDispatcherDeps = {
      dataDir,
      pools: {
        start: vi.fn(async () => record),
        restart: vi.fn(async (r: LlamaServerPoolRecord) => ({ ...r, startedAt: "restarted" })),
        restartInstances,
        endpointsFor: (r: LlamaServerPoolRecord) => r.instances.map((instance) => `http://127.0.0.1:${instance.port}`),
      },
      provisioner: { provision: vi.fn(async () => Promise.reject(new Error("must not provision"))) },
      readRecords: vi.fn(async () => [record]),
      portAcceptsConnection: vi.fn(async (url: string) => accepting(Number(new URL(url).port))),
      bench: vi.fn(async () => 4),
      lock: { pid: process.pid, isAlive: () => true, now: () => 0, sleep: async () => {} },
      instances: 4,
      idleSeconds: 300,
      launch: { slots: 4, gpuLayers: 999, flashAttention: true },
      build: "b12032",
    };
    return { d, restartInstances };
  }

  it("1 of 4 dead → restarts only that port, live pids unchanged, record updated, outcome restarted", async () => {
    const record = poolRecord();
    const { d, restartInstances } = deps(record, (port) => port !== 41003);

    const result = await new LlamaServerPoolDispatcher(d).ensurePool(MODEL);

    expect(restartInstances).toHaveBeenCalledTimes(1);
    expect(restartInstances).toHaveBeenCalledWith(record, [41003]);
    expect(result.outcome).toBe("restarted");
    expect(result.record.instances.map((i) => i.pid)).toEqual([100, 101, 902, 103]);
    expect(result.endpoints).toEqual(PORTS.map((port) => `http://127.0.0.1:${port}`));
    expect(d.pools.restart).not.toHaveBeenCalled();
    expect(d.pools.start).not.toHaveBeenCalled();
    expect(d.provisioner.provision).not.toHaveBeenCalled();
  });

  it("all instances alive → reused, nothing restarted (negative)", async () => {
    const record = poolRecord();
    const { d, restartInstances } = deps(record, () => true);

    const result = await new LlamaServerPoolDispatcher(d).ensurePool(MODEL);

    expect(result.outcome).toBe("reused");
    expect(restartInstances).not.toHaveBeenCalled();
    expect(d.pools.restart).not.toHaveBeenCalled();
  });

  it("a sleeping instance still accepts TCP and is not restarted (negative)", async () => {
    // Idle sleep unloads the weights but keeps the port open: the TCP liveness probe answers.
    const record = poolRecord();
    const sleeping = new Set([41002]);
    const { d, restartInstances } = deps(record, (port) => sleeping.has(port) || port !== 41004);

    const result = await new LlamaServerPoolDispatcher(d).ensurePool(MODEL);

    expect(restartInstances).toHaveBeenCalledWith(record, [41004]);
    expect(result.record.instances.find((i) => i.port === 41002)?.pid).toBe(101);
  });

  it("all instances dead → the existing full restart path, no subset restart (negative)", async () => {
    const record = poolRecord();
    const { d, restartInstances } = deps(record, () => false);

    const result = await new LlamaServerPoolDispatcher(d).ensurePool(MODEL);

    expect(result.outcome).toBe("restarted");
    expect(d.pools.restart).toHaveBeenCalledWith(record);
    expect(restartInstances).not.toHaveBeenCalled();
  });

  it("a subset restart that fails leaves the live instances serving: outcome reused, the error logged", async () => {
    const record = poolRecord();
    const { d, restartInstances } = deps(record, (port) => port !== 41001);
    restartInstances.mockRejectedValueOnce(new Error("port 41001 held"));
    const lines: string[] = [];
    d.log = (line) => lines.push(line);

    const result = await new LlamaServerPoolDispatcher(d).ensurePool(MODEL);

    expect(result.outcome).toBe("reused");
    expect(result.record).toEqual(record);
    expect(lines.some((line) => line.includes("41001") && line.includes("port 41001 held"))).toBe(true);
  });
});
