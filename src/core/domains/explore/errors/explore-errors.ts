/**
 * Explore domain errors — search, hybrid, query validation.
 */

import { TeaRagsError } from "../../../primitives/errors/index.js";

/**
 * Explore domain error codes. Local strict union.
 */
export type ExploreErrorCode =
  | "EXPLORE_COLLECTION_NOT_FOUND"
  | "EXPLORE_HYBRID_NOT_ENABLED"
  | "EXPLORE_INVALID_QUERY"
  | "EXPLORE_INVALID_STRATEGY"
  | "EXPLORE_CHUNK_NOT_FOUND"
  | "EXPLORE_UNKNOWN_FILTER_PRESET"
  | "EXPLORE_EMPTY_FILTER_PRESET"
  | "EXPLORE_WORKING_TREE_EMBEDDING_MALFORMED";

/**
 * Abstract base for all explore domain errors.
 * Default httpStatus: 400.
 */
export abstract class ExploreError extends TeaRagsError {
  constructor(opts: { code: ExploreErrorCode; message: string; hint: string; httpStatus?: number; cause?: Error }) {
    super({ ...opts, httpStatus: opts.httpStatus ?? 400 });
  }
}

/** The requested collection does not exist in Qdrant. */
export class CollectionNotFoundError extends ExploreError {
  constructor(collectionName: string) {
    super({
      code: "EXPLORE_COLLECTION_NOT_FOUND",
      message: `Collection "${collectionName}" not found`,
      hint: "Run index_codebase first to create and populate the collection",
      httpStatus: 404,
    });
  }
}

/** Hybrid search was attempted on a collection without sparse vectors. */
export class HybridNotEnabledError extends ExploreError {
  constructor(collectionName: string) {
    super({
      code: "EXPLORE_HYBRID_NOT_ENABLED",
      message: `Collection "${collectionName}" does not have hybrid search enabled`,
      hint: "Create a new collection with enableHybrid set to true",
      httpStatus: 400,
    });
  }
}

/** The search query is invalid (empty, too long, etc.). */
export class InvalidQueryError extends ExploreError {
  constructor(reason: string, hint = "Provide a non-empty search query") {
    super({
      code: "EXPLORE_INVALID_QUERY",
      message: `Invalid query: ${reason}`,
      hint,
      httpStatus: 400,
    });
  }
}

/**
 * An example of find_similar does not exist in the collection.
 * `unresolvedSymbolIds` = the symbolIds no chunk carries, so the caller can
 * drop them and repeat the batch.
 */
export class ChunkNotFoundError extends ExploreError {
  constructor(cause?: Error, unresolvedSymbolIds: readonly string[] = []) {
    const named = unresolvedSymbolIds.length > 0;
    super({
      code: "EXPLORE_CHUNK_NOT_FOUND",
      message: named
        ? `No chunk carries these symbolIds: ${unresolvedSymbolIds.join(", ")}`
        : "One or more chunk IDs not found in the collection",
      hint: named
        ? "Repeat the call without them; for a class pass the symbolIds of its members, as find_symbol lists them."
        : "Chunk IDs are ephemeral — reindex changes them. Run a new search to get current IDs.",
      httpStatus: 404,
      cause,
    });
  }
}

/** Unknown search strategy type requested. */
export class InvalidStrategyError extends ExploreError {
  constructor(type: string) {
    super({
      code: "EXPLORE_INVALID_STRATEGY",
      message: `Unknown search strategy type: ${type}`,
      hint: "Use one of: vector, hybrid, scroll-rank",
      httpStatus: 400,
    });
  }
}

/** A filter preset name in the `presets` CSV is not registered. */
export class UnknownFilterPresetError extends ExploreError {
  constructor(name: string) {
    super({
      code: "EXPLORE_UNKNOWN_FILTER_PRESET",
      message: `Unknown filter preset: "${name}"`,
      hint: "Use a registered filter-preset name. List available names via the registry.",
      httpStatus: 400,
    });
  }
}

/** The `presets` CSV contained no resolvable preset names (empty / whitespace only). */
export class EmptyFilterPresetError extends ExploreError {
  constructor(input: string) {
    super({
      code: "EXPLORE_EMPTY_FILTER_PRESET",
      message: `No valid filter-preset names in "${input}"`,
      hint: "Provide a comma-separated list of at least one registered filter-preset name.",
      httpStatus: 400,
    });
  }
}

/**
 * The embedding provider answered a batch of working-tree chunks with fewer
 * vectors than texts (bd tea-rags-mcp-xi2r9, WTO-5). Never reaches a caller:
 * the dense floor reports it as `denseUnavailable` and answers without them.
 */
export class WorkingTreeEmbeddingMalformedError extends ExploreError {
  constructor(asked: number, answered: number) {
    super({
      code: "EXPLORE_WORKING_TREE_EMBEDDING_MALFORMED",
      message: `Embedding provider answered ${String(answered)} vectors for ${String(asked)} working-tree chunks`,
      hint: "Check the embedding provider's health; the answer ranks those chunks without a vector",
      httpStatus: 502,
    });
  }
}
