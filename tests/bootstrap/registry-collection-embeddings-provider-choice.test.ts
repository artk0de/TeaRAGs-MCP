/**
 * Provider auto-detect for REGISTRY-built embedding bindings (bd tea-rags-mcp-lfs8e.8).
 *
 * The process provider runs `resolveEmbeddingProviderChoice` once at startup.
 * A project whose registry env leaves EMBEDDING_PROVIDER unset and whose
 * config differs from the ambient one is built through
 * `RegistryCollectionEmbeddingsResolver` instead, and must get the same
 * auto-detect: a llama-server on :8080 serving the model → that server; an
 * Ollama listing the model → ollama; neither → a managed pool through the ONE
 * process dispatcher. Probed once per config per process, never written to the
 * registry, and the model guard's mismatch error stays as it was.
 *
 * Runs the real precedence rule, config parser, auto-detect and (for the
 * managed case) the real binding construction; fakes only fetch, Qdrant and
 * the pool dispatcher.
 */

import { describe, expect, it, vi } from "vitest";

import type { AppConfig } from "../../src/bootstrap/config/index.js";
import { parseAppConfigZod } from "../../src/bootstrap/config/parse.js";
import { buildEmbeddingBinding } from "../../src/bootstrap/embedding-binding.js";
import { resolveEmbeddingProviderChoice } from "../../src/bootstrap/embedding-provider-choice.js";
import { embeddingPathsOf, LlamaServerPoolRuntime } from "../../src/bootstrap/llama-server-pool-runtime.js";
import { ProjectIngestFactory } from "../../src/bootstrap/project-ingest-factory.js";
import { RegistryCollectionEmbeddingsResolver } from "../../src/bootstrap/registry-collection-embeddings-resolver.js";
import type { EmbeddingProvider } from "../../src/core/adapters/embeddings/base.js";
import { EmbeddingModelMismatchError } from "../../src/core/adapters/embeddings/errors.js";
import { LLAMA_SERVER_DEFAULT_URL } from "../../src/core/adapters/embeddings/llama-server/provider.js";
import { EmbeddingModelGuard } from "../../src/core/adapters/qdrant/embedding-model-guard.js";
import type { CollectionEmbeddingBinding } from "../../src/core/api/internal/collection-embeddings.js";
import type { EmbeddingConfig } from "../../src/core/contracts/types/config.js";
import type { CollectionEntry } from "../../src/core/contracts/types/registry.js";

const AMBIENT_MODEL = "unclemusclez/jina-embeddings-v2-base-code:latest";
const CODERANK = "nomic-ai/CodeRankEmbed";
const CODERANK_GGUF = "/Users/me/.tea-rags/models/gguf/CodeRankEmbed-0123456789ab.gguf";
const MUNINN = "brokkai/Muninn-small";
const PROPS_URL = `${LLAMA_SERVER_DEFAULT_URL}/props`;
const OLLAMA_TAGS_URL = "http://localhost:11434/api/tags";

/** A zero-config server: no provider, no base URL — only a model. */
const SERVER_ENV: Record<string, string> = { EMBEDDING_MODEL: AMBIENT_MODEL };

function entry(over: Partial<CollectionEntry>): CollectionEntry {
  return {
    collectionName: "code_zero",
    path: "/repo/zero",
    name: null,
    embeddingModel: CODERANK,
    embeddingDimensions: 768,
    qdrantUrl: "http://127.0.0.1:6333",
    indexedAt: "2026-12-01T00:00:00Z",
    teaRagsVersion: "1.53.0",
    chunksCount: 10,
    ...over,
  };
}

/** A project that recorded only its model — the provider stays open. */
const ZERO_CONFIG = entry({});

