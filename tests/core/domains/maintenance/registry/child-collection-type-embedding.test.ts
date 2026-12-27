/**
 * The embedding runtime of a recipes collection, decided when its env is
 * resolved and not when the collection is declared (bd tea-rags-mcp-in1yu.6).
 */
import { describe, expect, it } from "vitest";

import { parseAppConfigZod } from "../../../../../src/bootstrap/config/parse.js";
import type {
  CollectionContentType,
  ProjectConfigEnv,
} from "../../../../../src/core/contracts/types/project-config.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import {
  projectConfigForEntry,
  resolveChildCollectionEnv,
  resolveProjectEnv,
} from "../../../../../src/core/domains/maintenance/registry/env-resolution.js";

const GRANITE = "ibm-granite/granite-embedding-english-r2";
const GRANITE_ONNX = "onnx-community/granite-embedding-english-r2-ONNX-fp16";

function parentWith(env: Record<string, string>, over: Partial<CollectionEntry> = {}): CollectionEntry {
  return {
    collectionName: "code_p",
    path: "/repo",
    name: "repo",
    embeddingModel: "model-parent",
    embeddingDimensions: 8,
    qdrantUrl: "http://q",
    indexedAt: "2026-12-01T00:00:00Z",
    teaRagsVersion: "1",
    chunksCount: 1,
    env,
    ...over,
  };
}

function recipesChild(embeddingModel: string, env: Record<string, string>): CollectionEntry {
  return parentWith(env, {
    collectionName: "code_p__recipes",
    name: null,
    parent: "code_p",
    childName: "recipes",
    collectionType: "recipes",
    embeddingModel,
    codegraphEnabled: false,
  });
}

const config = (env: Record<string, string>): ProjectConfigEnv => ({
  env,
  sourceOf: Object.fromEntries(Object.keys(env).map((key) => [key, "config.yml" as const])),
});

type Input = Parameters<typeof resolveChildCollectionEnv>[0];
const resolve = (over: Partial<Input>) =>
  resolveChildCollectionEnv({
    child: undefined,
    collectionType: "recipes",
    declarationEnv: {},
    parentProjectConfig: undefined,
    parentStamp: parentWith({}),
    ambient: {},
    mode: "rebuild",
    ...over,
  });

/** The two keys that pick the runtime, as the run's config parser reads them. */
const runtimeOf = (env: Record<string, string>) => {
  const { provider, model } = parseAppConfigZod(env).embedding;
  return { provider, model };
};

describe("resolveChildCollectionEnv — the runtime of an undeclared recipes collection", () => {
  it("is the project's llama-server with the type's model, never the project's endpoint", () => {
    const { env } = resolve({
      parentStamp: parentWith({ EMBEDDING_PROVIDER: "llama-server" }, { embeddingBaseUrl: "http://parent:8080" }),
    });

    expect(env).toMatchObject({ EMBEDDING_PROVIDER: "llama-server", EMBEDDING_MODEL: GRANITE });
    expect(env).not.toHaveProperty("EMBEDDING_BASE_URL");
  });

  it("is the managed pool with the type's model under the marker", () => {
    const { env } = resolve({ parentStamp: parentWith({ LLAMA_SERVER_MANAGED: "true" }) });

    expect(env).toMatchObject({ LLAMA_SERVER_MANAGED: "true", EMBEDDING_MODEL: GRANITE });
    expect(env).not.toHaveProperty("EMBEDDING_PROVIDER");
  });

  it.each(["ollama", "openai", "voyage", "cohere", "onnx", undefined])(
    "is the ONNX build when the project provider is %s",
    (provider) => {
      const { env } = resolve({ parentStamp: parentWith(provider ? { EMBEDDING_PROVIDER: provider } : {}) });

      expect(env).toMatchObject({ EMBEDDING_PROVIDER: "onnx", EMBEDDING_MODEL: GRANITE_ONNX });
    },
  );

  it("follows the provider the project config declares when the stamp records none", () => {
    const { env } = resolve({ parentProjectConfig: config({ EMBEDDING_PROVIDER: "llama-server" }) });

    expect(env).toMatchObject({ EMBEDDING_PROVIDER: "llama-server", EMBEDDING_MODEL: GRANITE });
  });

  it("follows the binding the project keeps, not an ambient one it holds out", () => {
    const { env } = resolve({
      parentStamp: parentWith({ LLAMA_SERVER_MANAGED: "true" }),
      ambient: { EMBEDDING_PROVIDER: "ollama", EMBEDDING_BASE_URL: "http://ambient:11434" },
      mode: "live",
    });

    expect(runtimeOf(env)).toEqual({ provider: "llama-server", model: GRANITE });
  });

  it("changes with the project's provider when the collection is rebuilt", () => {
    const onnx = recipesChild(GRANITE_ONNX, { EMBEDDING_PROVIDER: "onnx" });
    const managed = recipesChild(GRANITE, { LLAMA_SERVER_MANAGED: "true" });

    expect(runtimeOf(resolve({ child: onnx, parentStamp: parentWith({ LLAMA_SERVER_MANAGED: "true" }) }).env)).toEqual({
      provider: "llama-server",
      model: GRANITE,
    });
    expect(
      runtimeOf(resolve({ child: managed, parentStamp: parentWith({ EMBEDDING_PROVIDER: "ollama" }) }).env),
    ).toEqual({ provider: "onnx", model: GRANITE_ONNX });
  });
});

