/**
 * `tea-rags index-codebase` worker env seeding by run mode (bd tea-rags-mcp-fl2q.1.4).
 *
 * A run that does not rebuild extends an existing index, so the project's
 * registry stamp outranks the shell for index-shaping settings; `--force` (or a
 * first index) lets the shell re-shape it. The parent resolves that env and
 * hands it to the forked worker whole, and reports every embedding-identity
 * drift — the shell's included, since there it is an explicit declaration.
 */
import { fork } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { parseAppConfigZod } from "../../../src/bootstrap/config/parse.js";
import { indexCodebaseCommand } from "../../../src/cli/commands/index-codebase.js";
import { superviseIndexing } from "../../../src/cli/index-progress/supervisor.js";
import type { CollectionEntry } from "../../../src/core/contracts/types/registry.js";

const registered: { entry: CollectionEntry | null } = { entry: null };

vi.mock("node:child_process", () => ({ fork: vi.fn() }));
vi.mock("../../../src/cli/index-progress/supervisor.js", () => ({ superviseIndexing: vi.fn().mockResolvedValue(0) }));
vi.mock("../../../src/cli/index-progress/renderer.js", () => ({
  createRenderer: vi.fn().mockReturnValue({ handle: vi.fn(), stop: vi.fn() }),
}));
vi.mock("../../../src/cli/registry-resolver.js", () => ({
  applyProjectDefaults: vi.fn().mockImplementation((argv: unknown) => argv),
}));
vi.mock("../../../src/core/api/index.js", async () => {
  const actual = await import("../../../src/core/api/index.js");
  return {
    ...actual,
    CollectionRegistry: class {
      findByPath = (p: string): CollectionEntry | null => (registered.entry?.path === p ? registered.entry : null);
      findByName = (n: string): CollectionEntry | null => (registered.entry?.name === n ? registered.entry : null);
      list = (): CollectionEntry[] => (registered.entry ? [registered.entry] : []);
      listProjects = (): unknown[] => [];
      get = (): CollectionEntry | null => registered.entry;
    },
  };
});

function fakeChild(): EventEmitter & { disconnect: () => void } {
  const ee = new EventEmitter() as EventEmitter & { disconnect: () => void };
  ee.disconnect = vi.fn();
  return ee;
}

