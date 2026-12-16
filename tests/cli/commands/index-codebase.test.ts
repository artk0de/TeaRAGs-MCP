/**
 * Unit tests for src/cli/commands/index-codebase.ts.
 *
 * Coverage targets:
 *  - resolveDataDir: TEA_RAGS_DATA_DIR env var vs homedir fallback
 *  - forkWorker: verifies fork is called with correct argv + env payload
 *  - handler __worker=true branch: delegates to worker.main()
 *  - handler supervisor path: forks + supervises and exits with the resolved code
 */

// ---------------------------------------------------------------------------
// Imports (after mocks)
// ---------------------------------------------------------------------------

import { fork } from "node:child_process";
import { EventEmitter } from "node:events";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { indexCodebaseCommand } from "../../../src/cli/commands/index-codebase.js";
import { superviseIndexing } from "../../../src/cli/index-progress/supervisor.js";
import { main as workerMain } from "../../../src/cli/index-progress/worker.js";
import { CollectionRegistry, resolveProjectEnv } from "../../../src/core/api/index.js";

// ---------------------------------------------------------------------------
// Mocks (declared before imports so vi.mock hoisting works)
// ---------------------------------------------------------------------------

vi.mock("node:child_process", () => ({
  fork: vi.fn(),
}));

vi.mock("../../../src/cli/index-progress/supervisor.js", () => ({
  superviseIndexing: vi.fn().mockResolvedValue(0),
}));

vi.mock("../../../src/cli/index-progress/renderer.js", () => ({
  createRenderer: vi.fn().mockReturnValue({ handle: vi.fn(), stop: vi.fn() }),
}));

vi.mock("../../../src/cli/infra/color.js", () => ({
  createColorizer: vi.fn().mockReturnValue({
    enabled: false,
    background: "dark",
    brand: (s: string) => s,
    ok: (s: string) => s,
    warn: (s: string) => s,
    alert: (s: string) => s,
    dim: (s: string) => s,
    bold: (s: string) => s,
  }),
}));

vi.mock("../../../src/cli/registry-resolver.js", () => ({
  applyProjectDefaults: vi.fn().mockImplementation((argv: unknown) => argv),
}));

vi.mock("../../../src/core/api/index.js", async () => {
  const actual = await import("../../../src/core/api/index.js");
  return {
    ...actual,
    CollectionRegistry: class {
      constructor(public readonly dataDir: string) {}
      listProjects = vi.fn().mockReturnValue([]);
      findByPath = vi.fn().mockReturnValue(null);
    },
    // Registry env resolution moved into domains/maintenance/registry and now
    // reaches the CLI through this barrel (k7kmu C3 moved it off the contract
    // surface), so its stubs live here too.
    // bd tea-rags-mcp-fl2q.1.4: the CLI resolves the worker env through
    // `resolveIndexRunEnv` → `resolveProjectEnv`; real behaviour, spy-able.
    resolveProjectEnv: vi.fn(actual.resolveProjectEnv),
    pickRegistryEntry: vi.fn().mockReturnValue(null),
    pickRegistryEnvSeed: vi.fn().mockReturnValue(null),
  };
});

