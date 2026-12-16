import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runPrune, runUnregister } from "../../../src/cli/commands/projects.js";
import { CollectionRegistry } from "../../../src/core/domains/maintenance/registry/collection-registry.js";

/**
 * `projects unregister [--purge]` and `projects prune --purge` cascade to a
 * project's sub-collection children (bd tea-rags-mcp-fl2q.2.8). The children
 * are captured BEFORE the registry entries go — afterwards nothing names them.
 */
describe("CLI 'projects unregister' / 'prune' — sub-collection children", () => {
  let dir: string;
  let repo: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "cli-unreg-children-"));
    repo = join(dir, "repo");
    mkdirSync(repo);
    process.env.TEA_RAGS_DATA_DIR = dir;
    vi.stubEnv("NO_COLOR", "1");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete process.env.TEA_RAGS_DATA_DIR;
    rmSync(dir, { recursive: true, force: true });
  });

  function seed(path: string, name?: string): void {
    const reg = new CollectionRegistry(dir);
    const base = {
      path,
      embeddingModel: "m",
      embeddingDimensions: 1,
      qdrantUrl: "http://q",
      indexedAt: "",
      teaRagsVersion: "",
      chunksCount: 9,
    };
    reg.record({ ...base, collectionName: "code_p" });
    if (name !== undefined) reg.setName("code_p", name);
    for (const childName of ["docs", "tests"]) {
      reg.record({
        ...base,
        collectionName: `code_p__${childName}`,
        parent: "code_p",
        childName,
        scope: { include: [`${childName}/**`], exclude: [] },
        description: `the ${childName}`,
        collectionType: "other",
      });
    }
  }

  function purgeQdrant(collections: string[]) {
    const live = new Set(collections);
    return {
      live,
      listCollections: vi.fn(async () => [...live]),
      deleteCollection: vi.fn(async (name: string) => {
        live.delete(name);
      }),
      countPoints: vi.fn(async () => 9),
      aliases: {
        listAliases: vi.fn(async () => []),
        deleteAlias: vi.fn(async () => undefined),
      },
    };
  }

  function registered(): string[] {
    return new CollectionRegistry(dir).list().map((e) => e.collectionName);
  }

  function captureStdout(): { out: () => string; restore: () => void } {
    const calls: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      calls.push(String(chunk));
      return true;
    });
    return {
      out: () => calls.join(""),
      restore: () => {
        spy.mockRestore();
      },
    };
  }

  it("unregister of the parent removes its children's entries too", async () => {
    seed(repo, "proj");
    const stdout = captureStdout();
    try {
      await runUnregister({ name: "proj", purge: false });
    } finally {
      stdout.restore();
    }
    expect(registered()).toEqual([]);
  });

  it("--purge purges every child's footprint as well as the parent's", async () => {
    seed(repo, "proj");
    const qdrant = purgeQdrant(["code_p_v1", "code_p__docs_v1", "code_p__tests_v1", "code_other_v1"]);
    const stdout = captureStdout();
    try {
      await runUnregister({ name: "proj", purge: true }, qdrant as never);
    } finally {
      stdout.restore();
    }
    expect([...qdrant.live]).toEqual(["code_other_v1"]);
    expect(registered()).toEqual([]);
    expect(stdout.out()).toContain("code_p__docs");
    expect(stdout.out()).toContain("code_p__tests");
  });

  it("--purge keeps purging the other children when one child's purge fails, and reports it", async () => {
    seed(repo, "proj");
    const qdrant = purgeQdrant(["code_p_v1", "code_p__docs_v1", "code_p__tests_v1"]);
    qdrant.deleteCollection.mockImplementation(async (name: string) => {
      if (name === "code_p__docs_v1") throw new Error("network down");
      qdrant.live.delete(name);
    });
    const stdout = captureStdout();
    try {
      await runUnregister({ name: "proj", purge: true }, qdrant as never);
    } finally {
      stdout.restore();
    }
    expect([...qdrant.live]).toEqual(["code_p__docs_v1"]);
    expect(stdout.out().toLowerCase()).toContain("failed to delete");
    expect(stdout.out()).toContain("network down");
  });

  it("unregister --purge addressed by a child's collection purges that child only", async () => {
    seed(repo, "proj");
    const qdrant = purgeQdrant(["code_p_v1", "code_p__docs_v1", "code_p__tests_v1"]);
    const stdout = captureStdout();
    try {
      await runUnregister({ collection: "code_p__tests", purge: true }, qdrant as never);
    } finally {
      stdout.restore();
    }
    expect([...qdrant.live].sort()).toEqual(["code_p__docs_v1", "code_p_v1"]);
    expect(registered()).toEqual(["code_p", "code_p__docs"]);
  });

  it("prune --purge purges a prunable parent's children and removes their entries with it", async () => {
    seed(join(dir, "gone"));
    const qdrant = purgeQdrant(["code_p_v1", "code_p__docs_v1", "code_p__tests_v1"]);
    const stdout = captureStdout();
    try {
      await runPrune({ json: false, purge: true }, qdrant as never);
    } finally {
      stdout.restore();
    }
    expect([...qdrant.live]).toEqual([]);
    expect(registered()).toEqual([]);
  });

  it("prune --purge keeps the parent and its children when a child's purge fails", async () => {
    seed(join(dir, "gone"));
    const qdrant = purgeQdrant(["code_p_v1", "code_p__docs_v1", "code_p__tests_v1"]);
    qdrant.deleteCollection.mockImplementation(async (name: string) => {
      if (name === "code_p__tests_v1") throw new Error("network down");
      qdrant.live.delete(name);
    });
    const stdout = captureStdout();
    try {
      await runPrune({ json: false, purge: true }, qdrant as never);
    } finally {
      stdout.restore();
    }
    expect(registered()).toEqual(["code_p", "code_p__docs", "code_p__tests"]);
    expect(stdout.out()).toContain("purge failed");
  });
});
