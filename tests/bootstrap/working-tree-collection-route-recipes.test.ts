/** The working-tree route beside a recipes collection (hyp8y.1.2): the overlay attributes a file as indexing does. */
import { describe, expect, it } from "vitest";

import { createWorkingTreeCollectionRoute } from "../../src/bootstrap/working-tree-collection-route.js";
import { reviewCollectionOwners } from "../../src/core/api/internal/ops/review-collection-partition.js";
import type { CollectionEntry, RegistryLookup } from "../../src/core/contracts/types/registry.js";

const ROOT = "/repo/p";
const parent = { collectionName: "code_p", path: ROOT } as unknown as CollectionEntry;
const child = (childName: string, collectionType: string, include: string[]): CollectionEntry =>
  ({
    collectionName: `code_p__${childName}`,
    path: ROOT,
    parent: "code_p",
    childName,
    collectionType,
    scope: { include, exclude: [] },
  }) as unknown as CollectionEntry;
const entries = [parent, child("docs", "docs", ["**/*.md"]), child("rules", "recipes", ["**/recipes/**/*.md"])];

const registry = {
  get: (name: string) => entries.find((e) => e.collectionName === name) ?? null,
  childrenOf: (name: string) => entries.filter((e) => e.parent === name),
  list: () => entries,
};

describe("createWorkingTreeCollectionRoute — beside a recipes collection", () => {
  it("a docs sibling yields the recipe files; the recipes child and only it takes them", () => {
    const routeOf = createWorkingTreeCollectionRoute(registry);

    expect(routeOf("code_p__docs")?.("docs/recipes/retry.md")).toBe(false);
    expect(routeOf("code_p__docs")?.("docs/guide.md")).toBe(true);
    expect(routeOf("code_p__rules")?.("docs/recipes/retry.md")).toBe(true);
    expect(routeOf("code_p")?.("docs/recipes/retry.md")).toBe(false);
  });

  it("an orphaned recipes collection claims nothing — its files return to the docs sibling", () => {
    const routeOf = createWorkingTreeCollectionRoute(registry, () => new Set(["docs"]));

    expect(routeOf("code_p__docs", ROOT)?.("docs/recipes/retry.md")).toBe(true);
  });

  it("a review attributes a changed recipe file to the recipes collection, not the docs sibling", () => {
    const owners = reviewCollectionOwners(
      registry as unknown as RegistryLookup,
      createWorkingTreeCollectionRoute(registry),
      "code_p",
    );

    expect(owners?.filter((owner) => owner.admits("docs/recipes/retry.md")).map((owner) => owner.label)).toEqual([
      "rules",
    ]);
  });
});