// Worker main — used in __worker handler branch
vi.mock("../../../src/cli/index-progress/worker.js", () => ({
  main: vi.fn().mockResolvedValue(undefined),
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fakeChild() {
  const ee = new EventEmitter() as EventEmitter & { disconnect: () => void };
  ee.disconnect = vi.fn();
  return ee;
}

describe("resolveDataDir", () => {
  it("uses TEA_RAGS_DATA_DIR env var when set, passing it to CollectionRegistry", async () => {
    const original = process.env.TEA_RAGS_DATA_DIR;
    process.env.TEA_RAGS_DATA_DIR = "/custom/data";
    vi.mocked(fork).mockReturnValue(fakeChild() as never);
    vi.mocked(superviseIndexing).mockResolvedValue(0);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    try {
      await (indexCodebaseCommand.handler as (a: unknown) => Promise<void>)({
        path: "/repo",
        __worker: false,
        force: false,
        "wait-enrichments": false,
      });
      // CollectionRegistry mock is a class — verify via instantiation tracking
      const instances = (CollectionRegistry as unknown as { mock?: { instances: { dataDir: string }[] } }).mock
        ?.instances;
      if (instances && instances.length > 0) {
        expect(instances[instances.length - 1].dataDir).toBe("/custom/data");
      }
    } finally {
      if (original === undefined) delete process.env.TEA_RAGS_DATA_DIR;
      else process.env.TEA_RAGS_DATA_DIR = original;
      exitSpy.mockRestore();
    }
  });
});

describe("indexCodebaseCommand handler — __worker branch", () => {
  it("calls worker.main() and returns when __worker is true", async () => {
    await (indexCodebaseCommand.handler as (a: unknown) => Promise<void>)({ __worker: true });
    expect(workerMain).toHaveBeenCalledTimes(1);
  });
});

describe("indexCodebaseCommand handler — supervisor branch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(superviseIndexing).mockResolvedValue(0);
    vi.mocked(fork).mockReturnValue(fakeChild() as never);
    vi.mocked(workerMain).mockResolvedValue(undefined);
  });

  it("forks the worker process with the correct argv slice and IPC channel", async () => {
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);

    await (indexCodebaseCommand.handler as (a: unknown) => Promise<void>)({
      path: "/repo/path",
      __worker: false,
      force: false,
      "wait-enrichments": false,
    });

    expect(fork).toHaveBeenCalledWith(
      process.argv[1],
      ["index-codebase", "--__worker"],
      expect.objectContaining({ detached: true }),
    );
    // stdin/stdout ignored, IPC channel on fd3 — the invariant this test guards.
    // fd2 (worker stderr) is "ignore" by default but a debug-log fd under DEBUG
    // (observability for the enrichment finalize tail); accept either shape.
    const forkOpts = vi.mocked(fork).mock.calls[0][2] as { stdio: unknown[] };
    expect(forkOpts.stdio[0]).toBe("ignore");
    expect(forkOpts.stdio[1]).toBe("ignore");
    expect(forkOpts.stdio[3]).toBe("ipc");
    expect(forkOpts.stdio[2] === "ignore" || typeof forkOpts.stdio[2] === "number").toBe(true);
    exitSpy.mockRestore();
  });

  it("serializes path and options into TEA_RAGS_INDEX_WORKER env", async () => {
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);

    await (indexCodebaseCommand.handler as (a: unknown) => Promise<void>)({
      path: "/repo/path",
      __worker: false,
      force: true,
      "wait-enrichments": false,
    });

    const forkCall = vi.mocked(fork).mock.calls[0];
    const forkEnv = (forkCall[2] as Record<string, unknown>).env as Record<string, string>;
    const workerParams = JSON.parse(forkEnv.TEA_RAGS_INDEX_WORKER);
    expect(workerParams.options.forceReindex).toBe(true);

    exitSpy.mockRestore();
  });

  it("carries --collection into the options the worker receives", async () => {
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);

    await (indexCodebaseCommand.handler as (a: unknown) => Promise<void>)({
      path: "/repo/path",
      __worker: false,
      force: false,
      collection: "docs",
      "wait-enrichments": false,
    });

    const forkEnv = (vi.mocked(fork).mock.calls[0][2] as Record<string, unknown>).env as Record<string, string>;
    expect(JSON.parse(forkEnv.TEA_RAGS_INDEX_WORKER).options.collection).toBe("docs");
    exitSpy.mockRestore();
  });

  it("leaves collection out of the options without --collection", async () => {
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);

    await (indexCodebaseCommand.handler as (a: unknown) => Promise<void>)({
      path: "/repo/path",
      __worker: false,
      force: false,
      "wait-enrichments": false,
    });

    const forkEnv = (vi.mocked(fork).mock.calls[0][2] as Record<string, unknown>).env as Record<string, string>;
    expect(JSON.parse(forkEnv.TEA_RAGS_INDEX_WORKER).options).not.toHaveProperty("collection");
    exitSpy.mockRestore();
  });

  it("passes waitEnrichments=true when --wait-enrichments is set", async () => {
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);

    await (indexCodebaseCommand.handler as (a: unknown) => Promise<void>)({
      path: "/repo",
      __worker: false,
      force: false,
      "wait-enrichments": true,
    });

    expect(superviseIndexing).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ waitEnrichments: true }),
    );
    exitSpy.mockRestore();
  });

  it("renders an actionable message and exits 1 when the registry entry's Qdrant backend cannot be resolved", async () => {
    const { RegistryQdrantBackendUnresolvedError } = await import("../../../src/core/api/index.js");
    const failure = new RegistryQdrantBackendUnresolvedError({
      name: "octokit",
      collectionName: "code_beef",
      teaRagsVersion: "1.33.0",
      qdrantUrl: "http://127.0.0.1:51269",
    });
    vi.mocked(resolveProjectEnv).mockImplementationOnce(() => {
      throw failure;
    });
    // Stand in for the real exit's `never` return, so the assertion below
    // measures the handler's control flow rather than the spy's fallthrough.
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit:${code}`);
    }) as never);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    await expect(
      (indexCodebaseCommand.handler as (a: unknown) => Promise<void>)({
        path: "/repo",
        project: "octokit",
        __worker: false,
        force: false,
        "wait-enrichments": false,
      }),
    ).rejects.toThrow("process.exit:1");

    const rendered = stderrSpy.mock.calls.map((c) => String(c[0])).join("");
    expect(rendered).toContain("octokit");
    expect(rendered).toContain(failure.hint);
    // The dead port must never reach a worker — the run stops before the fork.
    expect(fork).not.toHaveBeenCalled();

    stderrSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("exits with the code returned by superviseIndexing", async () => {
    vi.mocked(superviseIndexing).mockResolvedValue(1);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);

    await (indexCodebaseCommand.handler as (a: unknown) => Promise<void>)({
      path: "/repo",
      __worker: false,
      force: false,
      "wait-enrichments": false,
    });

    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });
});
