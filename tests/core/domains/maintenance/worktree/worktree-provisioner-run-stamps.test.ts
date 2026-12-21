import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RegistryGitState } from "../../../../../src/core/contracts/types/registry.js";
import { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/collection-registry.js";
import { WorktreeProvisioner } from "../../../../../src/core/domains/maintenance/worktree/worktree-provisioner.js";
import {
  childCollectionName,
  resolveCollectionName,
} from "../../../../../src/core/primitives/ids/collection-identity.js";

/**
 * A clone's points ARE its source's at the source's `indexedCommit`, dirty
 * content included, so the clone inherits the source's run stamps — the git
 * block, `filesCount` and `routingFingerprint` — exactly as a seeded index does
 * after its first run (bd tea-rags-mcp-wusnw). Without them a fresh clone reads
 * `routingChanged` with identical config and the working-tree overlay degrades
 * on "no indexedCommit stamp" until the first reindex.
 */
describe("WorktreeProvisioner — clone inherits the source's run stamps", () => {
  let dir: string;
  let repo: string;
  let registry: CollectionRegistry;

  const parentGit: RegistryGitState = {
    indexedBranch: "main",
    indexedCommit: "abc123",
    indexedDirty: true,
    indexedDirtyPaths: ["src/dirty.ts"],
  };
  const childGit: RegistryGitState = {
    indexedBranch: "main",
    indexedCommit: "abc123",
    indexedDirty: false,
    indexedDirtyPaths: [],
  };

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "wt-run-stamps-")));
    repo = join(dir, "repo");
    registry = new CollectionRegistry(join(dir, "data"));
    registry.record({
      collectionName: "code_src",
      path: repo,
      embeddingModel: "m",
      embeddingDimensions: 384,
      qdrantUrl: "http://q",
      codegraphEnabled: true,
      indexedAt: "2026-12-01T00:00:00.000Z",
      teaRagsVersion: "1.0.0",
      chunksCount: 10,
      filesCount: 7,
      routingFingerprint: "route-parent",
      git: parentGit,
    });
    registry.setName("code_src", "proj");
    registry.record({
      collectionName: "code_src__docs",
      path: repo,
      embeddingModel: "m",
      embeddingDimensions: 384,
      qdrantUrl: "http://q",
      codegraphEnabled: true,
      indexedAt: "2026-12-01T00:00:00.000Z",
      teaRagsVersion: "1.0.0",
      chunksCount: 4,
      parent: "code_src",
      childName: "docs",
      scope: { include: ["docs/**"], exclude: [] },
      filesCount: 3,
      routingFingerprint: "route-docs",
      git: childGit,
    });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function provisioner(): WorktreeProvisioner {
    return new WorktreeProvisioner({
      registry,
      qdrant: { aliases: { resolveActive: vi.fn(async (name: string) => `${name}_v1`) } } as never,
      footprint: { clone: vi.fn(async () => undefined), remove: vi.fn(async () => undefined) },
      dataDir: join(dir, "data"),
    });
  }

  it("the parent entry carries the source's routingFingerprint, filesCount and git block", async () => {
    const worktreePath = join(dir, "wt");
    await provisioner().create({ name: "x", from: "proj", path: worktreePath, createGit: false });

    const clone = registry.get(resolveCollectionName(worktreePath));
    expect(clone?.routingFingerprint).toBe("route-parent");
    expect(clone?.filesCount).toBe(7);
    expect(clone?.git).toEqual(parentGit);
  });

  it("each child entry carries its source child's git block and filesCount", async () => {
    const worktreePath = join(dir, "wt");
    await provisioner().create({ name: "x", from: "proj", path: worktreePath, createGit: false });

    const child = registry.get(childCollectionName(resolveCollectionName(worktreePath), "docs"));
    expect(child?.git).toEqual(childGit);
    expect(child?.filesCount).toBe(3);
    expect(child?.routingFingerprint).toBe("route-docs");
  });

  it("a source without run stamps yields a clone without them", async () => {
    registry.record({
      collectionName: "code_bare",
      path: join(dir, "bare"),
      embeddingModel: "m",
      embeddingDimensions: 384,
      qdrantUrl: "http://q",
      indexedAt: "2026-12-01T00:00:00.000Z",
      teaRagsVersion: "1.0.0",
      chunksCount: 1,
    });
    registry.setName("code_bare", "bare");
    const worktreePath = join(dir, "wt-bare");
    await provisioner().create({ name: "y", from: "bare", path: worktreePath, createGit: false });

    const clone = registry.get(resolveCollectionName(worktreePath));
    expect(clone).not.toHaveProperty("git");
    expect(clone).not.toHaveProperty("filesCount");
    expect(clone).not.toHaveProperty("routingFingerprint");
  });
});
