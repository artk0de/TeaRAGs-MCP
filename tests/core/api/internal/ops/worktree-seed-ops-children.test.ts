/**
 * A sub-collection's first index seeds from the sibling worktree's child of the
 * same declared name, never from the sibling's parent (bd tea-rags-mcp-fl2q.2.8).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { fixtureCollectionAlias } from "../../../__helpers__/collection-identity.js";
import { WorktreeSeedOps } from "../../../../../src/core/api/internal/ops/worktree-seed-ops.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";

const TEST_TIMEOUT = 60000;

function git(args: string[], cwd: string): void {
  execFileSync("git", args, { cwd, stdio: "pipe" });
}

describe("WorktreeSeedOps — sub-collection target", () => {
  let root: string;
  let mainCheckout: string;
  let newWorktree: string;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "worktree-seed-children-")));
    mainCheckout = join(root, "main");
    newWorktree = join(root, "new");
    mkdirSync(mainCheckout, { recursive: true });
    git(["init", "-b", "master"], mainCheckout);
    git(["config", "user.email", "test@example.com"], mainCheckout);
    git(["config", "user.name", "Test"], mainCheckout);
    writeFileSync(join(mainCheckout, "a.ts"), "export const a = 1;\n");
    git(["add", "-A"], mainCheckout);
    git(["commit", "-m", "first"], mainCheckout);
    git(["worktree", "add", "--detach", newWorktree, "HEAD"], mainCheckout);
  }, TEST_TIMEOUT);

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function entry(collectionName: string, over: Partial<CollectionEntry> = {}): CollectionEntry {
    return {
      collectionName,
      path: mainCheckout,
      name: null,
      embeddingModel: "nomic",
      embeddingDimensions: 768,
      qdrantUrl: "http://q",
      indexedAt: "2026-12-01T00:00:00Z",
      teaRagsVersion: "1.0.0",
      chunksCount: 3,
      ...over,
    };
  }

  it("takes the sibling's same-named child as the seed candidate", async () => {
    const entries = [
      entry("code_main", { name: "main" }),
      entry("code_main__tests", {
        parent: "code_main",
        childName: "tests",
        scope: { include: ["tests/**"], exclude: [] },
        description: "the tests",
        collectionType: "tests",
      }),
    ];
    const claimSource = vi.fn(async () => undefined);
    const ops = new WorktreeSeedOps({
      registry: { list: () => entries },
      qdrant: { collectionExists: vi.fn(async () => true) } as never,
      statsCache: { load: vi.fn(() => null) },
      footprintFactory: { build: vi.fn() },
      snapshotDir: join(root, "snapshots"),
      modelGuard: { ensureMatch: vi.fn(async () => undefined) },
    });

    const attempt = await ops.seed({
      targetPath: newWorktree,
      targetCollection: fixtureCollectionAlias("code_new__tests"),
      targetChildName: "tests",
      build: {
        payloadFieldKeys: [],
        envSnapshot: {},
        embeddingModel: "nomic",
        codegraphEnabled: false,
        qdrant: { embedded: false, url: "http://q" },
      },
      pending: { seededAt: "2026-12-01T00:00:00Z", languageVersions: {} },
      claimSource,
    });

    // No stats cache → the candidate is refused, which is enough to show WHICH
    // sibling was tried: the child, not its parent.
    expect(attempt.status).toBe("skipped");
    expect(attempt.rejected.map((r) => r.collectionName)).toEqual(["code_main__tests"]);
  });
});
