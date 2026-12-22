/**
 * Sub-collection addressing (bd tea-rags-mcp-a9b3, spec §6): `collection` next
 * to `project` / `path` names a declared sub-collection; a list, `*` or a
 * `group` resolves to federated search targets.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveCollection, resolveWorkingTree } from "../../../../src/core/api/internal/collection-resolver.js";
import { resolveSearchTargets } from "../../../../src/core/api/internal/search-target-resolver.js";
import {
  CollectionListNotSupportedError,
  InvalidParameterError,
  UnknownSubCollectionError,
} from "../../../../src/core/api/public/errors.js";
import type {
  CollectionEntry,
  ProjectGroupLookup,
  RegistryLookup,
} from "../../../../src/core/contracts/types/registry.js";

function entry(fields: Partial<CollectionEntry> & Pick<CollectionEntry, "collectionName" | "path">): CollectionEntry {
  return {
    name: null,
    embeddingModel: "m",
    embeddingDimensions: 8,
    qdrantUrl: "http://localhost:6333",
    indexedAt: "2026-12-17T00:00:00.000Z",
    teaRagsVersion: "1.53.0",
    chunksCount: 1,
    ...fields,
  };
}

function fakeRegistry(entries: CollectionEntry[]): RegistryLookup {
  return {
    findByName: (name) => entries.find((e) => e.name === name) ?? null,
    findByPath: (path) => entries.find((e) => e.path === path && e.parent === undefined) ?? null,
    list: () => entries,
    get: (collectionName) => entries.find((e) => e.collectionName === collectionName) ?? null,
  };
}

function fakeGroups(groups: Record<string, string[]>): ProjectGroupLookup {
  return {
    groupMembers: (name) => groups[name] ?? null,
    groupNames: () => Object.keys(groups),
  };
}

describe("sub-collection addressing", () => {
  let alphaRoot: string;
  let betaRoot: string;
  let registry: RegistryLookup;

  beforeEach(() => {
    alphaRoot = mkdtempSync(join(tmpdir(), "rct-alpha-"));
    betaRoot = mkdtempSync(join(tmpdir(), "rct-beta-"));
    registry = fakeRegistry([
      entry({ collectionName: "alpha", name: "alpha", path: alphaRoot }),
      entry({
        collectionName: "alpha__docs",
        name: "alpha__docs",
        path: alphaRoot,
        parent: "alpha",
        childName: "docs",
        collectionType: "docs",
      }),
      entry({
        collectionName: "alpha__misc",
        name: "alpha__misc",
        path: alphaRoot,
        parent: "alpha",
        childName: "misc",
      }),
      entry({ collectionName: "beta", name: "beta", path: betaRoot, collectionType: "config" }),
    ]);
  });

  afterEach(() => {
    rmSync(alphaRoot, { recursive: true, force: true });
    rmSync(betaRoot, { recursive: true, force: true });
  });

  describe("resolveCollection — one sub-collection", () => {
    it("project + main → the project's own collection", () => {
      expect(resolveCollection(registry, { project: "alpha", collection: "main" })).toEqual({
        collectionName: "alpha",
        path: alphaRoot,
      });
    });

    it("project + a declared child name → that child's collection, at the project's path", () => {
      expect(resolveCollection(registry, { project: "alpha", collection: "docs" })).toEqual({
        collectionName: "alpha__docs",
        path: alphaRoot,
      });
    });

    it("path + a declared child name → that child's collection", () => {
      expect(resolveCollection(registry, { path: alphaRoot, collection: "docs" }).collectionName).toBe("alpha__docs");
    });

    it("project + the raw collection name of the parent or a child stays unchanged (compatibility)", () => {
      expect(resolveCollection(registry, { project: "alpha", collection: "alpha" }).collectionName).toBe("alpha");
      expect(resolveCollection(registry, { project: "alpha", collection: "alpha__misc" }).collectionName).toBe(
        "alpha__misc",
      );
    });

    it("project + an undeclared name → UnknownSubCollectionError listing main and the declared children", () => {
      expect(() => resolveCollection(registry, { project: "alpha", collection: "dcos" })).toThrow(
        UnknownSubCollectionError,
      );
      expect(() => resolveCollection(registry, { project: "alpha", collection: "dcos" })).toThrow(
        /'dcos'.*main, docs, misc/,
      );
    });

    it("a project declaring no sub-collection keeps the raw meaning of any other name (pre-collections behaviour)", () => {
      expect(resolveCollection(registry, { project: "beta", collection: "code_elsewhere" }).collectionName).toBe(
        "code_elsewhere",
      );
      expect(resolveCollection(registry, { project: "beta", collection: "main" }).collectionName).toBe("beta");
    });

    it("collection alone keeps its raw Qdrant-name meaning", () => {
      expect(resolveCollection(registry, { collection: "docs" }).collectionName).toBe("docs");
    });

    it("project + * on a single-collection read → CollectionListNotSupportedError", () => {
      expect(() => resolveCollection(registry, { project: "alpha", collection: "*" })).toThrow(
        CollectionListNotSupportedError,
      );
    });

    it("resolveWorkingTree (graph tools) reads the child's index from the project's tree", () => {
      const tree = resolveWorkingTree(registry, { project: "alpha", collection: "docs" });
      expect(tree.baseIndex.collectionName).toBe("alpha__docs");
      expect(tree.root).toBe(alphaRoot);
    });
  });

  describe("resolveSearchTargets", () => {
    const groups = fakeGroups({ stack: ["alpha", "beta"], broken: ["alpha", "gone"] });

    it("a single string without group → single, the input handed to the existing pipeline", () => {
      const input = { project: "alpha", collection: "docs" };
      expect(resolveSearchTargets(registry, groups, input)).toEqual({ kind: "single", input });
    });

    it("no collection → single", () => {
      expect(resolveSearchTargets(registry, groups, { project: "alpha" })).toEqual({
        kind: "single",
        input: { project: "alpha" },
      });
    });

    it("project + * → main and every registered child, not explicit, typed", () => {
      expect(resolveSearchTargets(registry, groups, { project: "alpha", collection: "*" })).toEqual({
        kind: "federated",
        targets: [
          {
            project: "alpha",
            collection: "main",
            collectionName: "alpha",
            path: alphaRoot,
            type: "code",
            explicit: false,
          },
          {
            project: "alpha",
            collection: "docs",
            collectionName: "alpha__docs",
            path: alphaRoot,
            type: "docs",
            explicit: false,
          },
          {
            project: "alpha",
            collection: "misc",
            collectionName: "alpha__misc",
            path: alphaRoot,
            type: "other",
            explicit: false,
          },
        ],
        degraded: [],
      });
    });

    it("path + a list → those names, explicit", () => {
      const resolution = resolveSearchTargets(registry, groups, { path: alphaRoot, collection: ["main", "docs"] });
      expect(resolution.kind).toBe("federated");
      if (resolution.kind !== "federated") return;
      expect(resolution.targets.map((t) => [t.collection, t.collectionName, t.explicit])).toEqual([
        ["main", "alpha", true],
        ["docs", "alpha__docs", true],
      ]);
    });

    it("a list naming an undeclared collection → UnknownSubCollectionError", () => {
      expect(() => resolveSearchTargets(registry, groups, { project: "alpha", collection: ["main", "nope"] })).toThrow(
        UnknownSubCollectionError,
      );
    });

    it("a list or * without project, path or group → InvalidParameterError", () => {
      expect(() => resolveSearchTargets(registry, groups, { collection: ["a", "b"] })).toThrow(InvalidParameterError);
      expect(() => resolveSearchTargets(registry, groups, { collection: "*" })).toThrow(
        /a list or \* needs project, path or group/,
      );
    });

    it("group with project or path → InvalidParameterError", () => {
      expect(() => resolveSearchTargets(registry, groups, { group: "stack", project: "alpha" })).toThrow(
        InvalidParameterError,
      );
      expect(() => resolveSearchTargets(registry, groups, { group: "stack", path: alphaRoot })).toThrow(
        InvalidParameterError,
      );
    });

    it("an unknown group → InvalidParameterError naming the registered groups", () => {
      expect(() => resolveSearchTargets(registry, groups, { group: "nope" })).toThrow(/broken, stack/);
    });

    it("group without collection → each member's main, not explicit", () => {
      const resolution = resolveSearchTargets(registry, groups, { group: "stack" });
      expect(resolution).toEqual({
        kind: "federated",
        targets: [
          {
            project: "alpha",
            collection: "main",
            collectionName: "alpha",
            path: alphaRoot,
            type: "code",
            explicit: false,
          },
          {
            project: "beta",
            collection: "main",
            collectionName: "beta",
            path: betaRoot,
            type: "config",
            explicit: false,
          },
        ],
        degraded: [],
      });
    });

    it("group + a name → that name of every member declaring it; a member lacking it is skipped silently", () => {
      const resolution = resolveSearchTargets(registry, groups, { group: "stack", collection: "docs" });
      expect(resolution.kind).toBe("federated");
      if (resolution.kind !== "federated") return;
      expect(resolution.targets.map((t) => [t.project, t.collectionName, t.explicit])).toEqual([
        ["alpha", "alpha__docs", true],
      ]);
      expect(resolution.degraded).toEqual([]);
    });

    it("group + * → main and every child of every member", () => {
      const resolution = resolveSearchTargets(registry, groups, { group: "stack", collection: "*" });
      if (resolution.kind !== "federated") throw new Error("expected federated");
      expect(resolution.targets.map((t) => t.collectionName)).toEqual(["alpha", "alpha__docs", "alpha__misc", "beta"]);
    });

    it("a group member no longer registered → a degraded entry with the original error, the rest still resolve", () => {
      const resolution = resolveSearchTargets(registry, groups, { group: "broken" });
      if (resolution.kind !== "federated") throw new Error("expected federated");
      expect(resolution.targets.map((t) => t.collectionName)).toEqual(["alpha"]);
      expect(resolution.degraded).toEqual([
        {
          project: "gone",
          collection: "main",
          error: { code: "INPUT_PROJECT_NOT_REGISTERED", message: expect.stringContaining("'gone'") },
        },
      ]);
    });
  });
});
