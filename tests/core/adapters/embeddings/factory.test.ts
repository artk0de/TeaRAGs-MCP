import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { EmbeddingConfig } from "../../../../src/bootstrap/config/index.js";
import { ConfigValueInvalidError, ConfigValueMissingError } from "../../../../src/bootstrap/errors.js";
import { CohereEmbeddings } from "../../../../src/core/adapters/embeddings/cohere.js";
import { EmbeddingEndpointDownVerdictStore } from "../../../../src/core/adapters/embeddings/endpoint-down-verdicts.js";
import { EmbeddingProviderFactory } from "../../../../src/core/adapters/embeddings/factory.js";
import { LlamaServerEmbeddings } from "../../../../src/core/adapters/embeddings/llama-server/provider.js";
import { OllamaEmbeddings } from "../../../../src/core/adapters/embeddings/ollama.js";
import { DEFAULT_ONNX_MODEL, OnnxEmbeddings } from "../../../../src/core/adapters/embeddings/onnx.js";
import { OpenAIEmbeddings } from "../../../../src/core/adapters/embeddings/openai.js";
import { VoyageEmbeddings } from "../../../../src/core/adapters/embeddings/voyage.js";

/** Helper to build a minimal EmbeddingConfig with overrides */
function makeConfig(overrides: Partial<EmbeddingConfig> = {}): EmbeddingConfig {
  return {
    provider: "ollama",
    model: undefined,
    dimensions: undefined,
    baseUrl: undefined,
    ollamaLegacyApi: false,
    ollamaNumGpu: 999,
    openaiApiKey: undefined,
    cohereApiKey: undefined,
    voyageApiKey: undefined,
    tune: {
      batchSize: 1024,
      minBatchSize: undefined,
      batchTimeoutMs: 2000,
      maxRequestsPerMinute: undefined,
      retryAttempts: 3,
      retryDelayMs: 1000,
    },
    ...overrides,
  };
}

