/**
 * EMBEDDING_POOLING, EMBEDDING_QUERY_PREFIX, EMBEDDING_DOCUMENT_PREFIX: parsed,
 * recorded in the registry env, and taken from a sub-collection's `env`.
 */
import { describe, expect, it } from "vitest";

import { buildPinnedRegistryEnvSnapshot } from "../../src/bootstrap/config/env-snapshot.js";
import { parseAppConfigZod } from "../../src/bootstrap/config/parse.js";
import { resolveDomainEnvCodeDefaults } from "../../src/core/api/internal/domain-env-code-defaults.js";
import type { CollectionEntry } from "../../src/core/contracts/types/registry.js";
import { resolveChildCollectionEnv } from "../../src/core/domains/maintenance/registry/env-resolution.js";
import { ConfigValueInvalidError } from "../../src/core/primitives/errors/index.js";

const SETTINGS = {
  EMBEDDING_POOLING: "cls",
  EMBEDDING_QUERY_PREFIX: "query: ",
  EMBEDDING_DOCUMENT_PREFIX: "passage: ",
};
const SETTING_KEYS = Object.keys(SETTINGS);
const base = { EMBEDDING_PROVIDER: "onnx" };
const snapshotOf = (env: Record<string, string>) =>
  buildPinnedRegistryEnvSnapshot(parseAppConfigZod(env), resolveDomainEnvCodeDefaults());

const parentStamp: CollectionEntry = {
  collectionName: "code_parent",
  path: "/repo",
  name: "repo",
  embeddingModel: "model-parent",
  embeddingDimensions: 768,
  qdrantUrl: "http://127.0.0.1:6333",
  indexedAt: "2026-12-01T00:00:00Z",
  teaRagsVersion: "1.54.0",
  chunksCount: 10,
  env: { ...SETTINGS },
};
const childEnv = (declarationEnv: Record<string, string>, ambient: Record<string, string> = {}) =>
  resolveChildCollectionEnv({
    child: undefined,
    declarationEnv,
    parentProjectConfig: undefined,
    parentStamp,
    ambient,
    mode: "rebuild",
  }).env;

describe("embedding pooling and prefix keys", () => {
  it("parses the three keys, a trailing space included", () => {
    expect(parseAppConfigZod({ ...base, ...SETTINGS }).embedding).toMatchObject({
      pooling: "cls",
      queryPrefix: "query: ",
      documentPrefix: "passage: ",
    });
  });

  it("refuses an unknown pooling with a typed configuration error", () => {
    const parse = () => parseAppConfigZod({ ...base, EMBEDDING_POOLING: "max" });

    expect(parse).toThrow(ConfigValueInvalidError);
    expect(parse).toThrow(/pooling/);
  });

  it("records the keys that are set and nothing for a project that sets none", () => {
    expect(snapshotOf({ ...base, ...SETTINGS })).toMatchObject(SETTINGS);
    for (const key of SETTING_KEYS) expect(snapshotOf(base)).not.toHaveProperty(key);
  });

  it("applies the keys a sub-collection declares in its env", () => {
    const declared = { EMBEDDING_MODEL: "model-child", EMBEDDING_POOLING: "mean", EMBEDDING_QUERY_PREFIX: "ask: " };

    expect(childEnv(declared)).toMatchObject(declared);
  });

  it("does not hand the parent's settings to a child on another model", () => {
    const env = childEnv({ EMBEDDING_MODEL: "model-child" }, { EMBEDDING_MODEL: "model-parent", ...SETTINGS });

    for (const key of SETTING_KEYS) expect(env[key]).toBeUndefined();
  });

  it("keeps the parent's settings for a child on the parent's model", () => {
    expect(childEnv({})).toMatchObject(SETTINGS);
  });
});