describe("resolveChildCollectionEnv — a recipes declaration that names part of its runtime", () => {
  it.each(["llama-server", "ollama"])("keeps a declared model on a %s project and adds no provider", (provider) => {
    const { env } = resolve({
      declarationEnv: { EMBEDDING_MODEL: "bge-m3" },
      parentStamp: parentWith({ EMBEDDING_PROVIDER: provider }),
    });

    expect(env).toMatchObject({ EMBEDDING_PROVIDER: provider, EMBEDDING_MODEL: "bge-m3" });
  });

  it("lets a declared provider decide the build over the project's", () => {
    expect(
      runtimeOf(
        resolve({
          declarationEnv: { EMBEDDING_PROVIDER: "onnx" },
          parentStamp: parentWith({ LLAMA_SERVER_MANAGED: "true" }),
        }).env,
      ),
    ).toEqual({ provider: "onnx", model: GRANITE_ONNX });
    expect(
      runtimeOf(
        resolve({
          declarationEnv: { EMBEDDING_PROVIDER: "llama-server" },
          parentStamp: parentWith({ EMBEDDING_PROVIDER: "ollama" }),
        }).env,
      ),
    ).toEqual({ provider: "llama-server", model: GRANITE });
  });

  it("adds no model beside a provider that serves neither build, or beside a declared endpoint", () => {
    const parentStamp = parentWith({ EMBEDDING_PROVIDER: "ollama" });

    expect(resolve({ declarationEnv: { EMBEDDING_PROVIDER: "openai" }, parentStamp }).env).toMatchObject({
      EMBEDDING_PROVIDER: "openai",
      EMBEDDING_MODEL: "model-parent",
    });
    expect(resolve({ declarationEnv: { EMBEDDING_BASE_URL: "http://host:1" }, parentStamp }).env).toMatchObject({
      EMBEDDING_PROVIDER: "ollama",
      EMBEDDING_MODEL: "model-parent",
      EMBEDDING_BASE_URL: "http://host:1",
    });
  });

  it.each<CollectionContentType>(["docs", "code", "tests", "config", "other"])(
    "a %s collection keeps the project's binding outside the managed pool",
    (collectionType) => {
      const parentStamp = parentWith({ EMBEDDING_PROVIDER: "ollama" });

      expect(resolve({ collectionType, parentStamp }).env).toMatchObject({
        EMBEDDING_PROVIDER: "ollama",
        EMBEDDING_MODEL: "model-parent",
      });
    },
  );
});

describe("a stamped recipes collection without declared env", () => {
  const child = recipesChild(GRANITE_ONNX, { EMBEDDING_PROVIDER: "onnx" });
  const projects: [string, Partial<Input>][] = [
    ["an Ollama stamp", { parentStamp: parentWith({ EMBEDDING_PROVIDER: "ollama" }) }],
    [
      "an Ollama project config",
      { parentProjectConfig: config({ EMBEDDING_PROVIDER: "ollama", EMBEDDING_MODEL: "model-parent" }) },
    ],
    ["a project config moved to the managed pool", { parentProjectConfig: config({ LLAMA_SERVER_MANAGED: "true" }) }],
  ];

  it.each(projects)("stays on its runtime without drift on a live run under %s", (_project, over) => {
    // The type comes from the stamp: a caller that holds only the entry leaves it out.
    const { env, identityDrift } = resolve({ child, collectionType: undefined, mode: "live", ...over });

    expect(runtimeOf(env)).toEqual({ provider: "onnx", model: GRANITE_ONNX });
    expect(env.CODEGRAPH_ENABLED).toBe("false");
    expect(identityDrift).toEqual([]);
  });

  it.each(projects)("resolves to its runtime for a query under %s", (_project, { parentProjectConfig }) => {
    const { overlay, identityDrift } = resolveProjectEnv(
      child,
      {},
      "live",
      projectConfigForEntry(child, parentProjectConfig),
    );

    expect(runtimeOf(overlay)).toEqual({ provider: "onnx", model: GRANITE_ONNX });
    expect(identityDrift).toEqual([]);
  });

  it("still reports a declared model its stamp was not built with", () => {
    const { identityDrift } = resolve({ child, declarationEnv: { EMBEDDING_MODEL: "bge-m3" }, mode: "live" });

    expect(identityDrift).toEqual([
      { key: "EMBEDDING_MODEL", declared: "bge-m3", indexed: GRANITE_ONNX, source: "collections.yml" },
    ]);
  });

  it("leaves the project config of any other entry untouched", () => {
    const declared = config({ EMBEDDING_PROVIDER: "ollama" });

    expect(projectConfigForEntry(parentWith({ EMBEDDING_PROVIDER: "onnx" }), declared)).toBe(declared);
    expect(projectConfigForEntry({ ...child, collectionType: "docs" }, declared)).toBe(declared);
  });
});
