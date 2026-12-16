import { describe, expect, it, vi } from "vitest";

import {
  LLAMA_SERVER_REVIVE_REARM_MS,
  LlamaServerEmbeddings,
  type LlamaServerEmbeddingsDeps,
} from "../../../../../src/core/adapters/embeddings/llama-server/provider.js";

const MODEL = "nomic-ai/CodeRankEmbed";
const MANAGED_A = "http://127.0.0.1:41001";
const MANAGED_B = "http://127.0.0.1:41002";
const MANAGED_C = "http://127.0.0.1:41003";

function refused(): Error {
  return Object.assign(new TypeError("fetch failed"), {
    cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
  });
}

/** Endpoints answering only while in `up`. */
function fakeEndpoints(up: Set<string>) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const target = new URL(input instanceof Request ? input.url : input);
    const base = `${target.protocol}//${target.host}`;
    if (!up.has(base)) throw refused();
    if (target.pathname === "/health") return Response.json({ status: "ok" });
    if (target.pathname === "/v1/embeddings") {
      const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { input: string[] };
      return Response.json({
        object: "list",
        data: body.input.map((_, index) => ({ object: "embedding", index, embedding: [index, 0.5] })),
      });
    }
    return new Response("Not Found", { status: 404 });
  };
}

function managedProvider(
  up: Set<string>,
  resolveEndpoints: NonNullable<LlamaServerEmbeddingsDeps["resolveEndpoints"]>,
  clock: { now: number },
  probeTicks: (() => void)[] = [],
): LlamaServerEmbeddings {
  return new LlamaServerEmbeddings(
    MODEL,
    undefined,
    // A high failover threshold keeps the dead peer in rotation, so every batch meets it again.
    { failoverConsecutiveFailures: 1_000, unavailableRetryMaxWaitMs: 0 },
    "",
    undefined,
    undefined,
    {
      fetch: fakeEndpoints(up),
      now: () => clock.now,
      sleep: async (ms) => {
        clock.now += ms;
      },
      // The failback probe timer: captured so a test can fire it — that probe re-judges a failed-over peer.
      setInterval: (fn) => {
        probeTicks.push(fn);
        return { unref() {} } as unknown as ReturnType<typeof setInterval>;
      },
      clearInterval: () => {},
      log: () => {},
      resolveEndpoints,
    },
  );
}

const texts = (n: number): string[] => Array.from({ length: n }, (_, i) => `t${i}`);

/** Fire the failback probe timer, as the real interval would, and let its probes settle. */
async function fireFailbackProbe(probeTicks: (() => void)[]): Promise<void> {
  for (const tick of probeTicks) tick();
  await new Promise((resolve) => setTimeout(resolve, 10));
}

/** bd tea-rags-mcp-yu6le: a managed peer that dies while the others answer is revived, rate-limited. */
describe("LlamaServerEmbeddings — managed partial revive", () => {
  it("one peer down while others answer → one revive (single-flight), none again within the rearm window", async () => {
    const up = new Set([MANAGED_A, MANAGED_B, MANAGED_C]);
    const clock = { now: 1_000_000 };
    const resolveEndpoints = vi.fn(async () => [MANAGED_A, MANAGED_B, MANAGED_C]);
    const probeTicks: (() => void)[] = [];
    const provider = managedProvider(up, resolveEndpoints, clock, probeTicks);
    await provider.embedBatch(["warm"]);
    expect(resolveEndpoints).toHaveBeenCalledTimes(1);
    up.delete(MANAGED_B);

    const results = await provider.embedBatch(texts(64));

    expect(results).toHaveLength(64);
    await vi.waitFor(() => {
      expect(resolveEndpoints).toHaveBeenCalledTimes(2);
    });
    clock.now += LLAMA_SERVER_REVIVE_REARM_MS - 1;
    await provider.embedBatch(texts(64));
    await fireFailbackProbe(probeTicks);
    expect(resolveEndpoints).toHaveBeenCalledTimes(2);
  });

  it("a failed revive is allowed again only after the rearm window, not before", async () => {
    const up = new Set([MANAGED_A, MANAGED_B]);
    const clock = { now: 1_000_000 };
    let calls = 0;
    const resolveEndpoints = vi.fn(async () => {
      calls += 1;
      if (calls > 1) throw new Error("ensure failed");
      return [MANAGED_A, MANAGED_B];
    });
    const probeTicks: (() => void)[] = [];
    const provider = managedProvider(up, resolveEndpoints, clock, probeTicks);
    await provider.embedBatch(["warm"]);
    up.delete(MANAGED_B);

    await provider.embedBatch(texts(16));
    await vi.waitFor(() => {
      expect(resolveEndpoints).toHaveBeenCalledTimes(2);
    });
    clock.now += LLAMA_SERVER_REVIVE_REARM_MS - 1;
    await provider.embedBatch(texts(16));
    await fireFailbackProbe(probeTicks);
    expect(resolveEndpoints).toHaveBeenCalledTimes(2);

    // Past the window, and past the failback probe's own 30 s interval since the probe just above.
    clock.now += 60_000;
    await provider.embedBatch(texts(16));
    await fireFailbackProbe(probeTicks);
    await vi.waitFor(() => {
      expect(resolveEndpoints).toHaveBeenCalledTimes(3);
    });
  });

  it("a failed partial revive does not block the full-outage revive", async () => {
    const up = new Set([MANAGED_A, MANAGED_B]);
    const clock = { now: 1_000_000 };
    let calls = 0;
    const resolveEndpoints = vi.fn(async () => {
      calls += 1;
      if (calls === 2) throw new Error("ensure failed");
      if (calls === 3) {
        up.add(MANAGED_A);
        up.add(MANAGED_B);
      }
      return [MANAGED_A, MANAGED_B];
    });
    const provider = managedProvider(up, resolveEndpoints, clock);
    await provider.embedBatch(["warm"]);
    up.delete(MANAGED_B);
    await provider.embedBatch(texts(16));
    await vi.waitFor(() => {
      expect(resolveEndpoints).toHaveBeenCalledTimes(2);
    });
    up.clear();

    const results = await provider.embedBatch(texts(4));

    expect(results).toHaveLength(4);
    expect(resolveEndpoints).toHaveBeenCalledTimes(3);
  });

  it("an external (non-managed) pool with one peer down does not call reviveEndpoints (negative)", async () => {
    const up = new Set([MANAGED_A]);
    const reviveEndpoints = vi.fn(async () => true);
    const provider = new LlamaServerEmbeddings(
      MODEL,
      undefined,
      { failoverConsecutiveFailures: 1_000, unavailableRetryMaxWaitMs: 0 },
      `${MANAGED_A},${MANAGED_B}`,
      undefined,
      undefined,
      {
        fetch: fakeEndpoints(up),
        setInterval: () => ({ unref() {} }) as unknown as ReturnType<typeof setInterval>,
        clearInterval: () => {},
        log: () => {},
        reviveEndpoints,
      },
    );

    await provider.embedBatch(texts(16));
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(reviveEndpoints).not.toHaveBeenCalled();
  });
});
