/**
 * `collections.local.yml` beyond env (bd tea-rags-mcp-qcd28): machine-local
 * collections, the `enabled` switch both files accept, and the main checkout's
 * local file standing in for a linked worktree that has none.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  PROJECT_CONFIG_DIR_NAME,
  ProjectConfigDir,
  type ProjectConfigDirFs,
} from "../../../../src/core/adapters/filesystem/project-config-dir.js";

const ROOT = "/virtual/project";
const DIR = join(ROOT, PROJECT_CONFIG_DIR_NAME);

function read(base: string, local?: string) {
  const files = new Map([[join(DIR, "collections.yml"), base]]);
  if (local !== undefined) files.set(join(DIR, "collections.local.yml"), local);
  const fs: ProjectConfigDirFs = { readFile: (path) => files.get(path) ?? null };
  return new ProjectConfigDir(ROOT, fs).readCollections().collections;
}

const collection = (name: string, ...extra: string[]): string =>
  [
    `  ${name}:`,
    `    description: ${name} files`,
    "    type: docs",
    `    include: ["${name}/**"]`,
    ...extra.map((line) => `    ${line}`),
  ].join("\n");
const yaml = (...entries: string[]): string => ["collections:", ...entries].join("\n");

describe("enabled", () => {
  it("is absent for a collection that does not write it or writes true", () => {
    expect(read(yaml(collection("docs"), collection("notes", "enabled: true"))).map((c) => c.enabled)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("false in collections.yml disables the collection and keeps it declared", () => {
    expect(read(yaml(collection("docs", "enabled: false")))).toMatchObject([{ name: "docs", enabled: false }]);
  });

  it("the local value wins in both directions", () => {
    const off = read(yaml(collection("docs")), yaml("  docs:", "    enabled: false"));
    const on = read(yaml(collection("docs", "enabled: false")), yaml("  docs:", "    enabled: true"));
    expect(off[0].enabled).toBe(false);
    expect(on[0].enabled).toBeUndefined();
  });

  it("refuses a value that is not a boolean", () => {
    expect(() => read(yaml(collection("docs", 'enabled: "no"')))).toThrow("docs.enabled: must be true or false");
  });
});

describe("machine-local collections", () => {
  it("declares a full collection after the committed ones, marked with its source", () => {
    const collections = read(yaml(collection("docs")), yaml(collection("scratch", 'exclude: ["scratch/tmp/**"]')));
    expect(collections.map((c) => c.name)).toEqual(["docs", "scratch"]);
    expect(collections[0].localOnly).toBeUndefined();
    expect(collections[1]).toMatchObject({
      type: "docs",
      include: ["scratch/**"],
      exclude: ["scratch/tmp/**"],
      localOnly: true,
    });
  });

  it("validates it like a committed one and names the local file", () => {
    expect(() => read(yaml(collection("docs")), yaml("  scratch:", "    type: docs"))).toThrow(
      /collections\.local\.yml.*scratch\.description/s,
    );
  });

  it("still refuses to redraw a committed collection", () => {
    expect(() => read(yaml(collection("docs")), yaml("  docs:", '    include: ["other/**"]'))).toThrow(
      "docs.include: only env and enabled may be set in collections.local.yml",
    );
  });
});

describe("linked worktree", () => {
  let tmp: string;
  let main: string;
  let linked: string;
  const git = (...args: string[]): void => {
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: main,
      stdio: "ignore",
    });
  };

  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), "collections-local-"));
    main = join(tmp, "main");
    linked = join(tmp, "linked");
    for (const dir of [PROJECT_CONFIG_DIR_NAME, join("sub", PROJECT_CONFIG_DIR_NAME)]) {
      mkdirSync(join(main, dir), { recursive: true });
      writeFileSync(join(main, dir, "collections.yml"), yaml(collection("docs")));
    }
    git("init");
    git("add", "-A");
    git("commit", "-m", "init", "--no-verify");
    git("worktree", "add", "--detach", linked);
    for (const dir of [PROJECT_CONFIG_DIR_NAME, join("sub", PROJECT_CONFIG_DIR_NAME)]) {
      writeFileSync(join(main, dir, "collections.local.yml"), yaml("  docs:", "    enabled: false"));
    }
  });
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it("without a local file reads the main checkout's, also for a project below the toplevel", () => {
    expect(new ProjectConfigDir(linked).readCollections().collections[0].enabled).toBe(false);
    expect(new ProjectConfigDir(join(linked, "sub")).readCollections().collections[0].enabled).toBe(false);
  });

  it("its own local file replaces the main checkout's", () => {
    const own = join(linked, PROJECT_CONFIG_DIR_NAME, "collections.local.yml");
    writeFileSync(own, yaml("  docs:", "    env:", '      CODEGRAPH_ENABLED: "false"'));
    try {
      expect(new ProjectConfigDir(linked).readCollections().collections[0].enabled).toBeUndefined();
    } finally {
      rmSync(own);
    }
  });
});

describe("a stale local override", () => {
  it("names the missing committed collection instead of asking for its description", () => {
    expect(() => read(yaml(collection("docs")), yaml("  gone:", "    enabled: false"))).toThrow(
      "gone: overrides a collection collections.yml does not declare",
    );
  });
});
