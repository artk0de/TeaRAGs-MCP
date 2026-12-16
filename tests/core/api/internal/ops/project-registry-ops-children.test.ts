import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProjectRegistryOps } from "../../../../../src/core/api/internal/ops/project-registry-ops.js";
import { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/collection-registry.js";

/**
 * Sub-collection children follow their parent through unregister and the
 * stale sweep (bd tea-rags-mcp-fl2q.2.8): the parent is the unit, a child is
 * never left pointing at a parent that is gone.
 */
describe("ProjectRegistryOps — sub-collection children", () => {
  let dir: string;
  let registry: CollectionRegistry;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pro-children-"));
    registry = new CollectionRegistry(dir);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function seedParent(collectionName: string, path: string, name?: string): void {
    registry.record({
      collectionName,
      path,
      embeddingModel: "m",
      embeddingDimensions: 384,
      qdrantUrl: "http://q",
      indexedAt: "2026-12-01T00:00:00.000Z",
      teaRagsVersion: "1.0.0",
      chunksCount: 10,
    });
    if (name !== undefined) registry.setName(collectionName, name);
  }

  function seedChild(parent: string, childName: string, path: string): void {
    registry.record({
      collectionName: `${parent}__${childName}`,
      path,
      embeddingModel: "m",
      embeddingDimensions: 384,
      qdrantUrl: "http://q",
      indexedAt: "2026-12-01T00:00:00.000Z",
      teaRagsVersion: "1.0.0",
      chunksCount: 3,
      parent,
      childName,
      scope: { include: [`${childName}/**`], exclude: [] },
      description: `the ${childName}`,
      collectionType: "tests",
    });
  }

  function opsWith(present: string[]): ProjectRegistryOps {
    const onDisk = new Set(present);
    return new ProjectRegistryOps({ registry, pathExists: (p) => onDisk.has(p) });
  }

  describe("unregister", () => {
    it("removes every child entry first, then the parent", async () => {
      seedParent("code_p", "/repo", "proj");
      seedChild("code_p", "docs", "/repo");
      seedChild("code_p", "tests", "/repo");
      seedParent("code_other", "/other", "other");
      const remove = vi.spyOn(registry, "remove");

      const result = await opsWith(["/repo", "/other"]).unregister({ name: "proj" });

      expect(result).toEqual({ removed: true });
      expect(remove.mock.calls.map(([name]) => name)).toEqual(["code_p__docs", "code_p__tests", "code_p"]);
      expect(registry.list().map((e) => e.collectionName)).toEqual(["code_other"]);
    });

    it("addressed by a child's collection name removes that child only", async () => {
      seedParent("code_p", "/repo", "proj");
      seedChild("code_p", "docs", "/repo");
      seedChild("code_p", "tests", "/repo");

      const result = await opsWith(["/repo"]).unregister({ collection: "code_p__tests" });

      expect(result).toEqual({ removed: true });
      expect(registry.list().map((e) => e.collectionName)).toEqual(["code_p", "code_p__docs"]);
    });

    it("a parent with no children unregisters exactly as before", async () => {
      seedParent("code_p", "/repo", "proj");
      const remove = vi.spyOn(registry, "remove");

      expect(await opsWith(["/repo"]).unregister({ name: "proj" })).toEqual({ removed: true });
      expect(remove.mock.calls.map(([name]) => name)).toEqual(["code_p"]);
    });
  });

  describe("stale sweep", () => {
    it("never lists a child on its own — it is stale exactly when its parent is", () => {
      seedParent("code_gone", "/gone/repo");
      seedChild("code_gone", "tests", "/gone/repo");
      seedParent("code_live", "/live/repo", "live");
      seedChild("code_live", "tests", "/live/repo");

      const stale = opsWith(["/live/repo"]).listStale();

      expect(stale.map((e) => e.collectionName)).toEqual(["code_gone"]);
    });

    it("pruneStale removes a prunable parent's children with it", () => {
      seedParent("code_gone", "/gone/repo");
      seedChild("code_gone", "docs", "/gone/repo");
      seedChild("code_gone", "tests", "/gone/repo");
      seedParent("code_live", "/live/repo", "live");

      const report = opsWith(["/live/repo"]).pruneStale();

      expect(report.removed.map((e) => e.collectionName)).toEqual(["code_gone"]);
      expect(registry.list().map((e) => e.collectionName)).toEqual(["code_live"]);
    });

    it("a kept (named) stale parent keeps its children", () => {
      seedParent("code_moved", "/gone/moved", "moved");
      seedChild("code_moved", "tests", "/gone/moved");

      const report = opsWith([]).pruneStale();

      expect(report.kept.map((e) => e.collectionName)).toEqual(["code_moved"]);
      expect(registry.list().map((e) => e.collectionName)).toEqual(["code_moved", "code_moved__tests"]);
    });

    it("a blocked parent keeps its children", () => {
      seedParent("code_gone", "/gone/repo");
      seedChild("code_gone", "tests", "/gone/repo");

      opsWith([]).pruneStale({ blocked: new Set(["code_gone"]) });

      expect(registry.list().map((e) => e.collectionName)).toEqual(["code_gone", "code_gone__tests"]);
    });
  });
});
