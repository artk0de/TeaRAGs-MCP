// src/bootstrap/factory.test.ts
import { spawn } from "node:child_process";
import { once } from "node:events";
import * as nodeFs from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AppConfig, getZodConfig } from "../../src/bootstrap/config/index.js";
import { createAppContext, createConfiguredServer, loadPrompts, wireCodegraph } from "../../src/bootstrap/factory.js";
import type { ProjectIngestFactory as ProjectIngestFactoryType } from "../../src/bootstrap/project-ingest-factory.js";
import { GitGrepLiteralMatcher, trackGitChildProcess } from "../../src/core/adapters/vcs/index.js";
import { MarkdownDocSectionSplitter } from "../../src/core/api/index.js";
import { ExploreFacade } from "../../src/core/api/internal/facades/explore-facade.js";
import type { WorkerEnrichmentDescriptor } from "../../src/core/contracts/types/provider.js";
import type { WorkingTreeDeltaWarmer } from "../../src/core/domains/explore/working-tree/warmer.js";
import type { WorkingTreeWatcher } from "../../src/core/domains/explore/working-tree/watcher.js";
import type { EnvDriftMonitor as EnvDriftMonitorType } from "../../src/core/domains/maintenance/drift/env-drift-monitor.js";
import { CollectionRegistry } from "../../src/core/domains/maintenance/registry/index.js";
import { CODEGRAPH_LANGUAGE_BY_EXTENSION } from "../../src/core/domains/trajectory/codegraph/index.js";
import type { GitTrajectory as GitTrajectoryType } from "../../src/core/domains/trajectory/git.js";
import { loadPromptsConfig } from "../../src/mcp/prompts/index.js";

// vi.hoisted: shared state for the GitTrajectory constructor spy (used in Test 1
// below). Must be declared before any vi.mock calls because vi.mock is hoisted
// to the top of the file by Vitest — the closure reference to `captured` must
// be in scope at that point.
const captured = vi.hoisted(() => ({ gitWorkerDescriptor: undefined as WorkerEnrichmentDescriptor | undefined }));

// Partial mock of the git trajectory module so the spy can record the
// workerDescriptor argument passed by wireComposition (bootstrap/factory.ts).
// The real class still runs — only the constructor argument is recorded.
vi.mock("../../src/core/domains/trajectory/git.js", async (importOriginal) => {
  const mod = await (importOriginal as () => Promise<{ GitTrajectory: typeof GitTrajectoryType }>)();
  const OrigGitTrajectory = mod.GitTrajectory;
  return {
    ...mod,
    GitTrajectory: class extends OrigGitTrajectory {
      constructor(
        config?: ConstructorParameters<typeof OrigGitTrajectory>[0],
        workerDescriptor?: WorkerEnrichmentDescriptor,
      ) {
        super(config, workerDescriptor);
        captured.gitWorkerDescriptor = workerDescriptor;
      }
    },
  };
});

// The working-tree stores' writer (bd tea-rags-mcp-xi2r9, B1). The real writer
// runs — each one the factory builds is recorded, so a test can see what
// cleanup does with it.
const capturedWriters = vi.hoisted(() => ({ writers: [] as { close: () => Promise<void> }[] }));

vi.mock("../../src/core/domains/explore/working-tree/file-writer.js", async (importOriginal) => {
  const mod = await (importOriginal as () => Promise<Record<string, unknown>>)();
  const create = mod.createWorkingTreeFileWriter as () => { close: () => Promise<void> };
  return {
    ...mod,
    createWorkingTreeFileWriter: () => {
      const writer = create();
      capturedWriters.writers.push(writer);
      return writer;
    },
  };
});

// The working-tree delta warmer and watcher (WTO unbounded delta). The real
// classes run — each instance the factory builds is recorded with what its
// teardown was asked, so a test can see which entry point builds a watcher and
// that cleanup stops both.
const capturedWarm = vi.hoisted(() => ({
  watchers: [] as { deps: unknown; closed: number }[],
  warmers: [] as { disposed: number }[],
}));

