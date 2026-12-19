/**
 * `openGitDocHistory#lastMembershipChangeByDirectory` over a real temporary git
 * repo (bd tea-rags-mcp-bwilt.1, spec "5. First stamp from history"): a
 * directory maps to the newest commit that ADDED or DELETED a file directly in
 * it, read from the same single `git log` pass as `lastCommitByPath`.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createGitWorkingTreeFixture,
  type GitWorkingTreeFixture,
} from "../../../../__helpers__/git-working-tree-fixture.js";
import { openGitDocHistory } from "../../../../../../src/core/adapters/vcs/git/git-cli/doc-history.js";
import type * as ExecModule from "../../../../../../src/core/adapters/vcs/git/git-cli/exec.js";

const gitCalls = vi.hoisted(() => ({ args: [] as string[][] }));

vi.mock("../../../../../../src/core/adapters/vcs/git/git-cli/exec.js", async (importOriginal) => {
  const actual = await importOriginal<typeof ExecModule>();
  return {
    ...actual,
    execFileAsync: async (...call: Parameters<typeof actual.execFileAsync>) => {
      gitCalls.args.push([...call[1]]);
      return actual.execFileAsync(...call);
    },
  };
});

const fixtures: GitWorkingTreeFixture[] = [];

beforeEach(() => {
  gitCalls.args.length = 0;
});

afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.cleanup();
});

interface DatedRepo {
  root: string;
  git: (...args: string[]) => string;
  /** Writes `files`, removes `remove`, and commits everything with author time `time`; answers the sha. */
  commitAt: (time: number, files: Record<string, string>, remove?: string[]) => string;
}

function datedRepo(): DatedRepo {
  const fixture = createGitWorkingTreeFixture();
  fixtures.push(fixture);
  const root = fixture.mainRoot;
  const git = (...args: string[]): string => fixture.git(root, ...args);
  return {
    root,
    git,
    commitAt: (time, files, remove = []) => {
      for (const [path, body] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), body);
      }
      for (const path of remove) rmSync(join(root, path));
      git("add", "-A");
      git("commit", "-q", `--date=@${time}`, "-m", `at ${time}`);
      return git("rev-parse", "HEAD").trim();
    },
  };
}

async function membershipOf(root: string): Promise<ReadonlyMap<string, { sha: string | null; time: number }>> {
  const history = await openGitDocHistory(root);
  if (history === undefined) throw new Error("expected an open history");
  return history.lastMembershipChangeByDirectory();
}

describe("openGitDocHistory#lastMembershipChangeByDirectory (bd tea-rags-mcp-bwilt.1)", { timeout: 30_000 }, () => {
  it("dates a directory by the commit that added its file, not a later modification", async () => {
    const repo = datedRepo();
    const add = repo.commitAt(1_700_000_000, { "pkg/a.ts": "export const a = 1;\n" });
    repo.commitAt(1_700_000_100, { "pkg/a.ts": "export const a = 2;\n" });

    expect((await membershipOf(repo.root)).get("pkg")).toEqual({ sha: add, time: 1_700_000_000 });
  });

  it("counts a delete as a membership change", async () => {
    const repo = datedRepo();
    repo.commitAt(1_700_000_000, { "pkg/a.ts": "a\n", "pkg/b.ts": "b\n" });
    const del = repo.commitAt(1_700_000_200, {}, ["pkg/b.ts"]);

    expect((await membershipOf(repo.root)).get("pkg")).toEqual({ sha: del, time: 1_700_000_200 });
  });

  it("an uncommitted add or untracked file marks the directory uncommitted; an uncommitted modify does not", async () => {
    const repo = datedRepo();
    const add = repo.commitAt(1_700_000_000, { "pkg/a.ts": "a\n", "staged/a.ts": "a\n" });
    writeFileSync(join(repo.root, "pkg/a.ts"), "a modified\n");
    writeFileSync(join(repo.root, "staged/new.ts"), "new\n");
    repo.git("add", "staged/new.ts");
    mkdirSync(join(repo.root, "fresh"));
    writeFileSync(join(repo.root, "fresh/x.ts"), "x\n");

    const membership = await membershipOf(repo.root);
    expect(membership.get("pkg")).toEqual({ sha: add, time: 1_700_000_000 });
    expect(membership.get("staged")).toEqual({ sha: null, time: Number.POSITIVE_INFINITY });
    expect(membership.get("fresh")).toEqual({ sha: null, time: Number.POSITIVE_INFINITY });
  });

  it("an uncommitted delete marks the directory uncommitted", async () => {
    const repo = datedRepo();
    repo.commitAt(1_700_000_000, { "pkg/a.ts": "a\n", "pkg/b.ts": "b\n" });
    rmSync(join(repo.root, "pkg/b.ts"));

    expect((await membershipOf(repo.root)).get("pkg")).toEqual({ sha: null, time: Number.POSITIVE_INFINITY });
  });

  it("a directory named with glob metacharacters works", async () => {
    const repo = datedRepo();
    const add = repo.commitAt(1_700_000_000, { "app/[id]/page.ts": "page\n" });

    expect((await membershipOf(repo.root)).get("app/[id]")).toEqual({ sha: add, time: 1_700_000_000 });
  });

  it("root-level files produce no directory key", async () => {
    const repo = datedRepo();
    repo.commitAt(1_700_000_000, { "root.ts": "r\n", "pkg/a.ts": "a\n" });
    writeFileSync(join(repo.root, "untracked-root.ts"), "u\n");

    const membership = await membershipOf(repo.root);
    expect([...membership.keys()].filter((key) => key === "" || key === ".")).toEqual([]);
    expect(membership.has("pkg")).toBe(true);
  });

  it("leaves the user's index untouched", async () => {
    const repo = datedRepo();
    repo.commitAt(1_700_000_000, { "tracked.ts": "t\n", "pkg/a.ts": "a\n" });
    rmSync(join(repo.root, "pkg/a.ts"));
    const indexPath = repo.git("rev-parse", "--path-format=absolute", "--git-path", "index").trim();
    // Content unchanged, stat moved: an unguarded diff would refresh this entry.
    const past = Date.now() / 1000 - 3600;
    utimesSync(join(repo.root, "tracked.ts"), past, past);
    utimesSync(indexPath, past - 3600, past - 3600);
    const snapshot = (): { mtimeMs: number; sha: string } => ({
      mtimeMs: statSync(indexPath).mtimeMs,
      sha: createHash("sha1").update(readFileSync(indexPath)).digest("hex"),
    });
    const before = snapshot();

    const membership = await membershipOf(repo.root);

    expect(membership.get("pkg")).toEqual({ sha: null, time: Number.POSITIVE_INFINITY });
    expect(snapshot()).toEqual(before);
    expect(existsSync(`${indexPath}.lock`)).toBe(false);
  });

  it("runs git log once for both maps", async () => {
    const repo = datedRepo();
    repo.commitAt(1_700_000_000, { "pkg/a.ts": "a\n" });
    const history = await openGitDocHistory(repo.root);
    if (history === undefined) throw new Error("expected an open history");
    gitCalls.args.length = 0;

    const [byPath, byDirectory] = await Promise.all([
      history.lastCommitByPath(),
      history.lastMembershipChangeByDirectory(),
    ]);
    await history.lastCommitByPath();

    expect(byPath.has("pkg/a.ts")).toBe(true);
    expect(byDirectory.has("pkg")).toBe(true);
    expect(gitCalls.args.filter((args) => args[0] === "log")).toHaveLength(1);
  });
});
