/**
 * What a provider says about the settings, besides its model, that decide its
 * vectors — a cache of vectors keyed by model alone would mix two of them.
 */
import { describe, expect, it } from "vitest";

import { EmbeddingProviderFactory } from "../../../../src/core/adapters/embeddings/factory.js";
import type { EmbeddingConfig } from "../../../../src/core/contracts/types/config.js";

const vectorSettingsOf = (over: Partial<EmbeddingConfig>): string | undefined =>
  EmbeddingProviderFactory.create({
    provider: "llama-server",
    model: "acme/unknown",
    baseUrl: "http://127.0.0.1:1",
    device: "auto",
    tune: {},
    ...over,
  } as EmbeddingConfig).vectorSettings;

describe("EmbeddingProvider#vectorSettings", () => {
  it("is absent for a project that sets none of the settings", () => {
    expect(vectorSettingsOf({})).toBeUndefined();
    expect(vectorSettingsOf({ documentPrefix: "" })).toBeUndefined();
  });

  it("is absent when only the query prefix is set: no document vector depends on it", () => {
    expect(vectorSettingsOf({ queryPrefix: "query: " })).toBeUndefined();
  });

  it("tells apart every pooling, document prefix and dimension setting", () => {
    const distinct = new Set([
      vectorSettingsOf({}),
      vectorSettingsOf({ pooling: "mean" }),
      vectorSettingsOf({ pooling: "cls" }),
      vectorSettingsOf({ documentPrefix: "passage: " }),
      vectorSettingsOf({ documentPrefix: "document: " }),
      vectorSettingsOf({ documentPrefix: "passage: ", pooling: "cls" }),
      vectorSettingsOf({ dimensions: 512 }),
      vectorSettingsOf({ dimensions: 1024 }),
    ]);

    expect(distinct.size).toBe(8);
  });
});
