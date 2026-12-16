import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  LlamaServerPools,
  type LlamaServerPoolsDeps,
} from "../../../../../src/core/adapters/llama-server/pools/llama-server-pools.js";
import { readLlamaServerPoolRecords } from "../../../../../src/core/adapters/llama-server/pools/pool-registry.js";

const MODEL = "acme/foo-embed";
const GGUF = "/provisioned/foo-embed-q8_0.gguf";
const BINARY = "/fake/llama-server";

/** Fake fleet: `spawn` "listens" on its `--port`; `unhealthy` ports never pass `/health`. */
function fakeFleet(unhealthy: ReadonlySet<number> = new Set()) {
  let nextPid = 500;
  const live = new Map<number, { port: number; args: string[] }>();
  const spawned: { binary: string; args: string[]; pid: number }[] = [];
  const killed: number[] = [];
  let clock = 0;
  const deps = (dataDir: string): LlamaServerPoolsDeps => ({
    dataDir,
    resolveBinary: () => BINARY,
    spawn: (binary, args) => {
      const pid = nextPid++;
      live.set(pid, { port: Number(args[args.indexOf("--port") + 1]), args });
      spawned.push({ binary, args, pid });
      return { pid };
    },
    fetch: async (input) => {
      const url = new URL(String(input));
      const proc = [...live.values()].find((p) => p.port === Number(url.port));
      if (proc === undefined) throw new TypeError("fetch failed: ECONNREFUSED");
      if (url.pathname === "/health") {
        return unhealthy.has(proc.port)
          ? new Response(JSON.stringify({ error: "loading" }), { status: 503 })
          : new Response(JSON.stringify({ status: "ok" }), { status: 200 });
      }
      if (url.pathname === "/props") {
        return new Response(JSON.stringify({ model_path: proc.args[proc.args.indexOf("-m") + 1] }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    },
    kill: (pid) => {
      killed.push(pid);
      live.delete(pid);
    },
    isAlive: (pid) => live.has(pid),
    isPortFree: async (port) => ![...live.values()].some((p) => p.port === port),
    random: Math.random,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    healthTimeoutMs: 1_000,
  });
  return { deps, live, spawned, killed };
}

/** bd tea-rags-mcp-yu6le: heal a partially dead pool by restarting only its dead instances. */
describe("LlamaServerPools#restartInstances", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "llama-pools-heal-"));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function startFour(pools: LlamaServerPools) {
    return pools.start({
      model: MODEL,
      instances: 4,
      slots: 2,
      gpuLayers: 999,
      flashAttention: true,
      ports: [41001, 41002, 41003, 41004],
      gguf: { path: GGUF, window: 2048 },
    });
  }

  it("launches only the given ports with the recorded binary and args, keeps the live instances, records new pids", async () => {
    const fleet = fakeFleet();
    const pools = new LlamaServerPools(fleet.deps(dataDir));
    const record = await startFour(pools);
    const dead = record.instances.find((i) => i.port === 41003)!;
    fleet.live.delete(dead.pid);

    const healed = await pools.restartInstances(record, [41003]);

    const relaunched = fleet.spawned.slice(4);
    expect(relaunched).toHaveLength(1);
    expect(relaunched[0].binary).toBe(record.binary);
    expect(relaunched[0].args).toEqual([...record.args, "--port", "41003"]);
    expect(healed.instances.map((i) => i.port)).toEqual([41001, 41002, 41003, 41004]);
    expect(healed.instances.filter((i) => i.port !== 41003)).toEqual(record.instances.filter((i) => i.port !== 41003));
    expect(healed.instances.find((i) => i.port === 41003)?.pid).toBe(relaunched[0].pid);
    expect(fleet.killed).toEqual([]);
    expect(await readLlamaServerPoolRecords(dataDir)).toEqual([healed]);
  });

  it("an instance that does not come back stops only what this call spawned and leaves the record as it was", async () => {
    // The pool started healthy on one fleet; the heal runs on a fleet where 41002 never passes /health.
    const started = await startFour(new LlamaServerPools(fakeFleet().deps(dataDir)));
    const fleet = fakeFleet(new Set([41002]));
    for (const instance of started.instances) {
      if (instance.port !== 41002) fleet.live.set(instance.pid, { port: instance.port, args: [] });
    }
    const pools = new LlamaServerPools(fleet.deps(dataDir));

    await expect(pools.restartInstances(started, [41002])).rejects.toThrow(/41002/);

    expect(fleet.killed).toEqual([fleet.spawned[0].pid]);
    expect(await readLlamaServerPoolRecords(dataDir)).toEqual([started]);
  });
});
