import { describe, expect, it, vi } from "vitest";

import {
  createLlamaServerProvisionProgressPrinter,
  listLlamaServerManagedModels,
  runLlamaServerEnsure,
  runLlamaServerStatus,
  type LlamaServerEnsureCommandDeps,
  type LlamaServerPoolsCommandDeps,
} from "../../../src/cli/commands/llama-server-pools.js";
import { LlamaServerPoolProvisionError } from "../../../src/core/adapters/llama-server/pools/errors.js";
import type { LlamaServerPoolEnsureResult } from "../../../src/core/adapters/llama-server/pools/pool-dispatcher.js";
import type { CollectionEntry } from "../../../src/core/domains/maintenance/registry/index.js";

const JINA = "unclemusclez/jina-embeddings-v2-base-code:latest";
const CODERANK = "nomic-ai/CodeRankEmbed";

function ensureResult(model: string, outcome: LlamaServerPoolEnsureResult["outcome"]): LlamaServerPoolEnsureResult {
  return {
    record: {
      model,
      ggufPath: `/d/${model}.gguf`,
      binary: "/d/llama-server",
      instances: [
        { pid: 11, port: 21000, logPath: "/d/a.log" },
        { pid: 12, port: 22000, logPath: "/d/b.log" },
      ],
      args: ["-np", "4"],
      startedAt: "2026-12-14T00:00:00.000Z",
    },
    endpoints: ["http://127.0.0.1:21000", "http://127.0.0.1:22000"],
    outcome,
  };
}

function ensureDeps(o: { models?: string[]; outcome?: (model: string) => LlamaServerPoolEnsureResult } = {}) {
  const lines: string[] = [];
  const errLines: string[] = [];
  const ensurePool = vi.fn(async (model: string) => (o.outcome ?? ((m) => ensureResult(m, "started")))(model));
  const managedModels = vi.fn(async () => o.models ?? []);
  const deps: LlamaServerEnsureCommandDeps = {
    dispatcher: { ensurePool },
    managedModels,
    env: {},
    out: (line) => lines.push(line),
    err: (line) => errLines.push(line),
  };
  return { deps, ensurePool, managedModels, lines, errLines };
}

