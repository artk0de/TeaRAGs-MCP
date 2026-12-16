/**
 * Path resolution with sub-collection children registered (bd
 * tea-rags-mcp-fl2q.2.3). A child shares its parent's `path`; a path request
 * addresses the parent, never ties with its children.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  createGitWorkingTreeFixture,
  prebuildGitWorkingTreeFixture,
  type GitWorkingTreeFixture,
} from "../../__helpers__/git-working-tree-fixture.js";
import { resolveCollection, resolveWorkingTree } from "../../../../src/core/api/internal/collection-resolver.js";
import type { RecordEntryInput } from "../../../../src/core/contracts/types/registry.js";
import { CollectionRegistry } from "../../../../src/core/domains/maintenance/registry/index.js";

describe("collection resolver with child entries", { timeout: 60_000 }, () => {
  let fixture: GitWorkingTreeFixture;
  let registryDir: string;
  let registry: CollectionRegistry;

  beforeAll(() => {
    prebuildGitWorkingTreeFixture();
  });

  beforeEach(() => {
    fixture = createGitWorkingTreeFixture();
    registryDir = mkdtempSync(join(tmpdir(), "rwt-children-registry-"));
    registry = new CollectionRegistry(registryDir);
  });

  afterEach(() => {
    fixture.cleanup();
    rmSync(registryDir, { recursive: true, force: true });
  });

  function record(collectionName: string, path: string, child?: { parent: string; childName: string }): void {
    const entry: RecordEntryInput = {
      collectionName,
      path,
      embeddingModel: "m",
      embeddingDimensions: 1,
      qdrantUrl: "u",
      indexedAt: "t",
      teaRagsVersion: "v",
      chunksCount: 0,
      ...(child ?? {}),
    };
    registry.record(entry);
  }

  function registerParentWithChildren(childFirst: boolean): void {
    if (childFirst) record("code_main__docs", fixture.mainRoot, { parent: "code_main", childName: "docs" });
    record("code_main", fixture.mainRoot);
    registry.setName("code_main", "main");
    record("code_main__tests", fixture.mainRoot, { parent: "code_main", childName: "tests" });
  }

  for (const childFirst of [false, true]) {
    describe(childFirst ? "child recorded before the parent" : "parent recorded first", () => {
      it("the main checkout's path resolves the parent", () => {
        registerParentWithChildren(childFirst);
        expect(resolveWorkingTree(registry, { path: fixture.mainRoot })).toEqual({
          root: fixture.mainRoot,
          baseIndex: { collectionName: "code_main", root: fixture.mainRoot },
        });
        expect(resolveCollection(registry, { path: fixture.mainRoot }).collectionName).toBe("code_main");
      });

      it("a linked worktree reads against the parent — no 'indexed under several projects' error", () => {
        registerParentWithChildren(childFirst);
        const tree = fixture.addWorktree("a");
        expect(resolveWorkingTree(registry, { path: tree })).toEqual({
          root: tree,
          baseIndex: { collectionName: "code_main", root: fixture.mainRoot },
        });
      });
    });
  }

  it("a registered worktree's children do not tie with the worktree entry", () => {
    record("code_main", fixture.mainRoot);
    const tree = fixture.addWorktree("a");
    record("code_wt", tree);
    record("code_wt__docs", tree, { parent: "code_wt", childName: "docs" });

    expect(resolveWorkingTree(registry, { path: join(tree, "src") }).baseIndex.collectionName).toBe("code_wt");
  });
});
