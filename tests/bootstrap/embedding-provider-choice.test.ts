/**
 * resolveEmbeddingProviderChoice — which embedding backend a run uses when the
 * operator left the choice (partly) open (spec 2026-12-14 llama-server pool
 * dispatcher §1–2).
 *
 * Order: an explicit non-llama-server provider and an explicit external
 * llama-server are returned as-is without a probe; otherwise a llama-server
 * already serving the model on LLAMA_SERVER_DEFAULT_URL is used externally, an
 * Ollama that lists the model wins for an unset provider, and everything else
 * falls through to a managed llama-server pool.
 */

import { describe, expect, it, vi } from "vitest";

import { embeddingSchema } from "../../src/bootstrap/config/schemas.js";
import {
  embeddingProviderChoiceIsOpen,
  resolveEmbeddingProviderChoice,
} from "../../src/bootstrap/embedding-provider-choice.js";
import { LLAMA_SERVER_DEFAULT_URL } from "../../src/core/adapters/embeddings/llama-server/provider.js";
import { DEFAULT_OLLAMA_EMBEDDING_MODEL } from "../../src/core/adapters/embeddings/ollama.js";
import type { EmbeddingConfig } from "../../src/core/contracts/types/config.js";

const JINA = "unclemusclez/jina-embeddings-v2-base-code:latest";
const JINA_GGUF = "/Users/me/.tea-rags/models/gguf/jina-embeddings-v2-base-code@latest-0123456789ab.gguf";
const OLLAMA_TAGS_URL = "http://localhost:11434/api/tags";