vi.mock("../../src/core/domains/explore/working-tree/watcher.js", async (importOriginal) => {
  const mod = await (importOriginal as () => Promise<Record<string, unknown>>)();
  const Orig = mod.WorkingTreeWatcher as typeof WorkingTreeWatcher;
  return {
    ...mod,
    WorkingTreeWatcher: class extends Orig {
      private readonly record = { deps: undefined as unknown, closed: 0 };
      constructor(deps: ConstructorParameters<typeof WorkingTreeWatcher>[0]) {
        super(deps);
        this.record.deps = deps;
        capturedWarm.watchers.push(this.record);
      }
      override close(): void {
        this.record.closed++;
        super.close();
      }
    },
  };
});

vi.mock("../../src/core/domains/explore/working-tree/warmer.js", async (importOriginal) => {
  const mod = await (importOriginal as () => Promise<Record<string, unknown>>)();
  const Orig = mod.WorkingTreeDeltaWarmer as typeof WorkingTreeDeltaWarmer;
  return {
    ...mod,
    WorkingTreeDeltaWarmer: class extends Orig {
      private readonly record = { disposed: 0 };
      constructor(deps: ConstructorParameters<typeof WorkingTreeDeltaWarmer>[0]) {
        super(deps);
        capturedWarm.warmers.push(this.record);
      }
      override dispose(): void {
        this.record.disposed++;
        super.dispose();
      }
    },
  };
});

// The two read-side consumers of a project's stamp (tea-rags-mcp-o0qsw): the
// ingest factory's `envForEntry` and the env drift axis. The real classes still
// run — only what composition built is recorded, so a test can prove both
// resolve `live` (bd tea-rags-mcp-fl2q.1.5).
const capturedEnvRoleWiring = vi.hoisted(() => ({
  ingestFactory: undefined as
    | { envForEntry: (entry: Parameters<ProjectIngestFactoryType["envForEntry"]>[0]) => Record<string, string> }
    | undefined,
  effectiveSnapshotFor: undefined as
    | ((stored: Readonly<Record<string, string>>, collectionName: string) => Readonly<Record<string, string>>)
    | undefined,
}));

vi.mock("../../src/bootstrap/project-ingest-factory.js", async (importOriginal) => {
  const mod = await (importOriginal as () => Promise<{ ProjectIngestFactory: typeof ProjectIngestFactoryType }>)();
  const OrigProjectIngestFactory = mod.ProjectIngestFactory;
  return {
    ...mod,
    ProjectIngestFactory: class extends OrigProjectIngestFactory {
      constructor(deps: ConstructorParameters<typeof OrigProjectIngestFactory>[0]) {
        super(deps);
        capturedEnvRoleWiring.ingestFactory = this;
      }
    },
  };
});

vi.mock("../../src/core/domains/maintenance/drift/env-drift-monitor.js", async (importOriginal) => {
  const mod = await (importOriginal as () => Promise<{ EnvDriftMonitor: typeof EnvDriftMonitorType }>)();
  const OrigEnvDriftMonitor = mod.EnvDriftMonitor;
  return {
    ...mod,
    EnvDriftMonitor: class extends OrigEnvDriftMonitor {
      constructor(...args: ConstructorParameters<typeof OrigEnvDriftMonitor>) {
        super(...args);
        capturedEnvRoleWiring.effectiveSnapshotFor = args[1];
      }
    },
  };
});

