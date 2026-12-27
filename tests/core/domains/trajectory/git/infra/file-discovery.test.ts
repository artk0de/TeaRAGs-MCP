/**
 * File-phase single-discovery (bd tea-rags-mcp-j4lm9).
 *
 * Correctness pin: per-file FileChurnData sliced from the ONE run-scoped
 * repo-wide numstat discovery must DEEP-EQUAL the legacy per-batch
 * `git log HEAD --numstat -- <paths>` path (buildFileSignalsForPaths) on a
 * real multi-commit fixture repo — all fields: commits list (sha, author,
 * email, timestamp, body, parents — the bugfix-classification inputs), churn
 * counts, and Map/commit ordering.
 *
 * Spawn pin: a streaming run of N file batches used to spawn N full-history
 * numstat logs; with the discovery it spawns exactly ONE — now the
 * numstat-PRESERVING reader (`readCommitFileNumstat` → `git log --since … --numstat`,
 * the store-backed FileChurnDiscovery), not the legacy `git log HEAD --numstat`.
 * Counted through a real PATH shim wrapping the git binary — no child_process
 * mocks here. Each provider test gets an isolated file-churn store dir so the
 * discovery is always COLD (a persisted snapshot would make a repeat run an
 * exact-HEAD hit that spawns zero logs).
 *
 * Real-git fixture pattern follows tests/core/adapters/vcs/git/git-cli/client-catfile.test.ts
 * (gitIn temp-dir guard; the worktree-head-guard globalSetup is the backstop).
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { importGitHistory } from "../../../../__helpers__/git-history-import.js";
import { GitCliAdapter } from "../../../../../../src/core/adapters/vcs/git/git-cli/adapter.js";
import type * as GitExecutableModule from "../../../../../../src/core/adapters/vcs/git/git-executable.js";
import type { FileChurnData } from "../../../../../../src/core/adapters/vcs/types.js";
import {
  buildFileSignalDiscovery,
  buildFileSignalsForPaths,
  sliceFileSignalsByPaths,
} from "../../../../../../src/core/domains/trajectory/git/infra/file-reader.js";
import { GitEnrichmentProvider } from "../../../../../../src/core/domains/trajectory/git/provider.js";

// The spawn counter is a PATH shim, so pin the PATH executable — otherwise the
// client resolves Apple's /usr/bin/git and bypasses the shim entirely.
vi.mock("../../../../../../src/core/adapters/vcs/git/git-executable.js", async (importOriginal) => ({
  ...(await importOriginal<typeof GitExecutableModule>()),
  resolveGitExecutable: () => "git",
}));

const TMP_BASE = realpathSync(tmpdir());

// The real-git provider tests here spawn many git subprocesses; under the full
// parallel suite (compounded by the machine-wide EDR git-spawn throttle) the 5s
// default is too tight — the same rationale as the 30s beforeAll hook timeouts.
vi.setConfig({ testTimeout: 30000 });

/**
 * Multi-commit fixture: linear history + a fix/ branch merged with --no-ff
 * (exercises parents/body — the merge-branch bugfix-classification inputs)
 * + a multi-file commit (one CommitInfo shared across two numstat rows).
 */
function buildFixtureRepo(tmp: string): void {
  if (!resolve(tmp).startsWith(TMP_BASE + sep)) {
    throw new Error(`file-discovery.test: refusing import in non-temp cwd: ${tmp}`);
  }
  // ONE fast-import instead of ~16 add/commit spawns (bd tea-rags-mcp-1r3e5):
  // the same authors (committer = author), dates, messages, trees, the
  // fix/bug-1 branch and its --no-ff merge into main.
  const alice = { name: "Alice", email: "alice@x" };
  const bob = { name: "Bob", email: "bob@x" };
  const carol = { name: "Carol", email: "carol@x" };
  const aFixed = "const a = 42;\nconst aa = 2;\nconst aaa = 3;\n";
  const notes = "# notes\n\nline\nline\n";
  importGitHistory(
    tmp,
    [
      {
        message: "feat: init a and b",
        author: alice,
        authorDate: "2026-01-01T00:00:00Z",
        writes: { "a.ts": "const a = 1;\nconst aa = 2;\nconst aaa = 3;\n", "b.ts": "const b = 1;\nconst bb = 2;\n" },
      },
      {
        label: "tweak",
        message: "improve: b tweak",
        author: bob,
        authorDate: "2026-01-01T01:00:00Z",
        writes: { "b.ts": "const b = 10;\nconst bb = 2;\nconst bbb = 3;\n" },
      },
      {
        branch: "fix/bug-1",
        from: "tweak",
        message: "fix: bug in a",
        author: carol,
        authorDate: "2026-01-01T02:00:00Z",
        writes: { "a.ts": aFixed },
      },
      {
        label: "docs",
        branch: "fix/bug-1",
        message: "docs: notes",
        author: carol,
        authorDate: "2026-01-01T03:00:00Z",
        writes: { "c.md": notes },
      },
      {
        message: "feat: d",
        author: alice,
        authorDate: "2026-01-01T04:00:00Z",
        writes: { "d.ts": "export const d = 1;\n" },
      },
      {
        message: "Merge branch 'fix/bug-1'",
        merge: ["docs"],
        author: alice,
        authorDate: "2026-01-01T05:00:00Z",
        writes: { "a.ts": aFixed, "c.md": notes },
      },
      {
        message: "improve: sweep a and d",
        author: bob,
        authorDate: "2026-01-01T06:00:00Z",
        writes: { "a.ts": "const a = 42;\nconst aa = 20;\nconst aaa = 3;\n", "d.ts": "export const d = 100;\n" },
      },
    ],
    { config: { "user.email": "t@example.com", "user.name": "Test" } },
  );
}