describe("llama-server ensure (bd tea-rags-mcp-lfs8e.9)", () => {
  it("ensures the named model and prints one JSON line with outcome, endpoints and instances", async () => {
    const { deps, ensurePool, lines } = ensureDeps();

    const exitCode = await runLlamaServerEnsure({ model: CODERANK }, deps);

    expect(exitCode).toBe(0);
    expect(ensurePool).toHaveBeenCalledWith(CODERANK);
    expect(lines.map((l) => JSON.parse(l) as unknown)).toEqual([
      {
        model: CODERANK,
        outcome: "started",
        endpoints: ["http://127.0.0.1:21000", "http://127.0.0.1:22000"],
        instances: 2,
      },
    ]);
  });

  it("reports a reused pool as reused", async () => {
    const { deps, lines } = ensureDeps({ outcome: (m) => ensureResult(m, "reused") });

    await runLlamaServerEnsure({ model: CODERANK }, deps);

    expect((JSON.parse(lines[0]) as { outcome: string }).outcome).toBe("reused");
  });

  it("defaults the model to EMBEDDING_MODEL, else the default reference", async () => {
    const withEnv = ensureDeps();
    withEnv.deps.env = { EMBEDDING_MODEL: CODERANK };
    await runLlamaServerEnsure({}, withEnv.deps);
    expect(withEnv.ensurePool).toHaveBeenCalledWith(CODERANK);

    const bare = ensureDeps();
    await runLlamaServerEnsure({}, bare.deps);
    expect(bare.ensurePool).toHaveBeenCalledWith(JINA);
  });

  it("propagates a typed provisioning error for a single model", async () => {
    const { deps } = ensureDeps({
      outcome: () => {
        throw new LlamaServerPoolProvisionError(
          CODERANK,
          "network",
          new Error("ECONNRESET"),
          "check the network and retry",
        );
      },
    });

    await expect(runLlamaServerEnsure({ model: CODERANK }, deps)).rejects.toBeInstanceOf(LlamaServerPoolProvisionError);
  });

  it("rejects --model together with --all", async () => {
    const { deps, ensurePool } = ensureDeps();

    await expect(runLlamaServerEnsure({ model: CODERANK, all: true }, deps)).rejects.toThrow(/--all/);
    expect(ensurePool).not.toHaveBeenCalled();
  });

  it("--all ensures every managed model in turn, one JSON line each", async () => {
    const { deps, ensurePool, lines } = ensureDeps({ models: [JINA, CODERANK] });

    const exitCode = await runLlamaServerEnsure({ all: true }, deps);

    expect(exitCode).toBe(0);
    expect(ensurePool.mock.calls.map(([m]) => m)).toEqual([JINA, CODERANK]);
    expect(lines.map((l) => (JSON.parse(l) as { model: string }).model)).toEqual([JINA, CODERANK]);
  });

  it("--all keeps going after one failure, prints the failure with its hint and exits non-zero", async () => {
    const failure = new LlamaServerPoolProvisionError(
      JINA,
      "network",
      new Error("ECONNRESET"),
      "check the network and retry",
    );
    const { deps, ensurePool, lines } = ensureDeps({
      models: [JINA, CODERANK],
      outcome: (m) => {
        if (m === JINA) throw failure;
        return ensureResult(m, "reused");
      },
    });

    const exitCode = await runLlamaServerEnsure({ all: true }, deps);

    expect(exitCode).toBe(1);
    expect(ensurePool).toHaveBeenCalledTimes(2);
    const printed = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(printed[0]).toEqual({ model: JINA, outcome: "failed", error: failure.message, hint: failure.hint });
    expect(printed[1]).toMatchObject({ model: CODERANK, outcome: "reused" });
  });

  it("--all with no managed project prints nothing and succeeds", async () => {
    const { deps, ensurePool, lines } = ensureDeps({ models: [] });

    expect(await runLlamaServerEnsure({ all: true }, deps)).toBe(0);
    expect(ensurePool).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
  });
});

describe("createLlamaServerProvisionProgressPrinter", () => {
  it("prints each phase once and percent only when it crosses a new tenth", () => {
    const lines: string[] = [];
    const print = createLlamaServerProvisionProgressPrinter((line) => lines.push(line));

    print({ model: CODERANK, phase: "installing" });
    print({ model: CODERANK, phase: "downloading", percent: 1 });
    print({ model: CODERANK, phase: "downloading", percent: 4 });
    print({ model: CODERANK, phase: "downloading", percent: 12 });
    print({ model: CODERANK, phase: "downloading", percent: 100 });

    expect(lines).toEqual([
      `llama-server ensure ${CODERANK}: installing`,
      `llama-server ensure ${CODERANK}: downloading 1%`,
      `llama-server ensure ${CODERANK}: downloading 12%`,
      `llama-server ensure ${CODERANK}: downloading 100%`,
    ]);
  });
});

function entry(name: string, env: Record<string, string>): CollectionEntry {
  return { name, env } as unknown as CollectionEntry;
}