// Mock heavy dependencies — use function() (not =>) so `new` works
vi.mock("../../src/core/adapters/qdrant/client.js", () => ({
  QdrantManager: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.checkHealth = async () => Promise.resolve(true);
    this.url = "http://localhost:6333";
  }),
}));
vi.mock("../../src/core/adapters/embeddings/factory.js", () => ({
  EmbeddingProviderFactory: {
    create: vi.fn().mockReturnValue({
      getDimensions: () => 768,
      getModel: () => "test-model",
      checkHealth: async () => Promise.resolve(true),
      getProviderName: () => "mock",
    }),
  },
}));
vi.mock("../../src/core/api/internal/facades/ingest-facade.js", () => ({
  IngestFacade: vi.fn().mockImplementation(function (this: Record<string, unknown>) {}),
}));
vi.mock("../../src/core/api/internal/facades/explore-facade.js", () => ({
  ExploreFacade: vi.fn().mockImplementation(function (this: Record<string, unknown>) {}),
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
vi.mock("../../src/core/api/tools/index.js", () => ({
  registerAllTools: vi.fn(),
}));
vi.mock("../../src/mcp/resources/index.js", () => ({
  registerAllResources: vi.fn(),
  AGENT_CONTEXT_CORE: "",
  serverInstructions: (core: string) => core || undefined,
}));
vi.mock("../../src/mcp/prompts/register.js", () => ({
  registerAllPrompts: vi.fn(),
}));
vi.mock("../../src/mcp/prompts/index.js", () => ({
  loadPromptsConfig: vi.fn(),
  registerAllPrompts: vi.fn(),
}));
vi.mock("node:fs", async () => {
  const actual = await import("node:fs");
  return { ...actual, existsSync: vi.fn() };
});

// Mock getZodConfig to return a valid embedding config slice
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
      embedding: {
        provider: "ollama",
        ollamaLegacyApi: false,
        ollamaNumGpu: 999,
        tune: {
          concurrency: 1,
          batchSize: 1024,
          batchTimeoutMs: 2000,
          retryAttempts: 3,
          retryDelayMs: 1000,
        },
      },
      ingest: {
        tune: {
          chunkerPoolSize: 4,
          fileConcurrency: 50,
          ioConcurrency: 50,
        },
      },
      trajectoryGit: {},
      vcs: { adapter: "git" },
      codegraph: {
        residual: { kevThreshold: 0.7, concurrency: 96, menuLimit: 40, minMenu: 4, retentionDays: 180 },
        rustDriver: { enabled: true, timeoutSec: 3600, maxRssMb: 12_288 },
      },
      qdrantTune: {
        deleteBatchSize: 500,
        deleteConcurrency: 8,
        deleteFlushTimeoutMs: 1000,
      },
      deprecations: [],
      flags: { userSetBatchSize: false },
    }),
  };
});

function makeConfig(): AppConfig {
  return {
    debug: false,
    vcs: { adapter: "git" },
    qdrantUrl: "http://localhost:6333",
    embeddingProvider: "ollama",
    transportMode: "stdio",
    httpPort: 3000,
    requestTimeoutMs: 300000,
    promptsConfigFile: "/nonexistent/prompts.json",
    serverInstructions: "core",
    experimentalLocateEnable: false,
    ingestCode: {
      chunkSize: 2500,
      chunkOverlap: 300,
      supportedExtensions: [".ts"],
      ignorePatterns: [],
      enableHybridSearch: false,
      quantizationScalar: false,
      turboQuant: false,
    },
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
  };
}

