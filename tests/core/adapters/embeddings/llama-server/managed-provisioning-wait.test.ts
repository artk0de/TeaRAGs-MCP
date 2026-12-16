import { describe, expect, it } from "vitest";

import {
  LlamaServerEmbeddings,
  type LlamaServerEmbeddingsDeps,
} from "../../../../../src/core/adapters/embeddings/llama-server/provider.js";
import { LlamaServerPoolProvisioningError } from "../../../../../src/core/adapters/llama-server/index.js";

const MODEL = "nomic-ai/CodeRankEmbed";
const MANAGED = "http://127.0.0.1:31001";
const CONFIGURED_WAIT_MS = 60_000;
const BASE_DELAY_MS = 1_000;

/** A managed endpoint that is always up and answers every embedding request. */
async function managedFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const target = new URL(input instanceof Request ? input.url : input);
  if (target.pathname === "/health") return Response.json({ status: "ok" });
  if (target.pathname === "/v1/embeddings") {
    const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { input: string[] };
    return Response.json({
      object: "list",
      data: body.input.map((_, index) => ({ object: "embedding", index, embedding: [index, 0.5] })),
    });
  }
  return new Response("Not Found", { status: 404 });
}

interface PoolScript {
  /** Phase reported by `provisioningState`; undefined = nothing to report. */
  phase: () => { phase: string; percent?: number } | undefined;
  /** Called after every sleep, with the number of sleeps so far. */
  onSleep?: (sleeps: number, release: (urls: string[]) => void) => void;
}

function makeManagedProvider(script: PoolScript, waitMs: number = CONFIGURED_WAIT_MS) {
  const clock = { now: 1_000_000, sleeps: 0 };
  let release: ((urls: string[]) => void) | undefined;
  const pending = new Promise<string[]>((resolve) => {
    release = resolve;
  });
  const deps: LlamaServerEmbeddingsDeps = {
    fetch: managedFetch,
    now: () => clock.now,
    sleep: async (ms) => {
      clock.now += ms;
      clock.sleeps += 1;
      script.onSleep?.(clock.sleeps, (urls) => release?.(urls));
    },
    setInterval: () => ({ unref() {} }) as unknown as ReturnType<typeof setInterval>,
    clearInterval: () => {},
    log: () => {},
    resolveEndpoints: async () => pending,
    provisioningState: script.phase,
  };
  const provider = new LlamaServerEmbeddings(
    MODEL,
    undefined,
    {
      failoverConsecutiveFailures: 3,
      unavailableRetryMaxWaitMs: waitMs,
      unavailableRetryBaseDelayMs: BASE_DELAY_MS,
    },
    "",
    undefined,
    undefined,
    deps,
  );
  return { provider, clock };
}

async function errorOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the promise to reject");
}

/** Short phase until the pool resolves on the third sleep, then nothing to report. */
function shortPhaseThenReady(phase: string): PoolScript {
  let resolved = false;
  return {
    phase: () => (resolved ? undefined : { phase }),
    onSleep: (sleeps, release) => {
      if (sleeps < 3) return;
      resolved = true;
      release([MANAGED]);
    },
  };
}

describe("LlamaServerEmbeddings — managed read path waits out a short pool phase", () => {
  it("phase checking with a zero read-path budget waits for the pool and embeds", async () => {
    const { provider } = makeManagedProvider(shortPhaseThenReady("checking"));

    const results = await provider.embedBatch(["t0", "t1"], { maxRecoveryWaitMs: 0 });

    expect(results.map((r) => r.dimensions)).toEqual([2, 2]);
  });

  it("phase starting with a zero read-path budget waits for the pool and embeds", async () => {
    const { provider } = makeManagedProvider(shortPhaseThenReady("starting"));

    const results = await provider.embedBatch(["t0"], { maxRecoveryWaitMs: 0 });

    expect(results).toHaveLength(1);
    expect(results[0].embedding).toEqual([0, 0.5]);
  });

  it("phase downloading with a zero read-path budget fails at once with phase and percent", async () => {
    const { provider, clock } = makeManagedProvider({ phase: () => ({ phase: "downloading", percent: 40 }) });

    const error = await errorOf(provider.embedBatch(["t0"], { maxRecoveryWaitMs: 0 }));

    expect(error).toBeInstanceOf(LlamaServerPoolProvisioningError);
    const provisioning = error as LlamaServerPoolProvisioningError;
    expect([provisioning.phase, provisioning.percent]).toEqual(["downloading", 40]);
    expect(clock.sleeps).toBe(0);
  });

  it("phase benchmarking with a zero read-path budget fails at once", async () => {
    const { provider, clock } = makeManagedProvider({ phase: () => ({ phase: "benchmarking" }) });

    const error = await errorOf(provider.embedBatch(["t0"], { maxRecoveryWaitMs: 0 }));

    expect(error).toBeInstanceOf(LlamaServerPoolProvisioningError);
    expect((error as LlamaServerPoolProvisioningError).phase).toBe("benchmarking");
    expect(clock.sleeps).toBe(0);
  });

  it("a wait that starts in checking and moves to downloading fails with phase downloading", async () => {
    let phase = "checking";
    const { provider, clock } = makeManagedProvider({
      phase: () => ({ phase, percent: phase === "downloading" ? 5 : undefined }),
      onSleep: () => {
        phase = "downloading";
      },
    });

    const error = await errorOf(provider.embedBatch(["t0"], { maxRecoveryWaitMs: 0 }));

    expect(error).toBeInstanceOf(LlamaServerPoolProvisioningError);
    const provisioning = error as LlamaServerPoolProvisioningError;
    expect([provisioning.phase, provisioning.percent]).toEqual(["downloading", 5]);
    expect(clock.sleeps).toBe(1);
  });

  it("a short phase that outlasts the configured wait fails once that wait is spent, not before", async () => {
    const { provider, clock } = makeManagedProvider({ phase: () => ({ phase: "checking" }) }, 10_000);
    const start = clock.now;

    const error = await errorOf(provider.embedBatch(["t0"], { maxRecoveryWaitMs: 0 }));

    expect(error).toBeInstanceOf(LlamaServerPoolProvisioningError);
    expect((error as LlamaServerPoolProvisioningError).phase).toBe("checking");
    expect(clock.now - start).toBe(10_000);
  });

  it("without a read-path budget a long phase still waits within the configured wait (indexing path)", async () => {
    let resolved = false;
    const { provider } = makeManagedProvider({
      phase: () => (resolved ? undefined : { phase: "downloading", percent: 70 }),
      onSleep: (sleeps, release) => {
        if (sleeps < 3) return;
        resolved = true;
        release([MANAGED]);
      },
    });

    const results = await provider.embedBatch(["t0"]);

    expect(results).toHaveLength(1);
    expect(results[0].embedding).toEqual([0, 0.5]);
  });
});
