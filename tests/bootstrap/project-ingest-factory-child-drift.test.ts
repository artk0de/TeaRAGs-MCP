/**
 * ProjectIngestFactory#identityDriftForCollection — the identity drift of a
 * sub-collection's index run (bd tea-rags-mcp-bp46g.2): a model collections.yml
 * declares that a live run keeps the child's stamp against, the same resolution
 * `forCollection` builds the run's facade from.
 */

import { describe, expect, it } from "vitest";

import { ProjectIngestFactory } from "../../src/bootstrap/project-ingest-factory.js";
import type { CollectionEntry } from "../../src/core/contracts/types/registry.js";

function entry(over: Partial<CollectionEntry>): CollectionEntry {
  return {
    collectionName: "code_alpha",
    path: "/repo/alpha",
    name: "alpha",
    embeddingModel: "model-parent",
    embeddingDimensions: 768,
    qdrantUrl: "http://127.0.0.1:6333",
    indexedAt: "2026-12-01T00:00:00Z",
    teaRagsVersion: "1.52.0",
    chunksCount: 10,
    ...over,
  };
}

const parent = entry({});
const docsChild = entry({
  collectionName: "code_alpha__docs",
  name: null,
  parent: "code_alpha",
  childName: "docs",
  embeddingModel: "model-docs",
});
const declarationEnv = { EMBEDDING_MODEL: "model-docs-next" };

function factoryWith(built: Record<string, string>[]): ProjectIngestFactory {
  const entries = [parent, docsChild];
  return new ProjectIngestFactory({
    registry: {
      findByName: (n) => entries.find((e) => e.name === n) ?? null,
      findByPath: (p) => entries.find((e) => e.path === p && e.parent === undefined) ?? null,
      list: () => entries,
      get: (c) => entries.find((e) => e.collectionName === c) ?? null,
    },
    processIngest: { id: "process" } as never,
    buildIngest: (env) => {
      built.push(env);
      return { id: `built-${built.length}` } as never;
    },
    ambientEnv: {},
  });
}

describe("ProjectIngestFactory#identityDriftForCollection (bp46g.2)", () => {
  it("reports the collections.yml model a live run of a stamped child keeps the stamp against", () => {
    const drift = factoryWith([]).identityDriftForCollection({ entry: docsChild, parent, declarationEnv });
    expect(drift).toEqual([
      { key: "EMBEDDING_MODEL", declared: "model-docs-next", indexed: "model-docs", source: "collections.yml" },
    ]);
  });

  it("a rebuild applies the declaration: no drift", () => {
    const drift = factoryWith([]).identityDriftForCollection(
      { entry: docsChild, parent, declarationEnv },
      { mode: "rebuild" },
    );
    expect(drift).toEqual([]);
  });

  it("the live run itself keeps the stamped model the drift names", async () => {
    const built: Record<string, string>[] = [];
    await factoryWith(built).forCollection({ entry: docsChild, parent, declarationEnv });
    expect(built.at(-1)?.EMBEDDING_MODEL).toBe("model-docs");
  });
});
