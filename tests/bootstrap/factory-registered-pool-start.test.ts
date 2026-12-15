/**
 * The MCP server starts only the managed llama-server pools that registered
 * projects resolve to (bd tea-rags-mcp-lfs8e.8, owner decision 2026-12-15):
 * the ambient model — auto-detected as a managed pool when the spawn env is
 * empty — is never started at startup; it provisions on its first embed.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "../../src/bootstrap/config/index.js";
import { createAppContext } from "../../src/bootstrap/factory.js";
import { CollectionRegistry } from "../../src/core/api/index.js";

const CODERANK = "nomic-ai/CodeRankEmbed";

const pool = vi.hoisted(() => ({
  ensurePool: vi.fn(),
  inFlight: vi.fn(),
  runtime: undefined as undefined | { readLlamaServerPoolHealth: (model: string) => unknown },
}));

vi.mock(import("../../src/bootstrap/llama-server-pool-runtime.js"), async (importOriginal) => {
  const actual = await importOriginal();
  const runtime = new actual.LlamaServerPoolRuntime({
    buildDispatcher: () => ({ ensurePool: pool.ensurePool, inFlight: pool.inFlight }),
    log: () => undefined,
  });
  pool.runtime = runtime;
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

// Heavy dependencies the wiring only has to construct — mirrors factory-llama-server-pool-wiring.test.ts.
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
      // Empty ambient EMBEDDING_*: the auto-detect picks a managed pool.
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

function makeConfig(appData: string): AppConfig {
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
      appData,
      snapshots: join(appData, "snapshots"),
      logs: join(appData, "logs"),
      models: join(appData, "models"),
      daemonSocket: join(appData, "onnx.sock"),
      daemonPid: join(appData, "onnx-daemon.pid"),
      embeddingEndpointHealth: join(appData, "embedding-endpoint-health.json"),
    },
  } as unknown as AppConfig;
}

function recordProject(appData: string, name: string, env: Record<string, string>): void {
  new CollectionRegistry(appData).record({
    collectionName: `code_${name}`,
    path: `/repo/${name}`,
    embeddingModel: env.EMBEDDING_MODEL ?? "jina",
    embeddingDimensions: 768,
    qdrantUrl: "http://localhost:6333",
    indexedAt: "2026-12-15T00:00:00.000Z",
    teaRagsVersion: "0.1.0",
    chunksCount: 10,
    env,
  });
}

/** Nothing serves anything: no llama-server on 8080, no Ollama — the ambient auto-detect picks managed. */
async function refused(): Promise<Response> {
  return { ok: false, status: 503, json: async () => ({}), text: async () => "" } as unknown as Response;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

describe("createAppContext starts only the registered projects' managed pools (bd tea-rags-mcp-lfs8e.8)", () => {
  let appData: string;

  beforeEach(() => {
    appData = mkdtempSync(join(tmpdir(), "lfs8e8-factory-"));
    pool.ensurePool.mockReset();
    pool.inFlight.mockReset();
    pool.ensurePool.mockImplementation(async () => new Promise<never>(() => undefined));
    vi.stubGlobal("fetch", vi.fn(refused));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(appData, { recursive: true, force: true });
  });

  it("starts no pool at all for a registry of external projects and an empty ambient env (regression)", async () => {
    recordProject(appData, "external", {
      EMBEDDING_PROVIDER: "llama-server",
      EMBEDDING_BASE_URL: "http://gpu:8081",
      EMBEDDING_MODEL: CODERANK,
    });
    recordProject(appData, "ollama", { EMBEDDING_PROVIDER: "ollama", EMBEDDING_BASE_URL: "http://gpu:11434" });

    const ctx = await createAppContext(makeConfig(appData), { eagerManagedPoolStart: true });
    await settle();

    expect(pool.ensurePool).not.toHaveBeenCalled();
    await ctx.cleanup?.();
  });

  it("starts a registered project's managed pool once, in the background: startup never waits on it", async () => {
    recordProject(appData, "a", { EMBEDDING_PROVIDER: "llama-server", EMBEDDING_MODEL: CODERANK });
    recordProject(appData, "b", { EMBEDDING_PROVIDER: "llama-server", EMBEDDING_MODEL: CODERANK });

    // The ensure never settles (beforeEach); the context is ready regardless.
    const ctx = await createAppContext(makeConfig(appData), { eagerManagedPoolStart: true });
    await settle();

    expect(ctx.app).toBeDefined();
    expect(pool.ensurePool.mock.calls).toEqual([[CODERANK]]);
    await ctx.cleanup?.();
  });

  it("records a failed start in the pool health and never fails startup", async () => {
    recordProject(appData, "a", { EMBEDDING_PROVIDER: "llama-server", EMBEDDING_MODEL: CODERANK });
    pool.ensurePool.mockImplementation(async () => Promise.reject(new Error("download failed")));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    const ctx = await createAppContext(makeConfig(appData), { eagerManagedPoolStart: true });
    await settle();

    expect(pool.runtime?.readLlamaServerPoolHealth(CODERANK)).toMatchObject({ model: CODERANK, state: "failed" });
    expect(stderr.mock.calls.map(([line]) => String(line)).join("")).toContain(
      `[llama-server] managed pool for ${CODERANK} did not start: download failed`,
    );
    stderr.mockRestore();
    await ctx.cleanup?.();
  });

  it("a one-shot context starts no registered pool either", async () => {
    recordProject(appData, "a", { EMBEDDING_PROVIDER: "llama-server", EMBEDDING_MODEL: CODERANK });

    const ctx = await createAppContext(makeConfig(appData));
    await settle();

    expect(pool.ensurePool).not.toHaveBeenCalled();
    await ctx.cleanup?.();
  });
});