describe("createAppContext", () => {
  it("should create app, schemaBuilder, and cleanup", async () => {
    const ctx = await createAppContext(makeConfig());
    expect(ctx.app).toBeDefined();
    expect(ctx.schemaBuilder).toBeDefined();
    expect(ctx.cleanup).toBeDefined();
  });

  it("wires CollectionRegistry.startWatching and stops it in cleanup (audit #2)", async () => {
    const stop = vi.fn();
    const startWatching = vi.spyOn(CollectionRegistry.prototype, "startWatching").mockReturnValue(stop);
    try {
      const ctx = await createAppContext(makeConfig());
      expect(startWatching).toHaveBeenCalledTimes(1);
      expect(stop).not.toHaveBeenCalled();
      await ctx.cleanup?.();
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      startWatching.mockRestore();
    }
  });

  it("cleanup releases once however many shutdown paths call it (bd tea-rags-mcp-e6cpu)", async () => {
    // Under stdio the signal handler and the stdin-close shutdown both reach
    // ctx.cleanup; the second call must not re-release anything.
    const stop = vi.fn();
    const startWatching = vi.spyOn(CollectionRegistry.prototype, "startWatching").mockReturnValue(stop);
    try {
      const ctx = await createAppContext(makeConfig());
      await ctx.cleanup?.();
      await ctx.cleanup?.();
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      startWatching.mockRestore();
    }
  });

  // bd tea-rags-mcp-xi2r9, B1: `tea-rags call` exits right after cleanup, and a
  // working-tree store write still in flight (a `lastReadAt` bump of background
  // warm-up work) was cut between its temp and its rename. Cleanup is the
  // defined flush point: it resolves only once the stores' writer has closed —
  // every write in flight landed, every later one refused.
  it("cleanup resolves only once the working-tree stores' writer has closed (bd tea-rags-mcp-xi2r9 B1)", async () => {
    capturedWriters.writers.length = 0;
    const ctx = await createAppContext(makeConfig());
    expect(capturedWriters.writers).toHaveLength(1);
    const [writer] = capturedWriters.writers;
    let closed = false;
    const close = writer.close.bind(writer);
    writer.close = async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await close();
      closed = true;
    };

    await ctx.cleanup?.();

    expect(closed).toBe(true);
  });

  it("cleanup kills the git children an in-process enrichment left running (bd tea-rags-mcp-w26dc)", async () => {
    // MCP index_codebase runs enrichment inside the server and git inline, so
    // git is a direct child of the server; SIGTERM/SIGINT route to ctx.cleanup
    // and nothing else would reach those children before the host SIGKILLs us.
    const child = spawn("sleep", ["30"], { stdio: "ignore" });
    // The exit event, not a pid probe: a SIGKILLed child stays a zombie (and
    // answers kill(pid, 0)) until libuv reaps it, which a loaded box delays.
    const exited = once(child, "exit");
    try {
      trackGitChildProcess(child);
      const ctx = await createAppContext(makeConfig());
      await ctx.cleanup?.();
      const [, signal] = (await exited) as [number | null, NodeJS.Signals | null];
      expect(signal).toBe("SIGKILL");
    } finally {
      child.kill("SIGKILL");
    }
  });

  it("provides the git-grep literal matcher so find_symbol contains: is answerable (bd tea-rags-mcp-d0z7b.6)", async () => {
    vi.mocked(ExploreFacade).mockClear();
    await createAppContext(makeConfig());
    const deps = vi.mocked(ExploreFacade).mock.calls[0]?.[0];
    expect(deps?.literalMatcher).toBeInstanceOf(GitGrepLiteralMatcher);
  });

  it("provides the sub-collection route so a contains hit is attributed to one collection (bd tea-rags-mcp-vuv1h)", async () => {
    vi.mocked(ExploreFacade).mockClear();
    await createAppContext(makeConfig());
    const deps = vi.mocked(ExploreFacade).mock.calls[0]?.[0];
    expect(deps?.collectionRoute).toBeTypeOf("function");
  });

  it("git runs inline (no workerDescriptor) so it uses the InlineEnrichmentExecutor in-process (production regression guard)", async () => {
    // This test is GENUINELY RED when bootstrap/factory.ts builds a gitWorkerDescriptor
    // and passes it to GitTrajectory. It reads the ACTUAL value captured by the
    // GitTrajectory constructor spy (declared at module scope above).
    //
    // Why inline matters (live taxdome evidence): collection-affinity pins git to
    // ONE worker, removing the 4-way parallelism. Per-batch cost is dominated by
    // walkCommits (git log + cat-file + structuredPatch), NOT blame — so blame
    // reuse gave no per-apply speedup. Worker-pool cross-thread dispatch
    // (postMessage serialization of chunkMap/results per batch) IS the overhead.
    // Inline (no workerDescriptor) → InlineEnrichmentExecutor calls
    // provider.buildFileSignals/buildChunkSignals directly in-process on the
    // single composition-root instance, so blame cache reuse is automatic and
    // there is zero postMessage overhead. This is origin/main behavior.
    captured.gitWorkerDescriptor = undefined;
    await createAppContext(makeConfig());
    expect(captured.gitWorkerDescriptor).toBeUndefined();
  });

  describe("working-tree warm-up (WTO unbounded delta)", () => {
    beforeEach(() => {
      capturedWarm.watchers.length = 0;
      capturedWarm.warmers.length = 0;
    });

    it("builds one delta warmer for every process and disposes it on cleanup", async () => {
      const ctx = await createAppContext(makeConfig());

      expect(capturedWarm.warmers).toHaveLength(1);
      await ctx.cleanup?.();
      expect(capturedWarm.warmers[0].disposed).toBe(1);
    });

    it("builds a working-tree watcher for a long-lived server and closes it on cleanup", async () => {
      const ctx = await createAppContext(makeConfig(), { watchWorkingTrees: true });

      expect(capturedWarm.watchers).toHaveLength(1);
      expect(capturedWarm.watchers[0].deps).toMatchObject({
        onSettled: expect.any(Function),
        accepts: expect.any(Function),
        log: expect.any(Function),
      });
      await ctx.cleanup?.();
      expect(capturedWarm.watchers[0].closed).toBe(1);
    });

    it("builds no watcher unless the entry point asks for one (tea-rags call, CLI commands)", async () => {
      await createAppContext(makeConfig(), { watchWorkingTrees: false });
      await createAppContext(makeConfig());

      expect(capturedWarm.watchers).toHaveLength(0);
    });
  });

  describe("read paths resolve the stamp live (tea-rags-mcp-o0qsw, bd tea-rags-mcp-fl2q.1.5)", () => {
    // What a read path resolves a stamped CODEGRAPH_AMBIGUOUS_RESOLVE_MODE to
    // while this process's env sets it differently.
    function underOuterOverride<T>(read: () => T): T {
      const had = Object.hasOwn(process.env, "CODEGRAPH_AMBIGUOUS_RESOLVE_MODE");
      const previous = process.env.CODEGRAPH_AMBIGUOUS_RESOLVE_MODE;
      try {
        process.env.CODEGRAPH_AMBIGUOUS_RESOLVE_MODE = "first";
        return read();
      } finally {
        if (had) process.env.CODEGRAPH_AMBIGUOUS_RESOLVE_MODE = previous;
        else delete process.env.CODEGRAPH_AMBIGUOUS_RESOLVE_MODE;
      }
    }
    const effectiveMode = (): string | undefined =>
      underOuterOverride(
        () =>
          capturedEnvRoleWiring.effectiveSnapshotFor?.({ CODEGRAPH_AMBIGUOUS_RESOLVE_MODE: "strict" }, "code_x")
            .CODEGRAPH_AMBIGUOUS_RESOLVE_MODE,
      );
    const queryEnvMode = (): string | undefined =>
      underOuterOverride(
        () =>
          capturedEnvRoleWiring.ingestFactory?.envForEntry({
            collectionName: "code_x",
            path: "/nonexistent-fl2q15-root",
            name: null,
            embeddingModel: "jina-v2",
            embeddingDimensions: 768,
            qdrantUrl: "http://127.0.0.1:6333",
            indexedAt: "2026-12-01T00:00:00Z",
            teaRagsVersion: "1.52.0",
            chunksCount: 1,
            env: { CODEGRAPH_AMBIGUOUS_RESOLVE_MODE: "strict" },
          }).CODEGRAPH_AMBIGUOUS_RESOLVE_MODE,
      );

    it("holds the stamp in the ingest factory's read path AND the env drift axis alike — the server's case", async () => {
      await createAppContext(makeConfig(), { watchWorkingTrees: false });

      expect(queryEnvMode()).toBe("strict");
      expect(effectiveMode()).toBe("strict");
    });

    // Owner-named pin change (bd tea-rags-mcp-fl2q.1.5): a one-shot process's
    // env no longer overrides the stamp outside a rebuild — the mode belongs
    // to the run, not to where the process env came from.
    it("holds the stamp in a one-shot process too — a CLI's own env no longer overrides it outside a rebuild", async () => {
      await createAppContext(makeConfig());

      expect(queryEnvMode()).toBe("strict");
      expect(effectiveMode()).toBe("strict");
    });
  });
});

