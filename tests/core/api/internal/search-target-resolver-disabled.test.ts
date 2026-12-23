/**
 * Disabled sub-collections in search (bd tea-rags-mcp-qcd28): the kept index
 * goes stale, so no search reads it — `*` and address reads leave it out, a
 * request naming it is refused with the reason.
 */
import { describe, expect, it } from "vitest";

import {
  addressFamilyTargets,
  resolveSearchTargets,
} from "../../../../src/core/api/internal/search-target-resolver.js";
import type {
  CollectionEntry,
  ProjectGroupLookup,
  RegistryLookup,
} from "../../../../src/core/contracts/types/registry.js";

const ROOT = "/repo/alpha";
const entry = (fields: Partial<CollectionEntry>): CollectionEntry =>
  ({ name: null, path: ROOT, embeddingModel: "m", chunksCount: 1, ...fields }) as CollectionEntry;
const entries = [
  entry({ collectionName: "alpha", name: "alpha" }),
  entry({ collectionName: "alpha__docs", parent: "alpha", childName: "docs", collectionType: "docs" }),
  entry({ collectionName: "alpha__off", parent: "alpha", childName: "off", collectionType: "docs" }),
];
const registry: RegistryLookup = {
  findByName: (name) => entries.find((e) => e.name === name) ?? null,
  findByPath: (path) => entries.find((e) => e.path === path && e.parent === undefined) ?? null,
  list: () => entries,
  get: (name) => entries.find((e) => e.collectionName === name) ?? null,
};
const groups: ProjectGroupLookup = { groupMembers: () => ["alpha"], groupNames: () => ["team"] };
const declaredCollectionsOf = () => ({
  has: (name: string) => ["docs", "off"].includes(name),
  isDisabled: (name: string) => name === "off",
});

function names(input: Parameters<typeof resolveSearchTargets>[2]): string[] {
  const resolution = resolveSearchTargets(registry, groups, input, declaredCollectionsOf);
  if (resolution.kind !== "federated") throw new Error("expected a federated resolution");
  return resolution.targets.map((t) => t.collection);
}

describe("disabled sub-collections in search", () => {
  it("`*` leaves it out, for a project and for a group", () => {
    expect(names({ project: "alpha", collection: "*" })).toEqual(["main", "docs"]);
    expect(names({ group: "team", collection: "*" })).toEqual(["main", "docs"]);
  });

  it("an address read leaves it out", () => {
    const targets = addressFamilyTargets(registry, { project: "alpha" }, declaredCollectionsOf);
    expect(targets?.map((t) => t.collection)).toEqual(["main", "docs"]);
  });

  it.each([
    ["alone", "off"],
    ["in a list", ["docs", "off"]],
  ])("named %s it is refused with the reason", (_, collection) => {
    expect(() => names({ project: "alpha", collection })).toThrow(
      expect.objectContaining({ code: "INPUT_SUB_COLLECTION_DISABLED", message: expect.stringContaining("'off'") }),
    );
  });

  it("a group skips it for the member that disabled it", () => {
    expect(names({ group: "team", collection: ["docs", "off"] })).toEqual(["docs"]);
  });
});
