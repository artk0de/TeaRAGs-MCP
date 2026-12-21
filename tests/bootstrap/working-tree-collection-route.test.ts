import { describe, expect, it } from "vitest";

import { createWorkingTreeCollectionRoute } from "../../src/bootstrap/working-tree-collection-route.js";
import type { CollectionEntry } from "../../src/core/contracts/types/registry.js";

const PARENT = { collectionName: "code_p" } as unknown as CollectionEntry;
const CHILD = {
  collectionName: "code_p__agent-docs",
  parent: "code_p",
  childName: "agent-docs",
  scope: { include: ["**/CLAUDE.md"], exclude: [] },
} as unknown as CollectionEntry;
const LONE = { collectionName: "code_lone" } as unknown as CollectionEntry;

const registry = {
  get: (name: string) => [PARENT, CHILD, LONE].find((e) => e.collectionName === name) ?? null,
  childrenOf: (name: string) => (name === "code_p" ? [CHILD] : []),
};

describe("createWorkingTreeCollectionRoute (bd a9b3)", () => {
  const routeOf = createWorkingTreeCollectionRoute(registry);

  it("routes a child to its own scope", () => {
    const route = routeOf("code_p__agent-docs");
    expect(route?.("src/CLAUDE.md")).toBe(true);
    expect(route?.("src/a.ts")).toBe(false);
  });

  it("routes a parent with children to the remainder", () => {
    const route = routeOf("code_p");
    expect(route?.("src/a.ts")).toBe(true);
    expect(route?.("src/CLAUDE.md")).toBe(false);
  });

  it("gives a project without children, or an unknown collection, no route", () => {
    expect(routeOf("code_lone")).toBeUndefined();
    expect(routeOf("code_unknown")).toBeUndefined();
  });
});

describe("createWorkingTreeCollectionRoute — orphan children (bd tea-rags-mcp-8pozk)", () => {
  const ROOT = "/repo/p";
  const parent = { collectionName: "code_p", path: ROOT } as unknown as CollectionEntry;
  const declaredChild = { ...CHILD, path: ROOT };
  const orphan = {
    collectionName: "code_p__old",
    path: ROOT,
    parent: "code_p",
    childName: "old",
    scope: { include: ["docs/**"], exclude: [] },
  } as unknown as CollectionEntry;
  const family = {
    get: (name: string) => [parent, declaredChild, orphan].find((e) => e.collectionName === name) ?? null,
    childrenOf: (name: string) => (name === "code_p" ? [declaredChild, orphan] : []),
  };
  /** collections.yml declares `agent-docs` only; `old` was dropped from it. */
  const declaredCollectionsOf = (root: string): ReadonlySet<string> | undefined =>
    root === ROOT ? new Set(["agent-docs"]) : undefined;

  it("main's remainder takes back an orphan's files — indexing and review route them to main", () => {
    const route = createWorkingTreeCollectionRoute(family, declaredCollectionsOf)("code_p");
    expect(route?.("docs/guide.md")).toBe(true);
    expect(route?.("src/CLAUDE.md")).toBe(false);
    expect(route?.("src/a.ts")).toBe(true);
  });

  it("a parent whose only children are orphans has no route — it owns everything", () => {
    const onlyOrphan = { ...family, childrenOf: (name: string) => (name === "code_p" ? [orphan] : []) };
    expect(createWorkingTreeCollectionRoute(onlyOrphan, declaredCollectionsOf)("code_p")).toBeUndefined();
  });

  it("without a declaration reader every registered child's scope is subtracted (pin)", () => {
    const route = createWorkingTreeCollectionRoute(family)("code_p");
    expect(route?.("docs/guide.md")).toBe(false);
  });
});
