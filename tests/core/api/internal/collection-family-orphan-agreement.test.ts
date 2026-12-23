/**
 * One orphan answer per addressed tree (bd tea-rags-mcp-duzh1 / 8pozk / gigc2):
 * federation, get_index_status, the working-tree route and review judge a
 * registered child against the collections config of the tree the request
 * addresses — a linked worktree's own `.tea-rags/` — never the main
 * checkout's. A tree that drops a child main still declares sees it orphaned,
 * and a tree that still declares a child main dropped does not.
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
import { createWorkingTreeCollectionRoute } from "../../../../src/bootstrap/working-tree-collection-route.js";
import { ProjectCollectionsStatusOps } from "../../../../src/core/api/internal/ops/project-collections-status-ops.js";
import { reviewCollectionOwners } from "../../../../src/core/api/internal/ops/review-collection-partition.js";
import { resolveSearchTargets } from "../../../../src/core/api/internal/search-target-resolver.js";
import type { CollectionsConfig } from "../../../../src/core/contracts/types/project-config.js";
import type { ProjectGroupLookup, RecordEntryInput } from "../../../../src/core/contracts/types/registry.js";
import { CollectionRegistry } from "../../../../src/core/domains/maintenance/registry/index.js";

const NO_GROUPS: ProjectGroupLookup = { groupMembers: () => null, groupNames: () => [] };
const main = { description: "everything else", type: "code" as const };
const GLOBS: Record<string, string> = { docs: "docs/**", old: "old/**" };

describe("orphan judgement follows the addressed tree's config", { timeout: 60_000 }, () => {
  let fixture: GitWorkingTreeFixture;
  let registryDir: string;
  let registry: CollectionRegistry;
  let tree: string;
  let declared: Map<string, string[]>;

  beforeAll(() => {
    prebuildGitWorkingTreeFixture();
  });

  beforeEach(() => {
    fixture = createGitWorkingTreeFixture();
    registryDir = mkdtempSync(join(tmpdir(), "orphan-agreement-registry-"));
    registry = new CollectionRegistry(registryDir);
    const record = (collectionName: string, child?: { childName: string }): void => {
      const entry: RecordEntryInput = {
        collectionName,
        path: fixture.mainRoot,
        embeddingModel: "m",
        embeddingDimensions: 1,
        qdrantUrl: "u",
        indexedAt: "t",
        teaRagsVersion: "v",
        chunksCount: 0,
        ...(child
          ? {
              parent: "code_main",
              childName: child.childName,
              scope: { include: [GLOBS[child.childName] ?? ""], exclude: [] },
            }
          : {}),
      };
      registry.record(entry);
    };
    record("code_main");
    registry.setName("code_main", "proj");
    record("code_main__docs", { childName: "docs" });
    record("code_main__old", { childName: "old" });
    tree = fixture.addWorktree("a");
    declared = new Map();
  });

  afterEach(() => {
    fixture.cleanup();
    rmSync(registryDir, { recursive: true, force: true });
  });

  const declaredCollectionsOf = (root: string): ReadonlySet<string> | undefined => {
    const names = declared.get(root);
    return names ? new Set(names) : undefined;
  };
  const configOf = (root: string): CollectionsConfig => ({
    collections: (declared.get(root) ?? []).map((name) => ({
      name,
      description: name,
      type: "docs" as const,
      include: [GLOBS[name] ?? ""],
      exclude: [],
      env: {},
    })),
    main,
  });

  /** Every consumer's orphan set for a request addressed at `root`. */
  async function orphansSeenAt(root: string) {
    const resolution = resolveSearchTargets(
      registry,
      NO_GROUPS,
      { path: root, collection: "*" },
      declaredCollectionsOf,
    );
    if (resolution.kind !== "federated") throw new Error("expected a federated resolution");
    const federated = resolution.targets.map((t) => t.collection);
    const named = resolveSearchTargets(registry, NO_GROUPS, { path: root, collection: "old" }, declaredCollectionsOf);
    const namedOrphan = named.kind === "federated" && named.targets[0]?.orphan === true;

    const route = createWorkingTreeCollectionRoute(registry, declaredCollectionsOf);
    const mainOwnsOldFiles = route("code_main", root)?.("old/a.md") !== false;

    const owners = reviewCollectionOwners(registry, route, "code_main", declaredCollectionsOf, root);
    const reviewed = owners?.map((owner) => owner.label);

    const status = await new ProjectCollectionsStatusOps({
      registry,
      registryLookup: registry,
      readCollections: configOf,
      admissionDigest: async () => "digest",
    }).statusOf(root);

    return { federated, namedOrphan, mainOwnsOldFiles, reviewed, statusOrphans: status?.orphans };
  }

  it("a linked tree that drops a child main still declares sees it orphaned — everywhere", async () => {
    declared.set(fixture.mainRoot, ["docs", "old"]);
    declared.set(tree, ["docs"]);

    expect(await orphansSeenAt(tree)).toEqual({
      federated: ["main", "docs"],
      namedOrphan: true,
      mainOwnsOldFiles: true,
      reviewed: ["main", "docs"],
      statusOrphans: ["old"],
    });
    expect(await orphansSeenAt(fixture.mainRoot)).toEqual({
      federated: ["main", "docs", "old"],
      namedOrphan: false,
      mainOwnsOldFiles: false,
      reviewed: ["main", "docs", "old"],
      statusOrphans: [],
    });
  });

  it("a linked tree that still declares a child main dropped does not orphan it — everywhere", async () => {
    declared.set(fixture.mainRoot, ["docs"]);
    declared.set(tree, ["docs", "old"]);

    expect(await orphansSeenAt(tree)).toEqual({
      federated: ["main", "docs", "old"],
      namedOrphan: false,
      mainOwnsOldFiles: false,
      reviewed: ["main", "docs", "old"],
      statusOrphans: [],
    });
    expect(await orphansSeenAt(fixture.mainRoot)).toMatchObject({
      federated: ["main", "docs"],
      namedOrphan: true,
      statusOrphans: ["old"],
    });
  });
});
