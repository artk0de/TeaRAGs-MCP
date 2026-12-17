/**
 * bd tea-rags-mcp-ay678 — a managed provider's health probe, before its first
 * embed, reports the pool that is ALREADY serving its model.
 *
 * A managed provider starts with the built-in default peer (localhost:8080)
 * until its endpoints are resolved, and resolving them (`ensurePool`) may
 * download and launch servers, which a status read must never do. A one-shot
 * process (`prime`, `get_index_status` from the CLI) therefore probed 8080 and
 * reported ECONNREFUSED while the pool served on its own ports. The probe now
 * adopts the serving pool's endpoints read-only; with none serving, nothing is
 * started.
 */

import { describe, expect, it, vi } from "vitest";

import {
  LlamaServerEmbeddings,
  type LlamaServerEmbeddingsDeps,
} from "../../../../../src/core/adapters/embeddings/llama-server/provider.js";

const MODEL = "brokkai/Muninn-small";
const POOL_A = "http://127.0.0.1:42001";
const POOL_B = "http://127.0.0.1:42002";

function upEndpoints(urls: readonly string[]): NonNullable<LlamaServerEmbeddingsDeps["fetch"]> {
  return async (input) => {
    const target = new URL(input instanceof Request ? input.url : input);
    const base = `${target.protocol}//${target.host}`;
    if (!urls.includes(base)) {
      throw Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
      });
    }
    if (target.pathname === "/health") return Response.json({ status: "ok" });
    return new Response("Not Found", { status: 404 });
  };
}

function managedProvider(deps: Pick<LlamaServerEmbeddingsDeps, "resolveEndpoints" | "servingEndpoints">) {
  return new LlamaServerEmbeddings(
    MODEL,
    undefined,
    { failoverConsecutiveFailures: 3, unavailableRetryMaxWaitMs: 0 },
    "",
    undefined,
    undefined,
    {
      fetch: upEndpoints([POOL_A, POOL_B]),
      portAcceptsConnection: async () => false,
      setInterval: () => ({ unref() {} }) as unknown as ReturnType<typeof setInterval>,
      clearInterval: () => {},
      log: () => {},
      ...deps,
    },
  );
}

describe("LlamaServerEmbeddings — managed health probe before the first embed (ay678)", () => {
  it("checkHealth probes the serving pool's endpoints, not the default 8080, and starts nothing", async () => {
    const resolveEndpoints = vi.fn(async () => [POOL_A, POOL_B]);
    const provider = managedProvider({ resolveEndpoints, servingEndpoints: async () => [POOL_A, POOL_B] });

    expect(await provider.checkHealth()).toBe(true);
    expect(provider.getBaseUrl()).toBe(POOL_A);
    expect(resolveEndpoints).not.toHaveBeenCalled();
  });

  it("checkPrimaryHealth also reads the serving pool", async () => {
    const provider = managedProvider({
      resolveEndpoints: vi.fn(async () => [POOL_A]),
      servingEndpoints: async () => [POOL_B],
    });

    expect(await provider.checkPrimaryHealth()).toBe(true);
    expect(provider.getBaseUrl()).toBe(POOL_B);
  });

  it("no pool serving → nothing is adopted and nothing is started (negative)", async () => {
    const resolveEndpoints = vi.fn(async () => [POOL_A]);
    const provider = managedProvider({ resolveEndpoints, servingEndpoints: async () => [] });

    expect(await provider.checkHealth()).toBe(false);
    expect(provider.getBaseUrl()).not.toBe(POOL_A);
    expect(resolveEndpoints).not.toHaveBeenCalled();
  });
});