describe("index-codebase worker env by run mode (bd tea-rags-mcp-fl2q.1.4)", () => {
  let root: string;
  const shellKeys = ["INGEST_CHUNK_SIZE", "CODE_CHUNK_SIZE", "EMBEDDING_MODEL"] as const;
  const saved: Record<string, string | undefined> = {};

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "icm-")));
  });
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fork).mockReturnValue(fakeChild() as never);
    vi.mocked(superviseIndexing).mockResolvedValue(0);
    for (const key of shellKeys) saved[key] = process.env[key];
    registered.entry = {
      collectionName: "code_alpha",
      path: root,
      name: "alpha",
      embeddingModel: "jina-v2",
      embeddingDimensions: 768,
      qdrantUrl: "http://127.0.0.1:6333",
      indexedAt: "2026-06-01T00:00:00Z",
      teaRagsVersion: "1.31.1",
      chunksCount: 10,
      env: { INGEST_CHUNK_SIZE: "4500" },
    };
  });

  afterEach(() => {
    for (const key of shellKeys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    rmSync(join(root, ".tea-rags"), { recursive: true, force: true });
  });

  async function run(argv: Record<string, unknown>): Promise<{ workerEnv: Record<string, string>; stderr: string }> {
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {}) as never);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await (indexCodebaseCommand.handler as (a: unknown) => Promise<void>)({
        path: root,
        __worker: false,
        force: false,
        "wait-enrichments": false,
        ...argv,
      });
      const call = vi.mocked(fork).mock.calls[0];
      const workerEnv = (call?.[2] as { env?: Record<string, string> } | undefined)?.env ?? {};
      return { workerEnv, stderr: stderrSpy.mock.calls.map((c) => String(c[0])).join("") };
    } finally {
      stderrSpy.mockRestore();
      exitSpy.mockRestore();
    }
  }

  it("seeds the worker with the stamp over the shell's chunk size without --force", async () => {
    process.env.INGEST_CHUNK_SIZE = "2000";

    const { workerEnv } = await run({});

    expect(parseAppConfigZod(workerEnv).ingest.chunkSize).toBe(4500);
  });

  it("lets the shell win with --force", async () => {
    process.env.INGEST_CHUNK_SIZE = "2000";

    const { workerEnv } = await run({ force: true });

    expect(parseAppConfigZod(workerEnv).ingest.chunkSize).toBe(2000);
  });

  it("keeps the stamp over a deprecated shell spelling without --force, and lets it win with --force", async () => {
    process.env.CODE_CHUNK_SIZE = "2000";

    expect(parseAppConfigZod((await run({})).workerEnv).ingest.chunkSize).toBe(4500);
    vi.mocked(fork).mockClear();
    expect(parseAppConfigZod((await run({ force: true })).workerEnv).ingest.chunkSize).toBe(2000);
  });

  it("stays live on --force-enrichments without --force", async () => {
    process.env.INGEST_CHUNK_SIZE = "2000";

    const { workerEnv } = await run({ "force-enrichments": "git" });

    expect(parseAppConfigZod(workerEnv).ingest.chunkSize).toBe(4500);
  });

  it("treats a path with no own entry as a first index: the shell wins", async () => {
    registered.entry = { ...registered.entry!, path: "/somewhere/else" };
    process.env.INGEST_CHUNK_SIZE = "2000";

    const { workerEnv } = await run({});

    expect(parseAppConfigZod(workerEnv).ingest.chunkSize).toBe(2000);
  });

  it("lets project config outrank both the stamp and the shell", async () => {
    mkdirSync(join(root, ".tea-rags"), { recursive: true });
    writeFileSync(join(root, ".tea-rags", "config.yml"), "env:\n  INGEST_CHUNK_SIZE: 3000\n");
    process.env.INGEST_CHUNK_SIZE = "2000";

    expect(parseAppConfigZod((await run({})).workerEnv).ingest.chunkSize).toBe(3000);
    vi.mocked(fork).mockClear();
    expect(parseAppConfigZod((await run({ force: true })).workerEnv).ingest.chunkSize).toBe(3000);
  });

  it("stops before the fork when project config is broken", async () => {
    mkdirSync(join(root, ".tea-rags"), { recursive: true });
    writeFileSync(join(root, ".tea-rags", "config.yml"), "env: [unclosed\n");
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit:${code}`);
    }) as never);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await expect(
        (indexCodebaseCommand.handler as (a: unknown) => Promise<void>)({
          path: root,
          __worker: false,
          force: false,
          "wait-enrichments": false,
        }),
      ).rejects.toThrow("process.exit:1");
      expect(stderrSpy.mock.calls.map((c) => String(c[0])).join("")).toContain("config.yml");
      expect(fork).not.toHaveBeenCalled();
    } finally {
      stderrSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });

  it("prints one [config] line per identity drift, the shell's included, and hands the drift to the report", async () => {
    process.env.EMBEDDING_MODEL = "shell-model";

    const { workerEnv, stderr } = await run({ project: "alpha" });

    expect(workerEnv.EMBEDDING_MODEL).toBe("jina-v2");
    expect(stderr.split("\n").filter((l) => l.startsWith("[config]"))).toEqual([
      "[config] declared EMBEDDING_MODEL=shell-model (env), index built with jina-v2 — Run: tea-rags index-codebase --project alpha --force",
    ]);
    expect(superviseIndexing).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        envDrift: [{ key: "EMBEDDING_MODEL", declared: "shell-model", indexed: "jina-v2", source: "env" }],
      }),
    );
  });

  it("hands an empty drift list to the report when nothing drifted", async () => {
    const { stderr } = await run({});

    expect(stderr).not.toContain("[config]");
    expect(superviseIndexing).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ envDrift: [] }));
  });

  it("keeps --json output free of the stderr drift line", async () => {
    process.env.EMBEDDING_MODEL = "shell-model";

    const { stderr } = await run({ json: true });

    expect(stderr).not.toContain("[config]");
    expect(superviseIndexing).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ envDrift: [expect.objectContaining({ source: "env" })] }),
    );
  });
});