describe("createConfiguredServer", () => {
  it("should return an MCP server instance", async () => {
    const ctx = await createAppContext(makeConfig());
    const server = createConfiguredServer(ctx, null);
    expect(server).toBeDefined();
    // Verify it has connect method (MCP server interface)
    expect(typeof server.connect).toBe("function");
  });

  it("addresses unaddressed read tools by the ambient cwd only when the entry point declares one (bd d0z7b.8)", async () => {
    const { registerAllTools } = await import("../../src/core/api/tools/index.js");
    const ctx = await createAppContext(makeConfig());

    vi.mocked(registerAllTools).mockClear();
    createConfiguredServer(ctx, null, { ambientCwd: "/work/project" });
    expect(vi.mocked(registerAllTools).mock.calls[0][1].ambientWorkingTree).toEqual({
      cwd: "/work/project",
      resolveIndexEntry: ctx.resolveIndexEntry,
    });

    vi.mocked(registerAllTools).mockClear();
    createConfiguredServer(ctx, null);
    expect(vi.mocked(registerAllTools).mock.calls[0][1]).not.toHaveProperty("ambientWorkingTree");
  });

  it("hands the tool layer a declared answer to 'does the client hide structuredContent', nothing when undeclared", async () => {
    const { registerAllTools } = await import("../../src/core/api/tools/index.js");
    const ctx = await createAppContext(makeConfig());

    vi.mocked(registerAllTools).mockClear();
    createConfiguredServer(ctx, null, { clientHidesStructuredContent: false });
    expect(vi.mocked(registerAllTools).mock.calls[0][1].clientHidesStructuredContent).toBe(false);

    vi.mocked(registerAllTools).mockClear();
    createConfiguredServer(ctx, null);
    expect(vi.mocked(registerAllTools).mock.calls[0][1]).not.toHaveProperty("clientHidesStructuredContent");
  });

  it("resolves an ambient cwd through the live registry (null when no entry claims it)", async () => {
    const ctx = await createAppContext(makeConfig());
    expect(ctx.resolveIndexEntry("/definitely/not/a/registered/project")).toBeNull();
  });
});

