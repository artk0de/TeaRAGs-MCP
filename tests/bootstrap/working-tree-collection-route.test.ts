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
