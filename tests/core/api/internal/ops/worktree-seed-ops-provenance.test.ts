/**
 * A worktree index is the same kind of thing however it was born (bd
 * tea-rags-mcp-qc6y6): a first index SEEDED from a sibling worktree is stamped
 * with worktree provenance like a `worktree create` clone, so `worktree list`
 * and `worktree remove` — and the cleanup hook sweeping through them — cover it.
 * The main checkout is no worktree and never gets the stamp.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { WorktreeSeedOps } from "../../../../../src/core/api/internal/ops/worktree-seed-ops.js";
import type { WorktreeSeedSourceRef } from "../../../../../src/core/contracts/types/worktree.js";
import { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/collection-registry.js";
import { seededWorktreeName } from "../../../../../src/core/domains/maintenance/worktree/worktree-seed-source.js";

const TEST_TIMEOUT = 60000;

function git(args: string[], cwd: string): void {
  execFileSync("git", args, { cwd, stdio: "pipe" });
}

describe("worktree provenance of a seeded index", () => {
  let root: string;
  let mainCheckout: string;
  let linkedWorktree: string;
  let plainDir: string;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "worktree-seed-provenance-")));
    mainCheckout = join(root, "main");
    linkedWorktree = join(root, "feature-x");
    plainDir = join(root, "plain");
    mkdirSync(mainCheckout, { recursive: true });
    mkdirSync(plainDir, { recursive: true });
    git(["init", "-b", "master"], mainCheckout);
    git(["config", "user.email", "test@example.com"], mainCheckout);
    git(["config", "user.name", "Test"], mainCheckout);
    writeFileSync(join(mainCheckout, "a.ts"), "export const a = 1;\n");
    git(["add", "-A"], mainCheckout);
    git(["commit", "-m", "first"], mainCheckout);
    git(["worktree", "add", "--detach", linkedWorktree, "HEAD"], mainCheckout);
  }, TEST_TIMEOUT);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  describe("seededWorktreeName", () => {
    it("names a linked worktree by its directory, the way a clone's worktree name reads", () => {
      expect(seededWorktreeName(linkedWorktree)).toBe("feature-x");
    });

    it("answers undefined for the main checkout — its .git is the common dir, it is no worktree", () => {
      expect(seededWorktreeName(mainCheckout)).toBeUndefined();
    });

    it("answers undefined for a directory outside any repository", () => {
      expect(seededWorktreeName(plainDir)).toBeUndefined();
    });
  });

  describe("WorktreeSeedOps#recordWorktreeProvenance", () => {
    let dataDir: string;
    let registry: CollectionRegistry;

    const source = (collectionName: string, path: string): WorktreeSeedSourceRef => ({
      collectionName,
      project: null,
      path,
    });

    function recordEntry(collectionName: string, path: string): void {
      registry.record({
        collectionName,
        path,
        embeddingModel: "nomic",
        embeddingDimensions: 768,
        qdrantUrl: "http://q",
        indexedAt: "2026-12-01T00:00:00Z",
        teaRagsVersion: "1.0.0",
        chunksCount: 3,
      });
    }

    function ops(): WorktreeSeedOps {
      return new WorktreeSeedOps({
        registry,
        qdrant: { collectionExists: vi.fn(async () => true) } as never,
        statsCache: { load: vi.fn(() => null) },
        footprintFactory: { build: vi.fn() },
        snapshotDir: join(dataDir, "snapshots"),
      });
    }

    beforeEach(() => {
      dataDir = mkdtempSync(join(tmpdir(), "worktree-seed-provenance-data-"));
      registry = new CollectionRegistry(dataDir);
      recordEntry("code_main", mainCheckout);
    });

    afterEach(() => {
      rmSync(dataDir, { recursive: true, force: true });
    });

    it("stamps a seeded linked worktree as a worktree of the sibling it was seeded from", () => {
      recordEntry("code_wt", linkedWorktree);

      ops().recordWorktreeProvenance({
        targetPath: linkedWorktree,
        targetCollection: "code_wt",
        source: source("code_main", mainCheckout),
      });

      expect(registry.get("code_wt")).toMatchObject({ worktreeOf: "code_main", worktreeName: "feature-x" });
      expect(registry.findWorktree("feature-x")?.collectionName).toBe("code_wt");
      expect(registry.listWorktrees().map((e) => e.collectionName)).toEqual(["code_wt"]);
    });

    it("never stamps the main checkout seeded from a sibling worktree", () => {
      recordEntry("code_wt", linkedWorktree);

      ops().recordWorktreeProvenance({
        targetPath: mainCheckout,
        targetCollection: "code_main",
        source: source("code_wt", linkedWorktree),
      });

      expect(registry.get("code_main")).not.toHaveProperty("worktreeOf");
      expect(registry.listWorktrees()).toEqual([]);
    });

    it("leaves the entry unstamped when another worktree index already holds that name", () => {
      recordEntry("code_other", join(root, "elsewhere", "feature-x"));
      registry.setWorktreeProvenance("code_other", "code_unrelated", "feature-x");
      recordEntry("code_wt", linkedWorktree);

      ops().recordWorktreeProvenance({
        targetPath: linkedWorktree,
        targetCollection: "code_wt",
        source: source("code_main", mainCheckout),
      });

      expect(registry.get("code_wt")).not.toHaveProperty("worktreeOf");
      expect(registry.findWorktree("feature-x")?.collectionName).toBe("code_other");
    });

    it("is a no-op when the seeded collection has no registry entry", () => {
      expect(() => {
        ops().recordWorktreeProvenance({
          targetPath: linkedWorktree,
          targetCollection: "code_wt",
          source: source("code_main", mainCheckout),
        });
      }).not.toThrow();
      expect(registry.listWorktrees()).toEqual([]);
    });
  });
});
