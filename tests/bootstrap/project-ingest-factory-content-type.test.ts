/**
 * A child collection's declared content type reaches the facade its index run
 * uses (bd tea-rags-mcp-hyp8y.1.6). Recipes are chunked differently from any
 * other collection, so a recipes child never shares a facade with a collection
 * that merely resolves to the same env.
 */

import { describe, expect, it, vi } from "vitest";

import { ProjectIngestFactory } from "../../src/bootstrap/project-ingest-factory.js";
import type { CollectionEntry } from "../../src/core/contracts/types/registry.js";

const bare = {
  collectionName: "code_alpha",
  path: "/repo/alpha",
  name: "alpha",
  indexedAt: "2026-12-23T00:00:00.000Z",
  embeddingModel: "",
  qdrantUrl: "",
} as CollectionEntry;

const recipesEntry = {
  ...bare,
  collectionName: "code_alpha__recipes",
  name: null,
  parent: "code_alpha",
  childName: "recipes",
  collectionType: "recipes",
} as CollectionEntry;

function factoryWith(buildIngest: (...args: unknown[]) => unknown): ProjectIngestFactory {
  return new ProjectIngestFactory({
    registry: {
      findByPath: (path: string) => (path === bare.path ? bare : null),
      findByName: () => null,
      list: () => [bare],
      get: () => null,
      childrenOf: () => [],
    } as never,
    processIngest: { id: "process" } as never,
    buildIngest: buildIngest as never,
    ambientEnv: {},
  });
}

describe("ProjectIngestFactory — collection content type", () => {
  it("builds a recipes child its own facade carrying the type, once", async () => {
    const buildIngest = vi.fn(() => ({ id: "recipes" }));
    const factory = factoryWith(buildIngest);

    const first = await factory.forCollection({ parent: bare, declarationEnv: {}, collectionType: "recipes" });
    const second = await factory.forCollection({ parent: bare, declarationEnv: {}, collectionType: "recipes" });
    const main = await factory.forPath("/repo/alpha");

    expect(first).toEqual({ id: "recipes" });
    expect(second).toBe(first);
    expect(main).toEqual({ id: "process" });
    expect(buildIngest).toHaveBeenCalledTimes(1);
    expect(buildIngest).toHaveBeenCalledWith(expect.any(Object), "recipes");
  });

  it("does not share it with another child resolving to the same env", async () => {
    let built = 0;
    const factory = factoryWith(() => ({ id: `built-${++built}` }));
    const declarationEnv = { EMBEDDING_MODEL: "shared-model" };

    const recipes = await factory.forCollection({ parent: bare, declarationEnv, collectionType: "recipes" });
    const other = await factory.forCollection({ parent: bare, declarationEnv, collectionType: "other" });

    expect(other).not.toBe(recipes);
  });

  it("reads a registered child's stamped type when the caller names none", async () => {
    const buildIngest = vi.fn(() => ({ id: "recipes" }));

    await factoryWith(buildIngest).forCollection({ entry: recipesEntry, parent: bare, declarationEnv: {} });

    expect(buildIngest).toHaveBeenCalledWith(expect.any(Object), "recipes");
  });
});
