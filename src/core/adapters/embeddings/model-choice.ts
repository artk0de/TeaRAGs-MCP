// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

/**
 * Language → embedding model, the installer's table (spec "Language → model").
 * Rules run in order, first match wins; a rule whose model has no published
 * GGUF falls through to CodeRankEmbed, the next-best measured model.
 */

import type { CollectionContentType } from "../../contracts/types/project-config.js";
import { EMBEDDING_MODEL_CATALOG, type EmbeddingModelCatalogEntry } from "./model-catalog.js";

/** Ruby share of code LOC from which CodeRankEmbed wins (Ruby is in its training set). */
export const RUBY_SHARE_THRESHOLD = 0.05;
/** Swift share of code LOC from which CodeRankEmbed wins (measured best on Swift). */
export const SWIFT_SHARE_THRESHOLD = 0.05;
/** Share of code LOC in Muninn-trained languages from which Muninn-small wins. */
export const MUNINN_COVERAGE_THRESHOLD = 0.8;

const CODERANKEMBED_ID = "nomic-ai/CodeRankEmbed";
const MUNINN_ID = "brokkai/Muninn-small";
const JINA_ID = "jinaai/jina-embeddings-v2-base-code";
const GRANITE_NAME = "granite-embedding-311m-multilingual-r2";
const GRANITE_ID = `ibm-granite/${GRANITE_NAME}`;
const GRANITE_ENGLISH_NAME = "granite-embedding-english-r2";
const GRANITE_ENGLISH_ID = `ibm-granite/${GRANITE_ENGLISH_NAME}`;

/** The chosen model and the human-readable rule that chose it. */
export interface EmbeddingModelChoice {
  model: EmbeddingModelCatalogEntry;
  rule: string;
}

function percent(fraction: number): string {
  return `${Math.round(fraction * 100)}%`;
}

function requireEntry(catalog: readonly EmbeddingModelCatalogEntry[], id: string): EmbeddingModelCatalogEntry {
  const entry = catalog.find((candidate) => candidate.id === id);
  if (entry === undefined) throw new Error(`Embedding model catalog has no entry for ${id}`);
  return entry;
}

/**
 * `shares`: language → fraction of code LOC (sums to ≤ 1). Rules in spec order;
 * a rule whose model has `gguf === null` falls through to CodeRankEmbed.
 */
export function selectEmbeddingModelForLanguages(
  shares: Readonly<Record<string, number>>,
  catalog: readonly EmbeddingModelCatalogEntry[] = EMBEDDING_MODEL_CATALOG,
): EmbeddingModelChoice {
  const codeRankEmbed = requireEntry(catalog, CODERANKEMBED_ID);
  const ruby = shares.ruby ?? 0;
  if (ruby >= RUBY_SHARE_THRESHOLD) {
    return { model: codeRankEmbed, rule: `ruby ${percent(ruby)} ≥ ${percent(RUBY_SHARE_THRESHOLD)}` };
  }
  const swift = shares.swift ?? 0;
  if (swift >= SWIFT_SHARE_THRESHOLD) {
    return { model: codeRankEmbed, rule: `swift ${percent(swift)} ≥ ${percent(SWIFT_SHARE_THRESHOLD)}` };
  }

  const muninn = requireEntry(catalog, MUNINN_ID);
  const covered = new Set(muninn.trainedLanguages);
  const coverage = Object.entries(shares).reduce(
    (sum, [language, share]) => sum + (covered.has(language) ? share : 0),
    0,
  );
  if (coverage >= MUNINN_COVERAGE_THRESHOLD) {
    const rule = `Muninn-trained languages ${percent(coverage)} ≥ ${percent(MUNINN_COVERAGE_THRESHOLD)}`;
    if (muninn.gguf !== null) return { model: muninn, rule };
    return { model: codeRankEmbed, rule: `${rule}; Muninn-small GGUF not published → CodeRankEmbed` };
  }

  return { model: requireEntry(catalog, JINA_ID), rule: "otherwise → jina (widest language coverage)" };
}

/**
 * The model a collection's content type alone decides: a docs collection is
 * prose, which code models embed poorly, so it takes the text model; a recipes
 * collection takes the English one, measured best on recipe intents. Other
 * types answer undefined — their model follows their language shares.
 */
export function collectionTypeEmbeddingModel(
  type: CollectionContentType,
  catalog: readonly EmbeddingModelCatalogEntry[] = EMBEDDING_MODEL_CATALOG,
): EmbeddingModelChoice | undefined {
  if (type === "docs") {
    return { model: requireEntry(catalog, GRANITE_ID), rule: `docs collection → ${GRANITE_NAME} (text model)` };
  }
  if (type === "recipes") {
    return {
      model: requireEntry(catalog, GRANITE_ENGLISH_ID),
      rule: `recipes collection → ${GRANITE_ENGLISH_NAME} (English text model)`,
    };
  }
  return undefined;
}

/** A collection's model: its type's default when the type decides one, else the language-share rule. */
export function selectEmbeddingModelForCollection(
  type: CollectionContentType,
  shares: Readonly<Record<string, number>>,
  catalog: readonly EmbeddingModelCatalogEntry[] = EMBEDDING_MODEL_CATALOG,
): EmbeddingModelChoice {
  return collectionTypeEmbeddingModel(type, catalog) ?? selectEmbeddingModelForLanguages(shares, catalog);
}
