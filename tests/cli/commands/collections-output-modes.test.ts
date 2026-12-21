/**
 * `tea-rags collections list|remove` output modes not pinned by
 * collections.test.ts: the human `list` table (indexed / declared / orphan
 * rows and the orphan hint) and every `remove --json` outcome (declaration
 * only, kept as orphan, purged with the footprint report).
 */

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runCollectionsList, runCollectionsRemove } from "../../../src/cli/commands/collections.js";
import { CollectionRegistry } from "../../../src/core/domains/maintenance/registry/collection-registry.js";

describe("CLI 'collections' output modes", () => {
  let dataDir: string;
  let repo: string;
  let stdout: string[];

  beforeEach(() => {
    dataDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-collections-modes-")));
    repo = join(dataDir, "repo");
    mkdirSync(repo);
    vi.stubEnv("TEA_RAGS_DATA_DIR", dataDir);
    vi.stubEnv("NO_COLOR", "1");
    vi.stubEnv("HOME", dataDir);
    stdout = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    process.exitCode = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
    rmSync(dataDir, { recursive: true, force: true });
  });

  const base = {
    embeddingModel: "m",
    embeddingDimensions: 1,
    qdrantUrl: "http://q",
    indexedAt: "2026-12-17T00:00:00.000Z",
    teaRagsVersion: "",
    chunksCount: 9,
  };

  function seedParent(): void {
    const reg = new CollectionRegistry(dataDir);
    reg.record({ ...base, path: repo, collectionName: "code_p", filesCount: 3 });
    reg.setName("code_p", "proj");
  }

  function seedChild(childName: string): void {
    new CollectionRegistry(dataDir).record({
      ...base,
      path: repo,
      collectionName: `code_p__${childName}`,
      parent: "code_p",
      childName,
      scope: { include: [`${childName}/**`], exclude: [] },
      description: `the ${childName}`,
      collectionType: "docs",
      chunksCount: 4,
      filesCount: 2,
    });
  }

  function declare(yaml: string): void {
    mkdirSync(join(repo, ".tea-rags"), { recursive: true });
    writeFileSync(join(repo, ".tea-rags", "collections.yml"), yaml);
  }

  const DOCS_YAML = "collections:\n  docs:\n    description: the docs\n    type: docs\n    include: [docs/**]\n";
  const TWO_YAML = `${DOCS_YAML}  wiki:\n    description: the wiki\n    type: docs\n    include: [wiki/**]\n`;

  const out = (): string => stdout.join("");
  const registered = (): string[] => new CollectionRegistry(dataDir).list().map((e) => e.collectionName);

  function purgeQdrant(collections: string[]) {
    const live = new Set(collections);
    return {
      live,
      listCollections: vi.fn(async () => [...live]),
      deleteCollection: vi.fn(async (name: string) => {
        live.delete(name);
      }),
      countPoints: vi.fn(async () => 4),
      aliases: {
        listAliases: vi.fn(async () => []),
        deleteAlias: vi.fn(async () => undefined),
      },
    };
  }

  it("list without --json renders one row per collection with its state, counts and globs, plus the orphan hint", () => {
    seedParent();
    seedChild("docs");
    seedChild("legacy");
    declare(TWO_YAML);

    runCollectionsList({ project: "proj" });

    const text = out();
    expect(text).toContain(`Collections of 'proj' (${repo})`);
    const rowOf = (name: string) => text.split("\n").find((line) => line.trimStart().startsWith(`${name} `)) ?? "";
    expect(rowOf("main")).toMatch(/indexed .*3 files, 9 chunks/);
    expect(rowOf("docs")).toMatch(/indexed\s+docs\s+2 files, 4 chunks\s+docs\/\*\*/);
    expect(rowOf("wiki")).toMatch(/declared .*not indexed\s+wiki\/\*\*/);
    expect(rowOf("legacy")).toMatch(/orphan/);
    expect(text).toContain("tea-rags collections remove proj <name>");
    expect(process.exitCode).toBeUndefined();
  });

  it("list without orphans prints no orphan hint", () => {
    seedParent();
    declare(DOCS_YAML);

    runCollectionsList({ project: "proj" });

    expect(out()).toContain("docs");
    expect(out()).not.toContain("Orphans are indexed");
  });

  it("remove --json of a declared-but-never-indexed collection reports the yml edit only", async () => {
    seedParent();
    declare(TWO_YAML);
    const qdrant = purgeQdrant(["code_p_v1"]);

    await runCollectionsRemove({ project: "proj", name: "wiki", json: true }, qdrant as never);

    expect(JSON.parse(out())).toEqual({ name: "wiki", declarationRemoved: true, purged: false, keptAsOrphan: false });
    expect(readFileSync(join(repo, ".tea-rags", "collections.yml"), "utf-8")).not.toContain("wiki:");
    expect(qdrant.deleteCollection).not.toHaveBeenCalled();
  });

  it("remove --json --keep-data keeps the index as an orphan", async () => {
    seedParent();
    seedChild("docs");
    declare(TWO_YAML);
    const qdrant = purgeQdrant(["code_p_v1", "code_p__docs_v1"]);

    await runCollectionsRemove({ project: "proj", name: "docs", json: true, keepData: true }, qdrant as never);

    expect(JSON.parse(out())).toEqual({ name: "docs", declarationRemoved: true, purged: false, keptAsOrphan: true });
    expect(registered().sort()).toEqual(["code_p", "code_p__docs"]);
    expect(qdrant.deleteCollection).not.toHaveBeenCalled();
  });

  it("remove --json of an indexed child purges its footprint and reports the purge outcome", async () => {
    seedParent();
    seedChild("docs");
    declare(TWO_YAML);
    const qdrant = purgeQdrant(["code_p_v1", "code_p__docs_v1"]);

    await runCollectionsRemove({ project: "proj", name: "docs", json: true }, qdrant as never);

    const parsed = JSON.parse(out()) as { name: string; declarationRemoved: boolean; purged: boolean; purge?: unknown };
    expect(parsed).toMatchObject({ name: "docs", declarationRemoved: true, purged: true, keptAsOrphan: false });
    expect(parsed.purge).toBeDefined();
    expect([...qdrant.live]).toEqual(["code_p_v1"]);
    expect(registered()).toEqual(["code_p"]);
  });
});