/** The batch shapes a streaming run would produce (incl. a never-committed path). */
const BATCHES: string[][] = [["a.ts", "b.ts"], ["c.md", "missing.ts"], ["d.ts"]];

/** Point the run-scoped stores (file-churn / blame) at a fresh temp dir so each
 *  provider test is COLD and independent — a persisted file-churn snapshot would
 *  turn a repeat run into an exact-HEAD store hit that spawns zero numstat logs. */
function isolateStoreDir(): { restore: () => void } {
  const prev = process.env.TEA_RAGS_DATA_DIR;
  const dir = mkdtempSync(join(TMP_BASE, "git-fd-store-"));
  process.env.TEA_RAGS_DATA_DIR = dir;
  return {
    restore: () => {
      if (dir.startsWith(TMP_BASE + sep)) rmSync(dir, { recursive: true, force: true });
      process.env.TEA_RAGS_DATA_DIR = prev;
    },
  };
}

// ─── sliceFileSignalsByPaths (pure) ──────────────────────────────────────────

describe("sliceFileSignalsByPaths", () => {
  const entry = (linesAdded: number): FileChurnData => ({ commits: [], linesAdded, linesDeleted: 0 });

  it("returns only the requested paths, preserving the discovery's objects by reference", () => {
    const a = entry(1);
    const b = entry(2);
    const discovery = new Map([
      ["a.ts", a],
      ["b.ts", b],
    ]);

    const sliced = sliceFileSignalsByPaths(discovery, ["b.ts"]);

    expect(sliced.size).toBe(1);
    expect(sliced.get("b.ts")).toBe(b);
  });

  it("omits paths absent from the discovery (matches a pathspec log returning no rows)", () => {
    const discovery = new Map([["a.ts", entry(1)]]);
    const sliced = sliceFileSignalsByPaths(discovery, ["a.ts", "missing.ts"]);
    expect([...sliced.keys()]).toEqual(["a.ts"]);
  });

  it("returns an empty map for an empty path list", () => {
    const discovery = new Map([["a.ts", entry(1)]]);
    expect(sliceFileSignalsByPaths(discovery, []).size).toBe(0);
  });
});

// ─── Equivalence pin (real git fixture) ──────────────────────────────────────

describe("file-phase single-discovery equivalence (real git)", () => {
  let tmp: string;

  let store: { restore: () => void };

  beforeAll(() => {
    tmp = mkdtempSync(join(TMP_BASE, "git-fd-"));
    buildFixtureRepo(tmp);
  }, 30000); // ~16 git spawns; 10s default hook timeout is too tight under CI contention (matches blame-cache/churn-walk fixtures)
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });
  beforeEach(() => {
    store = isolateStoreDir();
    // The provider reads a 12-month window back from today; the fixture's commits
    // are dated 2026-01-01 and would leave it. Date only: git needs real timers.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-02-01T00:00:00Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
    store.restore();
  });

  it("sliced discovery DEEP-EQUALS the legacy per-batch pathspec log for every batch", async () => {
    const discovery = await buildFileSignalDiscovery(new GitCliAdapter(tmp));

    // Guard against a trivially-empty false-green: the fixture history must
    // actually be present in the discovery with the expected commit counts.
    expect(discovery.get("a.ts")?.commits).toHaveLength(3); // init, fix, sweep
    expect(discovery.get("b.ts")?.commits).toHaveLength(2); // init, tweak
    expect(discovery.get("c.md")?.commits).toHaveLength(1); // docs
    expect(discovery.get("d.ts")?.commits).toHaveLength(2); // feat, sweep

    for (const batch of BATCHES) {
      const legacy = await buildFileSignalsForPaths(new GitCliAdapter(tmp), batch);
      const sliced = sliceFileSignalsByPaths(discovery, batch);
      // Deep equality over EVERY FileChurnData field: commits (sha, author,
      // authorEmail, timestamp, body, parents), linesAdded, linesDeleted —
      // and Map iteration / commit ordering.
      expect(sliced).toEqual(legacy);
    }
  });

  it("commit metadata carried by the discovery covers bugfix-classification inputs", async () => {
    const discovery = await buildFileSignalDiscovery(new GitCliAdapter(tmp));
    const aFix = discovery.get("a.ts")?.commits.find((c) => c.body.startsWith("fix: bug in a"));
    expect(aFix).toBeDefined();
    expect(aFix?.author).toBe("Carol");
    expect(aFix?.authorEmail).toBe("carol@x");
    expect(aFix?.parents).toHaveLength(1);
    expect(aFix?.timestamp).toBe(Date.parse("2026-01-01T02:00:00Z") / 1000);
  });

  it("provider streamFileBatch (sliced route) matches the legacy per-batch result per batch", async () => {
    const provider = new GitEnrichmentProvider();
    for (const batch of BATCHES) {
      const legacy = await buildFileSignalsForPaths(new GitCliAdapter(tmp), batch);
      const viaProvider = await provider.streamFileBatch(tmp, batch);
      expect(viaProvider).toEqual(legacy);
    }
  });
});

