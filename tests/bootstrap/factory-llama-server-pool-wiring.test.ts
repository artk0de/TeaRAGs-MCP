/**
 * The composition root's llama-server pool wiring (bd tea-rags-mcp-lfs8e.8),
 * end to end through `createAppContext`: provider auto-detect applied once and
 * never written back into the config the registry snapshot is built from, the
 * managed pool ensured in the background without blocking startup, and the
 * process pool runtime handed to the ingest facade for `infraHealth`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getZodConfig, type AppConfig } from "../../src/bootstrap/config/index.js";
import { createAppContext } from "../../src/bootstrap/factory.js";
import { IngestFacade } from "../../src/core/api/internal/facades/ingest-facade.js";

const pool = vi.hoisted(() => ({ ensurePool: vi.fn(), inFlight: vi.fn() }));

vi.mock(import("../../src/bootstrap/llama-server-pool-runtime.js"), async (importOriginal) => {
  const actual = await importOriginal();
  const runtime = new actual.LlamaServerPoolRuntime({
    buildDispatcher: () => ({ ensurePool: pool.ensurePool, inFlight: pool.inFlight }),
    log: () => undefined,
  });
  return { ...actual, processLlamaServerPoolRuntime: () => runtime };
});

vi.mock("../../src/core/adapters/qdrant/client.js", () => ({
  QdrantManager: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.checkHealth = async () => Promise.resolve(true);
    this.url = "http://localhost:6333";
    this.getPoint = vi.fn().mockResolvedValue(null);
    this.setPayload = vi.fn().mockResolvedValue(undefined);
  }),
}));

// Heavy dependencies the wiring only has to construct — mirrors factory.test.ts.
vi.mock("../../src/core/api/internal/facades/ingest-facade.js", () => ({
  IngestFacade: vi.fn().mockImplementation(function () {}),
}));
vi.mock("../../src/core/api/internal/facades/explore-facade.js", () => ({
  ExploreFacade: vi.fn().mockImplementation(function () {}),
}));
vi.mock("../../src/core/domains/explore/reranker.js", () => ({
  Reranker: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.setFilterPresetNames = vi.fn();
    this.setFilterParamNames = vi.fn();
  }),
}));
vi.mock("../../src/core/domains/explore/rerank/presets/index.js", () => ({
  resolvePresets: vi.fn().mockReturnValue([]),
}));
vi.mock(import("../../src/core/domains/trajectory/static/index.js"), async (importOriginal) => ({
  ...(await importOriginal()),
  StaticTrajectory: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.key = "static";
    this.payloadSignals = [];
    this.derivedSignals = [];
    this.filters = [];
    this.presets = [];
  }),
}));
vi.mock("../../src/core/domains/trajectory/git/rerank/derived-signals/index.js", () => ({
  gitDerivedSignals: [],
}));
vi.mock("../../src/core/domains/trajectory/git/rerank/presets/index.js", () => ({
  GIT_PRESETS: [],
}));
vi.mock("../../src/core/api/tools/index.js", () => ({ registerAllTools: vi.fn() }));
vi.mock("../../src/mcp/resources/index.js", () => ({ registerAllResources: vi.fn() }));
vi.mock("../../src/mcp/prompts/register.js", () => ({ registerAllPrompts: vi.fn() }));
vi.mock("../../src/mcp/prompts/index.js", () => ({ loadPromptsConfig: vi.fn(), registerAllPrompts: vi.fn() }));

vi.mock("../../src/bootstrap/config/index.js", async () => {
  const actual = await import("../../src/bootstrap/config/index.js");
  return {
    ...actual,
    getZodConfig: vi.fn().mockReturnValue({
      core: {
        debug: false,
        qdrantUrl: "http://localhost:6333",
        transportMode: "stdio",
        httpPort: 3000,
        requestTimeoutMs: 300000,
        promptsConfigFile: "/nonexistent/prompts.json",
      },
      // EMBEDDING_PROVIDER unset: the auto-detect decides.
      embedding: {
        ollamaLegacyApi: false,
        ollamaNumGpu: 999,
        tune: { concurrency: 1, batchSize: 1024, batchTimeoutMs: 2000, retryAttempts: 3, retryDelayMs: 1000 },
      },
      ingest: { tune: { chunkerPoolSize: 4, fileConcurrency: 50, ioConcurrency: 50 } },
      trajectoryGit: {},
      vcs: { adapter: "git" },
      codegraph: {
        residual: { kevThreshold: 0.7, concurrency: 96, menuLimit: 40, minMenu: 4, retentionDays: 180 },
        rustDriver: { enabled: true, timeoutSec: 3600, maxRssMb: 12_288 },
      },
      qdrantTune: { deleteBatchSize: 500, deleteConcurrency: 8, deleteFlushTimeoutMs: 1000 },
      deprecations: [],
      flags: { userSetBatchSize: false },
    }),
  };
});

function makeConfig(): AppConfig {
  return {
    qdrantUrl: "http://localhost:6333",
    transportMode: "stdio",
    httpPort: 3000,
    requestTimeoutMs: 300000,
    promptsConfigFile: "/nonexistent/prompts.json",
    ingestCode: {
      chunkSize: 2500,
      chunkOverlap: 300,
      supportedExtensions: [".ts"],
      ignorePatterns: [],
      enableHybridSearch: false,
      quantizationScalar: false,
      turboQuant: false,
    },
    exploreCode: { enableHybridSearch: false, defaultSearchLimit: 5 },
    trajectoryIngest: {},
    paths: {
      appData: "/tmp/test-tea-rags",
      snapshots: "/tmp/test-tea-rags/snapshots",
      logs: "/tmp/test-tea-rags/logs",
      models: "/tmp/test-tea-rags/models",
      daemonSocket: "/tmp/test-tea-rags/onnx.sock",
      daemonPid: "/tmp/test-tea-rags/onnx-daemon.pid",
      embeddingEndpointHealth: "/tmp/test-tea-rags/embedding-endpoint-health.json",
    },
  } as unknown as AppConfig;
}

/** Nothing serves anything: no llama-server on 8080, no Ollama — the managed pool is chosen. */
async function refused(): Promise<Response> {
  return { ok: false, status: 503, json: async () => ({}), text: async () => "" } as unknown as Response;
}

