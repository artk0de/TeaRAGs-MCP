import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runCollectionsAdd, runCollectionsSuggest } from "../../../src/cli/commands/collections.js";
import { ProjectConfigDir } from "../../../src/core/adapters/filesystem/project-config-dir.js";
import { CollectionRegistry } from "../../../src/core/domains/maintenance/registry/collection-registry.js";

/**
 * `collections add --type recipes` leaves the embedding runtime to the resolver
 * (bd tea-rags-mcp-in1yu.6; child-collection-type-embedding.test.ts).
 */
describe("collections add --type recipes", () => {
  let dataDir: string;
  let repo: string;

  beforeEach(() => {
    dataDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-collections-recipes-")));
    repo = join(dataDir, "repo");
    mkdirSync(repo);
    vi.stubEnv("TEA_RAGS_DATA_DIR", dataDir);
    vi.stubEnv("HOME", dataDir);
    for (const key of ["EMBEDDING_PROVIDER", "EMBEDDING_MODEL", "EMBEDDING_BASE_URL", "LLAMA_SERVER_MANAGED"]) {
      vi.stubEnv(key, undefined);
    }
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    process.exitCode = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
    rmSync(dataDir, { recursive: true, force: true });
  });

  function registerProject(env: Record<string, string>): void {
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
      env,
    });
    registry.setName("code_p", "proj");
  }

  function declareRecipes(env?: string[]): Record<string, string> | undefined {
    runCollectionsAdd({
      project: "proj",
      name: "rules",
      type: "recipes",
      description: "project rules",
      include: ["**/recipes/**/*.md"],
      ...(env ? { env } : {}),
    });
    return new ProjectConfigDir(repo).readCollections().collections.find((d) => d.name === "rules")?.env;
  }

  it.each<Record<string, string>>([{ LLAMA_SERVER_MANAGED: "true" }, { EMBEDDING_PROVIDER: "ollama" }, {}])(
    "writes no env on a project with %o",
    (stamp) => {
      registerProject(stamp);

      expect(declareRecipes()).toEqual({});
      expect(readFileSync(join(repo, ".tea-rags", "collections.yml"), "utf8")).not.toContain("env");
    },
  );

  it.each<Record<string, string>>([{ LLAMA_SERVER_MANAGED: "true" }, { EMBEDDING_PROVIDER: "ollama" }])(
    "writes --env EMBEDDING_MODEL alone on a project with %o",
    (stamp) => {
      registerProject(stamp);

      expect(declareRecipes(["EMBEDDING_MODEL=custom"])).toEqual({ EMBEDDING_MODEL: "custom" });
    },
  );

  it("prints a suggested add command without --env", async () => {
    registerProject({ EMBEDDING_PROVIDER: "ollama" });
    mkdirSync(join(repo, "recipes"));
    const file = join(repo, "recipes", "retry.md");
    writeFileSync(file, "# Retry\n");
    const write = vi.mocked(process.stdout.write);

    await runCollectionsSuggest({ project: repo, json: false }, { scanProject: async () => ({ files: [file] }) });

    const printed = write.mock.calls.map(([chunk]) => String(chunk)).join("");
    expect(printed).toContain("--type recipes");
    expect(printed).not.toContain("--env");
  });
});
