/**
 * The collection family a request addresses, reached the way a read resolves
 * its working tree (bd tea-rags-mcp-duzh1): a path in a linked worktree or a
 * subdirectory finds the main checkout's parent through the same-repository
 * chain, not by an exact registry path. `*`, a named child and a named orphan
 * then answer there exactly as they do at the parent's own root.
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
import { resolveCollection, resolveCollectionFamily } from "../../../../src/core/api/internal/collection-resolver.js";
import {
  resolveSearchTargets,
  type SearchTargetInput,
} from "../../../../src/core/api/internal/search-target-resolver.js";
import type { ProjectGroupLookup, RecordEntryInput } from "../../../../src/core/contracts/types/registry.js";
import { CollectionRegistry } from "../../../../src/core/domains/maintenance/registry/index.js";

const NO_GROUPS: ProjectGroupLookup = { groupMembers: () => null, groupNames: () => [] };

describe("collection family of a linked worktree (duzh1)", { timeout: 60_000 }, () => {
  let fixture: GitWorkingTreeFixture;
  let registryDir: string;
  let registry: CollectionRegistry;

  beforeAll(() => {
    prebuildGitWorkingTreeFixture();
  });

  beforeEach(() => {
    fixture = createGitWorkingTreeFixture();
    fixture.commit(fixture.mainRoot, { "sub/a.ts": "export const a = 1;\n" });
    registryDir = mkdtempSync(join(tmpdir(), "rwt-family-registry-"));
    registry = new CollectionRegistry(registryDir);
  });

  afterEach(() => {
    fixture.cleanup();
    rmSync(registryDir, { recursive: true, force: true });
  });

  function record(collectionName: string, child?: { parent: string; childName: string }): void {
    const entry: RecordEntryInput = {
      collectionName,
      path: fixture.mainRoot,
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

  /** `docs` is declared; `old` is registered but no longer declared — an orphan. */
  function registerFamily(childFirst: boolean): void {
    if (childFirst) record("code_main__docs", { parent: "code_main", childName: "docs" });
    record("code_main");
    registry.setName("code_main", "proj");
    if (!childFirst) record("code_main__docs", { parent: "code_main", childName: "docs" });
    record("code_main__old", { parent: "code_main", childName: "old" });
  }

  /** Every checkout carries the same tracked collections config: `docs` only. */
  const declaredCollectionsOf = (): ReadonlySet<string> | undefined => new Set(["docs"]);

  function targetsOf(input: SearchTargetInput) {
    const resolution = resolveSearchTargets(registry, NO_GROUPS, input, declaredCollectionsOf);
    if (resolution.kind !== "federated") throw new Error(`expected a federated resolution, got ${resolution.kind}`);
    return resolution.targets.map((t) => ({ collection: t.collection, orphan: t.orphan === true }));
  }

  for (const childFirst of [false, true]) {
    describe(childFirst ? "child recorded before the parent" : "parent recorded first", () => {
      it("resolveCollectionFamily finds the parent from a linked worktree, rooted at that tree", () => {
        registerFamily(childFirst);
        const tree = fixture.addWorktree("a");
        const family = resolveCollectionFamily(registry, { path: tree });
        expect(family?.parent.collectionName).toBe("code_main");
        expect(family?.root).toBe(tree);
        expect(resolveCollectionFamily(registry, { path: join(tree, "sub") })?.root).toBe(tree);
      });

      it("resolveCollectionFamily reads a project at its own root, and an unregistered path as none", () => {
        registerFamily(childFirst);
        expect(resolveCollectionFamily(registry, { project: "proj" })).toMatchObject({
          parent: { collectionName: "code_main" },
          root: fixture.mainRoot,
        });
        expect(resolveCollectionFamily(registry, { path: fixture.mainRoot })?.root).toBe(fixture.mainRoot);
        const elsewhere = mkdtempSync(join(tmpdir(), "rwt-family-elsewhere-"));
        try {
          expect(resolveCollectionFamily(registry, { path: elsewhere })).toBeNull();
        } finally {
          rmSync(elsewhere, { recursive: true, force: true });
        }
      });

      it("`*` from a linked worktree federates main and the declared child, not the orphan", () => {
        registerFamily(childFirst);
        const tree = fixture.addWorktree("a");
        const expected = [
          { collection: "main", orphan: false },
          { collection: "docs", orphan: false },
        ];
        expect(targetsOf({ path: tree, collection: "*" })).toEqual(expected);
        expect(targetsOf({ path: join(tree, "sub"), collection: "*" })).toEqual(expected);
        expect(targetsOf({ path: join(fixture.mainRoot, "sub"), collection: "*" })).toEqual(expected);
      });

      it("a named orphan read path-only from a linked worktree keeps orphan: true", () => {
        registerFamily(childFirst);
        const tree = fixture.addWorktree("a");
        expect(targetsOf({ path: tree, collection: "old" })).toEqual([{ collection: "old", orphan: true }]);
      });

      it("a named child with path=<linked worktree> resolves to the child's collection", () => {
        registerFamily(childFirst);
        const tree = fixture.addWorktree("a");
        expect(resolveCollection(registry, { path: tree, collection: "docs" }).collectionName).toBe("code_main__docs");
        expect(resolveCollection(registry, { path: tree, collection: "main" }).collectionName).toBe("code_main");
      });
    });
  }
});
