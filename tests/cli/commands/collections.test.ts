import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  runCollectionsAdd,
  runCollectionsList,
  runCollectionsRemove,
  runCollectionsSuggest,
  runCollectionsUpdate,
} from "../../../src/cli/commands/collections.js";
import { CollectionRegistry } from "../../../src/core/domains/maintenance/registry/collection-registry.js";

/**
 * `tea-rags collections list|suggest|add|remove` (bd tea-rags-mcp-ghdvs.3):
 * run functions against a temp project and a temp TEA_RAGS_DATA_DIR registry.
 */
describe("CLI 'collections'", () => {
  let dataDir: string;
  let repo: string;
  let stdout: string[];
  let stderr: string[];

  beforeEach(() => {
    dataDir = realpathSync(mkdtempSync(join(tmpdir(), "cli-collections-")));
    repo = join(dataDir, "repo");
    mkdirSync(repo);
    process.env.TEA_RAGS_DATA_DIR = dataDir;
    vi.stubEnv("NO_COLOR", "1");
    vi.stubEnv("HOME", dataDir);
    stdout = [];
    stderr = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr.push(String(chunk));
      return true;
    });
    process.exitCode = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    delete process.env.TEA_RAGS_DATA_DIR;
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

  function registered(): string[] {
    return new CollectionRegistry(dataDir).list().map((e) => e.collectionName);
  }

  function collectionsYml(): string {
    return readFileSync(join(repo, ".tea-rags", "collections.yml"), "utf-8");
  }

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

  const out = (): string => stdout.join("");
  const err = (): string => stderr.join("");

  it("round trips includeIgnored through add, list and update", () => {
    seedParent();
    runCollectionsAdd({
      project: "proj",
      name: "notes",
      type: "docs",
      description: "Notes",
      include: ["notes/**"],
      includeIgnored: true,
    });
    expect(collectionsYml()).toContain("includeIgnored: true");
    stdout.length = 0;
    runCollectionsList({ project: "proj", json: true });
    expect(JSON.parse(out()).collections[1].includeIgnored).toBe(true);
    runCollectionsUpdate({ project: "proj", name: "notes", includeIgnored: false });
    expect(collectionsYml()).not.toContain("includeIgnored: true");
  });

  describe("list", () => {
    it("joins declarations with registered children: indexed, declared, orphan, plus the main row", () => {
      seedParent();
      seedChild("docs");
      seedChild("legacy");
      declare(TWO_YAML);

      runCollectionsList({ project: "proj", json: true });

      const parsed = JSON.parse(out()) as {
        project: string;
        collections: { name: string; state: string; chunks?: number; files?: number; include: string[] }[];
      };
      expect(parsed.project).toBe("proj");
      const byName = new Map(parsed.collections.map((row) => [row.name, row]));
      expect(byName.get("main")).toMatchObject({ state: "indexed", chunks: 9, files: 3 });
      expect(byName.get("docs")).toMatchObject({
        state: "indexed",
        type: "docs",
        description: "the docs",
        include: ["docs/**"],
        chunks: 4,
        files: 2,
        indexedAt: "2026-12-17T00:00:00.000Z",
      });
      expect(byName.get("wiki")).toMatchObject({ state: "declared", include: ["wiki/**"] });
      expect(byName.get("wiki")?.chunks).toBeUndefined();
      expect(byName.get("legacy")).toMatchObject({ state: "orphan", include: ["legacy/**"] });
      expect(process.exitCode).toBeUndefined();
    });

    it("an unknown alias that is not a directory → exit 1", () => {
      runCollectionsList({ project: "nope" });
      expect(process.exitCode).toBe(1);
      expect(err()).toContain("nope");
    });
  });

  describe("add", () => {
    it("writes the declaration to collections.yml and prints the next index command", () => {
      seedParent();
      runCollectionsAdd({
        project: "proj",
        name: "docs",
        type: "docs",
        description: "the docs",
        include: ["docs/**"],
        exclude: ["docs/old/**"],
        env: ["EMBEDDING_MODEL=bge"],
      });

      const yml = collectionsYml();
      expect(yml).toContain("docs:");
      expect(yml).toContain("docs/old/**");
      expect(yml).toContain("EMBEDDING_MODEL: bge");
      expect(out()).toContain("tea-rags index-codebase --project proj --collection docs");
      expect(process.exitCode).toBeUndefined();
    });

    it("--doc-drift-ignore writes docDrift.ignore: true; absent writes nothing", () => {
      seedParent();
      runCollectionsAdd({
        project: "proj",
        name: "docs",
        type: "docs",
        description: "the docs",
        include: ["docs/**"],
        docDriftIgnore: true,
      });
      expect(collectionsYml()).toMatch(/docDrift:\s+ignore: true/);
      runCollectionsAdd({ project: "proj", name: "wiki", type: "docs", description: "w", include: ["wiki/**"] });
      expect(collectionsYml().match(/docDrift/g)).toHaveLength(1);
    });

    it("a duplicate name → exit 1 naming the conflict, file unchanged", () => {
      seedParent();
      declare(DOCS_YAML);
      runCollectionsAdd({ project: "proj", name: "docs", type: "docs", description: "again", include: ["x/**"] });
      expect(process.exitCode).toBe(1);
      expect(err()).toContain("docs: already declared");
      expect(collectionsYml()).toBe(DOCS_YAML);
    });
  });

  describe("update", () => {
    it("replaces the given fields and prints the project-wide index command", () => {
      seedParent();
      declare(DOCS_YAML);
      runCollectionsUpdate({
        project: "proj",
        name: "docs",
        description: "renamed",
        exclude: ["docs/old/**"],
        json: true,
      });
      expect(process.exitCode).toBeUndefined();
      const parsed = JSON.parse(out()) as { path: string; next: string };
      expect(parsed.path).toContain("collections.yml");
      expect(parsed.next).toBe("tea-rags index-codebase --project proj");
      expect(collectionsYml()).toContain("renamed");
      expect(collectionsYml()).toContain("docs/old/**");
    });

    it("--doc-drift-ignore alone is a field; true sets, false removes the block", () => {
      seedParent();
      declare(DOCS_YAML);
      runCollectionsUpdate({ project: "proj", name: "docs", docDriftIgnore: true });
      expect(process.exitCode).toBeUndefined();
      expect(collectionsYml()).toMatch(/docDrift:\s+ignore: true/);
      runCollectionsUpdate({ project: "proj", name: "docs", docDriftIgnore: false });
      expect(process.exitCode).toBeUndefined();
      expect(collectionsYml()).not.toContain("docDrift");
    });

    it("no field flags -> exit 1 usage error, file unchanged", () => {
      seedParent();
      declare(DOCS_YAML);
      runCollectionsUpdate({ project: "proj", name: "docs" });
      expect(process.exitCode).toBe(1);
      expect(err()).toContain("nothing to update");
      expect(collectionsYml()).toBe(DOCS_YAML);
    });

    it("unknown name -> exit 1 listing the declared names", () => {
      seedParent();
      declare(TWO_YAML);
      runCollectionsUpdate({ project: "proj", name: "ghost", description: "x" });
      expect(process.exitCode).toBe(1);
      expect(err()).toContain("docs, wiki");
    });
  });

  describe("remove", () => {
    it("declared + registered → yml edited, child footprint purged, registry entry gone", async () => {
      seedParent();
      seedChild("docs");
      declare(TWO_YAML);
      const qdrant = purgeQdrant(["code_p_v1", "code_p__docs_v1"]);

      await runCollectionsRemove({ project: "proj", name: "docs" }, qdrant as never);

      expect(collectionsYml()).not.toContain("docs:\n    description: the docs");
      expect(collectionsYml()).toContain("wiki:");
      expect([...qdrant.live]).toEqual(["code_p_v1"]);
      expect(registered()).toEqual(["code_p"]);
      expect(out()).toContain("code_p__docs");
      expect(process.exitCode).toBeUndefined();
    });

    it("--keep-data → only the yml edit; the index stays as an orphan", async () => {
      seedParent();
      seedChild("docs");
      declare(TWO_YAML);
      const qdrant = purgeQdrant(["code_p_v1", "code_p__docs_v1"]);

      await runCollectionsRemove({ project: "proj", name: "docs", keepData: true }, qdrant as never);

      expect(collectionsYml()).toContain("wiki:");
      expect(collectionsYml()).not.toContain("the docs");
      expect(qdrant.deleteCollection).not.toHaveBeenCalled();
      expect(registered().sort()).toEqual(["code_p", "code_p__docs"]);
      expect(out()).toContain("orphan");
    });

    it("an orphan (registered, not declared) → purged and unregistered, yml untouched", async () => {
      seedParent();
      seedChild("legacy");
      declare(DOCS_YAML);
      const qdrant = purgeQdrant(["code_p_v1", "code_p__legacy_v1"]);

      await runCollectionsRemove({ project: "proj", name: "legacy" }, qdrant as never);

      expect(collectionsYml()).toBe(DOCS_YAML);
      expect([...qdrant.live]).toEqual(["code_p_v1"]);
      expect(registered()).toEqual(["code_p"]);
    });

    it("neither declared nor registered → exit 1 listing the declared names", async () => {
      seedParent();
      declare(TWO_YAML);
      const qdrant = purgeQdrant([]);

      await runCollectionsRemove({ project: "proj", name: "ghost" }, qdrant as never);

      expect(process.exitCode).toBe(1);
      expect(err()).toContain("ghost");
      expect(err()).toContain("docs, wiki");
      expect(qdrant.deleteCollection).not.toHaveBeenCalled();
    });
  });

  describe("suggest", () => {
    it("scans through the injected facade, relativizes paths and prints { suggestions } JSON", async () => {
      mkdirSync(join(repo, "docs"));
      const files: string[] = [];
      for (let i = 0; i < 12; i += 1) {
        const file = join(repo, "docs", `page-${i}.md`);
        writeFileSync(file, "# title\n\nbody\n");
        files.push(file);
      }
      const scanProject = vi.fn(async () => ({ files }));

      await runCollectionsSuggest({ project: repo, json: true }, { scanProject });

      expect(scanProject).toHaveBeenCalledWith(repo);
      const parsed = JSON.parse(out()) as { suggestions: Record<string, unknown>[] };
      const docs = parsed.suggestions.find((s) => s.name === "docs");
      expect(docs).toMatchObject({ type: "docs", files: 12 });
      expect(Object.keys(docs ?? {}).sort()).toEqual(
        ["description", "exclude", "files", "include", "model", "name", "rule", "type"].sort(),
      );
      expect(process.exitCode).toBeUndefined();
    });
  });

  describe("suggest (text output)", () => {
    it("prints each suggestion with its include globs and a ready-to-run add command", async () => {
      mkdirSync(join(repo, "docs"));
      const files: string[] = [];
      for (let i = 0; i < 12; i += 1) {
        const file = join(repo, "docs", `page-${i}.md`);
        writeFileSync(file, "# title\n\nbody\n");
        files.push(file);
      }

      await runCollectionsSuggest({ project: repo, json: false }, { scanProject: async () => ({ files }) });

      expect(out()).toContain("include:");
      expect(out()).toContain("model:");
      expect(out()).toContain("tea-rags collections add");
      expect(out()).toContain("--type docs");
      expect(out()).toContain("--include");
      expect(process.exitCode).toBeUndefined();
    });

    it("says so when nothing is worth suggesting", async () => {
      await runCollectionsSuggest({ project: repo, json: false }, { scanProject: async () => ({ files: [] }) });

      expect(out()).toContain("No sub-collection to suggest.");
    });

    it("scans through the project's own app-context facade by default and cleans it up", async () => {
      const file = join(repo, "a.md");
      writeFileSync(file, "x\n");
      const cleanup = vi.fn(async () => undefined);
      const scanProject = vi.fn(async () => ({ files: [file] }));
      vi.doMock("../../../src/bootstrap/config/index.js", () => ({ parseAppConfig: () => ({}) }));
      vi.doMock("../../../src/bootstrap/factory.js", () => ({
        createAppContext: vi.fn(async () => ({ scanProject, cleanup })),
      }));
      try {
        await runCollectionsSuggest({ project: repo, json: true });
      } finally {
        vi.doUnmock("../../../src/bootstrap/config/index.js");
        vi.doUnmock("../../../src/bootstrap/factory.js");
      }

      expect(scanProject).toHaveBeenCalledWith(repo);
      expect(cleanup).toHaveBeenCalledTimes(1);
      expect(JSON.parse(out())).toHaveProperty("suggestions");
    });
  });

  describe("yargs wiring", () => {
    async function run(argv: string[]): Promise<void> {
      const { default: yargs } = await import("yargs");
      const { collectionsCommand } = await import("../../../src/cli/commands/collections.js");
      await yargs(argv).command(collectionsCommand).fail(false).parseAsync();
    }

    it("routes list, add and remove subcommands to their runners", async () => {
      seedParent();
      seedChild("docs");

      await run(["collections", "list", repo, "--json"]);
      expect(JSON.parse(out())).toMatchObject({ collections: expect.any(Array) });

      stdout.length = 0;
      await run([
        "collections",
        "add",
        repo,
        "wiki",
        "--type",
        "docs",
        "--description",
        "the wiki",
        "--include",
        "wiki/**",
        "--exclude",
        "wiki/old/**",
        "--env",
        "EMBEDDING_MODEL=m",
        "--json",
      ]);
      expect(err()).toBe("");
      const added = JSON.parse(out()) as { next: string };
      expect(added.next).toContain("--collection wiki");
      expect(collectionsYml()).toContain("wiki");

      stdout.length = 0;
      await run(["collections", "remove", repo, "wiki", "--keep-data", "--json"]);
      expect(JSON.parse(out())).toMatchObject({ name: "wiki", declarationRemoved: true, purged: false });
      expect(process.exitCode).toBeUndefined();
    });

    it("parses --doc-drift-ignore on add and --doc-drift-ignore false on update", async () => {
      seedParent();
      await run([
        "collections",
        "add",
        repo,
        "wiki",
        "--type",
        "docs",
        "--description",
        "w",
        "--include",
        "wiki/**",
        "--doc-drift-ignore",
        "--json",
      ]);
      expect(collectionsYml()).toMatch(/docDrift:\s+ignore: true/);
      stdout.length = 0;
      await run(["collections", "update", repo, "wiki", "--doc-drift-ignore", "false", "--json"]);
      expect(err()).toBe("");
      expect(collectionsYml()).not.toContain("docDrift");
    });

    it("routes suggest and reports a failure on an unknown project as exit 1", async () => {
      await run(["collections", "suggest", join(dataDir, "nope")]);

      expect(err()).toContain("collections suggest failed");
      expect(process.exitCode).toBe(1);
    });
  });
});