describe("createAppContext wires the managed llama-server pool (bd tea-rags-mcp-lfs8e.8)", () => {
  beforeEach(() => {
    pool.ensurePool.mockReset();
    pool.inFlight.mockReset();
    // The eager ensure never settles here: startup must not wait for it.
    pool.ensurePool.mockImplementation(async () => new Promise<never>(() => undefined));
    pool.inFlight.mockReturnValue({ phase: "downloading", percent: 5 });
    vi.stubGlobal("fetch", vi.fn(refused));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("auto-detects once and, even in the MCP server, never starts the ambient managed pool at startup", async () => {
    const ctx = await createAppContext(makeConfig(), { eagerManagedPoolStart: true });

    const urls = vi.mocked(fetch).mock.calls.map((c) => (typeof c[0] === "string" ? c[0] : (c[0] as URL).href));
    expect(urls.filter((u) => u.endsWith("/props"))).toHaveLength(1);
    expect(urls.filter((u) => u.endsWith("/api/tags"))).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Owner decision 2026-12-15: the ambient model provisions on its first embed;
    // the server starts only registered projects' pools (none registered here).
    expect(pool.ensurePool).not.toHaveBeenCalled();
    expect(ctx.app).toBeDefined();
    await ctx.cleanup?.();
  });

  it("a one-shot context (default) auto-detects the managed pool but never starts it at startup", async () => {
    const ctx = await createAppContext(makeConfig());

    const urls = vi.mocked(fetch).mock.calls.map((c) => (typeof c[0] === "string" ? c[0] : (c[0] as URL).href));
    expect(urls.filter((u) => u.endsWith("/props"))).toHaveLength(1);
    expect(urls.filter((u) => u.endsWith("/api/tags"))).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Neither the eager ensure nor the startup model-info probe: `tea-rags call`
    // with an empty env must not download, bench and launch a pool.
    expect(pool.ensurePool).not.toHaveBeenCalled();
    expect(ctx.app).toBeDefined();
    await ctx.cleanup?.();
  });

  it("never writes the auto-detected provider into the config the registry snapshot reads (negative)", async () => {
    const ctx = await createAppContext(makeConfig());
    const embedding = vi.mocked(getZodConfig).mock.results.at(-1)?.value.embedding as Record<string, unknown>;
    expect(embedding.provider).toBeUndefined();
    expect(embedding.llamaServerManaged).toBeUndefined();
    await ctx.cleanup?.();
  });

  it("hands the process pool runtime to the ingest facade for infraHealth", async () => {
    vi.mocked(IngestFacade).mockClear();
    const ctx = await createAppContext(makeConfig());
    const deps = vi.mocked(IngestFacade).mock.calls[0]?.[0] as unknown as {
      llamaServerPoolHealth?: { readLlamaServerPoolHealth: (model: string) => unknown };
    };
    expect(deps.llamaServerPoolHealth?.readLlamaServerPoolHealth).toBeTypeOf("function");
    await ctx.cleanup?.();
  });
});
