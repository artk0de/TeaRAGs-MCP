import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LlamaServerPoolProvisioningError } from "../../../../../src/core/adapters/llama-server/pools/errors.js";
import {
  readCachedPoolInstances,
  writeCachedPoolInstances,
} from "../../../../../src/core/adapters/llama-server/pools/pool-bench-cache.js";
import {
  LlamaServerPoolDispatcher,
  type LlamaServerPoolDispatcherDeps,
} from "../../../../../src/core/adapters/llama-server/pools/pool-dispatcher.js";
import type { LlamaServerProvisionedModel } from "../../../../../src/core/adapters/llama-server/pools/pool-provisioner.js";
import {
  writeLlamaServerPoolRecords,
  type LlamaServerPoolRecord,
} from "../../../../../src/core/adapters/llama-server/pools/pool-registry.js";
import { productionLlamaServerPoolDispatcher } from "../../../../../src/core/adapters/llama-server/pools/production-deps.js";

const MODEL = "nomic-ai/CodeRankEmbed";
const OTHER_MODEL = "jinaai/jina-embeddings-v2-base-code";
const BUILD = "b12032";
const LAUNCH = { slots: 4, gpuLayers: 999, flashAttention: true };

function recordFor(model: string, ports: number[] = [41001, 41002]): LlamaServerPoolRecord {
  return {
    model,
    ggufPath: `/models/${model}.gguf`,
    binary: "/bin/llama-server",
    instances: ports.map((port, i) => ({ pid: 100 + i, port, logPath: `/logs/${port}.log` })),
    args: ["-m", `/models/${model}.gguf`],
    startedAt: "2026-12-14T00:00:00.000Z",
  };
}

function provisionedFor(model: string): LlamaServerProvisionedModel {
  return {
    model,
    binary: "/bin/llama-server",
    backend: "metal",
    gguf: { path: `/models/${model}.gguf`, window: 8192 },
  };
}

