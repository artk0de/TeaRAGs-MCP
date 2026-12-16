/**
 * bd tea-rags-mcp-lfs8e.16 — a managed pool's endpoints are never configuration.
 *
 * `getPrimaryBaseUrl` / `getFallbackBaseUrl` answer "what did the operator
 * configure", which the registry persists as the project's embedding base URL.
 * A managed provider (constructed with `resolveEndpoints`, no base URL) adopts
 * the pool's ephemeral `127.0.0.1:<port>` peers at run time; reporting those as
 * configured froze dead ports into the registry and un-managed the project.
 */

import { describe, expect, it } from "vitest";

import {
  LlamaServerEmbeddings,
  type LlamaServerEmbeddingsDeps,
} from "../../../../../src/core/adapters/embeddings/llama-server/provider.js";

const MODEL = "nomic-ai/CodeRankEmbed";
const MANAGED_A = "http://127.0.0.1:31001";
const MANAGED_B = "http://127.0.0.1:31002";
const CONFIGURED_A = "http://gpu:8081";
const CONFIGURED_B = "http://gpu:8082";
const CONFIGURED_FALLBACK = "http://127.0.0.1:8080";

/** Every listed endpoint is up and serves /health + /v1/embeddings. */
function upEndpoints(urls: readonly string[]): NonNullable<LlamaServerEmbeddingsDeps["fetch"]> {
  return async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : input);
    const base = `${target.protocol}//${target.host}`;
    if (!urls.includes(base)) {
      throw Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
      });
    }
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

function makeProvider(options: {
  baseUrls: string;
  fallbackUrls?: string;
  resolveEndpoints?: LlamaServerEmbeddingsDeps["resolveEndpoints"];
  serving: readonly string[];
}): LlamaServerEmbeddings {
  const clock = { now: 1_000_000 };
  return new LlamaServerEmbeddings(
    MODEL,
    undefined,
    { failoverConsecutiveFailures: 3, unavailableRetryMaxWaitMs: 0 },
    options.baseUrls,
    options.fallbackUrls,
    undefined,
    {
      fetch: upEndpoints(options.serving),
      now: () => clock.now,
      sleep: async (ms) => {
        clock.now += ms;
      },
      setInterval: () => ({ unref() {} }) as unknown as ReturnType<typeof setInterval>,
      clearInterval: () => {},
      log: () => {},
      resolveEndpoints: options.resolveEndpoints,
    },
  );
}

describe("LlamaServerEmbeddings — configured endpoint labels in managed mode (lfs8e.16)", () => {
  it("managed mode reports no configured primary once the pool's endpoints are adopted", async () => {
    const provider = makeProvider({
      baseUrls: "",
      resolveEndpoints: async () => [MANAGED_A, MANAGED_B],
      serving: [MANAGED_A, MANAGED_B],
    });

    await provider.embedBatch(["t0", "t1"]);

    expect(provider.getPrimaryBaseUrl()).toBeUndefined();
  });

  it("managed mode reports no configured primary before any endpoint is adopted either", () => {
    const provider = makeProvider({
      baseUrls: "",
      resolveEndpoints: async () => [MANAGED_A],
      serving: [MANAGED_A],
    });

    expect(provider.getPrimaryBaseUrl()).toBeUndefined();
  });

  it("managed mode without configured fallbacks reports no fallback", async () => {
    const provider = makeProvider({
      baseUrls: "",
      resolveEndpoints: async () => [MANAGED_A],
      serving: [MANAGED_A],
    });

    await provider.embedBatch(["t0"]);

    expect(provider.getFallbackBaseUrl()).toBeUndefined();
  });

  it("managed mode still reports the CONFIGURED fallbacks", async () => {
    const provider = makeProvider({
      baseUrls: "",
      fallbackUrls: CONFIGURED_FALLBACK,
      resolveEndpoints: async () => [MANAGED_A],
      serving: [MANAGED_A, CONFIGURED_FALLBACK],
    });

    await provider.embedBatch(["t0"]);

    expect(provider.getFallbackBaseUrl()).toBe(CONFIGURED_FALLBACK);
  });

  it("managed mode keeps getBaseUrl on the endpoint serving now", async () => {
    const provider = makeProvider({
      baseUrls: "",
      resolveEndpoints: async () => [MANAGED_A, MANAGED_B],
      serving: [MANAGED_A, MANAGED_B],
    });

    await provider.embedBatch(["t0"]);

    expect(provider.getBaseUrl()).toBe(MANAGED_A);
  });

  it("configured (external) mode keeps reporting the configured peers and fallbacks", async () => {
    const provider = makeProvider({
      baseUrls: `${CONFIGURED_A},${CONFIGURED_B}`,
      fallbackUrls: CONFIGURED_FALLBACK,
      serving: [CONFIGURED_A, CONFIGURED_B],
    });

    await provider.embedBatch(["t0"]);

    expect(provider.getPrimaryBaseUrl()).toBe(`${CONFIGURED_A},${CONFIGURED_B}`);
    expect(provider.getFallbackBaseUrl()).toBe(CONFIGURED_FALLBACK);
    expect(provider.getBaseUrl()).toBe(CONFIGURED_A);
  });
});
