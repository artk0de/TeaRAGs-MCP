/**
 * `tea-rags init [path] [--project <alias>] [--force] [--json]` (bd
 * tea-rags-mcp-fl2q.1.6): resolves the project root, runs
 * `ProjectConfigOps#init` over injected deps, prints written / moved / skipped.
 */

import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runInit } from "../../../src/cli/commands/init.js";
import { createCli } from "../../../src/cli/create-cli.js";
import type { CollectionEntry, ProjectConfigInitDeps } from "../../../src/core/api/index.js";

const ROOT = "/work/repo";

function memoryDeps(entry: Partial<CollectionEntry> | null = null): ProjectConfigInitDeps & {
  files: Map<string, string>;
} {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const full = entry ? ({ path: ROOT, collectionName: "code_repo", ...entry } as CollectionEntry) : null;
  return {
    files,
    registry: {
      findByName: (name) => (name === "repo" ? full : null),
      findByPath: (path) => (path === ROOT ? full : null),
      list: () => (full ? [full] : []),
      get: () => full,
    },
    snapshotEnv: () => ({ EMBEDDING_MODEL: "nomic", QDRANT_URL: "http://localhost:6333" }),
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
        const text = files.get(from);
        files.delete(from);
        if (text !== undefined) files.set(to, text);
      },
    },
    git: { isTracked: () => false, mv: () => undefined },
  };
}

describe("CLI 'init' command", () => {
  let out: string;
  let err: string;

  beforeEach(() => {
    out = "";
    err = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      err += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is registered on the CLI", async () => {
    vi.restoreAllMocks();
    const help = await new Promise<string>((resolve) => {
      void createCli([])
        .exitProcess(false)
        .fail(() => undefined)
        .parse("--help", (_err: Error | null, _argv: unknown, output: string) => {
          resolve(output ?? "");
        });
    });
    expect(help).toMatch(/\binit\b/);
  });

  it("initialises the path argument and prints the result as JSON", () => {
    const deps = memoryDeps();

    expect(runInit({ path: ROOT, json: true }, deps)).toBe(0);

    const result = JSON.parse(out) as { written: string[]; gitignoreLines: string[] };
    expect(result.written).toContain(join(ROOT, ".tea-rags", "config.yml"));
    expect(result.gitignoreLines).toEqual([".tea-rags/*.local.yml", ".tea-rags/.contextignore.local"]);
    expect(deps.files.get(join(ROOT, ".tea-rags", "config.local.yml"))).toContain("QDRANT_URL");
  });

  it("resolves --project <alias> through the registry", () => {
    const deps = memoryDeps({ embeddingModel: "jina-code" });

    expect(runInit({ project: "repo", json: true }, deps)).toBe(0);

    expect(deps.files.get(join(ROOT, ".tea-rags", "config.yml"))).toContain("jina-code");
  });

  it("exits 1 on an unknown --project alias and writes nothing", () => {
    const deps = memoryDeps();

    expect(runInit({ project: "nope" }, deps)).toBe(1);

    expect(err).toContain("'nope' was not registered");
    expect(deps.files.size).toBe(0);
  });

  it("lists written and skipped files in human output", () => {
    const deps = memoryDeps();
    deps.files.set(join(ROOT, ".tea-rags", "config.yml"), "env: {}\n");

    expect(runInit({ path: ROOT }, deps)).toBe(0);

    expect(out).toContain(`skipped ${join(ROOT, ".tea-rags", "config.yml")} (exists)`);
    expect(out).toContain(`written ${join(ROOT, ".tea-rags", "collections.yml")}`);
    expect(out).toContain(".gitignore += .tea-rags/*.local.yml");
  });
});