describe("loadPrompts", () => {
  it("returns null when prompts config file does not exist", () => {
    vi.mocked(nodeFs.existsSync).mockReturnValue(false);
    const result = loadPrompts(makeConfig());
    expect(result).toBeNull();
  });

  it("returns parsed prompts config when file exists", () => {
    vi.mocked(nodeFs.existsSync).mockReturnValue(true);
    const fakeConfig = { prompts: [{ name: "test", description: "t", template: "t" }] };
    vi.mocked(loadPromptsConfig).mockReturnValue(fakeConfig as any);

    const result = loadPrompts(makeConfig());
    expect(result).toEqual(fakeConfig);
  });

  it("calls process.exit(1) when loadPromptsConfig throws", () => {
    vi.mocked(nodeFs.existsSync).mockReturnValue(true);
    vi.mocked(loadPromptsConfig).mockImplementation(() => {
      throw new Error("parse error");
    });
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((_code?: string | number | null) => {
      throw new Error("process.exit called");
    });
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => loadPrompts(makeConfig())).toThrow("process.exit called");
    expect(exitSpy).toHaveBeenCalledWith(1);

    exitSpy.mockRestore();
  });
});

describe("wireCodegraph", () => {
  // Minimal codegraph-enabled zodConfig slice. wireCodegraph reads only
  // `zodConfig.codegraph`; the rest of the config object is irrelevant to
  // pool construction so we cast the narrow shape.
  function zodConfigWithCodegraph(): ReturnType<typeof getZodConfig> {
    return {
      codegraph: {
        enabled: true,
        dbMemoryLimit: "2GB",
        dbThreads: 2,
        customExcludePatterns: [],
        ambiguousResolveMode: "strict",
        residual: {
          kevUrls: undefined,
          kevThreshold: 0.7,
          concurrency: 96,
          menuLimit: 40,
          minMenu: 4,
          retentionDays: 180,
        },
        rustDriver: { enabled: true, timeoutSec: 3600, maxRssMb: 12_288 },
      },
    } as unknown as ReturnType<typeof getZodConfig>;
  }

  // bd s3i8m T8 — the rustc call-site driver slot rides three paths.
  it("carries codegraph.rustDriver to the worker, the main-thread deps and the tree build", () => {
    const zod = zodConfigWithCodegraph();
    const withDriver = {
      ...zod,
      codegraph: {
        ...zod.codegraph,
        rustDriver: { enabled: true, path: "/opt/drv", jobs: 2, timeoutSec: 600, maxRssMb: 2048 },
      },
    } as unknown as ReturnType<typeof getZodConfig>;
    const expected = { enabled: true, path: "/opt/drv", jobs: 2, timeoutSec: 600, maxRssMb: 2048, spawn: "allowed" };

    const ctx = wireCodegraph(makeConfig(), withDriver, new CollectionRegistry("/tmp/factory-test-registry"));

    expect((ctx?.deps.workerDescriptor?.serializableConfig as { rustDriver?: unknown }).rustDriver).toEqual(expected);
    expect(ctx?.deps.rustDriver).toEqual(expected);
    expect(ctx?.workingTreeGraphRuntime.providerConfig.rustDriver).toEqual(expected);
  });

  it("always passes a daemonSocketPath into the pool (daemon is the default write path)", () => {
    // The daemon is base functionality — no opt-in env flag. Wiring always
    // points the pool at the daemon socket regardless of environment.
    const ctx = wireCodegraph(
      makeConfig(),
      zodConfigWithCodegraph(),
      new CollectionRegistry("/tmp/factory-test-registry"),
    );
    expect(ctx).toBeDefined();
    const socketPath = (ctx!.pool as unknown as { options: { daemonSocketPath?: string } }).options.daemonSocketPath;
    expect(socketPath).toMatch(/codegraph-daemon\.sock$/);
  });

  it("declares per-language affinity over exactly the languages the walk stamps (bd tea-rags-mcp-sgo8v)", () => {
    // The executor partitions a run by extension; the partitions only line up
    // with the records' `language` if both come from the one language table.
    const ctx = wireCodegraph(
      makeConfig(),
      zodConfigWithCodegraph(),
      new CollectionRegistry("/tmp/factory-test-registry"),
    );
    const descriptor = ctx?.deps.workerDescriptor;

    expect(descriptor?.extractionFanout).toBe(true);
    expect(descriptor?.languageAffinity?.partitionByExtension).toEqual(CODEGRAPH_LANGUAGE_BY_EXTENSION);
    expect(descriptor?.languageAffinity?.partitionByExtension[".tsx"]).toBe("typescript");
    expect(descriptor?.languageAffinity?.partitionByExtension[".rb"]).toBe("ruby");
  });

  // bd tea-rags-mcp-x4rpp: the temporal co-change build reads the SAME history
  // window, session rule, adapter and timeout as the git trajectory, on both the
  // main-thread provider and the pinned worker — and nothing when git is off.
  it("derives the co-change build config from the git trajectory's settings", () => {
    const withGit = {
      ...zodConfigWithCodegraph(),
      trajectoryGit: {
        enabled: true,
        chunkMaxAgeMonths: 6,
        chunkTimeoutMs: 120_000,
      },
      vcs: { adapter: "git" },
    } as unknown as ReturnType<typeof getZodConfig>;
    const expected = { windowMonths: 6, vcsAdapter: "git", gitTimeoutMs: 120_000 };

    const ctx = wireCodegraph(makeConfig(), withGit, new CollectionRegistry("/tmp/factory-test-registry"));

    expect(ctx?.deps.temporal).toEqual(expected);
    expect((ctx?.deps.workerDescriptor?.serializableConfig as { temporal?: unknown }).temporal).toEqual(expected);

    const gitOff = { ...withGit, trajectoryGit: { ...withGit.trajectoryGit, enabled: false } } as typeof withGit;
    expect(
      wireCodegraph(makeConfig(), gitOff, new CollectionRegistry("/tmp/factory-test-registry"))?.deps.temporal,
    ).toBeUndefined();
  });

  // bd tea-rags-mcp-kv08a: the doc-reference hook sections docs with the
  // production markdown chunker at the ingest chunk size, and reads them from
  // the tree; a config without the ingest section wires no hook.
  it("wires the doc-reference hook's splitter and reader from the ingest chunk size", async () => {
    const withIngest = {
      ...zodConfigWithCodegraph(),
      ingest: { chunkSize: 2500 },
    } as unknown as ReturnType<typeof getZodConfig>;

    const docReferences = wireCodegraph(makeConfig(), withIngest, new CollectionRegistry("/tmp/factory-test-registry"))
      ?.deps.docReferences;

    expect(docReferences?.splitter).toBeInstanceOf(MarkdownDocSectionSplitter);
    expect(docReferences?.readProjectFile("/nonexistent-root", "missing.md")).toBeUndefined();
    expect(
      wireCodegraph(makeConfig(), zodConfigWithCodegraph(), new CollectionRegistry("/tmp/factory-test-registry"))?.deps
        .docReferences,
    ).toBeUndefined();
  });
});