/** A promise plus the hooks that settle it — lets a test hold a fake mid-flight. */
function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: Error) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("LlamaServerPoolDispatcher#ensurePool", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "pool-dispatcher-"));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  function deps(overrides: Partial<LlamaServerPoolDispatcherDeps> = {}): LlamaServerPoolDispatcherDeps {
    return {
      dataDir,
      pools: {
        start: vi.fn(async (o: { model: string; instances: number }) =>
          recordFor(
            o.model,
            Array.from({ length: o.instances }, (_, i) => 42000 + i),
          ),
        ),
        restart: vi.fn(async (record: LlamaServerPoolRecord) => ({ ...record, startedAt: "restarted" })),
        endpointsFor: (record: LlamaServerPoolRecord) =>
          record.instances.map((instance) => `http://127.0.0.1:${instance.port}`),
      },
      provisioner: { provision: vi.fn(async (model: string) => provisionedFor(model)) },
      readRecords: vi.fn(async () => []),
      portAcceptsConnection: vi.fn(async () => false),
      bench: vi.fn(async () => 2),
      lock: { pid: process.pid, isAlive: () => true, now: () => 0, sleep: async () => {} },
      instances: 3,
      idleSeconds: 300,
      launch: LAUNCH,
      build: BUILD,
      ...overrides,
    };
  }

  function lockFiles(): string[] {
    const dir = join(dataDir, "llama-server", "locks");
    return existsSync(dir) ? readdirSync(dir) : [];
  }

  it("reuses a recorded pool when one of its ports accepts a connection, without provisioning or starting", async () => {
    const record = recordFor(MODEL);
    const d = deps({
      readRecords: vi.fn(async () => [record]),
      portAcceptsConnection: vi.fn(async (url: string) => url.endsWith(":41002")),
    });

    const result = await new LlamaServerPoolDispatcher(d).ensurePool(MODEL);

    expect(result).toEqual({
      record,
      endpoints: ["http://127.0.0.1:41001", "http://127.0.0.1:41002"],
      outcome: "reused",
    });
    expect(d.provisioner.provision).not.toHaveBeenCalled();
    expect(d.pools.start).not.toHaveBeenCalled();
    expect(d.pools.restart).not.toHaveBeenCalled();
  });

  it("restarts a recorded pool none of whose ports accepts, without provisioning", async () => {
    const record = recordFor(MODEL);
    const d = deps({ readRecords: vi.fn(async () => [record]) });

    const result = await new LlamaServerPoolDispatcher(d).ensurePool(MODEL);

    expect(d.pools.restart).toHaveBeenCalledWith(record);
    expect(result.outcome).toBe("restarted");
    expect(result.record.startedAt).toBe("restarted");
    expect(result.endpoints).toEqual(["http://127.0.0.1:41001", "http://127.0.0.1:41002"]);
    expect(d.provisioner.provision).not.toHaveBeenCalled();
    expect(d.pools.start).not.toHaveBeenCalled();
  });

  it("ignores another model's record and starts this model's pool", async () => {
    const d = deps({ readRecords: vi.fn(async () => [recordFor(OTHER_MODEL)]) });

    const result = await new LlamaServerPoolDispatcher(d).ensurePool(MODEL);

    expect(result.outcome).toBe("started");
    expect(d.pools.restart).not.toHaveBeenCalled();
  });

  it("starts a provisioned pool with the configured instance count and launch defaults, without benching", async () => {
    const d = deps({ instances: 3 });

    const result = await new LlamaServerPoolDispatcher(d).ensurePool(MODEL);

    expect(d.provisioner.provision).toHaveBeenCalledWith(MODEL);
    expect(d.pools.start).toHaveBeenCalledWith({
      model: MODEL,
      instances: 3,
      gguf: { path: `/models/${MODEL}.gguf`, window: 8192 },
      idleSeconds: 300,
      slots: 4,
      gpuLayers: 999,
      flashAttention: true,
    });
    expect(d.bench).not.toHaveBeenCalled();
    expect(result.outcome).toBe("started");
    expect(result.endpoints).toEqual(["http://127.0.0.1:42000", "http://127.0.0.1:42001", "http://127.0.0.1:42002"]);
  });

  it("auto: starts the cached instance count for this model, backend and build without benching", async () => {
    await writeCachedPoolInstances(dataDir, { model: MODEL, backend: "metal", build: BUILD }, 4);
    const d = deps({ instances: "auto" });

    await new LlamaServerPoolDispatcher(d).ensurePool(MODEL);

    expect(d.bench).not.toHaveBeenCalled();
    expect(d.pools.start).toHaveBeenCalledWith(expect.objectContaining({ instances: 4 }));
  });

  it("auto: a cache entry for another build is a miss and benches", async () => {
    await writeCachedPoolInstances(dataDir, { model: MODEL, backend: "metal", build: "b1" }, 4);
    const d = deps({ instances: "auto", bench: vi.fn(async () => 2) });

    await new LlamaServerPoolDispatcher(d).ensurePool(MODEL);

    expect(d.bench).toHaveBeenCalledTimes(1);
    expect(d.pools.start).toHaveBeenCalledWith(expect.objectContaining({ instances: 2 }));
  });

  it("auto: a cache miss benches once, caches the chosen count and starts it", async () => {
    const d = deps({ instances: "auto", bench: vi.fn(async () => 3) });

    await new LlamaServerPoolDispatcher(d).ensurePool(MODEL);

    expect(d.bench).toHaveBeenCalledTimes(1);
    expect(d.bench).toHaveBeenCalledWith({ model: MODEL, gguf: { path: `/models/${MODEL}.gguf`, window: 8192 } });
    expect(d.pools.start).toHaveBeenCalledWith(expect.objectContaining({ instances: 3 }));
    expect(await readCachedPoolInstances(dataDir, { model: MODEL, backend: "metal", build: BUILD })).toBe(3);
  });

  it("two concurrent ensures in one process share one provision and one start", async () => {
    const d = deps();
    const dispatcher = new LlamaServerPoolDispatcher(d);

    const [a, b] = await Promise.all([dispatcher.ensurePool(MODEL), dispatcher.ensurePool(MODEL)]);

    expect(a).toBe(b);
    expect(d.provisioner.provision).toHaveBeenCalledTimes(1);
    expect(d.pools.start).toHaveBeenCalledTimes(1);
  });

  it("an ensure after the shared one settled runs again (single-flight is cleared on settle)", async () => {
    const record = recordFor(MODEL);
    const d = deps({ readRecords: vi.fn(async () => [record]), portAcceptsConnection: vi.fn(async () => true) });
    const dispatcher = new LlamaServerPoolDispatcher(d);

    await dispatcher.ensurePool(MODEL);
    await dispatcher.ensurePool(MODEL);

    expect(d.readRecords).toHaveBeenCalledTimes(2);
  });

  it("re-reads the records inside the lock: a pool another process started while we waited is reused", async () => {
    const record = recordFor(MODEL);
    const readRecords = vi.fn<(dir: string) => Promise<LlamaServerPoolRecord[]>>();
    readRecords.mockResolvedValueOnce([]).mockResolvedValue([record]);
    const d = deps({ readRecords, portAcceptsConnection: vi.fn(async () => true) });
    // The other process holds the lock on the first poll, then lets go.
    const lockDir = join(dataDir, "llama-server", "locks");
    mkdirSync(lockDir, { recursive: true });
    const lockPath = join(lockDir, "nomic-ai_CodeRankEmbed.lock");
    writeFileSync(lockPath, "777", "utf8");
    let released = false;
    d.lock = {
      pid: process.pid,
      isAlive: () => true,
      now: () => 0,
      sleep: async () => {
        // The other process writes its record (second readRecords call) and releases.
        unlinkSync(lockPath);
        released = true;
      },
    };

    const result = await new LlamaServerPoolDispatcher(d).ensurePool(MODEL);

    expect(released).toBe(true);
    expect(result.outcome).toBe("reused");
    expect(d.provisioner.provision).not.toHaveBeenCalled();
    expect(d.pools.start).not.toHaveBeenCalled();
  });

  it("a failed provision propagates, releases the lock, and the next ensure tries again", async () => {
    const provision = vi
      .fn<(model: string) => Promise<LlamaServerProvisionedModel>>()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockImplementation(async (model) => provisionedFor(model));
    const d = deps({ provisioner: { provision } });
    const dispatcher = new LlamaServerPoolDispatcher(d);

    await expect(dispatcher.ensurePool(MODEL)).rejects.toThrow("disk full");
    expect(lockFiles()).toEqual([]);
    expect(dispatcher.inFlight(MODEL)).toBeUndefined();

    const result = await dispatcher.ensurePool(MODEL);
    expect(result.outcome).toBe("started");
    expect(provision).toHaveBeenCalledTimes(2);
  });

  it("inFlight reports the provisioner's phase while provisioning runs and undefined after", async () => {
    const gate = deferred<LlamaServerProvisionedModel>();
    const d = deps({
      provisioner: {
        provision: vi.fn(async (model: string) => {
          dispatcher.onProvisionEvent({ phase: "downloading", model, percent: 42 });
          return gate.promise;
        }),
      },
    });
    const dispatcher = new LlamaServerPoolDispatcher(d);

    expect(dispatcher.inFlight(MODEL)).toBeUndefined();
    const ensure = dispatcher.ensurePool(MODEL);
    await vi.waitFor(() => {
      expect(dispatcher.inFlight(MODEL)).toEqual({ phase: "downloading", percent: 42 });
    });

    gate.resolve(provisionedFor(MODEL));
    await ensure;
    expect(dispatcher.inFlight(MODEL)).toBeUndefined();
  });

  it("inFlight reports benchmarking while the bench runs and starting while the pool starts", async () => {
    const benchGate = deferred<number>();
    const startGate = deferred<LlamaServerPoolRecord>();
    const d = deps({ instances: "auto", bench: vi.fn(async () => benchGate.promise) });
    d.pools.start = vi.fn(async () => startGate.promise);
    const dispatcher = new LlamaServerPoolDispatcher(d);

    const ensure = dispatcher.ensurePool(MODEL);
    await vi.waitFor(() => {
      expect(dispatcher.inFlight(MODEL)).toEqual({ phase: "benchmarking" });
    });
    benchGate.resolve(2);
    await vi.waitFor(() => {
      expect(dispatcher.inFlight(MODEL)).toEqual({ phase: "starting" });
    });
    startGate.resolve(recordFor(MODEL));
    await ensure;
    expect(dispatcher.inFlight(MODEL)).toBeUndefined();
  });

  it("a provision event for a model with no ensure in flight is ignored", () => {
    const dispatcher = new LlamaServerPoolDispatcher(deps());

    dispatcher.onProvisionEvent({ phase: "downloading", model: MODEL, percent: 10 });

    expect(dispatcher.inFlight(MODEL)).toBeUndefined();
  });

  it("another model's ensure is not blocked by a first model's ensure still in flight", async () => {
    const gate = deferred<LlamaServerProvisionedModel>();
    const d = deps({
      provisioner: {
        provision: vi.fn(async (model: string) => (model === MODEL ? gate.promise : provisionedFor(model))),
      },
    });
    const dispatcher = new LlamaServerPoolDispatcher(d);

    const first = dispatcher.ensurePool(MODEL);
    const second = await dispatcher.ensurePool(OTHER_MODEL);

    expect(second.outcome).toBe("started");
    expect(second.record.model).toBe(OTHER_MODEL);
    expect(dispatcher.inFlight(MODEL)).toBeDefined();
    expect(dispatcher.inFlight(OTHER_MODEL)).toBeUndefined();

    gate.resolve(provisionedFor(MODEL));
    await first;
  });
});

