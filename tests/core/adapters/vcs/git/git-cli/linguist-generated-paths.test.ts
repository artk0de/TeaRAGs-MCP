/**
 * `readLinguistGeneratedPaths` (bd tea-rags-mcp-rjoki): which of the named
 * paths carry the standard `linguist-generated` git attribute — a file a build
 * regenerates, whose working-tree copy a doc ack must not stamp. One
 * `git check-attr` spawn answers every path; `linguist-generated=false` and an
 * unspecified attribute are both "not generated".
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  readHeadFileText,
  readLinguistGeneratedPaths,
} from "../../../../../../src/core/adapters/vcs/git/git-cli/working-tree.js";

function git(root: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}

describe("git CLI client — linguist-generated paths (bd tea-rags-mcp-rjoki)", { timeout: 30_000 }, () => {
  let root: string;
  let outside: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "linguist-generated-"));
    outside = mkdtempSync(join(tmpdir(), "linguist-generated-nogit-"));
    git(root, "init", "-q", "-b", "main");
    mkdirSync(join(root, "gen"));
    writeFileSync(
      join(root, ".gitattributes"),
      ["gen.ts linguist-generated", "off.ts linguist-generated=false", "gen/** linguist-generated=true", ""].join("\n"),
    );
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it("names the paths whose attribute is set or true, and no other", async () => {
    const generated = await readLinguistGeneratedPaths(root, ["gen.ts", "off.ts", "normal.ts", "gen/a b.ts"]);
    expect([...generated].sort()).toEqual(["gen.ts", "gen/a b.ts"]);
  });

  it("answers an empty set for no paths", async () => {
    expect((await readLinguistGeneratedPaths(root, [])).size).toBe(0);
  });

  it("rejects outside a git repository, so the caller decides the fallback", async () => {
    await expect(readLinguistGeneratedPaths(outside, ["gen.ts"])).rejects.toThrow();
  });
});

describe("git CLI client — a file's committed text (bd tea-rags-mcp-rjoki)", { timeout: 30_000 }, () => {
  let root: string;
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@x",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@x",
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "head-file-text-"));
    git(root, "init", "-q", "-b", "main");
    mkdirSync(join(root, "sub/src"), { recursive: true });
    writeFileSync(join(root, "sub/src/gen.ts"), "committed\n");
    git(root, "add", "-A");
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: root, env });
    writeFileSync(join(root, "sub/src/gen.ts"), "regenerated\n");
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("reads HEAD's text, not the working copy, relative to a root below the toplevel", async () => {
    expect(await readHeadFileText(join(root, "sub"), "src/gen.ts")).toBe("committed\n");
  });

  it("answers undefined for a path HEAD does not hold", async () => {
    expect(await readHeadFileText(root, "sub/src/absent.ts")).toBeUndefined();
  });
});
