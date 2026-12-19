/**
 * ProjectIngestFactory#forCollection — the IngestFacade an index run of a
 * sub-collection uses (bd tea-rags-mcp-fl2q.2.5). The env comes from
 * `resolveChildCollectionEnv`; the facade comes from the SAME env-keyed memo as
 * `forPath`, so a child that resolves to its parent's env shares its facade.
 */

import { describe, expect, it } from "vitest";

import { ProjectIngestFactory } from "../../src/bootstrap/project-ingest-factory.js";
import { ProjectConfigError } from "../../src/core/adapters/filesystem/project-config-errors.js";
import type { ProjectConfigEnv } from "../../src/core/contracts/types/project-config.js";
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

const parent = entry({ env: { INGEST_CHUNK_OVERLAP: "450" } });

function registryOf(entries: CollectionEntry[]): {
  findByName: (n: string) => CollectionEntry | null;
  findByPath: (p: string) => CollectionEntry | null;
  list: () => CollectionEntry[];
  get: (collectionName: string) => CollectionEntry | null;
} {
  return {
    findByName: (n) => entries.find((e) => e.name === n) ?? null,
    findByPath: (p) => entries.find((e) => e.path === p && e.parent === undefined) ?? null,
    list: () => entries,
    get: (c) => entries.find((e) => e.collectionName === c) ?? null,
  };
}

const facade = (id: string): { id: string } => ({ id });

function factoryWith(options: {
  built: Record<string, string>[];
  projectConfigOf?: (root: string) => ProjectConfigEnv;
  ambientEnv?: NodeJS.ProcessEnv;
}): ProjectIngestFactory {
  return new ProjectIngestFactory({
    registry: registryOf([parent]),
    processIngest: facade("process") as never,
    buildIngest: (env) => {
      options.built.push(env);
      return facade(`built-${options.built.length}`) as never;
    },
    ambientEnv: options.ambientEnv ?? {},
    projectConfigOf: options.projectConfigOf,
  });
}

describe("ProjectIngestFactory#forCollection", () => {
  it("shares the parent's facade when the child resolves to the parent's env", async () => {
    const built: Record<string, string>[] = [];
    const factory = factoryWith({ built });

    const forParent = await factory.forPath("/repo/alpha");
    const forChild = await factory.forCollection({ parent, declarationEnv: {} });

    expect(forChild).toBe(forParent);
    expect(built).toHaveLength(1);
  });

  it("builds one facade per distinct child env and memoises it", async () => {
    const built: Record<string, string>[] = [];
    const factory = factoryWith({ built });
    const docs = { parent, declarationEnv: { EMBEDDING_MODEL: "model-docs" } };

    const first = await factory.forCollection(docs);
    const second = await factory.forCollection(docs);

    expect(second).toBe(first);
    expect(built).toHaveLength(1);
    expect(built[0].EMBEDDING_MODEL).toBe("model-docs");
    expect(built[0].INGEST_CHUNK_OVERLAP).toBe("450");
  });

  it("returns the process facade when the child's env adds nothing to the ambient env", async () => {
    const built: Record<string, string>[] = [];
    const bare = entry({ qdrantUrl: "", embeddingModel: "" });
    const factory = new ProjectIngestFactory({
      registry: registryOf([bare]),
      processIngest: facade("process") as never,
      buildIngest: (env) => {
        built.push(env);
        return facade("scoped") as never;
      },
      ambientEnv: {},
    });

    expect(await factory.forCollection({ parent: bare, declarationEnv: {} })).toEqual(facade("process"));
    expect(built).toHaveLength(0);
  });

  it("holds a stamped child's model in a live run and applies the declaration's on a rebuild", async () => {
    const built: Record<string, string>[] = [];
    const factory = factoryWith({ built });
    const child = entry({
      collectionName: "code_alpha__docs",
      name: null,
      parent: "code_alpha",
      childName: "docs",
      embeddingModel: "model-docs",
    });

    await factory.forCollection({ entry: child, parent, declarationEnv: { EMBEDDING_MODEL: "model-docs-next" } });
    await factory.forCollection(
      { entry: child, parent, declarationEnv: { EMBEDDING_MODEL: "model-docs-next" } },
      { mode: "rebuild" },
    );

    expect(built.map((env) => env.EMBEDDING_MODEL)).toEqual(["model-docs", "model-docs-next"]);
  });

  it("reads the PARENT's project config and lets the declaration outrank it", async () => {
    const built: Record<string, string>[] = [];
    const roots: string[] = [];
    const factory = factoryWith({
      built,
      projectConfigOf: (root) => {
        roots.push(root);
        return { env: { INGEST_CHUNK_OVERLAP: "600", CODEGRAPH_ENABLED: "true" }, sourceOf: {} };
      },
    });

    await factory.forCollection({ parent, declarationEnv: { CODEGRAPH_ENABLED: "false" } });

    expect(roots).toEqual(["/repo/alpha"]);
    expect(built[0]).toMatchObject({ INGEST_CHUNK_OVERLAP: "600", CODEGRAPH_ENABLED: "false" });
  });

  it("rejects with the parent config reader's ProjectConfigError", async () => {
    const factory = factoryWith({
      built: [],
      projectConfigOf: () => {
        throw new ProjectConfigError("/repo/alpha/.tea-rags/config.yml", "invalid YAML");
      },
    });

    await expect(factory.forCollection({ parent, declarationEnv: {} })).rejects.toBeInstanceOf(ProjectConfigError);
  });

  it("embeds a first-indexed docs child of a managed llama-server parent with the docs default model", async () => {
    const built: Record<string, string>[] = [];
    const factory = factoryWith({ built });
    const managed = entry({ env: { LLAMA_SERVER_MANAGED: "true", EMBEDDING_MODEL: "model-parent" } });

    await factory.forCollection({ parent: managed, declarationEnv: {}, collectionType: "docs" });
    await factory.forCollection({ parent: managed, declarationEnv: {}, collectionType: "code" });

    expect(built.map((env) => env.EMBEDDING_MODEL)).toEqual([
      "ibm-granite/granite-embedding-311m-multilingual-r2",
      "model-parent",
    ]);
  });
});
