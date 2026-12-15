import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LlamaServerPoolDimensionsMismatchError } from "../../../../../src/core/adapters/llama-server/pools/errors.js";
import {
  LlamaServerPools,
  type LlamaServerPoolsDeps,
} from "../../../../../src/core/adapters/llama-server/pools/llama-server-pools.js";
import { readLlamaServerPoolRecords } from "../../../../../src/core/adapters/llama-server/pools/pool-registry.js";

const MODEL = "brokkai/Muninn-small";
const GGUF = "/data/models/gguf/Muninn-small@local-0123456789ab.gguf";

/**
 * A fake fleet answering `/health`, `/props` and `/v1/embeddings` with a vector
 * of `servedDimensions` floats (absent → the embeddings endpoint answers 500).
 */
function fakeFleet(servedDimensions: number | undefined) {
  let nextPid = 700;
  const live = new Map<number, number>();
  const killed: number[] = [];
  const embedCalls: string[] = [];
  let clock = 0;
  const deps = (dataDir: string): LlamaServerPoolsDeps => ({
    dataDir,
    resolveBinary: () => "/fake/llama-server",
    spawn: (_binary, args) => {
      const pid = nextPid++;
      live.set(pid, Number(args[args.indexOf("--port") + 1]));
      return { pid };
    },
    fetch: async (input, init) => {
      const url = new URL(String(input));
      if (![...live.values()].includes(Number(url.port))) throw new TypeError("fetch failed: ECONNREFUSED");
      if (url.pathname === "/health") return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
      if (url.pathname === "/props") return new Response(JSON.stringify({ model_path: GGUF }), { status: 200 });
      if (url.pathname === "/v1/embeddings" && init?.method === "POST") {
        embedCalls.push(String(input));
        if (servedDimensions === undefined) return new Response("boom", { status: 500 });
        return new Response(JSON.stringify({ data: [{ embedding: new Array<number>(servedDimensions).fill(0.1) }] }), {
          status: 200,
        });
      }
      return new Response("not found", { status: 404 });
    },
    kill: (pid) => {
      killed.push(pid);
      live.delete(pid);
    },
    isAlive: (pid) => live.has(pid),
    isPortFree: async (port) => ![...live.values()].includes(port),
    random: Math.random,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  });
  return { deps, live, killed, embedCalls };
}

const LAUNCH = { slots: 2, gpuLayers: 0, flashAttention: false };

describe("LlamaServerPools.start — served embedding dimensions vs the catalog", () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "pools-dims-"));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("stops the pool and throws a typed error naming both numbers when the served width differs", async () => {
    const fleet = fakeFleet(768);
    const pools = new LlamaServerPools(fleet.deps(dataDir));

    const error = await pools
      .start({ model: MODEL, instances: 2, ...LAUNCH, gguf: { path: GGUF, window: 2048, dimensions: 384 } })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LlamaServerPoolDimensionsMismatchError);
    const mismatch = error as LlamaServerPoolDimensionsMismatchError;
    expect(mismatch.code).toBe("INFRA_LLAMA_SERVER_POOL_DIMENSIONS_MISMATCH");
    expect(mismatch.expected).toBe(384);
    expect(mismatch.served).toBe(768);
    expect(mismatch.message).toMatch(/768/);
    expect(mismatch.message).toMatch(/384/);
    expect(fleet.live.size).toBe(0);
    expect(fleet.killed).toHaveLength(2);
    expect(await readLlamaServerPoolRecords(dataDir)).toEqual([]);
  });

  it("records the pool when the served width matches", async () => {
    const fleet = fakeFleet(384);
    const pools = new LlamaServerPools(fleet.deps(dataDir));

    const record = await pools.start({
      model: MODEL,
      instances: 1,
      ...LAUNCH,
      gguf: { path: GGUF, window: 2048, dimensions: 384 },
    });

    expect(record.ggufPath).toBe(GGUF);
    expect(fleet.embedCalls).toHaveLength(1);
    expect(fleet.killed).toEqual([]);
    expect(await readLlamaServerPoolRecords(dataDir)).toHaveLength(1);
  });

  it("negative: weights without dimensions are never probed", async () => {
    const fleet = fakeFleet(768);
    const pools = new LlamaServerPools(fleet.deps(dataDir));

    await pools.start({ model: MODEL, instances: 1, ...LAUNCH, gguf: { path: GGUF, window: 2048 } });

    expect(fleet.embedCalls).toEqual([]);
    expect(await readLlamaServerPoolRecords(dataDir)).toHaveLength(1);
  });

  it("an unreadable probe is left to the model guard: the pool is recorded", async () => {
    const fleet = fakeFleet(undefined);
    const pools = new LlamaServerPools(fleet.deps(dataDir));

    await pools.start({ model: MODEL, instances: 1, ...LAUNCH, gguf: { path: GGUF, window: 2048, dimensions: 384 } });

    expect(fleet.embedCalls).toHaveLength(1);
    expect(await readLlamaServerPoolRecords(dataDir)).toHaveLength(1);
  });
});
