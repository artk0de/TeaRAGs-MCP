import { describe, expect, it, vi } from "vitest";

import { queryEmbeddingProvider, type EmbeddingProvider } from "../../../../src/core/adapters/embeddings/base.js";
import { EmbeddingProviderFactory } from "../../../../src/core/adapters/embeddings/factory.js";
import { OllamaEmbeddings } from "../../../../src/core/adapters/embeddings/ollama.js";
import { withTextPrefixes } from "../../../../src/core/adapters/embeddings/prefixed-provider.js";
import type { EmbeddingConfig } from "../../../../src/core/contracts/types/config.js";

const vector = { embedding: [1], dimensions: 1 };

function fakeProvider() {
  return {
    embed: vi.fn(async (_text: string) => vector),
    embedBatch: vi.fn(async (texts: string[]) => texts.map(() => vector)),
    getDimensions: () => 1,
    getModel: () => "model-a",
    checkHealth: async () => true,
    getProviderName: () => "fake",
  } satisfies EmbeddingProvider;
}

describe("withTextPrefixes", () => {
  it("prepends the document prefix to indexed texts and the query prefix to queries only", async () => {
    const inner = fakeProvider();
    const provider = withTextPrefixes(inner, { query: "query: ", document: "passage: " });

    await provider.embed("a");
    await provider.embedBatch(["b", "c"], { maxRecoveryWaitMs: 0 });
    await queryEmbeddingProvider(provider).embed("d", { maxRecoveryWaitMs: 0 });
    await queryEmbeddingProvider(provider).embedBatch(["e"]);

    expect(inner.embed.mock.calls).toEqual([
      ["passage: a", undefined],
      ["query: d", { maxRecoveryWaitMs: 0 }],
    ]);
    expect(inner.embedBatch.mock.calls).toEqual([
      [["passage: b", "passage: c"], { maxRecoveryWaitMs: 0 }],
      [["query: e"], undefined],
    ]);
  });

  it("leaves the side without a prefix untouched", async () => {
    const inner = fakeProvider();
    const provider = withTextPrefixes(inner, { query: "query: " });

    await provider.embed("a");
    await queryEmbeddingProvider(withTextPrefixes(inner, { document: "passage: " })).embed("b");

    expect(inner.embed.mock.calls.map(([text]) => text)).toEqual(["a", "b"]);
  });

  it("returns the provider itself when neither prefix is set", () => {
    const inner = fakeProvider();

    expect(withTextPrefixes(inner, {})).toBe(inner);
    expect(queryEmbeddingProvider(inner)).toBe(inner);
  });

  it("prefixes once when the provider's batch falls back to its own single embeds", async () => {
    const seen: string[] = [];
    class SelfCallingProvider {
      async embed(text: string) {
        seen.push(text);
        return vector;
      }
      async embedBatch(texts: string[]) {
        return Promise.all(texts.map(async (text) => this.embed(text)));
      }
    }
    const provider = withTextPrefixes(new SelfCallingProvider() as unknown as EmbeddingProvider, { document: "p: " });

    await provider.embedBatch(["a"]);

    expect(seen).toEqual(["p: a"]);
  });
});

describe("EmbeddingProviderFactory text prefixes", () => {
  const config = (over: Partial<EmbeddingConfig>) =>
    ({ provider: "ollama", model: "m", dimensions: 3, tune: {}, ...over }) as EmbeddingConfig;

  it("applies configured prefixes and keeps the provider's class and hooks reachable", async () => {
    const embed = vi.spyOn(OllamaEmbeddings.prototype, "embed").mockResolvedValue(vector);
    try {
      const provider = EmbeddingProviderFactory.create(config({ queryPrefix: "q: ", documentPrefix: "d: " }));

      expect(provider).toBeInstanceOf(OllamaEmbeddings);
      const onFallbackSwitch = vi.fn();
      (provider as OllamaEmbeddings).onFallbackSwitch = onFallbackSwitch;
      await provider.embed("x");
      await queryEmbeddingProvider(provider).embed("x");

      expect(embed.mock.calls.map(([text]) => text)).toEqual(["d: x", "q: x"]);
      expect((embed.mock.contexts[0] as OllamaEmbeddings).onFallbackSwitch).toBe(onFallbackSwitch);
    } finally {
      embed.mockRestore();
    }
  });
});
