/**
 * Recipes collections stay out of general search (hyp8y.1.2, spec "Out of
 * general search"): `*` never reaches one, an explicit name always does.
 */
import { describe, expect, it } from "vitest";

import {
  addressFamilyTargets,
  resolveSearchTargets,
  siblingCollectionTargetsOf,
  type SearchTargetInput,
} from "../../../../src/core/api/internal/search-target-resolver.js";
import type {
  CollectionEntry,
  ProjectGroupLookup,
  RegistryLookup,
} from "../../../../src/core/contracts/types/registry.js";

const entry = (fields: Partial<CollectionEntry> & { collectionName: string; path: string }): CollectionEntry =>
  ({ name: null, chunksCount: 1, ...fields }) as CollectionEntry;
const project = (name: string): CollectionEntry[] => {
  const path = `/repo/${name}`;
  return [
    entry({ collectionName: name, name, path }),
    entry({ collectionName: `${name}__docs`, path, parent: name, childName: "docs", collectionType: "docs" }),
    entry({ collectionName: `${name}__rules`, path, parent: name, childName: "rules", collectionType: "recipes" }),
  ];
};
const entries = [...project("alpha"), ...project("beta")];

const registry: RegistryLookup = {
  findByName: (name) => entries.find((e) => e.name === name) ?? null,
  findByPath: (path) => entries.find((e) => e.path === path && e.parent === undefined) ?? null,
  list: () => entries,
  get: (collectionName) => entries.find((e) => e.collectionName === collectionName) ?? null,
};
const groups: ProjectGroupLookup = {
  groupMembers: (name) => (name === "team" ? ["alpha", "beta"] : null),
  groupNames: () => ["team"],
};

function searched(input: SearchTargetInput): string[] {
  const resolution = resolveSearchTargets(registry, groups, input);
  if (resolution.kind !== "federated") throw new Error("expected a federated resolution");
  return resolution.targets.map((target) => `${target.project}/${target.collection}`);
}

describe("recipes collections in federation", () => {
  it.each<[string, SearchTargetInput, string[]]>([
    ["one project", { project: "alpha", collection: "*" }, ["alpha/main", "alpha/docs"]],
    ["one path", { path: "/repo/alpha", collection: "*" }, ["alpha/main", "alpha/docs"]],
    [
      "a project list",
      { project: ["alpha", "beta"], collection: "*" },
      ["alpha/main", "alpha/docs", "beta/main", "beta/docs"],
    ],
    [
      "a path list",
      { path: ["/repo/alpha", "/repo/beta"], collection: "*" },
      ["alpha/main", "alpha/docs", "beta/main", "beta/docs"],
    ],
    ["a group", { group: "team", collection: "*" }, ["alpha/main", "alpha/docs", "beta/main", "beta/docs"]],
  ])("`*` over %s leaves them out", (_scope, input, expected) => {
    expect(searched(input)).toEqual(expected);
  });

  it("a list and a group read them when they are named", () => {
    expect(searched({ project: "alpha", collection: ["main", "rules"] })).toEqual(["alpha/main", "alpha/rules"]);
    expect(searched({ group: "team", collection: "rules" })).toEqual(["alpha/rules", "beta/rules"]);
  });

  it("one name alone stays a single-collection read", () => {
    expect(resolveSearchTargets(registry, groups, { project: "alpha", collection: "rules" })).toEqual({
      kind: "single",
      input: { project: "alpha", path: undefined, collection: "rules" },
    });
  });
});

describe("recipes collections in find_symbol without a collection", () => {
  const familyOf = (request: Parameters<typeof addressFamilyTargets>[1]): string[] | undefined =>
    addressFamilyTargets(registry, request)?.map((target) => target.collection);

  it("an address is read where it lives, the recipes collection included", () => {
    expect(familyOf({ project: "alpha" })).toEqual(["main", "docs", "rules"]);
  });

  it("a `contains` text search leaves them out", () => {
    expect(familyOf({ project: "alpha", contains: ["retry"] })).toEqual(["main", "docs"]);
  });
});

it("sibling diagnostics still see a recipes collection", () => {
  expect(siblingCollectionTargetsOf(registry, "alpha").map((target) => target.collection)).toEqual(["docs", "rules"]);
});
