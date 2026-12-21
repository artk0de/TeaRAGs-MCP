import { describe, expect, it } from "vitest";

import { registryEntryAddressOf, type CollectionEntry } from "../../../src/core/contracts/types/registry.js";

type EntryFields = Omit<Partial<CollectionEntry>, "name"> & Pick<CollectionEntry, "collectionName"> & { name?: string };

const entry = (fields: EntryFields): CollectionEntry => ({
  name: null,
  path: "/repo",
  embeddingModel: "m",
  embeddingDimensions: 1,
  qdrantUrl: "u",
  indexedAt: "t",
  teaRagsVersion: "v",
  chunksCount: 0,
  ...fields,
});

/**
 * bd tea-rags-mcp-glhrl: a sub-collection child has no `name` of its own — a
 * caller reaches it through the parent's alias plus `--collection <childName>`.
 */
describe("registryEntryAddressOf", () => {
  const parent = entry({ collectionName: "code_abc", name: "proj" });
  const child = entry({ collectionName: "code_abc__docs", parent: "code_abc", childName: "docs" });
  const lookup = (name: string): CollectionEntry | undefined =>
    [parent, child].find((candidate) => candidate.collectionName === name);

  it("addresses a top-level project by its own alias", () => {
    expect(registryEntryAddressOf(parent, lookup)).toEqual({ project: "proj" });
  });

  it("addresses a child by its parent's alias and its declared name", () => {
    expect(registryEntryAddressOf(child, lookup)).toEqual({ project: "proj", collection: "docs" });
  });

  it("keeps the child's collection when its parent has no alias", () => {
    const unnamed = entry({ collectionName: "code_abc" });

    expect(registryEntryAddressOf(child, () => unnamed)).toEqual({ collection: "docs" });
  });

  it("falls back to the child's collection name when it declares no childName", () => {
    const legacy = entry({ collectionName: "code_abc__x", parent: "code_abc" });

    expect(registryEntryAddressOf(legacy, lookup)).toEqual({ project: "proj", collection: "code_abc__x" });
  });

  it("carries nothing for an unnamed top-level entry", () => {
    expect(registryEntryAddressOf(entry({ collectionName: "code_raw" }), lookup)).toEqual({});
  });
});
