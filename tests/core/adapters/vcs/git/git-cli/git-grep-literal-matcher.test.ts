/**
 * The git-grep adapter behind `find_symbol(contains:)` (bd tea-rags-mcp-d0z7b.6):
 * it answers the lines of the addressed working tree that hold any requested
 * literal — what the agent's own grep would see: tracked and dirty files, plus
 * the untracked files the caller lists, never ignored or binary ones. It never
 * walks the tree for untracked files: the caller already knows them.
 */

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { InfraError } from "../../../../../../src/core/adapters/errors.js";
import {
  GitCliNotFoundError,
  GitCliTimeoutError,
  GitGrepFailedError,
} from "../../../../../../src/core/adapters/vcs/git/git-cli/errors.js";
import { GitGrepLiteralMatcher } from "../../../../../../src/core/adapters/vcs/git/git-cli/git-grep-literal-matcher.js";
import {
  CONTAINS_LINE_TEXT_MAX_CHARS,
  type LiteralMatchRequest,
} from "../../../../../../src/core/contracts/types/literal-match.js";

function git(root: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@x",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@x",
    },
  });
}

function write(root: string, relativePath: string, content: string | Buffer): void {
  const parts = relativePath.split("/");
  if (parts.length > 1) mkdirSync(join(root, ...parts.slice(0, -1)), { recursive: true });
  writeFileSync(join(root, relativePath), content);
}

