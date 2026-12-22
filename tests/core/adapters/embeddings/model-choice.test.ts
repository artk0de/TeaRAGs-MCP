import { describe, expect, it } from "vitest";

import {
  EMBEDDING_MODEL_CATALOG,
  type EmbeddingModelCatalogEntry,
} from "../../../../src/core/adapters/embeddings/model-catalog.js";
import {
  collectionTypeEmbeddingModel,
  MUNINN_COVERAGE_THRESHOLD,
  RUBY_SHARE_THRESHOLD,
  selectEmbeddingModelForCollection,
  selectEmbeddingModelForLanguages,
  SWIFT_SHARE_THRESHOLD,
} from "../../../../src/core/adapters/embeddings/model-choice.js";

/** The shipped catalog with Muninn-small published, as it will be once its GGUF is on Hugging Face. */
const CATALOG_WITH_MUNINN_PUBLISHED: readonly EmbeddingModelCatalogEntry[] = EMBEDDING_MODEL_CATALOG.map((entry) =>
  entry.id === "brokkai/Muninn-small"
    ? {
        ...entry,
        gguf: {
          repo: "tea-rags/Muninn-small-GGUF",
          file: "muninn-small-f16.gguf",
          revision: "a".repeat(40),
          sha256: "b".repeat(64),
          bytes: 1,
        },
      }
    : entry,
);

describe("selectEmbeddingModelForLanguages", () => {
  it("exposes the installer thresholds", () => {
    expect(RUBY_SHARE_THRESHOLD).toBe(0.05);
    expect(SWIFT_SHARE_THRESHOLD).toBe(0.05);
    expect(MUNINN_COVERAGE_THRESHOLD).toBe(0.8);
  });

  it("picks CodeRankEmbed when Ruby reaches 5% of code LOC", () => {
    const choice = selectEmbeddingModelForLanguages({ ruby: 0.06, typescript: 0.94 });
    expect(choice.model.id).toBe("nomic-ai/CodeRankEmbed");
    expect(choice.rule).toContain("ruby");
  });

  it("picks CodeRankEmbed when Swift reaches 5% of code LOC", () => {
    const choice = selectEmbeddingModelForLanguages({ swift: 0.5, python: 0.5 });
    expect(choice.model.id).toBe("nomic-ai/CodeRankEmbed");
    expect(choice.rule).toContain("swift");
  });

  it("falls through to CodeRankEmbed while Muninn-small is unpublished, naming the fall-through", () => {
    const choice = selectEmbeddingModelForLanguages({ typescript: 0.9, python: 0.1 });
    expect(choice.model.id).toBe("nomic-ai/CodeRankEmbed");
    expect(choice.rule).toContain("Muninn");
    expect(choice.rule).toContain("not published");
  });

  it("picks Muninn-small for Muninn-covered languages once it is published", () => {
    const choice = selectEmbeddingModelForLanguages({ typescript: 0.9, python: 0.1 }, CATALOG_WITH_MUNINN_PUBLISHED);
    expect(choice.model.id).toBe("brokkai/Muninn-small");
  });

  it("picks jina otherwise", () => {
    const choice = selectEmbeddingModelForLanguages({ elixir: 0.7, typescript: 0.3 });
    expect(choice.model.id).toBe("jinaai/jina-embeddings-v2-base-code");
  });

  it("applies the rules in spec order: Ruby beats Muninn coverage", () => {
    const choice = selectEmbeddingModelForLanguages({ ruby: 0.05, typescript: 0.95 }, CATALOG_WITH_MUNINN_PUBLISHED);
    expect(choice.model.id).toBe("nomic-ai/CodeRankEmbed");
  });

  it("stays below a threshold until it is reached", () => {
    const choice = selectEmbeddingModelForLanguages({ ruby: 0.04, elixir: 0.96 });
    expect(choice.model.id).toBe("jinaai/jina-embeddings-v2-base-code");
  });
});

describe("selectEmbeddingModelForCollection", () => {
  const GRANITE = "ibm-granite/granite-embedding-311m-multilingual-r2";

  it("embeds a docs collection with the text model, whatever its language shares", () => {
    const choice = selectEmbeddingModelForCollection("docs", { markdown: 1 });

    expect(choice.model.id).toBe(GRANITE);
    expect(choice.rule).toBe("docs collection → granite-embedding-311m-multilingual-r2 (text model)");
  });

  it.each(["code", "tests"] as const)("keeps the language-share rule for a %s collection", (type) => {
    const shares = { ruby: 1 };

    expect(selectEmbeddingModelForCollection(type, shares)).toEqual(selectEmbeddingModelForLanguages(shares));
  });

  it("answers the type default only for docs", () => {
    expect(collectionTypeEmbeddingModel("docs")?.model.id).toBe(GRANITE);
    expect(collectionTypeEmbeddingModel("code")).toBeUndefined();
    expect(collectionTypeEmbeddingModel("tests")).toBeUndefined();
  });
});

describe("recipes collections (hyp8y.1.4)", () => {
  const GRANITE_ENGLISH = "ibm-granite/granite-embedding-english-r2";

  it("embeds a recipes collection with the English granite model, whatever its language shares", () => {
    const choice = selectEmbeddingModelForCollection("recipes", { ruby: 1 });

    expect(choice.model.id).toBe(GRANITE_ENGLISH);
    expect(choice.rule).toBe("recipes collection → granite-embedding-english-r2 (English text model)");
  });

  it("leaves the model of every code and docs collection as it was without the entry", () => {
    const catalogBefore = EMBEDDING_MODEL_CATALOG.filter((entry) => entry.id !== GRANITE_ENGLISH);
    expect(catalogBefore).toHaveLength(EMBEDDING_MODEL_CATALOG.length - 1);
    const languages = [...new Set(EMBEDDING_MODEL_CATALOG.flatMap((entry) => entry.trainedLanguages))];
    const shareSets: Record<string, number>[] = [
      {},
      { markdown: 1 },
      { elixir: 1 },
      { ruby: 0.05, typescript: 0.95 },
      { typescript: 0.79, elixir: 0.21 },
      ...languages.map((language) => ({ [language]: 1 })),
    ];

    for (const type of ["code", "tests", "docs", "config", "other"] as const) {
      for (const shares of shareSets) {
        const choice = selectEmbeddingModelForCollection(type, shares);
        expect(choice).toEqual(selectEmbeddingModelForCollection(type, shares, catalogBefore));
        expect(choice.model.id).not.toBe(GRANITE_ENGLISH);
      }
    }
  });
});
