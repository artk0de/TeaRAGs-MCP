/**
 * Orphan sub-collections in federation (bd tea-rags-mcp-bp46g.7): a registered
 * child whose declaration was removed from collections.yml no longer receives
 * files — they route to main — so `*` and a group's type-pruned fan-out leave it
 * out. Named explicitly it still resolves, so it can be read before a purge, and
 * the target carries `orphan: true`.
 */

import { describe, expect, it } from "vitest";

import { resolveSearchTargets } from "../../../../src/core/api/internal/search-target-resolver.js";
import type {
  CollectionEntry,
  ProjectGroupLookup,
  RegistryLookup,
} from "../../../../src/core/contracts/types/registry.js";

const ROOT = "/repo/alpha";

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

const entries = [
  entry({ collectionName: "alpha", name: "alpha", path: ROOT }),
  entry({ collectionName: "alpha__docs", path: ROOT, parent: "alpha", childName: "docs", collectionType: "docs" }),
  entry({ collectionName: "alpha__old", path: ROOT, parent: "alpha", childName: "old", collectionType: "docs" }),
];

const registry: RegistryLookup = {
  findByName: (name) => entries.find((e) => e.name === name) ?? null,
  findByPath: (path) => entries.find((e) => e.path === path && e.parent === undefined) ?? null,
  list: () => entries,
  get: (collectionName) => entries.find((e) => e.collectionName === collectionName) ?? null,
};

const groups: ProjectGroupLookup = {
  groupMembers: (name) => (name === "team" ? ["alpha"] : null),
  groupNames: () => ["team"],
};

/** collections.yml of ROOT declares `docs` only; `old` was removed from it. */
const declaredCollectionsOf = (root: string): ReadonlySet<string> | undefined =>
  root === ROOT ? new Set(["docs"]) : undefined;

function federatedTargets(input: Parameters<typeof resolveSearchTargets>[2]) {
  const resolution = resolveSearchTargets(registry, groups, input, declaredCollectionsOf);
  if (resolution.kind !== "federated") throw new Error("expected a federated resolution");
  return resolution.targets.map((t) => ({ collection: t.collection, orphan: t.orphan === true }));
}

describe("orphan sub-collections in federation (bp46g.7)", () => {
  it("`*` searches main and the declared children, not the orphan", () => {
    expect(federatedTargets({ project: "alpha", collection: "*" })).toEqual([
      { collection: "main", orphan: false },
      { collection: "docs", orphan: false },
    ]);
  });

  it("a group's `*` fan-out leaves the orphan out too", () => {
    expect(federatedTargets({ group: "team", collection: "*" }).map((t) => t.collection)).toEqual(["main", "docs"]);
  });

  it("an orphan named in a list still resolves, flagged orphan", () => {
    expect(federatedTargets({ project: "alpha", collection: ["docs", "old"] })).toEqual([
      { collection: "docs", orphan: false },
      { collection: "old", orphan: true },
    ]);
  });

  it("an orphan named alone resolves to one flagged target", () => {
    expect(federatedTargets({ project: "alpha", collection: "old" })).toEqual([{ collection: "old", orphan: true }]);
  });

  it("a declared child named alone stays a single-collection read", () => {
    const resolution = resolveSearchTargets(
      registry,
      groups,
      { project: "alpha", collection: "docs" },
      declaredCollectionsOf,
    );
    expect(resolution.kind).toBe("single");
  });

  it("without a declaration reader every registered child stays in `*`", () => {
    const resolution = resolveSearchTargets(registry, groups, { project: "alpha", collection: "*" });
    if (resolution.kind !== "federated") throw new Error("expected a federated resolution");
    expect(resolution.targets.map((t) => t.collection)).toEqual(["main", "docs", "old"]);
  });
});
