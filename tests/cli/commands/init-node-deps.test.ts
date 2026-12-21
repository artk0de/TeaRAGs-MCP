/**
 * `tea-rags init` over its REAL effects (node:fs, git, the user registry under
 * TEA_RAGS_DATA_DIR) — the default deps `runInit` composes when none are
 * injected. init.test.ts pins the rendering over in-memory deps; this pins that
 * the production wiring writes `.tea-rags/` on disk and stays idempotent.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runInit } from "../../../src/cli/commands/init.js";

describe("runInit with production deps", () => {
  let root: string;
  let out: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "init-node-deps-")));
    out = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      out += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it("writes the config dir of an unregistered git repo to disk, then skips it on the second run", () => {
    execFileSync("git", ["init", "-q"], { cwd: root, stdio: "ignore" });

    expect(runInit({ path: root, json: true })).toBe(0);

    const first = JSON.parse(out) as { root: string; written: string[]; skipped: { path: string }[] };
    expect(first.root).toBe(root);
    expect(first.written.length).toBeGreaterThan(0);
    for (const path of first.written) expect(existsSync(path)).toBe(true);
    expect(existsSync(join(root, ".tea-rags"))).toBe(true);
    expect(readFileSync(join(root, ".gitignore"), "utf-8")).toContain(".tea-rags/");

    out = "";
    expect(runInit({ path: root, json: true })).toBe(0);
    const second = JSON.parse(out) as { written: string[]; skipped: { path: string }[] };
    expect(second.skipped.map((s) => s.path)).toEqual(
      expect.arrayContaining(first.written.filter((p) => p.includes(".tea-rags"))),
    );
  });

  it("moves a tracked .contextignore with git mv and an untracked one with a plain rename", () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
    git("init", "-q");
    writeFileSync(join(root, ".contextignore"), "vendor/\n");
    writeFileSync(join(root, ".contextignore.local"), "tmp/\n");
    git("add", ".contextignore");

    expect(runInit({ path: root })).toBe(0);

    expect(out).toContain(`moved ${join(root, ".contextignore")} -> ${join(root, ".tea-rags", ".contextignore")}`);
    expect(existsSync(join(root, ".contextignore"))).toBe(false);
    expect(existsSync(join(root, ".contextignore.local"))).toBe(false);
    expect(readFileSync(join(root, ".tea-rags", ".contextignore"), "utf-8")).toBe("vendor/\n");
    expect(readFileSync(join(root, ".tea-rags", ".contextignore.local"), "utf-8")).toBe("tmp/\n");
    // git recorded the tracked file at its new home (staged rename).
    const staged = execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: root, encoding: "utf-8" });
    expect(staged).toContain(".tea-rags/.contextignore");
  });

  it("fails with exit code 1 for an alias the real registry does not know", () => {
    expect(runInit({ project: "init-node-deps-unknown-alias" })).toBe(1);
  });
});