describe("GitGrepLiteralMatcher", { timeout: 30_000 }, () => {
  let root: string;
  let plainRoot: string;
  const matcher = new GitGrepLiteralMatcher();
  const request = (overrides: Partial<LiteralMatchRequest>): LiteralMatchRequest => ({
    root,
    literals: ["needle_one"],
    ignoreCase: false,
    maxHits: 100,
    ...overrides,
  });

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "git-grep-literal-"));
    git(root, "init", "-q", "-b", "main");
    write(root, ".gitignore", "build/\n");
    write(root, "src/tracked.ts", "const a = needle_one;\nconst b = 1;\nneedle_one(needle_one);\n");
    write(root, "src/dirty.ts", "const clean = 1;\n");
    write(root, "src/other.ts", "call(needle_two);\nNEEDLE_ONE\n");
    write(root, "src/we:ird name.ts", "x needle_one\n");
    write(root, "lib/deep/scoped.ts", "needle_one\n");
    write(root, "src/blob.bin", Buffer.from("needle_one\u0000binary\n", "utf8"));
    git(root, "add", "-A");
    git(root, "commit", "-q", "-m", "init");

    // Working-tree drift: a modified unstaged file, an untracked file, an ignored one.
    write(root, "src/dirty.ts", "const clean = 1;\nconst dirty = needle_one;\n");
    write(root, "src/untracked.ts", "needle_one\n");
    write(root, "build/ignored.ts", "needle_one\n");

    plainRoot = mkdtempSync(join(tmpdir(), "git-grep-plain-"));
    write(plainRoot, ".gitignore", "out/\n");
    write(plainRoot, "a.ts", "needle_one\n");
    write(plainRoot, "out/b.ts", "needle_one\n");
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(plainRoot, { recursive: true, force: true });
  });

  it("answers tracked, dirty and listed untracked lines ordered by path then line; ignored and binary files never match", async () => {
    const outcome = await matcher.match(request({ untrackedPaths: ["src/untracked.ts"] }));

    expect(outcome).toEqual({
      hits: [
        { relativePath: "lib/deep/scoped.ts", line: 1 },
        { relativePath: "src/dirty.ts", line: 2 },
        { relativePath: "src/tracked.ts", line: 1 },
        { relativePath: "src/tracked.ts", line: 3 },
        { relativePath: "src/untracked.ts", line: 1 },
        { relativePath: "src/we:ird name.ts", line: 1 },
      ],
      truncated: false,
    });
  });

  it("never matches an untracked file the caller did not list", async () => {
    const absent = await matcher.match(request({}));
    const empty = await matcher.match(request({ untrackedPaths: [] }));

    expect(absent.hits.map((hit) => hit.relativePath)).not.toContain("src/untracked.ts");
    expect(empty).toEqual(absent);
  });

  it("matches a dirty tracked file by its working-tree content", async () => {
    const outcome = await matcher.match(request({ pathPattern: "src/dirty.ts" }));

    expect(outcome).toEqual({ hits: [{ relativePath: "src/dirty.ts", line: 2 }], truncated: false });
  });

  it("drops a listed untracked path outside pathPattern", async () => {
    const outcome = await matcher.match(request({ pathPattern: "lib/**", untrackedPaths: ["src/untracked.ts"] }));

    expect(outcome.hits).toEqual([{ relativePath: "lib/deep/scoped.ts", line: 1 }]);
  });

  it("answers without error when a listed untracked path no longer exists", async () => {
    const outcome = await matcher.match(
      request({ pathPattern: "src/**", untrackedPaths: ["src/deleted-since.ts", "src/untracked.ts"] }),
    );

    expect(outcome.hits).toContainEqual({ relativePath: "src/untracked.ts", line: 1 });
    expect(outcome.truncated).toBe(false);
  });

  it("applies maxHits to tracked and listed untracked hits together", async () => {
    // Five tracked hits fill maxHits exactly; the listed untracked hit is the sixth.
    const outcome = await matcher.match(request({ maxHits: 5, untrackedPaths: ["src/untracked.ts"] }));

    expect(outcome).toEqual({
      hits: [
        { relativePath: "lib/deep/scoped.ts", line: 1 },
        { relativePath: "src/dirty.ts", line: 2 },
        { relativePath: "src/tracked.ts", line: 1 },
        { relativePath: "src/tracked.ts", line: 3 },
        { relativePath: "src/we:ird name.ts", line: 1 },
      ],
      truncated: true,
    });
  });

  it("splits a long untracked list over several git spawns, maxHits spanning them", async () => {
    write(root, "src/untracked-a.ts", "needle_one\n");
    write(root, "src/untracked-b.ts", "needle_one\nneedle_one\n");
    const listed = ["src/untracked.ts", "src/untracked-a.ts", "src/untracked-b.ts"];
    const oneSpecPerSpawn = new GitGrepLiteralMatcher({ maxPathspecBytesPerSpawn: 1 });
    try {
      const all = await oneSpecPerSpawn.match(request({ pathPattern: "src/untracked*", untrackedPaths: listed }));
      const cut = await oneSpecPerSpawn.match(
        request({ pathPattern: "src/untracked*", untrackedPaths: listed, maxHits: 2 }),
      );

      expect(all).toEqual({
        hits: [
          { relativePath: "src/untracked-a.ts", line: 1 },
          { relativePath: "src/untracked-b.ts", line: 1 },
          { relativePath: "src/untracked-b.ts", line: 2 },
          { relativePath: "src/untracked.ts", line: 1 },
        ],
        truncated: false,
      });
      expect(cut.hits).toHaveLength(2);
      expect(cut.truncated).toBe(true);
    } finally {
      rmSync(join(root, "src/untracked-a.ts"));
      rmSync(join(root, "src/untracked-b.ts"));
    }
  });

  it("reports a line holding the literal several times once", async () => {
    const outcome = await matcher.match(request({ pathPattern: "src/tracked.ts" }));

    expect(outcome.hits).toEqual([
      { relativePath: "src/tracked.ts", line: 1 },
      { relativePath: "src/tracked.ts", line: 3 },
    ]);
  });

  // bd tea-rags-mcp-84flz: the drill quotes uncovered config lines, so the matcher answers their text on request.
  it("answers each hit's line text when asked: trailing whitespace trimmed, a long line cut, one hit per line", async () => {
    const long = `${"x".repeat(CONTAINS_LINE_TEXT_MAX_CHARS)}needle_one`;
    write(root, "src/texts.ts", `  key: needle_one  \r\n${long}\nneedle_one(needle_one);\n`);
    try {
      const outcome = await matcher.match(
        request({ pathPattern: "src/texts.ts", untrackedPaths: ["src/texts.ts"], withLineText: true }),
      );

      expect(outcome.hits).toEqual([
        { relativePath: "src/texts.ts", line: 1, text: "  key: needle_one" },
        { relativePath: "src/texts.ts", line: 2, text: `${long.slice(0, CONTAINS_LINE_TEXT_MAX_CHARS)}…` },
        { relativePath: "src/texts.ts", line: 3, text: "needle_one(needle_one);" },
      ]);
    } finally {
      rmSync(join(root, "src/texts.ts"));
    }
  });

  it("answers tracked hits with their text too", async () => {
    const outcome = await matcher.match(request({ pathPattern: "src/dirty.ts", withLineText: true }));

    expect(outcome.hits).toEqual([{ relativePath: "src/dirty.ts", line: 2, text: "const dirty = needle_one;" }]);
  });

  it("ORs several literals", async () => {
    const outcome = await matcher.match(request({ literals: ["needle_two", "const b"], pathPattern: "src/**" }));

    expect(outcome.hits).toEqual([
      { relativePath: "src/other.ts", line: 1 },
      { relativePath: "src/tracked.ts", line: 2 },
    ]);
  });

  it("matches case-insensitively only when asked", async () => {
    const exact = await matcher.match(request({ pathPattern: "src/other.ts" }));
    const folded = await matcher.match(request({ pathPattern: "src/other.ts", ignoreCase: true }));

    expect(exact.hits).toEqual([]);
    expect(folded.hits).toEqual([{ relativePath: "src/other.ts", line: 2 }]);
  });

  it("treats literals as fixed strings, never regex", async () => {
    const outcome = await matcher.match(request({ literals: ["needle.one"] }));

    expect(outcome.hits).toEqual([]);
  });

  it("scopes by pathPattern with the find_symbol picomatch semantics", async () => {
    const globbed = await matcher.match(request({ pathPattern: "**/deep/*.ts" }));
    const negated = await matcher.match(request({ pathPattern: "!src/**" }));
    const braced = await matcher.match(
      request({ pathPattern: "src/{dirty,untracked}.ts", untrackedPaths: ["src/untracked.ts"] }),
    );

    // A wildcard inside a segment: git may only be handed `lib`, never the partial `lib/dee`.
    const midSegment = await matcher.match(request({ pathPattern: "lib/dee*/*.ts" }));
    const extglob = await matcher.match(request({ pathPattern: "@(lib|src)/deep/*.ts" }));

    expect(globbed.hits).toEqual([{ relativePath: "lib/deep/scoped.ts", line: 1 }]);
    expect(midSegment.hits).toEqual([{ relativePath: "lib/deep/scoped.ts", line: 1 }]);
    expect(extglob.hits).toEqual([{ relativePath: "lib/deep/scoped.ts", line: 1 }]);
    expect(negated.hits).toEqual([{ relativePath: "lib/deep/scoped.ts", line: 1 }]);
    expect(braced.hits).toEqual([
      { relativePath: "src/dirty.ts", line: 2 },
      { relativePath: "src/untracked.ts", line: 1 },
    ]);
  });

  it("stops at maxHits and reports truncated", async () => {
    const outcome = await matcher.match(request({ maxHits: 3 }));

    expect(outcome).toEqual({
      hits: [
        { relativePath: "lib/deep/scoped.ts", line: 1 },
        { relativePath: "src/dirty.ts", line: 2 },
        { relativePath: "src/tracked.ts", line: 1 },
      ],
      truncated: true,
    });
  });

  it("is not truncated when the hit count lands exactly on maxHits", async () => {
    const outcome = await matcher.match(request({ maxHits: 6, untrackedPaths: ["src/untracked.ts"] }));

    expect(outcome.hits).toHaveLength(6);
    expect(outcome.truncated).toBe(false);
  });

  it("answers no hits when nothing matches", async () => {
    const outcome = await matcher.match(request({ literals: ["absent_literal_xyz"] }));

    expect(outcome).toEqual({ hits: [], truncated: false });
  });

  it("falls back to a no-index scan honoring .gitignore when the root is not a git work tree", async () => {
    // untrackedPaths has no meaning outside git: the no-index scan already sees every file.
    const outcome = await matcher.match(request({ root: plainRoot, untrackedPaths: ["out/b.ts"] }));

    expect(outcome).toEqual({ hits: [{ relativePath: "a.ts", line: 1 }], truncated: false });
  });

  it("throws a typed GitGrepFailedError when the root does not exist", async () => {
    const missing = join(plainRoot, "no-such-dir");

    await expect(matcher.match(request({ root: missing }))).rejects.toBeInstanceOf(GitGrepFailedError);
    await expect(matcher.match(request({ root: missing }))).rejects.toBeInstanceOf(InfraError);
  });

  it("throws GitCliNotFoundError when the git binary cannot be spawned", async () => {
    const broken = new GitGrepLiteralMatcher({ resolveExecutable: () => join(plainRoot, "no-such-git") });

    await expect(broken.match(request({}))).rejects.toBeInstanceOf(GitCliNotFoundError);
  });

  it("reaps a silent git after the stall window and throws GitCliTimeoutError", async () => {
    const silentGit = join(plainRoot, "silent-git.sh");
    writeFileSync(silentGit, "#!/bin/sh\nsleep 5\n");
    chmodSync(silentGit, 0o755);
    const stalled = new GitGrepLiteralMatcher({ resolveExecutable: () => silentGit, stallTimeoutMs: 100 });

    await expect(stalled.match(request({}))).rejects.toBeInstanceOf(GitCliTimeoutError);
  });
});
