/**
 * `tea-rags call` replays the TARGET project's registry env before the
 * in-process server is built (bd tea-rags-mcp-nxwsq) — the same seam
 * `index-codebase` and the auto-update runner use (`resolveProjectEnv`, rebuild mode).
 *
 * Without it `call` read only the shell: a project indexed with codegraph on
 * lost its graph tools (`Unknown tool`) unless CODEGRAPH_ENABLED=true was
 * exported, and `get_index_status` reported a false CODEGRAPH_ENABLED drift.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { assertRegistryEnvValueParses } from "../../../src/bootstrap/config/index.js";
import { applyCallProjectEnv, resolveCallProjectEntry } from "../../../src/cli/call/project-env.js";
import {
  CollectionRegistry,
  resolveBaseIndexEntry,
  resolveProjectEnv,
  type CollectionEntry,
} from "../../../src/core/api/index.js";
import {
  createGitWorkingTreeFixture,
  prebuildGitWorkingTreeFixture,
  type GitWorkingTreeFixture,
} from "../../core/__helpers__/git-working-tree-fixture.js";

/** The replay rule `call` is handed (bd tea-rags-mcp-fl2q.1.5): the stamp in rebuild mode. */
const rebuildOverlay = (entry: CollectionEntry | null, env: NodeJS.ProcessEnv): Record<string, string> =>
  resolveProjectEnv(entry, env, "rebuild").overlay;

describe("resolveCallProjectEntry", () => {
  let dataDir: string;
  let alphaDir: string;
  let bravoDir: string;
  let registry: CollectionRegistry;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "call-env-data-"));
    alphaDir = mkdtempSync(join(tmpdir(), "call-env-alpha-"));
    bravoDir = mkdtempSync(join(tmpdir(), "call-env-bravo-"));
    registry = new CollectionRegistry(dataDir);
    for (const [collectionName, path, name] of [
      ["code_alpha", alphaDir, "alpha"],
      ["code_bravo", bravoDir, "bravo"],
    ] as const) {
      registry.record({
        collectionName,
        path,
        embeddingModel: "m",
        embeddingDimensions: 384,
        qdrantUrl: "http://q:6333",
        indexedAt: "2026-09-01T00:00:00.000Z",
        teaRagsVersion: "1.0.0",
        chunksCount: 1,
      });
      registry.setName(collectionName, name);
    }
  });

  afterEach(() => {
    for (const dir of [dataDir, alphaDir, bravoDir]) rmSync(dir, { recursive: true, force: true });
  });

  it("addresses the project named by the `project` param", async () => {
    const entry = await resolveCallProjectEntry(registry, { project: "bravo" }, alphaDir, resolveBaseIndexEntry);
    expect(entry?.collectionName).toBe("code_bravo");
  });

  it("addresses the entry of the `collection` param", async () => {
    const entry = await resolveCallProjectEntry(
      registry,
      { collection: "code_bravo" },
      alphaDir,
      resolveBaseIndexEntry,
    );
    expect(entry?.collectionName).toBe("code_bravo");
  });

  it("addresses the entry that claims the `path` param", async () => {
    const entry = await resolveCallProjectEntry(registry, { path: bravoDir }, alphaDir, resolveBaseIndexEntry);
    expect(entry?.collectionName).toBe("code_bravo");
  });

  it("falls back to the cwd's project when the params name none", async () => {
    const entry = await resolveCallProjectEntry(registry, { symbol: "Foo#bar" }, alphaDir, resolveBaseIndexEntry);
    expect(entry?.collectionName).toBe("code_alpha");
  });

  it("is null for an unregistered project, collection or path — never borrows another project's env", async () => {
    expect(await resolveCallProjectEntry(registry, { project: "nope" }, alphaDir, resolveBaseIndexEntry)).toBeNull();
    expect(
      await resolveCallProjectEntry(registry, { collection: "code_nope" }, alphaDir, resolveBaseIndexEntry),
    ).toBeNull();
    expect(await resolveCallProjectEntry(registry, { path: tmpdir() }, alphaDir, resolveBaseIndexEntry)).toBeNull();
    expect(
      await resolveCallProjectEntry(
        registry,
        { path: join(tmpdir(), "does-not-exist-xyz") },
        alphaDir,
        resolveBaseIndexEntry,
      ),
    ).toBeNull();
  });
});