// ─── Spawn-count pin (PATH shim over real git) ───────────────────────────────

describe("file-phase single-discovery spawn counts (PATH shim)", () => {
  let tmp: string;
  let shimDir: string;
  let spawnLog: string;
  let originalPath: string | undefined;

  const loggedSpawns = (): string[] => {
    try {
      return readFileSync(spawnLog, "utf8")
        .split("\n")
        .filter((l) => l.trim().length > 0);
    } catch {
      return [];
    }
  };
  const countPrefix = (prefix: string): number => loggedSpawns().filter((l) => l.startsWith(prefix)).length;
  const resetLog = (): void => {
    writeFileSync(spawnLog, "");
  };

  beforeAll(() => {
    tmp = mkdtempSync(join(TMP_BASE, "git-fd-spawn-"));
    buildFixtureRepo(tmp); // built BEFORE the shim goes on PATH — setup spawns are not counted

    const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    shimDir = mkdtempSync(join(TMP_BASE, "git-shim-"));
    spawnLog = join(shimDir, "spawns.log");
    writeFileSync(spawnLog, "");
    const shim = `#!/bin/sh\nprintf '%s\\n' "$*" >> "${spawnLog}"\nexec "${realGit}" "$@"\n`;
    mkdirSync(join(shimDir, "bin"));
    writeFileSync(join(shimDir, "bin", "git"), shim);
    chmodSync(join(shimDir, "bin", "git"), 0o755);

    originalPath = process.env.PATH;
    process.env.PATH = `${join(shimDir, "bin")}:${originalPath ?? ""}`;
  }, 30000); // ~16 git spawns + shim setup; 10s default hook timeout is too tight under CI contention
  afterAll(() => {
    process.env.PATH = originalPath;
    rmSync(tmp, { recursive: true, force: true });
    rmSync(shimDir, { recursive: true, force: true });
  });

  // Isolated store per test → each provider run is COLD (a warm snapshot from a
  // prior test would make the discovery an exact-HEAD hit and spawn zero logs).
  let store: { restore: () => void };
  beforeEach(() => {
    store = isolateStoreDir();
  });
  afterEach(() => {
    store.restore();
  });

  it("legacy path spawns one full-history numstat log PER BATCH", async () => {
    resetLog();
    for (const batch of BATCHES) {
      await buildFileSignalsForPaths(new GitCliAdapter(tmp), batch);
    }
    expect(countPrefix("log HEAD --numstat")).toBe(BATCHES.length);
  });

  it("discovery path spawns exactly ONE numstat log for the whole run", async () => {
    resetLog();
    const provider = new GitEnrichmentProvider();
    for (const batch of BATCHES) {
      await provider.streamFileBatch(tmp, batch);
    }
    // ONE repo-wide discovery (the numstat-preserving `git log --since … --numstat`
    // read) replaces the per-batch full-history walks. The legacy `git log HEAD
    // --numstat` shape is no longer used by the streaming path.
    expect(countPrefix("log --since")).toBe(1);
    expect(countPrefix("log HEAD --numstat")).toBe(0);
    // Blame stays per-file, untouched by the discovery: a.ts, b.ts, c.md, d.ts.
    expect(countPrefix("blame")).toBe(4);
  });

  it("CONCURRENT batches (streaming fire-and-forget) still spawn exactly ONE numstat log — single-flight", async () => {
    // The real coordinator calls FilePhase.onBatch per embedding batch WITHOUT
    // awaiting (fire-and-forget), so N streamFileBatch land in flight before the
    // first repo-wide discovery resolves. If getRunDiscovery memoizes the RESULT
    // (not the in-flight PROMISE), every racing batch sees fileDiscovery=null and
    // spawns its OWN full-history `git log --numstat` (~1GB each on a monolith)
    // → the 3-5GB OOM storm. Promise-memoized discovery must collapse them to one.
    resetLog();
    const provider = new GitEnrichmentProvider();
    await Promise.all(BATCHES.map(async (batch) => provider.streamFileBatch(tmp, batch)));
    // Single-flight collapses the racing batches to ONE repo-wide numstat read.
    expect(countPrefix("log --since")).toBe(1);
  });
});