describe("listLlamaServerManagedModels", () => {
  const managedChoice = async (): Promise<{ llamaServerManaged?: boolean }> => ({ llamaServerManaged: true });

  it("counts an explicit llama-server without a base URL as managed and dedups models", async () => {
    const entries = [
      entry("a", { EMBEDDING_PROVIDER: "llama-server", EMBEDDING_MODEL: CODERANK }),
      entry("b", { EMBEDDING_PROVIDER: "llama-server", EMBEDDING_MODEL: CODERANK }),
    ];
    const choose = vi.fn(managedChoice);

    const models = await listLlamaServerManagedModels({
      entries: () => entries,
      resolveEnv: (e) => (e as unknown as { env: Record<string, string> }).env,
      choose,
    });

    expect(models).toEqual([CODERANK]);
    expect(choose).not.toHaveBeenCalled();
  });

  it("skips ollama, other providers and an external llama-server (negative)", async () => {
    const entries = [
      entry("ollama", { EMBEDDING_PROVIDER: "ollama", EMBEDDING_MODEL: JINA }),
      entry("openai", { EMBEDDING_PROVIDER: "openai", EMBEDDING_MODEL: "text-embedding-3-small" }),
      entry("external", {
        EMBEDDING_PROVIDER: "llama-server",
        EMBEDDING_BASE_URL: "http://gpu:8081",
        EMBEDDING_MODEL: CODERANK,
      }),
    ];
    const choose = vi.fn(managedChoice);

    const models = await listLlamaServerManagedModels({
      entries: () => entries,
      resolveEnv: (e) => (e as unknown as { env: Record<string, string> }).env,
      choose,
    });

    expect(models).toEqual([]);
    expect(choose).not.toHaveBeenCalled();
  });

  it("asks the auto-detect once per distinct model of provider-unset projects", async () => {
    const entries = [
      entry("u1", { EMBEDDING_MODEL: CODERANK }),
      entry("u2", { EMBEDDING_MODEL: CODERANK }),
      entry("u3", {}),
    ];
    // The 8080 / Ollama probe answers "managed" for CodeRank only; Ollama has the jina default.
    const choose = vi.fn(async (model: string) => (model === CODERANK ? { llamaServerManaged: true } : {}));

    const models = await listLlamaServerManagedModels({
      entries: () => entries,
      resolveEnv: (e) => (e as unknown as { env: Record<string, string> }).env,
      choose,
    });

    expect(models).toEqual([CODERANK]);
    expect(choose.mock.calls.map(([m]) => m)).toEqual([CODERANK, JINA]);
  });
});

describe("llama-server status — sleep state (bd tea-rags-mcp-lfs8e.9)", () => {
  function statusDeps(props: Record<number, { sleeping?: boolean } | undefined>) {
    const lines: string[] = [];
    const fetchProps = vi.fn(async (endpoint: string) => props[Number(new URL(endpoint).port)]);
    const deps: LlamaServerPoolsCommandDeps = {
      pools: {
        start: vi.fn(),
        stop: vi.fn(),
        endpointsFor: vi.fn(),
        status: vi.fn(async () => [
          {
            model: CODERANK,
            slots: 4,
            instances: [
              { port: 21000, pid: 11, alive: true },
              { port: 22000, pid: 12, alive: true },
              { port: 23000, pid: 13, alive: true },
              { port: 24000, pid: 14, alive: false },
            ],
          },
        ]),
      },
      out: (line) => lines.push(line),
      embed: async () => {},
      now: () => 0,
      fetchProps,
    };
    return { deps, lines, fetchProps };
  }

  it("marks each live instance sleeping, running or down from /props, and a dead pid down without a probe", async () => {
    const { deps, lines, fetchProps } = statusDeps({
      21000: { sleeping: true },
      22000: { sleeping: false },
      23000: undefined,
    });

    await runLlamaServerStatus(deps);

    expect(JSON.parse(lines.join("\n"))).toEqual([
      {
        model: CODERANK,
        slots: 4,
        instances: [
          { port: 21000, pid: 11, alive: true, state: "sleeping", sleeping: true },
          { port: 22000, pid: 12, alive: true, state: "running", sleeping: false },
          { port: 23000, pid: 13, alive: true, state: "down", sleeping: null },
          { port: 24000, pid: 14, alive: false, state: "down", sleeping: null },
        ],
      },
    ]);
    expect(fetchProps).not.toHaveBeenCalledWith("http://127.0.0.1:24000");
  });

  it("reports an awake instance of a build without the sleep flag running with sleeping null", async () => {
    const { deps, lines } = statusDeps({ 21000: {}, 22000: {}, 23000: {} });

    await runLlamaServerStatus(deps);

    const [pool] = JSON.parse(lines.join("\n")) as { instances: { state: string; sleeping: unknown }[] }[];
    expect(pool.instances.slice(0, 3)).toEqual([
      expect.objectContaining({ state: "running", sleeping: null }),
      expect.objectContaining({ state: "running", sleeping: null }),
      expect.objectContaining({ state: "running", sleeping: null }),
    ]);
  });
});