describe("productionLlamaServerPoolDispatcher", () => {
  let dataDir: string;
  let server: Server | undefined;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "pool-dispatcher-prod-"));
  });

  afterEach(async () => {
    const listening = server;
    server = undefined;
    if (listening !== undefined) {
      await new Promise<void>((resolve) => {
        listening.close(() => {
          resolve();
        });
      });
    }
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("reuses a recorded pool whose port accepts a real TCP connection, offline and without provisioning", async () => {
    const listening = createServer();
    server = listening;
    await new Promise<void>((resolve) => listening.listen(0, "127.0.0.1", resolve));
    const { port } = listening.address() as AddressInfo;
    const record = recordFor(MODEL, [port]);
    await writeLlamaServerPoolRecords(dataDir, [record]);
    const lines: string[] = [];
    const dispatcher = productionLlamaServerPoolDispatcher({
      dataDir,
      env: {},
      which: () => null,
      instances: "auto",
      idleSeconds: 300,
      log: (line) => lines.push(line),
    });

    const result = await dispatcher.ensurePool(MODEL);

    expect(result).toEqual({ record, endpoints: [`http://127.0.0.1:${port}`], outcome: "reused" });
    expect(dispatcher.inFlight(MODEL)).toBeUndefined();
    expect(lines).toEqual([`llama-server pool ${MODEL}: reused (1 instances)`]);
  });
});

describe("LlamaServerPoolProvisioningError", () => {
  it("names the model and phase and points at tea-rags llama-server ensure", () => {
    const error = new LlamaServerPoolProvisioningError(MODEL, "downloading", 42);

    expect(error.code).toBe("INFRA_LLAMA_SERVER_POOL_PROVISIONING");
    expect(error.model).toBe(MODEL);
    expect(error.phase).toBe("downloading");
    expect(error.percent).toBe(42);
    expect(error.message).toContain(MODEL);
    expect(error.message).toContain("downloading 42%");
    expect(error.hint).toBe(
      `the pool for ${MODEL} is still being prepared (downloading); retry shortly or run tea-rags llama-server ensure`,
    );
  });

  it("omits the percent when the phase reports none", () => {
    const error = new LlamaServerPoolProvisioningError(MODEL, "starting");

    expect(error.percent).toBeUndefined();
    expect(error.message).toContain("(starting)");
    expect(error.message).not.toContain("%");
  });
});
