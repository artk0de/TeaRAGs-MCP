/**
 * `ProjectConfigOps#init` (bd tea-rags-mcp-fl2q.1.6): writes `.tea-rags/` from
 * the registry stamp of a registered project, or from the effective env of an
 * unregistered one. Pure over injected deps — an in-memory fs and a fake git.
 */

import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { ProjectConfigDir } from "../../../../../src/core/adapters/filesystem/project-config-dir.js";
import type { CollectionEntry, RegistryLookup } from "../../../../../src/core/api/index.js";
import {
  ProjectConfigOps,
  type ProjectConfigInitDeps,
} from "../../../../../src/core/api/internal/ops/project-config-ops.js";

const ROOT = "/repo";
const DIR = join(ROOT, ".tea-rags");
const CONFIG = join(DIR, "config.yml");
const CONFIG_LOCAL = join(DIR, "config.local.yml");
const COLLECTIONS = join(DIR, "collections.yml");
const GITIGNORE = join(ROOT, ".gitignore");

interface Harness {
  deps: ProjectConfigInitDeps;
  files: Map<string, string>;
  dirs: Set<string>;
  tracked: Set<string>;
  gitMoves: { from: string; to: string }[];
  fsMoves: { from: string; to: string }[];
}

function harness(opts: { entry?: Partial<CollectionEntry> | null; snapshot?: Record<string, string> } = {}): Harness {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const tracked = new Set<string>();
  const gitMoves: { from: string; to: string }[] = [];
  const fsMoves: { from: string; to: string }[] = [];
  const entry = opts.entry ? ({ path: ROOT, collectionName: "code_repo", ...opts.entry } as CollectionEntry) : null;
  const registry: RegistryLookup = {
    findByName: () => null,
    findByPath: (path) => (path === ROOT ? entry : null),
    list: () => (entry ? [entry] : []),
    get: () => entry,
  };
  const deps: ProjectConfigInitDeps = {
    registry,
    snapshotEnv: () => opts.snapshot ?? {},
    fs: {
      exists: (p) => files.has(p) || dirs.has(p),
      read: (p) => files.get(p) ?? null,
      write: (p, text) => {
        files.set(p, text);
      },
      mkdir: (p) => {
        dirs.add(p);
      },
      move: (from, to) => {
        fsMoves.push({ from, to });
        const text = files.get(from);
        files.delete(from);
        if (text !== undefined) files.set(to, text);
      },
    },
    git: {
      isTracked: (root, rel) => root === ROOT && tracked.has(rel),
      mv: (root, from, to) => {
        gitMoves.push({ from, to });
        const text = files.get(join(root, from));
        files.delete(join(root, from));
        if (text !== undefined) files.set(join(root, to), text);
      },
    },
  };
  return { deps, files, dirs, tracked, gitMoves, fsMoves };
}

const REGISTERED: Partial<CollectionEntry> = {
  embeddingModel: "jina-code",
  embeddingBaseUrl: "http://gpu:11434",
  embeddingFallbackUrl: "http://localhost:11434",
  qdrantUrl: "http://qdrant:6333",
  qdrantEmbedded: false,
  codegraphEnabled: true,
  env: {
    INGEST_CHUNK_SIZE: "2500",
    OLLAMA_NUM_GPU: "1",
    // throughput-tuned and NOT pinned → a run measurement, left out
    INGEST_PIPELINE_CONCURRENCY: "8",
  },
};

const envOf = (text: string | undefined): Record<string, string> =>
  (parse(text ?? "") as { env?: Record<string, string> } | null)?.env ?? {};