interface FakeRoutes {
  props?: () => Response;
  tags?: () => Response;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function fakeFetch(routes: FakeRoutes) {
  return vi.fn(async (input: string, _init?: RequestInit): Promise<Response> => {
    if (input === PROPS_URL && routes.props) return routes.props();
    if (input === OLLAMA_TAGS_URL && routes.tags) return routes.tags();
    throw new TypeError(`fetch failed: ${input}`);
  });
}

const callsTo = (fetch: ReturnType<typeof fakeFetch>, url: string): number =>
  fetch.mock.calls.filter(([input]) => input === url).length;

interface FakeProvider extends EmbeddingProvider {
  builtFrom: EmbeddingConfig;
}

function markerQdrant(markers: Record<string, string>) {
  return {
    getPoint: vi.fn(async (collectionName: string) =>
      markers[collectionName] ? { id: 0, payload: { embeddingModel: markers[collectionName] } } : null,
    ),
    setPayload: vi.fn(async () => undefined),
  } as never;
}

function ingestFactory(entries: CollectionEntry[]): ProjectIngestFactory {
  return new ProjectIngestFactory({
    registry: {
      findByName: () => null,
      findByPath: (p) => entries.find((e) => e.path === p) ?? null,
      get: () => null,
      list: () => entries,
    },
    processIngest: {} as never,
    buildIngest: () => ({}) as never,
    ambientEnv: SERVER_ENV,
    ambientEnvRole: "server",
  });
}

interface SetupOptions {
  markers?: Record<string, string>;
  /** Wire the auto-detect into the resolver (production does). */
  choose?: boolean;
}

function setup(entries: CollectionEntry[], fetch: ReturnType<typeof fakeFetch>, options: SetupOptions = {}) {
  const qdrant = markerQdrant(options.markers ?? {});
  const ingest = ingestFactory(entries);
  const builds: EmbeddingConfig[] = [];
  const bindingOf = (config: EmbeddingConfig): CollectionEmbeddingBinding => {
    const embeddings = {
      builtFrom: config,
      embed: vi.fn(async () => ({ embedding: [1, 0, 0], dimensions: 3 })),
      embedBatch: vi.fn(async (texts: string[]) => texts.map(() => ({ embedding: [1, 0, 0], dimensions: 3 }))),
      getDimensions: () => 3,
      getModel: () => config.model ?? "",
    } as unknown as FakeProvider;
    return { embeddings, modelGuard: new EmbeddingModelGuard(qdrant, embeddings.getModel(), 3) };
  };
  const ambientConfig = parseAppConfigZod(SERVER_ENV).embedding;
  const ambient = bindingOf(ambientConfig);
  const registryWrites = { set: vi.fn(), update: vi.fn(), remove: vi.fn() };
  const resolver = new RegistryCollectionEmbeddingsResolver({
    registry: { get: (name) => entries.find((e) => e.collectionName === name) ?? null, ...registryWrites },
    envForEntry: (e) => ingest.envForEntry(e),
    parseEmbeddingConfig: (env) => parseAppConfigZod(env).embedding,
    buildBinding: (config) => {
      builds.push(config);
      return { binding: bindingOf(config), ready: Promise.resolve() };
    },
    ambient: { config: ambientConfig, binding: ambient },
    ...(options.choose === false
      ? {}
      : { chooseEmbeddingProvider: async (config) => resolveEmbeddingProviderChoice(config, { fetch }) }),
  });
  const projectConfigOf = (e: CollectionEntry): EmbeddingConfig => parseAppConfigZod(ingest.envForEntry(e)).embedding;
  return { resolver, ambient, builds, registryWrites, projectConfigOf };
}

const builtFrom = (binding: CollectionEmbeddingBinding): EmbeddingConfig =>
  (binding.embeddings as FakeProvider).builtFrom;

describe("RegistryCollectionEmbeddingsResolver — provider auto-detect for an open registry provider", () => {
  it("uses the llama-server already on :8080 when it serves the project's model", async () => {
    const fetch = fakeFetch({ props: () => json({ model_path: CODERANK_GGUF, total_slots: 4 }) });
    const { resolver } = setup([ZERO_CONFIG], fetch);

    const config = builtFrom(await resolver.forCollection("code_zero"));

    expect(config.provider).toBe("llama-server");
    expect(config.baseUrl).toBe(LLAMA_SERVER_DEFAULT_URL);
    expect(config.llamaServerManaged).toBeUndefined();
    expect(config.model).toBe(CODERANK);
  });

  it("uses Ollama when no llama-server serves the model and Ollama lists it", async () => {
    const fetch = fakeFetch({ tags: () => json({ models: [{ name: `${CODERANK}:latest` }] }) });
    const { resolver } = setup([ZERO_CONFIG], fetch);

    const config = builtFrom(await resolver.forCollection("code_zero"));

    expect(config.provider).toBe("ollama");
    expect(config.llamaServerManaged).toBeUndefined();
  });

  it("falls through to a managed llama-server pool when nothing serves the model", async () => {
    const fetch = fakeFetch({ tags: () => json({ models: [] }) });
    const { resolver } = setup([ZERO_CONFIG], fetch);

    const config = builtFrom(await resolver.forCollection("code_zero"));

    expect(config.provider).toBe("llama-server");
    expect(config.llamaServerManaged).toBe(true);
  });

  it("probes once for a config across repeated queries and ingest slices, sharing one binding", async () => {
    const fetch = fakeFetch({ tags: () => json({ models: [{ name: CODERANK }] }) });
    const { resolver, builds, projectConfigOf } = setup([ZERO_CONFIG], fetch);

    const [first, second] = await Promise.all([
      resolver.forCollection("code_zero"),
      resolver.forEmbeddingConfigWithProviderChoice(projectConfigOf(ZERO_CONFIG)),
    ]);
    const later = [
      await resolver.forCollection("code_zero"),
      await resolver.forCollection("code_zero", { embeds: false }),
      await resolver.forEmbeddingConfigWithProviderChoice(projectConfigOf(ZERO_CONFIG)),
      resolver.forEmbeddingConfig(projectConfigOf(ZERO_CONFIG)),
    ];

    for (const binding of [second, ...later]) expect(binding).toBe(first);
    expect(builds).toHaveLength(1);
    expect(callsTo(fetch, PROPS_URL)).toBe(1);
    expect(callsTo(fetch, OLLAMA_TAGS_URL)).toBe(1);
  });

  it("never probes for a registry env that names its provider", async () => {
    const fetch = fakeFetch({});
    const explicit = entry({ env: { EMBEDDING_PROVIDER: "ollama" } });
    const { resolver, projectConfigOf } = setup([explicit], fetch);

    const queried = await resolver.forCollection("code_zero");
    const ingested = await resolver.forEmbeddingConfigWithProviderChoice(projectConfigOf(explicit));

    expect(builtFrom(queried).provider).toBe("ollama");
    expect(ingested).toBe(queried);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps sharing the ambient binding, unprobed, for a project that resolves to the ambient config", async () => {
    const fetch = fakeFetch({});
    const sameAsServer = entry({ embeddingModel: AMBIENT_MODEL });
    const { resolver, ambient, builds, projectConfigOf } = setup([sameAsServer], fetch);

    expect(await resolver.forCollection("code_zero")).toBe(ambient);
    expect(await resolver.forEmbeddingConfigWithProviderChoice(projectConfigOf(sameAsServer))).toBe(ambient);
    expect(builds).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("never writes the auto-detected provider to the registry entry", async () => {
    const fetch = fakeFetch({ props: () => json({ model_path: CODERANK_GGUF }) });
    const project = entry({ env: {} });
    const before = structuredClone(project);
    const { resolver, registryWrites, projectConfigOf } = setup([project], fetch);

    await resolver.forCollection("code_zero");
    await resolver.forEmbeddingConfigWithProviderChoice(projectConfigOf(project));

    expect(project).toEqual(before);
    expect(projectConfigOf(project).provider).toBeUndefined();
    for (const write of Object.values(registryWrites)) expect(write).not.toHaveBeenCalled();
  });

  it("keeps the model guard's mismatch error unchanged on an auto-detected binding", async () => {
    const markers = { code_zero: MUNINN };
    const detected = setup([ZERO_CONFIG], fakeFetch({ tags: () => json({ models: [] }) }), { markers });
    const legacy = setup([ZERO_CONFIG], fakeFetch({}), { markers, choose: false });

    const detectedError = await (await detected.resolver.forCollection("code_zero")).modelGuard
      .ensureMatch("code_zero", { nameOnly: true })
      .catch((error: unknown) => error);
    const legacyError = await (await legacy.resolver.forCollection("code_zero")).modelGuard
      .ensureMatch("code_zero", { nameOnly: true })
      .catch((error: unknown) => error);

    expect(detectedError).toBeInstanceOf(EmbeddingModelMismatchError);
    expect((detectedError as Error).message).toBe((legacyError as Error).message);
  });

  it("refuses a synchronous slice for an open config before its provider is chosen, without probing", () => {
    const fetch = fakeFetch({});
    const { resolver, builds, projectConfigOf } = setup([ZERO_CONFIG], fetch);

    expect(() => resolver.forEmbeddingConfig(projectConfigOf(ZERO_CONFIG))).toThrow(/provider/);
    expect(builds).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("RegistryCollectionEmbeddingsResolver — managed pools through the one process dispatcher", () => {
  it("ensures each open project's managed pool on the shared dispatcher, built once", async () => {
    const dataDir = process.env.TEA_RAGS_DATA_DIR ?? "/tmp/tea-rags-test";
    const appConfig = {
      paths: {
        appData: dataDir,
        models: `${dataDir}/models`,
        daemonSocket: `${dataDir}/daemon.sock`,
        daemonPid: `${dataDir}/daemon.pid`,
        embeddingEndpointHealth: `${dataDir}/embedding-endpoint-health.json`,
      },
    } as unknown as AppConfig;
    const ensurePool = vi.fn(async (_model: string) => new Promise<never>(() => undefined));
    const buildDispatcher = vi.fn(() => ({ ensurePool, inFlight: () => undefined }));
    const runtime = new LlamaServerPoolRuntime({ buildDispatcher, log: () => undefined });
    const fetch = fakeFetch({ tags: () => json({ models: [] }) });
    const coderank = entry({ collectionName: "code_a", path: "/repo/a", embeddingModel: CODERANK });
    const muninn = entry({
      collectionName: "code_b",
      path: "/repo/b",
      embeddingModel: MUNINN,
      embeddingDimensions: 384,
    });
    const entries = [coderank, muninn];
    const ingest = ingestFactory(entries);
    const qdrant = markerQdrant({});
    const ambientConfig = parseAppConfigZod(SERVER_ENV).embedding;
    const ambientProvider = { getModel: () => AMBIENT_MODEL, getDimensions: () => 768 } as unknown as EmbeddingProvider;
    const resolver = new RegistryCollectionEmbeddingsResolver({
      registry: { get: (name) => entries.find((e) => e.collectionName === name) ?? null },
      envForEntry: (e) => ingest.envForEntry(e),
      parseEmbeddingConfig: (env) => parseAppConfigZod(env).embedding,
      buildBinding: (config) =>
        buildEmbeddingBinding(config, { qdrant, paths: embeddingPathsOf(appConfig, config, runtime) }),
      ambient: {
        config: ambientConfig,
        binding: { embeddings: ambientProvider, modelGuard: new EmbeddingModelGuard(qdrant, AMBIENT_MODEL, 768) },
      },
      chooseEmbeddingProvider: async (config) => resolveEmbeddingProviderChoice(config, { fetch }),
    });

    const a = await resolver.forCollection("code_a", { embeds: false });
    const b = await resolver.forEmbeddingConfigWithProviderChoice(
      parseAppConfigZod(ingest.envForEntry(muninn)).embedding,
    );
    // The eager background ensure and each provider's own endpoint resolve all
    // reach the one dispatcher, which is single-flight per model.
    const ensuredModels = (): string[] => [...new Set(ensurePool.mock.calls.map(([model]) => model))];
    await vi.waitFor(() => {
      expect(ensuredModels()).toEqual([CODERANK, MUNINN]);
    });

    expect(a.embeddings.getProviderName()).toBe("llama-server");
    expect(b.embeddings.getProviderName()).toBe("llama-server");
    expect(buildDispatcher).toHaveBeenCalledTimes(1);
  });
});
