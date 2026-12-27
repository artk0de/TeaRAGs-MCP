/**
 * `readDiffScope` — the shared diff-scope reader (bd tea-rags-mcp-89k7k.1.1):
 * which files a working-tree change touches, their added line ranges, the
 * merge-base the change is read against, and the notices an empty read carries.
 *
 * The reader-level cases of the naming review's diff mode moved here from
 * `naming-lexicon-diff.test.ts` — merge-base semantics, the cap, whole-file
 * reads, non-production classification — so every future diff-scoped report
 * inherits their gate. A temp git repo holds the change; no index is involved.
 * `readTreeLag`, the registry-vs-tree comparison the lexicon marks its answers
 * with, is unit-tested here too.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { importGitHistory } from "../../../__helpers__/git-history-import.js";
import { copyGitRepoTemplate } from "../../../__helpers__/git-repo-template.js";
import {
  createGitWorkingTreeFixture,
  prebuildGitWorkingTreeFixture,
  type GitWorkingTreeFixture,
  type GitWorkingTreeSeedStep,
} from "../../../__helpers__/git-working-tree-fixture.js";
import { resolveWorkingTree } from "../../../../../src/core/api/internal/collection-resolver.js";
import { readDiffScope, readTreeLag } from "../../../../../src/core/api/internal/ops/diff-scope-reader.js";
import { InvalidParameterError } from "../../../../../src/core/api/public/errors.js";
import type { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/index.js";

const CHANGED = "src/git/file-reader.ts";

const ORIGINAL = `export function load(): void {
  const other: GitFileSignals = read();
  use(other);
}
`;

const CHANGED_TEXT = `export function load(): void {
  const other: GitFileSignals = read();
  use(other);
}

export function scan(): void {
  const meta: GitFileSignals = read();
  const fileSignals: GitFileSignals = read();
  const result: RunReport = run();
  use(meta, fileSignals, result);
}

export class Commit {}
`;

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

/** `<root>/repo`: `CHANGED` committed as `ORIGINAL`, then edited to `CHANGED_TEXT` and left uncommitted. */
function buildChangedRepo(root: string): string {
  const repo = join(root, "repo");
  mkdirSync(join(repo, "src/git"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, CHANGED), ORIGINAL);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  writeFileSync(join(repo, CHANGED), CHANGED_TEXT);
  return repo;
}

/** `<root>/repo`: one commit holding `file` with `content`. */
function buildOneCommitRepo(root: string, dirs: string, file: string, content: string): void {
  const repo = join(root, "repo");
  mkdirSync(join(repo, dirs), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, file), content);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
}

