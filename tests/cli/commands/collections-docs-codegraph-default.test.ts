import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runCollectionsAdd, runCollectionsSuggest } from "../../../src/cli/commands/collections.js";
import { ProjectConfigDir } from "../../../src/core/adapters/filesystem/project-config-dir.js";
import { withCollectionEnvDefaults } from "../../../src/core/api/internal/ops/collection-suggest-ops.js";
import { CollectionRegistry } from "../../../src/core/domains/maintenance/registry/collection-registry.js";

/**
 * A docs collection has no call graph to build (bd tea-rags-mcp-bp46g.11):
 * `collections add --type docs` and the docs / agent-docs proposals of
 * `collections suggest` declare `CODEGRAPH_ENABLED: "false"` unless the user
 * passes `--env CODEGRAPH_ENABLED=...` themselves.
 */
describe("docs collections default CODEGRAPH_ENABLED=false (bp46g.11)", () => {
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

  it("add --type docs declares CODEGRAPH_ENABLED=false next to the user's env", () => {
    runCollectionsAdd({
      project: "proj",
      name: "docs",
      type: "docs",
      description: "the docs",
      include: ["docs/**"],
      env: ["EMBEDDING_MODEL=bge"],
    });

    expect(declaredEnv("docs")).toEqual({ EMBEDDING_MODEL: "bge", CODEGRAPH_ENABLED: "false" });
  });

  it("an explicit --env CODEGRAPH_ENABLED wins", () => {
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

  it("a non-docs collection gets no codegraph default", () => {
    runCollectionsAdd({ project: "proj", name: "specs", type: "tests", description: "t", include: ["spec/**"] });

    expect(declaredEnv("specs")).toEqual({});
  });

  it("suggest's add command for a docs proposal carries the default", async () => {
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
    expect(addLine).toContain("--env CODEGRAPH_ENABLED=false");
  });

  it("the rule: docs → default added, user value kept, other types untouched", () => {
    expect(withCollectionEnvDefaults("docs", {})).toEqual({ CODEGRAPH_ENABLED: "false" });
    expect(withCollectionEnvDefaults("docs", { CODEGRAPH_ENABLED: "true" })).toEqual({ CODEGRAPH_ENABLED: "true" });
    expect(withCollectionEnvDefaults("code", {})).toEqual({});
  });
});
