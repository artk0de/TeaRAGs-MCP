/**
 * resolveChildCollectionEnv — the env chain of a sub-collection (bd
 * tea-rags-mcp-fl2q.2.5, spec §3 "Env chain of a sub-collection"):
 * declaration env > parent config.local.yml > parent config.yml > child stamp
 * (no child stamp → the parent stamp) > default, under the part-1 live /
 * rebuild rule, plus the identity rule — a child embedding with another model
 * than its parent never inherits the parent's endpoints.
 */

import { describe, expect, it } from "vitest";

import type { ProjectConfigEnv } from "../../../../../src/core/contracts/types/project-config.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import {
  resolveChildCollectionEnv,
  resolveProjectEnv,
} from "../../../../../src/core/domains/maintenance/registry/env-resolution.js";

function entry(over: Partial<CollectionEntry>): CollectionEntry {
  return {
    collectionName: "code_parent",
    path: "/repo",
    name: "repo",
    embeddingModel: "model-parent",
    embeddingBaseUrl: "http://parent-endpoint:8080",
    embeddingDimensions: 768,
    qdrantUrl: "http://127.0.0.1:6333",
    indexedAt: "2026-12-01T00:00:00Z",
    teaRagsVersion: "1.52.0",
    chunksCount: 10,
    ...over,
  };
}

const parentStamp = entry({ codegraphEnabled: true, env: { INGEST_CHUNK_OVERLAP: "300" } });

function childEntry(over: Partial<CollectionEntry> = {}): CollectionEntry {
  return entry({
    collectionName: "code_parent__docs",
    name: null,
    parent: "code_parent",
    childName: "docs",
    embeddingModel: "model-parent",
    ...over,
  });
}

function config(env: Record<string, string>, local: string[] = []): ProjectConfigEnv {
  return {
    env,
    sourceOf: Object.fromEntries(
      Object.keys(env).map((k) => [k, local.includes(k) ? "config.local.yml" : "config.yml"]),
    ),
  };
}