describe("EmbeddingProviderFactory", () => {
  describe("create", () => {
    describe("Unknown provider", () => {
      it("should throw ConfigValueInvalidError for unknown provider", () => {
        expect(() => EmbeddingProviderFactory.create(makeConfig({ provider: "unknown" as any }))).toThrow(
          ConfigValueInvalidError,
        );
      });

      it("should include provider value in error message", () => {
        expect(() => EmbeddingProviderFactory.create(makeConfig({ provider: "invalid" as any }))).toThrow(/invalid/);
      });

      it("lists llama-server among the valid providers", () => {
        const error = (() => {
          try {
            EmbeddingProviderFactory.create(makeConfig({ provider: "invalid" as any }));
          } catch (e) {
            return e as ConfigValueInvalidError;
          }
        })();
        expect(error?.hint).toContain("llama-server");
      });
    });

    describe("OpenAI provider", () => {
      it("should throw ConfigValueMissingError if API key is missing", () => {
        expect(() => EmbeddingProviderFactory.create(makeConfig({ provider: "openai" }))).toThrow(
          ConfigValueMissingError,
        );
      });

      it("should create OpenAI provider with API key", () => {
        const provider = EmbeddingProviderFactory.create(makeConfig({ provider: "openai", openaiApiKey: "test-key" }));

        expect(provider).toBeInstanceOf(OpenAIEmbeddings);
        expect(provider.getModel()).toBe("text-embedding-3-small");
        expect(provider.getDimensions()).toBe(1536);
      });

      it("should use custom model", () => {
        const provider = EmbeddingProviderFactory.create(
          makeConfig({ provider: "openai", openaiApiKey: "test-key", model: "text-embedding-3-large" }),
        );

        expect(provider.getModel()).toBe("text-embedding-3-large");
        expect(provider.getDimensions()).toBe(3072);
      });

      it("should use custom dimensions", () => {
        const provider = EmbeddingProviderFactory.create(
          makeConfig({ provider: "openai", openaiApiKey: "test-key", dimensions: 512 }),
        );

        expect(provider.getDimensions()).toBe(512);
      });

      it("should pass rate limit config", () => {
        const provider = EmbeddingProviderFactory.create(
          makeConfig({
            provider: "openai",
            openaiApiKey: "test-key",
            tune: {
              concurrency: 1,
              batchSize: 1024,
              minBatchSize: undefined,
              batchTimeoutMs: 2000,
              maxRequestsPerMinute: 1000,
              retryAttempts: 5,
              retryDelayMs: 2000,
            },
          }),
        );

        expect(provider).toBeInstanceOf(OpenAIEmbeddings);
      });
    });

    describe("Cohere provider", () => {
      it("should throw ConfigValueMissingError if API key is missing", () => {
        expect(() => EmbeddingProviderFactory.create(makeConfig({ provider: "cohere" }))).toThrow(
          ConfigValueMissingError,
        );
      });

      it("should create Cohere provider with API key", () => {
        const provider = EmbeddingProviderFactory.create(makeConfig({ provider: "cohere", cohereApiKey: "test-key" }));

        expect(provider).toBeInstanceOf(CohereEmbeddings);
        expect(provider.getModel()).toBe("embed-english-v3.0");
        expect(provider.getDimensions()).toBe(1024);
      });

      it("should use custom model", () => {
        const provider = EmbeddingProviderFactory.create(
          makeConfig({ provider: "cohere", cohereApiKey: "test-key", model: "embed-multilingual-v3.0" }),
        );

        expect(provider.getModel()).toBe("embed-multilingual-v3.0");
      });

      it("should use custom dimensions", () => {
        const provider = EmbeddingProviderFactory.create(
          makeConfig({ provider: "cohere", cohereApiKey: "test-key", dimensions: 384 }),
        );

        expect(provider.getDimensions()).toBe(384);
      });
    });

    describe("Voyage provider", () => {
      it("should throw ConfigValueMissingError if API key is missing", () => {
        expect(() => EmbeddingProviderFactory.create(makeConfig({ provider: "voyage" }))).toThrow(
          ConfigValueMissingError,
        );
      });

      it("should create Voyage provider with API key", () => {
        const provider = EmbeddingProviderFactory.create(makeConfig({ provider: "voyage", voyageApiKey: "test-key" }));

        expect(provider).toBeInstanceOf(VoyageEmbeddings);
        expect(provider.getModel()).toBe("voyage-2");
        expect(provider.getDimensions()).toBe(1024);
      });

      it("should use custom model", () => {
        const provider = EmbeddingProviderFactory.create(
          makeConfig({ provider: "voyage", voyageApiKey: "test-key", model: "voyage-large-2" }),
        );

        expect(provider.getModel()).toBe("voyage-large-2");
        expect(provider.getDimensions()).toBe(1536);
      });

      it("should use default base URL", () => {
        const provider = EmbeddingProviderFactory.create(makeConfig({ provider: "voyage", voyageApiKey: "test-key" }));

        expect(provider).toBeInstanceOf(VoyageEmbeddings);
      });

      it("should use custom base URL", () => {
        const provider = EmbeddingProviderFactory.create(
          makeConfig({ provider: "voyage", voyageApiKey: "test-key", baseUrl: "https://custom.voyageai.com/v1" }),
        );

        expect(provider).toBeInstanceOf(VoyageEmbeddings);
      });
    });

    describe("Ollama provider", () => {
      it("should not require API key", () => {
        const provider = EmbeddingProviderFactory.create(makeConfig({ provider: "ollama" }));

        expect(provider).toBeInstanceOf(OllamaEmbeddings);
        expect(provider.getModel()).toBe("unclemusclez/jina-embeddings-v2-base-code:latest");
        expect(provider.getDimensions()).toBe(768);
      });

      it("should use custom model", () => {
        const provider = EmbeddingProviderFactory.create(
          makeConfig({ provider: "ollama", model: "mxbai-embed-large" }),
        );

        expect(provider.getModel()).toBe("mxbai-embed-large");
        expect(provider.getDimensions()).toBe(1024);
      });

      it("should use default base URL", () => {
        const provider = EmbeddingProviderFactory.create(makeConfig({ provider: "ollama" }));

        expect(provider).toBeInstanceOf(OllamaEmbeddings);
      });

      it("rejects a comma-separated EMBEDDING_FALLBACK_URL list for ollama, naming variable and provider", () => {
        const create = () =>
          EmbeddingProviderFactory.create(
            makeConfig({ provider: "ollama", fallbackBaseUrl: "http://localhost:8085,http://localhost:8086" }),
          );

        expect(create).toThrow(ConfigValueInvalidError);
        expect(create).toThrow(/EMBEDDING_FALLBACK_URL/);
        expect(create).toThrow(/ollama/);
      });

      it("rejects a comma-separated EMBEDDING_BASE_URL for ollama, naming variable and provider", () => {
        const create = () =>
          EmbeddingProviderFactory.create(makeConfig({ provider: "ollama", baseUrl: "http://box:8081,8082" }));

        expect(create).toThrow(ConfigValueInvalidError);
        expect(create).toThrow(/EMBEDDING_BASE_URL/);
        expect(create).toThrow(/ollama/);
      });

      it("keeps the llama-server comma list form for EMBEDDING_BASE_URL", () => {
        const provider = EmbeddingProviderFactory.create(
          makeConfig({ provider: "llama-server", baseUrl: "http://box:8081,8082" }),
        );

        expect(provider).toBeInstanceOf(LlamaServerEmbeddings);
      });

      it("accepts a single EMBEDDING_FALLBACK_URL for ollama", () => {
        const provider = EmbeddingProviderFactory.create(
          makeConfig({ provider: "ollama", fallbackBaseUrl: "http://localhost:11435" }),
        );

        expect(provider).toBeInstanceOf(OllamaEmbeddings);
      });

      it("should use custom base URL", () => {
        const provider = EmbeddingProviderFactory.create(
          makeConfig({ provider: "ollama", baseUrl: "http://custom:11434" }),
        );

        expect(provider).toBeInstanceOf(OllamaEmbeddings);
      });

      it("should pass ollamaLegacyApi and ollamaNumGpu to constructor", () => {
        const provider = EmbeddingProviderFactory.create(
          makeConfig({ provider: "ollama", ollamaLegacyApi: true, ollamaNumGpu: 0 }),
        );

        expect(provider).toBeInstanceOf(OllamaEmbeddings);
      });

      it("passes autoPull through, so the first embed probes the model before embedding", async () => {
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
        try {
          const provider = EmbeddingProviderFactory.create(
            makeConfig({ provider: "ollama", baseUrl: "http://box:11434", autoPull: true }),
          );
          // No network before first need (xi2r9): construction alone must not probe.
          expect(fetchSpy).not.toHaveBeenCalledWith("http://box:11434/api/show", expect.anything());
          void provider.embed("x").catch(() => undefined);
          await vi.waitFor(() => {
            expect(fetchSpy).toHaveBeenCalledWith("http://box:11434/api/show", expect.anything());
          });
        } finally {
          fetchSpy.mockRestore();
        }
      });
    });

    describe("llama-server provider", () => {
      it("returns LlamaServerEmbeddings without requiring an API key", () => {
        const provider = EmbeddingProviderFactory.create(makeConfig({ provider: "llama-server" }));

        expect(provider).toBeInstanceOf(LlamaServerEmbeddings);
        expect(provider.getProviderName()).toBe("llama-server");
        expect(provider.getModel()).toBe("unclemusclez/jina-embeddings-v2-base-code:latest");
        expect(provider.getBaseUrl?.()).toBe("http://localhost:8080");
      });

      it("passes the peer list, the fallback list and the model through", () => {
        const provider = EmbeddingProviderFactory.create(
          makeConfig({
            provider: "llama-server",
            model: "nomic-embed-text",
            baseUrl: "http://gpu:8081,http://gpu:8082",
            fallbackBaseUrl: "http://127.0.0.1:8080",
          }),
        );

        expect(provider.getModel()).toBe("nomic-embed-text");
        expect(provider.getPrimaryBaseUrl?.()).toBe("http://gpu:8081,http://gpu:8082");
        expect(provider.getFallbackBaseUrl?.()).toBe("http://127.0.0.1:8080");
      });

      it("sends EMBEDDING_API_KEY as a Bearer token", async () => {
        const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ status: "ok" }));
        try {
          const provider = EmbeddingProviderFactory.create(
            makeConfig({ provider: "llama-server", baseUrl: "http://gpu:8081", apiKey: "k1" }),
          );
          await provider.checkHealth();
          expect(fetchSpy).toHaveBeenCalledWith(
            "http://gpu:8081/health",
            expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer k1" }) }),
          );
        } finally {
          fetchSpy.mockRestore();
        }
      });

      it("shares endpoint-down verdicts through the configured file: a fresh provider starts failed over", () => {
        const dir = mkdtempSync(join(tmpdir(), "factory-verdicts-"));
        try {
          const file = join(dir, "embedding-endpoint-health.json");
          new EmbeddingEndpointDownVerdictStore(file).markDown("http://gpu:8081", "EHOSTUNREACH");
          const paths = { models: dir, daemonSocket: join(dir, "s"), daemonPid: join(dir, "p") };
          const config = makeConfig({
            provider: "llama-server",
            baseUrl: "http://gpu:8081",
            fallbackBaseUrl: "http://127.0.0.1:8080",
          });

          expect(EmbeddingProviderFactory.create(config, { ...paths, endpointDownVerdicts: file }).getBaseUrl?.()).toBe(
            "http://127.0.0.1:8080",
          );
          // Without a verdict file nothing is shared.
          expect(EmbeddingProviderFactory.create(config, paths).getBaseUrl?.()).toBe("http://gpu:8081");
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      });
    });

    describe("llama-server provider — managed mode", () => {
      const MANAGED_A = "http://127.0.0.1:31001";
      const MANAGED_B = "http://127.0.0.1:31002";
      const paths = { models: "/m", daemonSocket: "/s", daemonPid: "/p" };

      /** globalThis.fetch answering /health and /v1/embeddings on `live` origins, refusing the rest. */
      function spyLlamaFetch(live: Set<string>) {
        const fetched: string[] = [];
        const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          fetched.push(url.href);
          if (!live.has(url.origin)) {
            throw Object.assign(new TypeError("fetch failed"), {
              cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
            });
          }
          if (url.pathname === "/health") return Response.json({ status: "ok" });
          if (url.pathname === "/v1/embeddings") {
            const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as { input: string[] };
            return Response.json({
              object: "list",
              data: body.input.map((_, index) => ({ object: "embedding", index, embedding: [index, 0.5] })),
            });
          }
          return new Response("Not Found", { status: 404 });
        });
        return { spy, fetched };
      }

      function fakeDispatcher(answers: string[][]) {
        const models: string[] = [];
        return {
          models,
          ensurePool: vi.fn(async (model: string) => {
            models.push(model);
            const endpoints = answers[models.length - 1] ?? [];
            return {
              endpoints,
              outcome: "reused" as const,
              record: { model, ggufPath: "/g", binary: "/b", instances: [], args: [], startedAt: "" },
            };
          }),
          inFlight: vi.fn(() => undefined),
        };
      }

      it("llamaServerManaged builds a provider whose endpoints come from the dispatcher, not EMBEDDING_BASE_URL", async () => {
        const { spy, fetched } = spyLlamaFetch(new Set([MANAGED_A]));
        try {
          const dispatcher = fakeDispatcher([[MANAGED_A]]);
          const provider = EmbeddingProviderFactory.create(
            makeConfig({ provider: "llama-server", llamaServerManaged: true, baseUrl: "http://gpu:9999" }),
            { ...paths, llamaServerDispatcher: dispatcher },
          );

          const result = await provider.embed("t0");

          expect(provider).toBeInstanceOf(LlamaServerEmbeddings);
          expect(result.embedding).toHaveLength(2);
          expect(dispatcher.models).toEqual(["unclemusclez/jina-embeddings-v2-base-code:latest"]);
          expect(fetched.some((u) => u.startsWith(`${MANAGED_A}/v1/embeddings`))).toBe(true);
          expect(fetched.some((u) => u.startsWith("http://gpu:9999"))).toBe(false);
        } finally {
          spy.mockRestore();
        }
      });

      it("a managed outage re-ensures through the dispatcher (no pool-registry revive)", async () => {
        const live = new Set([MANAGED_A]);
        const { spy } = spyLlamaFetch(live);
        try {
          const dispatcher = fakeDispatcher([[MANAGED_A], [MANAGED_B]]);
          const provider = EmbeddingProviderFactory.create(
            makeConfig({
              provider: "llama-server",
              llamaServerManaged: true,
              tune: { ...makeConfig().tune, unavailableRetryMaxWaitMs: 0 },
            }),
            { ...paths, llamaServerDispatcher: dispatcher },
          );
          await provider.embed("t0");
          live.delete(MANAGED_A);
          live.add(MANAGED_B);

          await provider.embed("t1");

          expect(dispatcher.ensurePool).toHaveBeenCalledTimes(2);
          expect(provider.getBaseUrl?.()).toBe(MANAGED_B);
        } finally {
          spy.mockRestore();
        }
      });

      it("without the flag the dispatcher is never consulted (external mode as today)", async () => {
        const { spy, fetched } = spyLlamaFetch(new Set(["http://gpu:8081"]));
        try {
          const dispatcher = fakeDispatcher([[MANAGED_A]]);
          const provider = EmbeddingProviderFactory.create(
            makeConfig({ provider: "llama-server", baseUrl: "http://gpu:8081" }),
            { ...paths, llamaServerDispatcher: dispatcher },
          );

          await provider.embed("t0");

          expect(dispatcher.ensurePool).not.toHaveBeenCalled();
          expect(provider.getPrimaryBaseUrl?.()).toBe("http://gpu:8081");
          expect(fetched.some((u) => u.startsWith("http://gpu:8081/v1/embeddings"))).toBe(true);
        } finally {
          spy.mockRestore();
        }
      });

      it("managed mode without a dispatcher and without a data dir is a typed config error", () => {
        const error = (() => {
          try {
            EmbeddingProviderFactory.create(makeConfig({ provider: "llama-server", llamaServerManaged: true }), paths);
          } catch (e) {
            return e as ConfigValueMissingError;
          }
          return undefined;
        })();

        expect(error).toBeInstanceOf(ConfigValueMissingError);
        expect(error?.message).toContain("dataDir");
      });
    });

    describe("ONNX provider", () => {
      it("should not require API key", () => {
        const provider = EmbeddingProviderFactory.create(makeConfig({ provider: "onnx" }));

        expect(provider).toBeInstanceOf(OnnxEmbeddings);
        expect(provider.getModel()).toBe(DEFAULT_ONNX_MODEL);
        expect(provider.getDimensions()).toBe(768);
      });

      it("should use custom model", () => {
        const provider = EmbeddingProviderFactory.create(
          makeConfig({ provider: "onnx", model: "Xenova/all-MiniLM-L6-v2", dimensions: 384 }),
        );

        expect(provider.getModel()).toBe("Xenova/all-MiniLM-L6-v2");
        expect(provider.getDimensions()).toBe(384);
      });
    });
  });
});
