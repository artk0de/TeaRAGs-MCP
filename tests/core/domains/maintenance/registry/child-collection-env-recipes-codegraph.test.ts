/** Codegraph of a recipes collection whose declaration does not mention it (hyp8y.1.2): the type decides. */
import { describe, expect, it } from "vitest";

import type { CollectionContentType } from "../../../../../src/core/contracts/types/project-config.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import { resolveChildCollectionEnv } from "../../../../../src/core/domains/maintenance/registry/env-resolution.js";

const parentStamp = {
  collectionName: "code_p",
  path: "/repo",
  name: "repo",
  embeddingModel: "m",
  embeddingDimensions: 8,
  qdrantUrl: "http://q",
  indexedAt: "2026-12-01T00:00:00Z",
  teaRagsVersion: "1",
  chunksCount: 1,
  codegraphEnabled: true,
} satisfies CollectionEntry;
const stampedChild: CollectionEntry = { ...parentStamp, collectionName: "code_p__rules", parent: "code_p", name: null };

const codegraphOf = (
  collectionType: CollectionContentType,
  over: Partial<Parameters<typeof resolveChildCollectionEnv>[0]> = {},
): string | undefined =>
  resolveChildCollectionEnv({
    child: undefined,
    collectionType,
    declarationEnv: {},
    parentProjectConfig: undefined,
    parentStamp,
    ambient: {},
    mode: "rebuild",
    ...over,
  }).env.CODEGRAPH_ENABLED;

describe("resolveChildCollectionEnv — codegraph of a recipes collection", () => {
  it("is off on a first index although the parent runs it", () => {
    expect(codegraphOf("recipes")).toBe("false");
  });

  it("is off although the project config or the ambient env turns it on", () => {
    const on = { CODEGRAPH_ENABLED: "true" };

    expect(codegraphOf("recipes", { ambient: on })).toBe("false");
    expect(
      codegraphOf("recipes", { parentProjectConfig: { env: on, sourceOf: { CODEGRAPH_ENABLED: "config.yml" } } }),
    ).toBe("false");
  });

  it("is off on a live run of a child stamped with it on", () => {
    expect(codegraphOf("recipes", { child: stampedChild, mode: "live" })).toBe("false");
  });

  it("follows a hand-written value", () => {
    expect(codegraphOf("recipes", { declarationEnv: { CODEGRAPH_ENABLED: "true" } })).toBe("true");
  });

  it("a docs collection without the key inherits the parent's (pin)", () => {
    expect(codegraphOf("docs")).toBe("true");
  });
});
