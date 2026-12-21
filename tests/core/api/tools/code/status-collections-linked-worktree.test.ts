/**
 * `get_index_status` sub-collection block from a linked worktree (bd
 * tea-rags-mcp-gigc2). The path reaches the main checkout's parent through the
 * working-tree chain, as prime does, and the declarations are read from the
 * tree's OWN collections config — the one a user edits in that checkout.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createGitWorkingTreeFixture,
  prebuildGitWorkingTreeFixture,
  type GitWorkingTreeFixture,
} from "../../../__helpers__/git-working-tree-fixture.js";
import { ProjectCollectionsStatusOps } from "../../../../../src/core/api/internal/ops/project-collections-status-ops.js";
import type { CollectionsConfig } from "../../../../../src/core/contracts/types/project-config.js";
import type { RecordEntryInput } from "../../../../../src/core/contracts/types/registry.js";
import { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/index.js";

const declaration = (name: string, glob: string) => ({
  name,
  description: name,
  type: "docs" as const,
  include: [glob],
  exclude: [],
  env: {},
});
const main = { description: "everything else", type: "code" as const };

describe("ProjectCollectionsStatusOps#statusOf from a linked worktree (gigc2)", { timeout: 60_000 }, () => {
  let fixture: GitWorkingTreeFixture;
  let registryDir: string;
  let registry: CollectionRegistry;

  beforeAll(() => {
    prebuildGitWorkingTreeFixture();
  });

  beforeEach(() => {
    fixture = createGitWorkingTreeFixture();
    fixture.commit(fixture.mainRoot, { "sub/a.ts": "export const a = 1;\n" });
    registryDir = mkdtempSync(join(tmpdir(), "status-family-registry-"));
    registry = new CollectionRegistry(registryDir);
    const record = (collectionName: string, child?: { parent: string; childName: string }): void => {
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
    };
    record("code_main");
    registry.setName("code_main", "proj");
    record("code_main__docs", { parent: "code_main", childName: "docs" });
    record("code_main__old", { parent: "code_main", childName: "old" });
  });

  afterEach(() => {
    fixture.cleanup();
    rmSync(registryDir, { recursive: true, force: true });
  });

  function statusOps(tree: string) {
    // The main checkout still declares `old`; the linked tree dropped it.
    const configs = new Map<string, CollectionsConfig>([
      [fixture.mainRoot, { collections: [declaration("docs", "docs/**"), declaration("old", "old/**")], main }],
      [tree, { collections: [declaration("docs", "docs/**")], main }],
    ]);
    const readCollections = vi.fn((root: string) => configs.get(root) ?? { collections: [], main });
    const admissionDigest = vi.fn(async () => "digest");
    const ops = new ProjectCollectionsStatusOps({
      registry,
      registryLookup: registry,
      readCollections,
      admissionDigest,
    });
    return { ops, readCollections, admissionDigest };
  }

  it("reports the family's children and orphans, judged by the tree's own declarations", async () => {
    const tree = fixture.addWorktree("a");
    const { ops, readCollections, admissionDigest } = statusOps(tree);
    const report = await ops.statusOf(tree);
    expect(report?.alias).toBe("proj");
    expect(report?.children.map((child) => child.name)).toEqual(["docs"]);
    expect(report?.orphans).toEqual(["old"]);
    expect(readCollections).toHaveBeenCalledWith(tree);
    expect(admissionDigest).toHaveBeenCalledWith(tree);
  });

  it("a subdirectory of the linked tree addresses the same family at the tree root", async () => {
    const tree = fixture.addWorktree("a");
    const { ops, readCollections } = statusOps(tree);
    expect((await ops.statusOf(join(tree, "sub")))?.orphans).toEqual(["old"]);
    expect(readCollections).toHaveBeenCalledWith(tree);
  });

  it("the main checkout keeps reading its own declarations (pin)", async () => {
    const tree = fixture.addWorktree("a");
    const { ops } = statusOps(tree);
    const report = await ops.statusOf(fixture.mainRoot);
    expect(report?.children.map((child) => child.name)).toEqual(["docs", "old"]);
    expect(report?.orphans).toEqual([]);
  });
});
