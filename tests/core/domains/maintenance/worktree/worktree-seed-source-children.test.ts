/**
 * Worktree seed candidates with sub-collection children registered (bd
 * tea-rags-mcp-fl2q.2.3). A top-level target seeds from sibling parents only;
 * a child target seeds from the siblings' child of the same declared name.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import { findWorktreeSeedCandidates } from "../../../../../src/core/domains/maintenance/worktree/worktree-seed-source.js";

const TEST_TIMEOUT = 60000;

function git(args: string[], cwd: string): void {
  execFileSync("git", args, { cwd, stdio: "pipe" });
}

function entry(
  collectionName: string,
  path: string,
  indexedAt: string,
  child?: { parent: string; childName: string },
): CollectionEntry {
  return {
    collectionName,
    path,
    name: null,
    embeddingModel: "nomic",
    embeddingDimensions: 768,
    qdrantUrl: "http://127.0.0.1:6333",
    indexedAt,
    teaRagsVersion: "1.52.0",
    chunksCount: 10,
    ...(child ?? {}),
  };
}

describe("findWorktreeSeedCandidates with child entries", () => {
  let root: string;
  let mainCheckout: string;
  let olderWorktree: string;
  let newWorktree: string;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "worktree-seed-children-")));
    mainCheckout = join(root, "main");
    olderWorktree = join(root, "older");
    newWorktree = join(root, "new");
    mkdirSync(mainCheckout, { recursive: true });
    git(["init", "-b", "master"], mainCheckout);
    git(["config", "user.email", "test@example.com"], mainCheckout);
    git(["config", "user.name", "Test"], mainCheckout);
    writeFileSync(join(mainCheckout, "a.ts"), "export const a = 1;\n");
    git(["add", "-A"], mainCheckout);
    git(["commit", "-m", "first"], mainCheckout);
    git(["worktree", "add", "--detach", olderWorktree, "HEAD"], mainCheckout);
    git(["worktree", "add", "--detach", newWorktree, "HEAD"], mainCheckout);
  }, TEST_TIMEOUT);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function registry(): { list: () => CollectionEntry[] } {
    const entries = [
      entry("code_main__docs", mainCheckout, "2026-09-10T00:00:00Z", { parent: "code_main", childName: "docs" }),
      entry("code_main", mainCheckout, "2026-09-10T00:00:00Z"),
      entry("code_main__tests", mainCheckout, "2026-09-11T00:00:00Z", { parent: "code_main", childName: "tests" }),
      entry("code_older", olderWorktree, "2026-08-01T00:00:00Z"),
      entry("code_older__docs", olderWorktree, "2026-08-02T00:00:00Z", { parent: "code_older", childName: "docs" }),
      entry("code_new__docs", newWorktree, "2026-09-12T00:00:00Z", { parent: "code_new", childName: "docs" }),
    ];
    return { list: () => entries };
  }

  it("a top-level target is offered sibling parents only, never their children", () => {
    const candidates = findWorktreeSeedCandidates(registry(), { path: newWorktree, collectionName: "code_new" });
    expect(candidates.map((c) => c.collectionName)).toEqual(["code_main", "code_older"]);
  });

  it("a child target is offered the siblings' children of the same childName, newest first", () => {
    const candidates = findWorktreeSeedCandidates(registry(), {
      path: newWorktree,
      collectionName: "code_new__docs",
      childName: "docs",
    });
    expect(candidates.map((c) => c.collectionName)).toEqual(["code_main__docs", "code_older__docs"]);
  });

  it("a child target with no same-named sibling child is offered nothing", () => {
    const candidates = findWorktreeSeedCandidates(registry(), {
      path: newWorktree,
      collectionName: "code_new__config",
      childName: "config",
    });
    expect(candidates).toEqual([]);
  });
});