describe("readDiffScope", { timeout: 60_000 }, () => {
  let dir: string;
  let repo: string;

  beforeEach(() => {
    dir = copyGitRepoTemplate(
      "diff-scope-reader:changed",
      (root) => {
        buildChangedRepo(root);
      },
      { prefix: "diff-scope-reader-", refreshIndex: false },
    ).root;
    repo = join(dir, "repo");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // bd tea-rags-mcp-89k7k.1.8 (owner decision 2026-10-14): no file cap — a
  // review judges the whole change, so every changed file is read.
  it("reads every changed file — no cap, nothing skipped", async () => {
    mkdirSync(join(repo, "notes"));
    for (let i = 0; i < 201; i++) writeFileSync(join(repo, `notes/n${String(i).padStart(3, "0")}.md`), "x\n");
    const read = await readDiffScope(repo, {});
    expect(read.files).toHaveLength(202);
    expect(read.files).toContain(CHANGED);
    expect(read.addedRanges.get("notes/n200.md")).toEqual([{ start: 1, end: 1 }]);
    expect(read).not.toHaveProperty("skipped");
  });

  // bd tea-rags-mcp-lxbrr: a section asking "is this partner in the change?"
  // reads the whole change, deleted paths included — those are never scanned.
  it("touchedFiles is the whole change: every scanned file plus deletions", async () => {
    writeFileSync(join(repo, "src/gone.ts"), "export const gone = 1;\n");
    // Commit only the soon-deleted file — CHANGED stays an uncommitted edit.
    git(repo, "add", "src/gone.ts");
    git(repo, "commit", "-q", "-m", "add gone");
    rmSync(join(repo, "src/gone.ts"));
    mkdirSync(join(repo, "notes"));
    for (let i = 0; i < 201; i++) writeFileSync(join(repo, `notes/n${String(i).padStart(3, "0")}.md`), "x\n");
    const read = await readDiffScope(repo, {});
    expect(read.files).toHaveLength(202);
    expect(read.files).not.toContain("src/gone.ts");
    expect(read.touchedFiles.size).toBe(203);
    expect(read.touchedFiles.has(CHANGED)).toBe(true);
    expect(read.touchedFiles.has("src/gone.ts")).toBe(true);
    for (const relPath of read.files) expect(read.touchedFiles.has(relPath)).toBe(true);
  });

  it("addedFiles names the files the change creates: untracked, staged and committed, never a moved one", async () => {
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "clean base");
    writeFileSync(join(repo, "src/old-name.ts"), "export const one = 1;\nexport const two = 2;\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "base");
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    writeFileSync(join(repo, "src/committed.ts"), "export const c = 1;\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "new file");
    git(repo, "mv", "src/old-name.ts", "src/new-name.ts");
    writeFileSync(join(repo, "src/staged.ts"), "export const s = 1;\n");
    git(repo, "add", "src/staged.ts");
    writeFileSync(join(repo, "src/untracked.ts"), "export const u = 1;\n");
    writeFileSync(join(repo, CHANGED), "export const changed = 1;\n");

    const read = await readDiffScope(repo, { base });
    expect([...(read.addedFiles ?? [])].sort()).toEqual(["src/committed.ts", "src/staged.ts", "src/untracked.ts"]);
    expect(read.files).toContain(CHANGED);
    expect(read.renamedFrom?.get("src/new-name.ts")).toBe("src/old-name.ts");
  });

  // bd tea-rags-mcp-89k7k.1.9 dropped the zero-added-lines file first when the
  // cap bit; uncapped, a diff over 200 files reads it like any other.
  it("a diff over 200 files reads the file with zero added lines too", async () => {
    // A clean base, then a 201-file working-tree change where every z file
    // gains one line and `aaa-deletion.ts` only loses one: zero added lines.
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "base");
    for (let i = 0; i < 200; i++) {
      writeFileSync(join(repo, `src/git/z${String(i).padStart(3, "0")}.ts`), "export const Z = 1;\n");
    }
    writeFileSync(join(repo, "src/git/aaa-deletion.ts"), "export const A = 1;\nexport const B = 2;\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "files");
    for (let i = 0; i < 200; i++) {
      writeFileSync(
        join(repo, `src/git/z${String(i).padStart(3, "0")}.ts`),
        "export const Z = 1;\nexport const MORE = 2;\n",
      );
    }
    writeFileSync(join(repo, "src/git/aaa-deletion.ts"), "export const A = 1;\n");

    const read = await readDiffScope(repo, {});
    expect(read.files).toHaveLength(201);
    expect(read.files).toContain("src/git/aaa-deletion.ts");
    expect(read.addedRanges.get("src/git/aaa-deletion.ts")).toEqual([]);
    expect(read.files).toContain("src/git/z000.ts");
  });

  it("a non-production changed file is not judged, and counts as not judged", async () => {
    writeFileSync(
      join(repo, "src/git/reader.test.ts"),
      "export function t(): void {\n  const meta: GitFileSignals = read();\n  use(meta);\n}\n",
    );
    const read = await readDiffScope(repo, { files: ["src/git/reader.test.ts"] });
    expect(read.files).toContainEqual("src/git/reader.test.ts");
    expect(read.nonProduction.has("src/git/reader.test.ts")).toBe(true);
  });

  it("an untracked file is reviewed whole", async () => {
    writeFileSync(join(repo, "src/git/fresh.ts"), "// one\n// two\nexport class Commit {}\n");
    const read = await readDiffScope(repo, { files: ["src/git/fresh.ts"] });
    expect(read.files).toContainEqual("src/git/fresh.ts");
    // The untracked file is in the changed set, so its "whole" is its added-line ranges: every line.
    expect(read.wholeFiles).toBe(0);
    expect(read.addedRanges.get("src/git/fresh.ts")).toEqual([{ start: 1, end: 3 }]);
  });

  // bd tea-rags-mcp-9f0yn.10: a build copy left untracked in the tree (`build-v1/`) was swept into a
  // `files`-less review — 8.5M chars. Untracked paths the ingest admission rule rejects are not the change.
  it("an untracked file outside the indexed source set is not reviewed when no `files` are listed, and a notice says so", async () => {
    mkdirSync(join(repo, "build-v1/git"), { recursive: true });
    writeFileSync(join(repo, "build-v1/git/file-reader.js"), "export function load() {}\n");
    writeFileSync(join(repo, "src/git/fresh.ts"), "export class Commit {}\n");
    const admitsUntracked = (relPath: string): boolean => !relPath.startsWith("build-v1/");
    const read = await readDiffScope(repo, { admitsUntracked });
    expect(read.files).toEqual([CHANGED, "src/git/fresh.ts"]);
    expect(read.changedFiles).toBe(2);
    expect([...read.touchedFiles]).not.toContain("build-v1/git/file-reader.js");
    expect(read.notices.join("\n")).toMatch(/1 untracked file outside the indexed source set was not reviewed/);
  });

  it("with `files` listed, an unlisted untracked file outside the indexed source set is no part of the change", async () => {
    mkdirSync(join(repo, "build-v1/git"), { recursive: true });
    writeFileSync(join(repo, "build-v1/git/file-reader.js"), "export function load() {}\n");
    writeFileSync(join(repo, "src/git/fresh.ts"), "export class Commit {}\n");
    const admitsUntracked = (relPath: string): boolean => !relPath.startsWith("build-v1/");
    const read = await readDiffScope(repo, { files: [CHANGED], admitsUntracked });
    expect(read.files).toEqual([CHANGED]);
    expect([...read.touchedFiles]).toContain("src/git/fresh.ts");
    expect([...read.touchedFiles]).not.toContain("build-v1/git/file-reader.js");
    expect(read.notices).toEqual([]);
  });

  it("a listed untracked file is reviewed whatever the indexed source set admits", async () => {
    mkdirSync(join(repo, "build-v1/git"), { recursive: true });
    writeFileSync(join(repo, "build-v1/git/file-reader.js"), "export function load() {}\n");
    const read = await readDiffScope(repo, { files: ["build-v1/git/file-reader.js"], admitsUntracked: () => false });
    expect(read.files).toEqual(["build-v1/git/file-reader.js"]);
    expect(read.addedRanges.get("build-v1/git/file-reader.js")).toEqual([{ start: 1, end: 1 }]);
  });

  it("`files` with no diff against the base reviews every declaration they hold, and says so", async () => {
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "committed");
    const read = await readDiffScope(repo, { files: [CHANGED] });
    expect(read.wholeFiles).toBe(1);
    expect(read.changedFiles).toBe(0);
    expect(read.addedRanges.get(CHANGED)).toEqual([{ start: 1, end: Number.MAX_SAFE_INTEGER }]);
  });

  it("diff mode needs the project's working tree", async () => {
    await expect(readDiffScope(undefined, {})).rejects.toBeInstanceOf(InvalidParameterError);
  });

  // bd tea-rags-mcp-y33ee: a base branch that moved on flooded the review with files only the base changed.
  describe("a base branch that moved on since the branch left it", () => {
    const SHARED = "src/git/shared.ts";
    let forkPoint: string;

    beforeEach(() => {
      // The outer repository taken further, built once and copied in its place.
      rmSync(dir, { recursive: true, force: true });
      const copy = copyGitRepoTemplate(
        "diff-scope-reader:moved-base",
        (root) => {
          const built = join(root, "repo");
          mkdirSync(built);
          // The fork point carries `shared.ts`; the branch commits its change; main then rewrites `shared.ts`.
          // ONE fast-import instead of ~17 init/add/commit/checkout spawns (bd tea-rags-mcp-1r3e5).
          const t = { name: "t", email: "t@x" };
          const now = new Date();
          return importGitHistory(
            built,
            [
              { message: "init", author: t, authorDate: now, writes: { [CHANGED]: ORIGINAL } },
              {
                label: "fork",
                message: "shared",
                author: t,
                authorDate: now,
                writes: { [SHARED]: "export class Commit {}\n" },
              },
              { branch: "feat", message: "feat", author: t, authorDate: now, writes: { [CHANGED]: CHANGED_TEXT } },
              {
                message: "main moves on",
                author: t,
                authorDate: now,
                writes: { [SHARED]: "export class Kommit {}\n" },
              },
            ],
            { checkout: "feat" },
          ).fork;
        },
        { prefix: "diff-scope-reader-", refreshIndex: false },
      );
      dir = copy.root;
      repo = join(dir, "repo");
      forkPoint = copy.meta;
    });

    it("reviews what the branch changed since its merge-base with the base, and reports that commit", async () => {
      const read = await readDiffScope(repo, { base: "main" });
      expect(read.base).toBe("main");
      expect(read.mergeBase).toBe(forkPoint);
      expect(read.changedFiles).toBe(1);
      expect(new Set(read.files)).toEqual(new Set([CHANGED]));
    });

    it("a base HEAD descends from is compared as given", async () => {
      const read = await readDiffScope(repo, { base: forkPoint });
      expect(read.mergeBase).toBe(forkPoint);
      expect(read.changedFiles).toBe(1);
    });

    it("a base HEAD shares no history with is a parameter error saying there is no merge-base", async () => {
      const emptyTree = git(repo, "hash-object", "-t", "tree", "/dev/null").trim();
      const orphan = git(repo, "commit-tree", emptyTree, "-m", "orphan").trim();
      const call = readDiffScope(repo, { base: orphan });
      await expect(call).rejects.toBeInstanceOf(InvalidParameterError);
      await expect(call).rejects.toThrow(/no merge-base/);
    });

    it("an unknown base is a parameter error", async () => {
      await expect(readDiffScope(repo, { base: "no-such-branch" })).rejects.toBeInstanceOf(InvalidParameterError);
    });
  });

  it("the default base is HEAD itself: its merge-base is HEAD's commit", async () => {
    const read = await readDiffScope(repo, {});
    expect(read.mergeBase).toBe(git(repo, "rev-parse", "HEAD").trim());
    expect(read.changedFiles).toBe(1);
    expect(read.wholeFiles).toBe(0);
  });

  // Lexicon friction F1: a project alias resolves to the MAIN checkout, so a change made in a
  // linked worktree was reviewed as `changedFiles: 0` — success-shaped and blind.
  it("an empty diff says what it could not see — never a bare changedFiles: 0", async () => {
    git(repo, "commit", "-q", "-am", "change");
    const tree = join(dir, "wt");
    git(repo, "worktree", "add", "-q", "-b", "feature", tree);
    writeFileSync(
      join(tree, "src/git/extra.ts"),
      "export function more(): void {\n  const blob: GitFileSignals = read();\n  use(blob);\n}\n",
    );
    const read = await readDiffScope(realpathSync(repo), {});
    expect(read.changedFiles).toBe(0);
    const notice = read.notices.find((n) => n.startsWith("no changes"));
    expect(notice).toBeDefined();
    expect(notice).toContain("changes.base");
    expect(notice).toContain("path");
    expect(notice).toContain(realpathSync(tree));
  });
});

describe("resolveWorkingTree — the tree a review reads", () => {
  let dir: string;
  let repo: string;

  beforeEach(() => {
    dir = copyGitRepoTemplate(
      "diff-scope-reader:tree",
      (root) => {
        buildOneCommitRepo(root, "src/git", "src/git/base.ts", "export const base = 1;\n");
      },
      { prefix: "diff-scope-reader-tree-", refreshIndex: false },
    ).root;
    repo = join(dir, "repo");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A linked worktree of `repo` carrying an uncommitted change, at its realpath. */
  function addWorkTree(): string {
    const tree = join(dir, "wt");
    git(repo, "worktree", "add", "-q", "-b", "feature", tree);
    writeFileSync(
      join(tree, "src/git/extra.ts"),
      "export function more(): void {\n  const blob: GitFileSignals = read();\n  use(blob);\n}\n",
    );
    return realpathSync(tree);
  }

  /** Project `p` and collection `c` both name the index registered at `repo`, the main checkout. */
  const registryOfRepo = (): CollectionRegistry =>
    ({
      findByName: (name: string) => (name === "p" ? { name: "p", collectionName: "c", path: repo } : null),
      get: (collectionName: string) => (collectionName === "c" ? { name: "p", collectionName: "c", path: repo } : null),
      list: () => [{ name: "p", collectionName: "c", path: repo }],
    }) as unknown as CollectionRegistry;

  it("an alias with a path reviews that linked worktree against the project's evidence", () => {
    const tree = addWorkTree();
    expect(resolveWorkingTree(registryOfRepo(), { project: "p", path: tree }).root).toBe(tree);
  });

  it("refuses a tree of another repository: its change is no diff of this project", () => {
    const other = join(dir, "other");
    mkdirSync(other);
    git(other, "init", "-q", "-b", "main");
    expect(() => resolveWorkingTree(registryOfRepo(), { project: "p", path: other }).root).toThrow(
      InvalidParameterError,
    );
  });

  it("a collection with a path reviews the path's tree: the collection addresses only the index", () => {
    const tree = addWorkTree();
    expect(resolveWorkingTree(registryOfRepo(), { collection: "c", path: tree }).root).toBe(tree);
  });
});

describe("readTreeLag", () => {
  let dir: string;
  let repo: string;

  beforeEach(() => {
    dir = copyGitRepoTemplate(
      "diff-scope-reader:lag",
      (root) => {
        buildOneCommitRepo(root, ".", "x.ts", "export const x = 1;\n");
      },
      { prefix: "diff-scope-reader-lag-", refreshIndex: false },
    ).root;
    repo = join(dir, "repo");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const registryAt = (entry: unknown): CollectionRegistry => ({ get: () => entry }) as unknown as CollectionRegistry;
  const headCommit = () => git(repo, "rev-parse", "HEAD").trim();

  it("an entry with no indexed commit is no lag", () => {
    expect(readTreeLag(registryAt({}), "c", repo)).toBeUndefined();
  });

  it("an index at the tree's HEAD is no lag", () => {
    expect(readTreeLag(registryAt({ git: { indexedCommit: headCommit() } }), "c", repo)).toBeUndefined();
  });

  it("an index built at another commit than the tree's HEAD is the lagging pair", () => {
    expect(readTreeLag(registryAt({ git: { indexedCommit: "0".repeat(40) } }), "c", repo)).toEqual({
      indexedCommit: "0".repeat(40),
      treeCommit: headCommit(),
    });
  });
});

// Live P2-2 (bd tea-rags-mcp-xi2r9): a project registered at a SUBDIRECTORY of
// its repository. Git answers from the toplevel in toplevel-relative paths; the
// review names files relative to the project root, as the index does, and a
// sibling directory's change is not part of this project's change.
describe("readDiffScope / readTreeLag — a project registered at a repository subdirectory", { timeout: 60_000 }, () => {
  let fixture: GitWorkingTreeFixture;
  let sub: string;

  const SEED = [
    {
      commit: {
        "sub/a.ts": "export const a = 1;\n",
        "sub/c.ts": "export const c = 1;\n",
        "sibling/b.ts": "export const b = 1;\n",
      },
    },
  ] satisfies readonly GitWorkingTreeSeedStep[];

  // Pay the git template recipe here, not inside the first test's 30 s beforeEach budget (bd 723i6).
  beforeAll(() => {
    prebuildGitWorkingTreeFixture(SEED);
  });

  beforeEach(() => {
    fixture = createGitWorkingTreeFixture(SEED);
    sub = join(fixture.mainRoot, "sub");
    writeFileSync(join(sub, "a.ts"), "export const a = 1;\nexport const a2 = 2;\n");
    writeFileSync(join(sub, "new.ts"), "export const n = 1;\nexport const m = 2;\n");
    writeFileSync(join(fixture.mainRoot, "sibling/b.ts"), "export const b = 2;\n");
    writeFileSync(join(fixture.mainRoot, "sibling/new.ts"), "export const s = 1;\n");
  });

  afterEach(() => {
    fixture.cleanup();
  });

  it("reviews the project's changed files, root-relative, and excludes a sibling directory's change", async () => {
    const read = await readDiffScope(sub, {});
    expect(read.files).toEqual(["a.ts", "new.ts"]);
    expect(read.changedFiles).toBe(2);
    expect(read.notices).toEqual([]);
    expect(read.addedRanges.get("a.ts")).toEqual([{ start: 2, end: 2 }]);
    expect(read.addedRanges.get("new.ts")).toEqual([{ start: 1, end: 2 }]);
  });

  it("listed root-relative files read their added lines, and an unchanged one is read whole", async () => {
    const read = await readDiffScope(sub, { files: ["a.ts", "c.ts"] });
    expect(read.changedFiles).toBe(1);
    expect(read.wholeFiles).toBe(1);
    expect(read.addedRanges.get("a.ts")).toEqual([{ start: 2, end: 2 }]);
    expect(read.addedRanges.get("c.ts")).toEqual([{ start: 1, end: Number.MAX_SAFE_INTEGER }]);
  });

  it("reads the tree's HEAD at the git toplevel for the lag", () => {
    const registry = { get: () => ({ git: { indexedCommit: "0".repeat(40) } }) } as unknown as CollectionRegistry;
    expect(readTreeLag(registry, "c", sub)).toEqual({
      indexedCommit: "0".repeat(40),
      treeCommit: fixture.git(fixture.mainRoot, "rev-parse", "HEAD").trim(),
    });
  });
});
