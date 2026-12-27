import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runCollectionsAdd, runCollectionsSuggest } from "../../../src/cli/commands/collections.js";
import { ProjectConfigDir } from "../../../src/core/adapters/filesystem/project-config-dir.js";
import { CollectionRegistry } from "../../../src/core/domains/maintenance/registry/collection-registry.js";

/**
 * `collections add` writes the env the user passed and nothing else, and the
 * add command `collections suggest` prints carries no `--env` (bd
 * tea-rags-mcp-in1yu.6): the defaults of a docs collection are resolved when it
 * is indexed (child-collection-env-recipes-codegraph.test.ts).
 */
describe("a docs collection is declared without default env (in1yu.6)", () => {
  let dataDir: string;
  let repo: string;
  let stdout: string[];

  beforeEach(() => {
    dataDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-collections-cg-default-")));
    repo = join(dataDir, "repo");
    mkdirSync(repo);
    process.env.TEA_RAGS_DATA_DIR = dataDir;
    vi.stubEnv("NO_COLOR", "1");
    vi.stubEnv("HOME", dataDir);
    stdout = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    process.exitCode = undefined;
    const registry = new CollectionRegistry(dataDir);
    registry.record({
      embeddingModel: "m",
      embeddingDimensions: 1,
      qdrantUrl: "http://q",
      indexedAt: "2026-12-17T00:00:00.000Z",
      teaRagsVersion: "",
      chunksCount: 9,
      path: repo,
      collectionName: "code_p",
      filesCount: 3,
    });
    registry.setName("code_p", "proj");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    delete process.env.TEA_RAGS_DATA_DIR;
    process.exitCode = undefined;
    rmSync(dataDir, { recursive: true, force: true });
  });

  function declaredEnv(name: string): Record<string, string> | undefined {
    return new ProjectConfigDir(repo).readCollections().collections.find((d) => d.name === name)?.env;
  }

  it("add --type docs writes the user's env alone", () => {
    runCollectionsAdd({
      project: "proj",
      name: "docs",
      type: "docs",
      description: "the docs",
      include: ["docs/**"],
      env: ["EMBEDDING_MODEL=bge"],
    });

    expect(declaredEnv("docs")).toEqual({ EMBEDDING_MODEL: "bge" });
  });

  it("an explicit --env CODEGRAPH_ENABLED is written", () => {
    runCollectionsAdd({
      project: "proj",
      name: "docs",
      type: "docs",
      description: "the docs",
      include: ["docs/**"],
      env: ["CODEGRAPH_ENABLED=true"],
    });

    expect(declaredEnv("docs")).toEqual({ CODEGRAPH_ENABLED: "true" });
  });

  it("without --env the declaration has no env key", () => {
    runCollectionsAdd({ project: "proj", name: "docs", type: "docs", description: "d", include: ["docs/**"] });

    expect(readFileSync(join(repo, ".tea-rags", "collections.yml"), "utf8")).not.toContain("env");
  });

  it("a non-docs collection gets no env either", () => {
    runCollectionsAdd({ project: "proj", name: "specs", type: "tests", description: "t", include: ["spec/**"] });

    expect(declaredEnv("specs")).toEqual({});
  });

  it("suggest's add command for a docs proposal carries no --env", async () => {
    mkdirSync(join(repo, "docs"));
    const files: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const file = join(repo, "docs", `page-${i}.md`);
      writeFileSync(file, "# title\n\nbody\n");
      files.push(file);
    }

    await runCollectionsSuggest({ project: repo, json: false }, { scanProject: async () => ({ files }) });

    const addLine = stdout
      .join("")
      .split("\n")
      .find((line) => line.includes("tea-rags collections add"));
    expect(addLine).toContain("--type docs");
    expect(addLine).not.toContain("--env");
  });
});