describe("resolveChildCollectionEnv", () => {
  it("applies the declaration's model over the parent config's model", () => {
    const resolved = resolveChildCollectionEnv({
      child: undefined,
      declarationEnv: { EMBEDDING_MODEL: "model-docs" },
      parentProjectConfig: config({ EMBEDDING_MODEL: "model-config" }),
      parentStamp,
      ambient: {},
      mode: "rebuild",
    });

    expect(resolved.env.EMBEDDING_MODEL).toBe("model-docs");
  });

  it("drops the parent's endpoints when the child's model differs from the parent's", () => {
    const resolved = resolveChildCollectionEnv({
      child: undefined,
      declarationEnv: { EMBEDDING_MODEL: "model-docs" },
      parentProjectConfig: config({ EMBEDDING_FALLBACK_URL: "http://parent-fallback:8080" }),
      parentStamp,
      ambient: { OLLAMA_URL: "http://server-endpoint:11434" },
      mode: "live",
    });

    expect(resolved.env.EMBEDDING_MODEL).toBe("model-docs");
    expect(resolved.env).not.toHaveProperty("EMBEDDING_BASE_URL");
    expect(resolved.env).not.toHaveProperty("OLLAMA_URL");
    expect(resolved.env).not.toHaveProperty("EMBEDDING_FALLBACK_URL");
    expect(resolved.env).not.toHaveProperty("OLLAMA_FALLBACK_URL");
  });

  it("keeps the endpoints the child's own declaration names next to its model", () => {
    const resolved = resolveChildCollectionEnv({
      child: undefined,
      declarationEnv: { EMBEDDING_MODEL: "model-docs", EMBEDDING_BASE_URL: "http://docs-endpoint:8080" },
      parentProjectConfig: undefined,
      parentStamp,
      ambient: {},
      mode: "live",
    });

    expect(resolved.env.EMBEDDING_BASE_URL).toBe("http://docs-endpoint:8080");
  });

  it("keeps the parent's endpoints when the child embeds with the parent's model", () => {
    const resolved = resolveChildCollectionEnv({
      child: undefined,
      declarationEnv: { EMBEDDING_MODEL: "model-parent" },
      parentProjectConfig: config({ EMBEDDING_FALLBACK_URL: "http://parent-fallback:8080" }),
      parentStamp,
      ambient: {},
      mode: "live",
    });

    expect(resolved.env.EMBEDDING_BASE_URL).toBe("http://parent-endpoint:8080");
    expect(resolved.env.EMBEDDING_FALLBACK_URL).toBe("http://parent-fallback:8080");
  });

  it("holds a live child's stamped model against the ambient model", () => {
    const resolved = resolveChildCollectionEnv({
      child: childEntry({ embeddingModel: "model-docs", embeddingBaseUrl: "http://docs-endpoint:8080" }),
      declarationEnv: {},
      parentProjectConfig: undefined,
      parentStamp,
      ambient: { EMBEDDING_MODEL: "model-ambient" },
      mode: "live",
    });

    expect(resolved.env.EMBEDDING_MODEL).toBe("model-docs");
    expect(resolved.identityDrift).toEqual([
      { key: "EMBEDDING_MODEL", declared: "model-ambient", indexed: "model-docs", source: "env" },
    ]);
  });

  it("indexes a child with no stamp as a rebuild: the ambient env re-shapes it", () => {
    const resolved = resolveChildCollectionEnv({
      child: undefined,
      declarationEnv: {},
      parentProjectConfig: undefined,
      parentStamp,
      ambient: { INGEST_CHUNK_OVERLAP: "900" },
      mode: "live",
    });

    expect(resolved.env.INGEST_CHUNK_OVERLAP).toBe("900");
    expect(resolved.identityDrift).toEqual([]);
  });

  it("carries a declaration's CODEGRAPH_ENABLED=false into the env over the parent's enrichment flag", () => {
    const resolved = resolveChildCollectionEnv({
      child: undefined,
      declarationEnv: { CODEGRAPH_ENABLED: "false" },
      parentProjectConfig: config({ CODEGRAPH_ENABLED: "true" }),
      parentStamp,
      ambient: {},
      mode: "live",
    });

    expect(resolved.env.CODEGRAPH_ENABLED).toBe("false");
  });

  it("inherits the parent's enrichment flags when the declaration is silent", () => {
    const resolved = resolveChildCollectionEnv({
      child: undefined,
      declarationEnv: {},
      parentProjectConfig: undefined,
      parentStamp: entry({ codegraphEnabled: false }),
      ambient: {},
      mode: "live",
    });

    expect(resolved.env.CODEGRAPH_ENABLED).toBe("false");
  });

  it("reports identity drift when the declaration's model differs from the child's stamp", () => {
    const resolved = resolveChildCollectionEnv({
      child: childEntry({ embeddingModel: "model-docs" }),
      declarationEnv: { EMBEDDING_MODEL: "model-docs-next" },
      parentProjectConfig: undefined,
      parentStamp,
      ambient: {},
      mode: "live",
    });

    expect(resolved.env.EMBEDDING_MODEL).toBe("model-docs");
    expect(resolved.identityDrift).toEqual([
      { key: "EMBEDDING_MODEL", declared: "model-docs-next", indexed: "model-docs", source: "collections.yml" },
    ]);
  });

  it("applies the declaration's model on a rebuild of a stamped child", () => {
    const resolved = resolveChildCollectionEnv({
      child: childEntry({ embeddingModel: "model-docs" }),
      declarationEnv: { EMBEDDING_MODEL: "model-docs-next" },
      parentProjectConfig: undefined,
      parentStamp,
      ambient: {},
      mode: "rebuild",
    });

    expect(resolved.env.EMBEDDING_MODEL).toBe("model-docs-next");
    expect(resolved.identityDrift).toEqual([]);
  });

  it("resolves a child with an empty declaration exactly as the parent resolves", () => {
    const parentConfig = config({ INGEST_CHUNK_OVERLAP: "600", CODEGRAPH_ENABLED: "false" }, ["CODEGRAPH_ENABLED"]);
    const ambient = { INGEST_PIPELINE_CONCURRENCY: "4" };
    const parent = resolveProjectEnv(parentStamp, ambient, "live", parentConfig);

    const resolved = resolveChildCollectionEnv({
      child: undefined,
      declarationEnv: {},
      parentProjectConfig: parentConfig,
      parentStamp,
      ambient,
      mode: "live",
    });

    expect(resolved.overlay).toEqual(parent.overlay);
    expect(resolved.env).toEqual({ ...ambient, ...parent.overlay });
    expect(resolved.env.EMBEDDING_MODEL).toBe("model-parent");
  });

  it("follows the parent's HELD model, not the parent config's, when the child declares none", () => {
    const resolved = resolveChildCollectionEnv({
      child: undefined,
      declarationEnv: {},
      parentProjectConfig: config({
        EMBEDDING_MODEL: "model-config",
        EMBEDDING_BASE_URL: "http://config-endpoint:8080",
      }),
      parentStamp,
      ambient: { EMBEDDING_MODEL: "model-ambient" },
      mode: "live",
    });

    expect(resolved.env.EMBEDDING_MODEL).toBe("model-parent");
    expect(resolved.env.EMBEDDING_BASE_URL).toBe("http://parent-endpoint:8080");
  });

  it("follows the parent's rebuilt model when the whole project rebuilds", () => {
    const resolved = resolveChildCollectionEnv({
      child: undefined,
      declarationEnv: {},
      parentProjectConfig: config({ EMBEDDING_MODEL: "model-config" }),
      parentStamp,
      ambient: {},
      mode: "rebuild",
    });

    expect(resolved.env.EMBEDDING_MODEL).toBe("model-config");
  });

  it("lets the ambient env outrank the child stamp for a runtime group in a live run", () => {
    const resolved = resolveChildCollectionEnv({
      child: childEntry({ env: { TRAJECTORY_GIT_BLAME_POOL_SIZE: "2" } }),
      declarationEnv: {},
      parentProjectConfig: undefined,
      parentStamp,
      ambient: { TRAJECTORY_GIT_BLAME_POOL_SIZE: "8" },
      mode: "live",
    });

    expect(resolved.env.TRAJECTORY_GIT_BLAME_POOL_SIZE).toBe("8");
    expect(resolved.overlay).not.toHaveProperty("TRAJECTORY_GIT_BLAME_POOL_SIZE");
  });

  it("replaces every spelling of a canonical declaration key's group, once", () => {
    const resolved = resolveChildCollectionEnv({
      child: undefined,
      declarationEnv: { EMBEDDING_BASE_URL: "http://docs-endpoint:8080" },
      parentProjectConfig: undefined,
      parentStamp,
      ambient: { OLLAMA_URL: "http://server-endpoint:11434" },
      mode: "live",
    });

    expect(resolved.env.EMBEDDING_BASE_URL).toBe("http://docs-endpoint:8080");
    expect(resolved.env).not.toHaveProperty("OLLAMA_URL");
    expect(resolved.overlay).toEqual(expect.objectContaining({ EMBEDDING_BASE_URL: "http://docs-endpoint:8080" }));
    expect(Object.keys(resolved.overlay).filter((k) => k === "OLLAMA_URL")).toEqual([]);
  });
});