describe("ProjectConfigOps#init", () => {
  it("splits a registered project's stamp: shared keys to config.yml, machine-local keys to config.local.yml", () => {
    const h = harness({ entry: REGISTERED });

    const result = new ProjectConfigOps(h.deps).init(ROOT);

    const shared = h.files.get(CONFIG);
    const local = h.files.get(CONFIG_LOCAL);
    expect(shared?.split("\n")[0]).toBe("# written by tea-rags init from the registry stamp");
    expect(envOf(shared)).toEqual({
      CODEGRAPH_ENABLED: "true",
      EMBEDDING_MODEL: "jina-code",
      INGEST_CHUNK_SIZE: "2500",
    });
    expect(envOf(local)).toEqual({
      EMBEDDING_BASE_URL: "http://gpu:11434",
      EMBEDDING_FALLBACK_URL: "http://localhost:11434",
      OLLAMA_NUM_GPU: "1",
      QDRANT_URL: "http://qdrant:6333",
    });
    expect(Object.keys(envOf(shared))).toEqual(Object.keys(envOf(shared)).sort());
    expect(Object.keys(envOf(local))).toEqual(Object.keys(envOf(local)).sort());
    expect(result.written).toEqual(expect.arrayContaining([CONFIG, CONFIG_LOCAL, COLLECTIONS]));
    expect(h.dirs.has(DIR)).toBe(true);
  });

  it("keeps a throughput-tuned key the operator pinned", () => {
    const h = harness({ entry: { ...REGISTERED, operatorPinnedEnvKeys: ["INGEST_PIPELINE_CONCURRENCY"] } });

    new ProjectConfigOps(h.deps).init(ROOT);

    expect(envOf(h.files.get(CONFIG)).INGEST_PIPELINE_CONCURRENCY).toBe("8");
  });

  it("writes an unregistered project's config from snapshotEnv(), dropping tuned keys, secrets and unknown keys", () => {
    const h = harness({
      snapshot: {
        EMBEDDING_MODEL: "nomic",
        EMBEDDING_BASE_URL: "http://localhost:11434",
        QDRANT_URL: "http://localhost:6333",
        INGEST_CHUNK_SIZE: "2000",
        EMBEDDING_TUNE_BATCH_SIZE: "64",
        QDRANT_API_KEY: "secret",
        NOT_A_REGISTRY_KEY: "x",
      },
    });

    new ProjectConfigOps(h.deps).init(ROOT);

    const shared = h.files.get(CONFIG);
    expect(shared?.split("\n")[0]).toBe("# written by tea-rags init from the effective env (project not registered)");
    expect(envOf(shared)).toEqual({ EMBEDDING_MODEL: "nomic", INGEST_CHUNK_SIZE: "2000" });
    expect(envOf(h.files.get(CONFIG_LOCAL))).toEqual({
      EMBEDDING_BASE_URL: "http://localhost:11434",
      QDRANT_URL: "http://localhost:6333",
    });
  });

  it("round-trip: ProjectConfigDir#readEnv reads back exactly the split input", () => {
    const h = harness({ entry: REGISTERED });

    new ProjectConfigOps(h.deps).init(ROOT);

    const read = new ProjectConfigDir(ROOT, { readFile: (p) => h.files.get(p) ?? null }).readEnv();
    expect(read.env).toEqual({ ...envOf(h.files.get(CONFIG)), ...envOf(h.files.get(CONFIG_LOCAL)) });
    expect(read.sourceOf.EMBEDDING_MODEL).toBe("config.yml");
    expect(read.sourceOf.QDRANT_URL).toBe("config.local.yml");
  });

  it("leaves an existing config.yml untouched without force and reports it skipped", () => {
    const h = harness({ entry: REGISTERED });
    h.files.set(CONFIG, "env:\n  EMBEDDING_MODEL: mine\n");

    const result = new ProjectConfigOps(h.deps).init(ROOT);

    expect(h.files.get(CONFIG)).toBe("env:\n  EMBEDDING_MODEL: mine\n");
    expect(result.skipped).toContainEqual({ path: CONFIG, reason: "exists" });
    expect(result.written).not.toContain(CONFIG);
  });

  it("rewrites an existing config.yml with force", () => {
    const h = harness({ entry: REGISTERED });
    h.files.set(CONFIG, "env:\n  EMBEDDING_MODEL: mine\n");

    const result = new ProjectConfigOps(h.deps).init(ROOT, { force: true });

    expect(envOf(h.files.get(CONFIG)).EMBEDDING_MODEL).toBe("jina-code");
    expect(result.written).toContain(CONFIG);
    expect(result.skipped).not.toContainEqual({ path: CONFIG, reason: "exists" });
  });

  it("moves a tracked root .contextignore with git mv and an untracked .contextignore.local with fs.move", () => {
    const h = harness({ entry: REGISTERED });
    h.files.set(join(ROOT, ".contextignore"), "vendor/\n");
    h.files.set(join(ROOT, ".contextignore.local"), "tmp/\n");
    h.tracked.add(".contextignore");

    const result = new ProjectConfigOps(h.deps).init(ROOT);

    expect(h.gitMoves).toEqual([{ from: ".contextignore", to: ".tea-rags/.contextignore" }]);
    expect(h.fsMoves).toEqual([{ from: join(ROOT, ".contextignore.local"), to: join(DIR, ".contextignore.local") }]);
    expect(h.files.get(join(DIR, ".contextignore"))).toBe("vendor/\n");
    expect(result.moved).toEqual([
      { from: join(ROOT, ".contextignore"), to: join(DIR, ".contextignore") },
      { from: join(ROOT, ".contextignore.local"), to: join(DIR, ".contextignore.local") },
    ]);
  });

  it("skips a contextignore move whose target already exists", () => {
    const h = harness({ entry: REGISTERED });
    h.files.set(join(ROOT, ".contextignore"), "root\n");
    h.files.set(join(DIR, ".contextignore"), "already\n");
    h.tracked.add(".contextignore");

    const result = new ProjectConfigOps(h.deps).init(ROOT, { force: true });

    expect(h.gitMoves).toEqual([]);
    expect(h.files.get(join(DIR, ".contextignore"))).toBe("already\n");
    expect(result.skipped).toContainEqual({ path: join(DIR, ".contextignore"), reason: "exists" });
    expect(result.moved).toEqual([]);
  });

  it("writes collections.yml as a commented example with block lists only, parsing to {}", () => {
    const h = harness({ entry: REGISTERED });

    new ProjectConfigOps(h.deps).init(ROOT);

    const text = h.files.get(COLLECTIONS) ?? "";
    expect(text).toContain('- "docs/**/*.md"');
    expect(text).not.toMatch(/\[[^\]]*,[^\]]*\]/);
    expect(new ProjectConfigDir(ROOT, { readFile: (p) => h.files.get(p) ?? null }).read("collections")).toEqual({});
  });

  it("adds the two .gitignore lines once; a re-run adds nothing", () => {
    const h = harness({ entry: REGISTERED });
    h.files.set(GITIGNORE, "node_modules/\n");

    const first = new ProjectConfigOps(h.deps).init(ROOT);
    const second = new ProjectConfigOps(h.deps).init(ROOT);

    expect(first.gitignoreLines).toEqual([".tea-rags/*.local.yml", ".tea-rags/.contextignore.local"]);
    expect(second.gitignoreLines).toEqual([]);
    expect(h.files.get(GITIGNORE)).toBe("node_modules/\n.tea-rags/*.local.yml\n.tea-rags/.contextignore.local\n");
  });

  it("creates .gitignore when the project has none", () => {
    const h = harness({ entry: REGISTERED });

    new ProjectConfigOps(h.deps).init(ROOT);

    expect(h.files.get(GITIGNORE)).toBe(".tea-rags/*.local.yml\n.tea-rags/.contextignore.local\n");
  });

  it("reports the collections an existing collections.yml declares, in order", () => {
    const h = harness({ entry: REGISTERED });
    h.files.set(
      COLLECTIONS,
      [
        "collections:",
        "  zeta:",
        "    description: Z",
        "    type: docs",
        "    include:",
        '      - "z/**"',
        "  alpha:",
        "    description: A",
        "    type: tests",
        "    include:",
        '      - "a/**"',
      ].join("\n"),
    );

    const result = new ProjectConfigOps(h.deps).init(ROOT);

    expect(result.declaredCollections).toEqual(["zeta", "alpha"]);
    expect(new ProjectConfigOps(harness({ entry: REGISTERED }).deps).init(ROOT).declaredCollections).toEqual([]);
  });
});