function config(overrides: Record<string, unknown> = {}): EmbeddingConfig {
  return embeddingSchema.parse({ tune: {}, ...overrides });
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

interface FakeRoutes {
  props?: () => Response | Promise<Response>;
  tags?: () => Response | Promise<Response>;
}

function fakeFetch(routes: FakeRoutes) {
  return vi.fn(async (input: string, _init?: RequestInit): Promise<Response> => {
    if (input === `${LLAMA_SERVER_DEFAULT_URL}/props` && routes.props) return routes.props();
    if (input === OLLAMA_TAGS_URL && routes.tags) return routes.tags();
    throw new TypeError(`fetch failed: ${input}`);
  });
}

describe("resolveEmbeddingProviderChoice", () => {
  it("returns an explicit non-llama-server provider unchanged, with no probe at all", async () => {
    const fetch = fakeFetch({});
    const input = config({ provider: "openai", openaiApiKey: "sk-test" });

    const resolved = await resolveEmbeddingProviderChoice(input, { fetch });

    expect(resolved).toEqual(input);
    expect(resolved.llamaServerManaged).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps an explicit llama-server with a base URL external, with no probe at all", async () => {
    const fetch = fakeFetch({});
    const input = config({ provider: "llama-server", baseUrl: "http://gpu:8080" });

    const resolved = await resolveEmbeddingProviderChoice(input, { fetch });

    expect(resolved.provider).toBe("llama-server");
    expect(resolved.baseUrl).toBe("http://gpu:8080");
    expect(resolved.llamaServerManaged).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses a llama-server on the default URL externally when it serves the model", async () => {
    const fetch = fakeFetch({ props: () => json({ model_path: JINA_GGUF, total_slots: 4 }) });

    const resolved = await resolveEmbeddingProviderChoice(config({ provider: "llama-server", model: JINA }), {
      fetch,
    });

    expect(resolved.provider).toBe("llama-server");
    expect(resolved.baseUrl).toBe(LLAMA_SERVER_DEFAULT_URL);
    expect(resolved.llamaServerManaged).toBeUndefined();
  });

  it("manages a pool when the default-URL llama-server serves ANOTHER model", async () => {
    const fetch = fakeFetch({ props: () => json({ model_path: "/models/nomic-embed-text-v1.5.Q8_0.gguf" }) });

    const resolved = await resolveEmbeddingProviderChoice(config({ provider: "llama-server", model: JINA }), {
      fetch,
    });

    expect(resolved.provider).toBe("llama-server");
    expect(resolved.baseUrl).toBeUndefined();
    expect(resolved.llamaServerManaged).toBe(true);
  });

  it("does not treat a foreign server on the default URL (non-JSON /props) as an external llama-server", async () => {
    const fetch = fakeFetch({ props: () => new Response("<html>not llama</html>", { status: 200 }) });

    const resolved = await resolveEmbeddingProviderChoice(config({ provider: "llama-server", model: JINA }), {
      fetch,
    });

    expect(resolved.baseUrl).toBeUndefined();
    expect(resolved.llamaServerManaged).toBe(true);
  });

  it("does not treat foreign JSON without model_path as a server of the model", async () => {
    const fetch = fakeFetch({ props: () => json({ status: "ok" }), tags: () => json({ models: [] }) });

    const resolved = await resolveEmbeddingProviderChoice(config({ model: JINA }), { fetch });

    expect(resolved.provider).toBe("llama-server");
    expect(resolved.baseUrl).toBeUndefined();
    expect(resolved.llamaServerManaged).toBe(true);
  });

  it("uses an external llama-server for an unset provider when the default URL serves the model", async () => {
    const fetch = fakeFetch({ props: () => json({ model_path: JINA_GGUF }), tags: () => json({ models: [] }) });

    const resolved = await resolveEmbeddingProviderChoice(config({ model: JINA }), { fetch });

    expect(resolved.provider).toBe("llama-server");
    expect(resolved.baseUrl).toBe(LLAMA_SERVER_DEFAULT_URL);
    expect(resolved.llamaServerManaged).toBeUndefined();
  });

  it("picks ollama for an unset provider when Ollama lists the model", async () => {
    const fetch = fakeFetch({ tags: () => json({ models: [{ name: JINA, model: JINA }] }) });

    const resolved = await resolveEmbeddingProviderChoice(config({ model: JINA }), { fetch });

    expect(resolved.provider).toBe("ollama");
    expect(resolved.llamaServerManaged).toBeUndefined();
  });

  it("matches an Ollama tag listing through the implicit :latest tag", async () => {
    const fetch = fakeFetch({ tags: () => json({ models: [{ name: "nomic-embed-text:latest" }] }) });

    const resolved = await resolveEmbeddingProviderChoice(config({ model: "nomic-embed-text" }), { fetch });

    expect(resolved.provider).toBe("ollama");
  });

  it("does not pick ollama when Ollama lists a different tag of the model", async () => {
    const fetch = fakeFetch({ tags: () => json({ models: [{ name: "nomic-embed-text:v1.5" }] }) });

    const resolved = await resolveEmbeddingProviderChoice(config({ model: "nomic-embed-text" }), { fetch });

    expect(resolved.provider).toBe("llama-server");
    expect(resolved.llamaServerManaged).toBe(true);
  });

  it("manages a llama-server pool for an unset provider when Ollama lacks the model", async () => {
    const fetch = fakeFetch({ tags: () => json({ models: [{ name: "mxbai-embed-large:latest" }] }) });

    const resolved = await resolveEmbeddingProviderChoice(config({ model: JINA }), { fetch });

    expect(resolved.provider).toBe("llama-server");
    expect(resolved.llamaServerManaged).toBe(true);
  });

  it("manages a llama-server pool when every probe times out", async () => {
    const fetch = vi.fn(
      async (_input: string, init?: RequestInit): Promise<Response> =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("probe timed out", "TimeoutError"));
          });
        }),
    );

    const resolved = await resolveEmbeddingProviderChoice(config({ model: JINA }), { fetch, probeTimeoutMs: 20 });

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(resolved.provider).toBe("llama-server");
    expect(resolved.llamaServerManaged).toBe(true);
  });

  it("is pure: returns a new object and leaves the input untouched", async () => {
    const fetch = fakeFetch({ tags: () => json({ models: [{ name: JINA }] }) });
    const input = config({ model: JINA });
    const before = structuredClone(input);

    const resolved = await resolveEmbeddingProviderChoice(input, { fetch });

    expect(resolved).not.toBe(input);
    expect(input).toEqual(before);
  });

  it("matches against the default model when EMBEDDING_MODEL is unset", async () => {
    const fetch = fakeFetch({ tags: () => json({ models: [{ name: DEFAULT_OLLAMA_EMBEDDING_MODEL }] }) });

    const resolved = await resolveEmbeddingProviderChoice(config(), { fetch });

    expect(DEFAULT_OLLAMA_EMBEDDING_MODEL).toBe(JINA);
    expect(resolved.provider).toBe("ollama");
    expect(resolved.model).toBeUndefined();
  });

  it("logs the decision exactly once", async () => {
    const log = vi.fn();
    const fetch = fakeFetch({ tags: () => json({ models: [{ name: JINA }] }) });

    await resolveEmbeddingProviderChoice(config({ model: JINA }), { fetch, log });

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/ollama/);
  });
});

describe("resolveEmbeddingProviderChoice — an explicit managed marker (bd tea-rags-mcp-t1f10)", () => {
  it("a config marked llamaServerManaged closes the choice: no probe, returned as a managed pool", async () => {
    const fetch = fakeFetch({
      props: () => json({ model_path: JINA_GGUF }),
      tags: () => json({ models: [{ name: JINA }] }),
    });
    const managed = { ...config({ provider: "llama-server", model: JINA }), llamaServerManaged: true };

    expect(embeddingProviderChoiceIsOpen(managed)).toBe(false);
    const chosen = await resolveEmbeddingProviderChoice(managed, { fetch });

    expect(fetch).not.toHaveBeenCalled();
    expect(chosen.provider).toBe("llama-server");
    expect(chosen.llamaServerManaged).toBe(true);
    expect(chosen.baseUrl).toBeUndefined();
  });

  it("llama-server without a base URL and without the marker stays open, as before", () => {
    expect(embeddingProviderChoiceIsOpen(config({ provider: "llama-server", model: JINA }))).toBe(true);
  });
});
