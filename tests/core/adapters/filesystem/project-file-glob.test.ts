/** Whether a project glob names any file on disk (bd tea-rags-mcp-hyp8y). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { projectHoldsFileMatching } from "../../../../src/core/adapters/filesystem/project-file-glob.js";

describe("projectHoldsFileMatching", () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "project-file-glob-"));
    for (const file of [
      "README.md",
      "src/http/client.ts",
      "app/[id]/page.tsx",
      "app/(shop)/cart.tsx",
      ".github/workflows/ci.yml",
      "node_modules/dep/index.py",
      "worktrees/copy/.git",
      "worktrees/copy/lib/nested.rb",
    ]) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), "");
    }
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, ".git/HEAD.go"), "");
    mkdirSync(join(root, "empty"));
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it.each([
    ["everything", "**"],
    ["a subtree", "src/**"],
    ["an extension at any depth", "**/*.ts"],
    ["one literal file", "src/http/client.ts"],
    ["a root file", "*.md"],
    ["a dot directory", ".github/**"],
    ["an escaped bracket directory", "app/\\[id\\]/**"],
    ["an escaped parenthesis directory", "app/\\(shop\\)/**"],
    ["one of several alternatives", "{lib,src/http}/*.ts"],
    ["a leading slash", "/src/**"],
    ["an exclusion, by the files it carves out", "!src/http/**"],
  ])("finds a file for %s", (_case, glob) => {
    expect(projectHoldsFileMatching(root, glob)).toBe(true);
  });

  it.each([
    ["a directory that does not exist", "src/gone/**"],
    ["an extension no file has", "src/**/*.rb"],
    ["a directory without files", "empty/**"],
    ["a file path taken as a directory", "README.md/**"],
    ["an exclusion of nothing", "!src/gone/**"],
    ["installed dependencies", "**/*.py"],
    ["git's own files", "**/*.go"],
    ["another checkout nested in the project", "**/*.rb"],
  ])("finds none for %s", (_case, glob) => {
    expect(projectHoldsFileMatching(root, glob)).toBe(false);
  });
});
