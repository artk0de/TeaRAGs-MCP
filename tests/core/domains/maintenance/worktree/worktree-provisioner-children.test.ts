import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ResolvedCollection } from "../../../../../src/core/contracts/index.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/collection-registry.js";
import {
  WorktreeProvisioner,
  type WorktreeProvisionerDeps,
} from "../../../../../src/core/domains/maintenance/worktree/worktree-provisioner.js";
import { resolveCollectionName } from "../../../../../src/core/primitives/ids/collection-identity.js";

/**
 * Worktree create / remove carry the source project's sub-collection children
 * along (bd tea-rags-mcp-fl2q.2.8). Create is all-or-nothing over the parent
 * AND every child: every footprint clones before the first `registry.record`,
 * and a failed child clone leaves neither an entry nor a target artifact.
 */
describe("WorktreeProvisioner — sub-collection children", () => {
  let dir: string;
  let repo: string;
  let registry: CollectionRegistry;

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "wt-children-")));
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
    });
    registry.setName("code_src", "proj");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function seedChild(childName: string, collectionType: CollectionEntry["collectionType"]): void {
    registry.record({
      collectionName: `code_src__${childName}`,
      path: repo,
      embeddingModel: "m",
      embeddingDimensions: 384,
      qdrantUrl: "http://q",
      codegraphEnabled: true,
      indexedAt: "2026-12-01T00:00:00.000Z",
      teaRagsVersion: "1.0.0",
      chunksCount: 4,
      parent: "code_src",
      childName,
      scope: { include: [`${childName}/**`], exclude: [] },
      description: `the ${childName}`,
      collectionType,
    });
  }

  /** A footprint port that logs every call and keeps the set of live target collections. */
  function fakeFootprint(options: { failCloneOf?: string } = {}) {
    const log: string[] = [];
    const live = new Set<string>();
    return {
      log,
      live,
      port: {
        clone: vi.fn(async (source: ResolvedCollection, target: ResolvedCollection) => {
          log.push(`clone ${source.physicalName} -> ${target.physicalName}`);
          // The real saga rolls its own artifacts back before it rethrows.
          if (target.logicalName === options.failCloneOf) throw new Error("snapshot recover refused");
          live.add(target.logicalName);
        }),
        remove: vi.fn(async (_source: ResolvedCollection, target: ResolvedCollection) => {
          log.push(`remove ${target.physicalName}`);
          live.delete(target.logicalName);
        }),
      },
    };
  }

  function provisioner(
    footprint: ReturnType<typeof fakeFootprint>,
    over: Partial<WorktreeProvisionerDeps> = {},
    goneAliases: ReadonlySet<string> = new Set(),
  ): WorktreeProvisioner {
    return new WorktreeProvisioner({
      registry,
      qdrant: {
        aliases: {
          resolveActive: vi.fn(async (name: string) => {
            if (goneAliases.has(name)) throw new Error(`alias ${name} not found`);
            return `${name}_v1`;
          }),
        },
      } as never,
      footprint: footprint.port,
      dataDir: join(dir, "data"),
      ...over,
    });
  }

  const worktreePath = (): string => join(dir, "wt");

  it("a parent with zero children clones and records exactly as before", async () => {
    const footprint = fakeFootprint();
    const target = resolveCollectionName(worktreePath());

    await provisioner(footprint).create({ name: "x", from: "proj", path: worktreePath(), createGit: false });

    expect(footprint.log).toEqual([`clone code_src_v1 -> ${target}_v1`]);
    expect(registry.list().map((e) => e.collectionName)).toEqual(["code_src", target]);
  });

  it("clones every child before recording, then records the parent and each child under the new parent", async () => {
    seedChild("docs", "docs");
    seedChild("tests", "tests");
    const footprint = fakeFootprint();
    const record = vi.spyOn(registry, "record");
    const target = resolveCollectionName(worktreePath());

    await provisioner(footprint).create({ name: "x", from: "proj", path: worktreePath(), createGit: false });

    expect(footprint.log).toEqual([
      `clone code_src_v1 -> ${target}_v1`,
      `clone code_src__docs_v1 -> ${target}__docs_v1`,
      `clone code_src__tests_v1 -> ${target}__tests_v1`,
    ]);
    // Every clone happened before the first record (the saga's commit point).
    const firstRecord = record.mock.invocationCallOrder[0];
    for (const order of footprint.port.clone.mock.invocationCallOrder) expect(order).toBeLessThan(firstRecord);
    expect(record.mock.calls.map(([e]) => e.collectionName)).toEqual([target, `${target}__docs`, `${target}__tests`]);

    const child = registry.get(`${target}__tests`);
    expect(child).toMatchObject({
      parent: target,
      childName: "tests",
      scope: { include: ["tests/**"], exclude: [] },
      description: "the tests",
      collectionType: "tests",
      name: null,
      path: worktreePath(),
    });
    expect(child?.worktreeOf).toBeUndefined();
    expect(registry.childrenOf(target).map((e) => e.childName)).toEqual(["docs", "tests"]);
  });

  it("listWorktrees still lists one row per worktree after a create with two children", async () => {
    seedChild("docs", "docs");
    seedChild("tests", "tests");

    await provisioner(fakeFootprint()).create({ name: "x", from: "proj", path: worktreePath(), createGit: false });

    expect(registry.listWorktrees().map((e) => e.worktreeName)).toEqual(["x"]);
  });

  it("a failed child clone rolls back the children already cloned and the parent, then rethrows", async () => {
    seedChild("docs", "docs");
    seedChild("tests", "tests");
    const target = resolveCollectionName(worktreePath());
    const footprint = fakeFootprint({ failCloneOf: `${target}__tests` });
    const removeGitWorktree = vi.fn();
    const before = registry.list().map((e) => e.collectionName);

    await expect(
      provisioner(footprint, { ensureGitWorktree: () => true, removeGitWorktree }).create({
        name: "x",
        from: "proj",
        path: worktreePath(),
        createGit: true,
      }),
    ).rejects.toThrow("snapshot recover refused");

    expect(registry.list().map((e) => e.collectionName)).toEqual(before);
    expect(footprint.live.size).toBe(0);
    // Reverse clone order: the child cloned last goes first, the parent last.
    expect(footprint.log.filter((l) => l.startsWith("remove"))).toEqual([
      `remove ${target}__docs_v1`,
      `remove ${target}_v1`,
    ]);
    expect(removeGitWorktree).toHaveBeenCalledWith(repo, worktreePath(), true);
  });

  it("remove tears down each child's footprint and entry, then the parent", async () => {
    seedChild("docs", "docs");
    seedChild("tests", "tests");
    const footprint = fakeFootprint();
    const ops = provisioner(footprint);
    const target = resolveCollectionName(worktreePath());
    await ops.create({ name: "x", from: "proj", path: worktreePath(), createGit: false });
    footprint.log.length = 0;
    const remove = vi.spyOn(registry, "remove");

    await ops.remove({ name: "x", keepGit: true, force: false });

    expect(footprint.log).toEqual([`remove ${target}__docs_v1`, `remove ${target}__tests_v1`, `remove ${target}_v1`]);
    expect(remove.mock.calls.map(([name]) => name)).toEqual([`${target}__docs`, `${target}__tests`, target]);
    expect(registry.list().map((e) => e.collectionName)).toEqual(["code_src", "code_src__docs", "code_src__tests"]);
  });

  it("remove succeeds when a child's footprint is already gone", async () => {
    seedChild("tests", "tests");
    const target = resolveCollectionName(worktreePath());
    await provisioner(fakeFootprint()).create({ name: "x", from: "proj", path: worktreePath(), createGit: false });
    // The child's alias is already dropped: its physical name falls back to `_v1`.
    const footprint = fakeFootprint();

    await expect(
      provisioner(footprint, {}, new Set([`${target}__tests`])).remove({ name: "x", keepGit: true, force: false }),
    ).resolves.toEqual({ removed: true });

    expect(footprint.log).toEqual([`remove ${target}__tests_v1`, `remove ${target}_v1`]);
    expect(registry.get(`${target}__tests`)).toBeNull();
  });
});