describe("resolveCallProjectEntry — a linked worktree addressed by path", { timeout: 60_000 }, () => {
  let fixture: GitWorkingTreeFixture;
  let dataDir: string;
  let registry: CollectionRegistry;

  // Pay the git template recipe here, not inside the first test's 30 s beforeEach budget (bd 723i6).
  beforeAll(() => {
    prebuildGitWorkingTreeFixture();
  });

  beforeEach(() => {
    fixture = createGitWorkingTreeFixture();
    dataDir = mkdtempSync(join(tmpdir(), "call-env-wt-data-"));
    registry = new CollectionRegistry(dataDir);
    registry.record({
      collectionName: "code_main",
      path: fixture.mainRoot,
      embeddingModel: "m",
      embeddingDimensions: 384,
      qdrantUrl: "http://q:6333",
      indexedAt: "2026-09-01T00:00:00.000Z",
      teaRagsVersion: "1.0.0",
      chunksCount: 1,
    });
    registry.setName("code_main", "main");
  });

  afterEach(() => {
    fixture.cleanup();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("replays the env of the entry whose index the server reads for the worktree `path`", async () => {
    const tree = fixture.addWorktree("a");

    const entry = await resolveCallProjectEntry(registry, { path: tree }, tmpdir(), resolveBaseIndexEntry);
    expect(entry?.collectionName).toBe("code_main");
  });

  it("resolves a cwd standing in a linked worktree to the same entry", async () => {
    const tree = fixture.addWorktree("a");

    const entry = await resolveCallProjectEntry(registry, { symbol: "Foo#bar" }, tree, resolveBaseIndexEntry);
    expect(entry?.collectionName).toBe("code_main");
  });
});

describe("applyCallProjectEnv", () => {
  const entry = {
    collectionName: "code_alpha",
    path: "/repo",
    embeddingModel: "jina",
    embeddingDimensions: 768,
    embeddingBaseUrl: "http://gpu:11434",
    qdrantUrl: "http://q:6333",
    indexedAt: "2026-09-01T00:00:00.000Z",
    teaRagsVersion: "1.0.0",
    chunksCount: 1,
    codegraphEnabled: true,
    env: { TRAJECTORY_GIT_ENABLED: "true" },
  };

  it("seeds the project's codegraph flag, endpoints and env snapshot into an unset shell", () => {
    const env: NodeJS.ProcessEnv = {};

    applyCallProjectEnv(entry, env, rebuildOverlay);

    expect(env.CODEGRAPH_ENABLED).toBe("true");
    expect(env.EMBEDDING_BASE_URL).toBe("http://gpu:11434");
    expect(env.QDRANT_URL).toBe("http://q:6333");
    expect(env.TRAJECTORY_GIT_ENABLED).toBe("true");
  });

  it("keeps an explicit shell value over the registry's", () => {
    const env: NodeJS.ProcessEnv = { CODEGRAPH_ENABLED: "false" };

    applyCallProjectEnv(entry, env, rebuildOverlay);

    expect(env.CODEGRAPH_ENABLED).toBe("false");
  });

  it("leaves the env untouched when no project was resolved", () => {
    const env: NodeJS.ProcessEnv = { FOO: "1" };

    applyCallProjectEnv(null, env, rebuildOverlay);

    expect(env).toEqual({ FOO: "1" });
  });
});

describe("applyCallProjectEnv — an unparseable registry stamp (bd tea-rags-mcp-ov19c)", () => {
  const entry = {
    collectionName: "code_alpha",
    name: "alpha",
    path: "/repo",
    embeddingModel: "jina",
    embeddingDimensions: 768,
    qdrantUrl: "http://q:6333",
    indexedAt: "2026-09-01T00:00:00.000Z",
    teaRagsVersion: "1.0.0",
    chunksCount: 1,
    env: { TRAJECTORY_GIT_ENABLED: "true", EMBEDDING_DIMENSIONS: "abc" },
  };

  it("drops the value that does not parse, replays the rest and says how to repair the stamp", () => {
    const env: NodeJS.ProcessEnv = {};
    const notices: string[] = [];

    applyCallProjectEnv(entry, env, rebuildOverlay, {
      validateEnvValue: assertRegistryEnvValueParses,
      notice: (text) => notices.push(text),
    });

    expect(env.EMBEDDING_DIMENSIONS).toBeUndefined();
    expect(env.TRAJECTORY_GIT_ENABLED).toBe("true");
    expect(env.QDRANT_URL).toBe("http://q:6333");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('"alpha"');
    expect(notices[0]).toContain('EMBEDDING_DIMENSIONS="abc"');
    expect(notices[0]).toContain("tea-rags projects unset-env --name alpha EMBEDDING_DIMENSIONS");
    expect(notices[0]).toContain("set-env");
  });

  it("names the collection when the entry has no alias", () => {
    const notices: string[] = [];

    applyCallProjectEnv({ ...entry, name: undefined }, {}, rebuildOverlay, {
      validateEnvValue: assertRegistryEnvValueParses,
      notice: (text) => notices.push(text),
    });

    expect(notices[0]).toContain('"code_alpha"');
    expect(notices[0]).toContain("--name code_alpha");
  });

  it("replays a healthy stamp exactly as the unguarded replay does, with no notice", () => {
    const healthy = { ...entry, env: { TRAJECTORY_GIT_ENABLED: "true", EMBEDDING_DIMENSIONS: "768" } };
    const unguarded: NodeJS.ProcessEnv = {};
    const guarded: NodeJS.ProcessEnv = {};
    const notices: string[] = [];

    applyCallProjectEnv(healthy, unguarded, rebuildOverlay);
    applyCallProjectEnv(healthy, guarded, rebuildOverlay, {
      validateEnvValue: assertRegistryEnvValueParses,
      notice: (text) => notices.push(text),
    });

    expect(guarded).toEqual(unguarded);
    expect(guarded.EMBEDDING_DIMENSIONS).toBe("768");
    expect(notices).toEqual([]);
  });

  it("an explicit shell value for the broken key wins and nothing is reported", () => {
    const env: NodeJS.ProcessEnv = { EMBEDDING_DIMENSIONS: "1024" };
    const notices: string[] = [];

    applyCallProjectEnv(entry, env, rebuildOverlay, {
      validateEnvValue: assertRegistryEnvValueParses,
      notice: (text) => notices.push(text),
    });

    expect(env.EMBEDDING_DIMENSIONS).toBe("1024");
    expect(notices).toEqual([]);
  });

  it("a validator failure that is not a config error propagates", () => {
    expect(() => {
      applyCallProjectEnv(entry, {}, rebuildOverlay, {
        validateEnvValue: () => {
          throw new RangeError("program bug");
        },
        notice: () => {},
      });
    }).toThrow("program bug");
  });
});
