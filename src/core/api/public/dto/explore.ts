/**
 * Explore domain DTOs — search request/response types.
 */

import type { ContainsMatchSummary } from "../../../contracts/types/contains-match.js";
import type { DirectoryOutline } from "../../../contracts/types/directory-outline.js";
import type { EmptyAnswerExplanation } from "../../../contracts/types/empty-answer.js";
import type { FederatedTargetDegradation, FederatedTargetSkip } from "../../../contracts/types/federated-search.js";
import type { RailsTableState } from "../../../contracts/types/rails-table-state.js";
import type { SignalLevel } from "../../../contracts/types/reranker.js";
import type { SearchConfidence, SearchResult } from "../../../contracts/types/search-result.js";
import type { SymbolBatchMiss } from "../../../contracts/types/symbol-batch.js";
import type { PayloadSignalDescriptor } from "../../../contracts/types/trajectory.js";
import type { WorkingTreeMarker } from "../../../contracts/types/working-tree.js";
import type { CollectionIdentifier } from "./common.js";

// ---------------------------------------------------------------------------
// Collection reference (shared by search requests)
// ---------------------------------------------------------------------------

/**
 * Identifies a collection by name, by registered project alias, or by codebase
 * path (resolved to collection name internally). At least one of collection,
 * project, or path must be provided. Runtime validation enforces this.
 *
 * Alias of {@link CollectionIdentifier} retained for backward compatibility
 * with the legacy CollectionRef API surface.
 */
export type CollectionRef = CollectionIdentifier;

// ---------------------------------------------------------------------------
// Typed filter params (shared across all search requests)
// ---------------------------------------------------------------------------

/** Typed filter params resolved via TrajectoryRegistry.buildFilter(). */
export interface TypedFilterParams {
  // Static trajectory filters
  language?: string;
  fileExtension?: string | string[];
  chunkType?: string;
  documentation?: "only" | "exclude" | "include";
  testFile?: "only" | "exclude" | "include";
  symbolId?: string;
  // Git trajectory filters
  author?: string;
  recentAuthor?: string;
  contributor?: string;
  modifiedAfter?: string | Date;
  modifiedBefore?: string | Date;
  minAgeDays?: number;
  maxAgeDays?: number;
  minCommitCount?: number;
  taskId?: string;
  // Codegraph trajectory filters (level-aware where noted; default level: file)
  minFanIn?: number;
  minFanOut?: number;
  minPageRank?: number;
  minInstability?: number;
  minTransitiveImpact?: number;
  minConnectionCount?: number;
  isHub?: boolean;
  isLeaf?: boolean;
}

// ---------------------------------------------------------------------------
// Search request types
// ---------------------------------------------------------------------------

/**
 * Semantic (dense vector) search request.
 * Intentionally separate from HybridSearchRequest to allow future divergence
 * (e.g., hybrid may gain fusionWeight, sparse boosting params).
 */
export interface SemanticSearchRequest extends CollectionRef, TypedFilterParams {
  /** Select migration history explicitly; the default searches code. */
  scope?: "code" | "migrations";
  /** One query, or 1..5 variants (array, or a string holding "|||") fused by RRF — bd tea-rags-mcp-2vuz. */
  query: string | string[];
  /** Return one representative chunk per file while keeping chunk locators. Default false. */
  distinctFiles?: boolean;
  limit?: number;
  offset?: number;
  filter?: Record<string, unknown>;
  pathPattern?: string;
  rerank?: string | { custom: Record<string, number> };
  metaOnly?: boolean;
  level?: SignalLevel;
  /**
   * Payload allow-list: dot-paths kept in each result's payload, applied
   * server-side before serialization (e.g. `["relativePath",
   * "git.file.commitCount"]`). Omitted → the full payload, exactly as before.
   * A path that matched no result comes back on `fieldsWarning`.
   */
  fields?: string[];
}

/**
 * Hybrid (dense + BM25 sparse) search request.
 * Intentionally separate from SemanticSearchRequest to allow future divergence
 * (e.g., fusionWeight, sparse boosting params).
 */
export interface HybridSearchRequest extends CollectionRef, TypedFilterParams {
  /** Select migration history explicitly; the default searches code. */
  scope?: "code" | "migrations";
  /** One query, or 1..5 variants (array, or a string holding "|||") fused by RRF — bd tea-rags-mcp-2vuz. */
  query: string | string[];
  /** Return one representative chunk per file while keeping chunk locators. Default false. */
  distinctFiles?: boolean;
  limit?: number;
  offset?: number;
  filter?: Record<string, unknown>;
  pathPattern?: string;
  rerank?: string | { custom: Record<string, number> };
  metaOnly?: boolean;
  level?: SignalLevel;
  /**
   * Payload allow-list: dot-paths kept in each result's payload, applied
   * server-side before serialization (e.g. `["relativePath",
   * "git.file.commitCount"]`). Omitted → the full payload, exactly as before.
   * A path that matched no result comes back on `fieldsWarning`.
   */
  fields?: string[];
}

export interface RankChunksRequest extends CollectionRef, TypedFilterParams {
  rerank: string | { custom: Record<string, number> };
  level?: SignalLevel;
  limit?: number;
  offset?: number;
  filter?: Record<string, unknown>;
  pathPattern?: string;
  metaOnly?: boolean;
  /**
   * Payload allow-list: dot-paths kept in each result's payload, applied
   * server-side before serialization (e.g. `["relativePath",
   * "git.file.commitCount"]`). Omitted → the full payload, exactly as before.
   * A path that matched no result comes back on `fieldsWarning`.
   */
  fields?: string[];
}

export interface ExploreCodeRequest extends TypedFilterParams {
  collection?: string;
  project?: string;
  path?: string;
  query: string;
  limit?: number;
  offset?: number;
  pathPattern?: string;
  rerank?: string | { custom: Record<string, number> };
  filter?: Record<string, unknown>;
}

/**
 * Find similar chunks using Qdrant recommend sub-query.
 * At least one positiveIds or positiveCode entry is required.
 */
export interface FindSimilarRequest extends CollectionRef {
  positiveIds?: string[];
  positiveCode?: string[];
  negativeIds?: string[];
  negativeCode?: string[];
  strategy?: "best_score" | "average_vector" | "sum_scores";
  filter?: Record<string, unknown>;
  pathPattern?: string;
  fileExtensions?: string[];
  testFile?: TypedFilterParams["testFile"];
  rerank?: string | { custom: Record<string, number> };
  limit?: number;
  offset?: number;
  metaOnly?: boolean;
  level?: SignalLevel;
  /**
   * Payload allow-list: dot-paths kept in each result's payload, applied
   * server-side before serialization (e.g. `["relativePath",
   * "git.file.commitCount"]`). Omitted → the full payload, exactly as before.
   * A path that matched no result comes back on `fieldsWarning`.
   */
  fields?: string[];
}

/**
 * Find symbol by name — direct Qdrant scroll, no embedding.
 * Returns merged definition for functions, outline for classes.
 * When relativePath is provided instead of symbol, returns file-level outline.
 */
export interface FindSymbolRequest extends CollectionRef {
  /** Symbol name to find. Mutually exclusive with relativePath and symbols. */
  symbol?: string;
  /**
   * 1..20 addresses answered in one call (batch drill), each exactly as a
   * single `symbol` would be. Mutually exclusive with symbol and relativePath.
   */
  symbols?: string[];
  /**
   * File path for file-level lookup; a directory path lists that directory.
   * Mutually exclusive with symbol and symbols.
   */
  relativePath?: string;
  /**
   * 1..5 fixed strings (never regex, each ≥ 3 chars), OR'd: the members of the
   * addressed tree enclosing a line that contains any of them (bd
   * tea-rags-mcp-d0z7b.6). Mutually exclusive with symbol, symbols and
   * relativePath; `limit` defaults to 10, at most 20.
   */
  contains?: string | string[];
  /** `contains` only: match case-insensitively. */
  ignoreCase?: boolean;
  language?: string;
  pathPattern?: string;
  metaOnly?: boolean;
  rerank?: string | { custom: Record<string, number> };
  limit?: number;
  offset?: number;
  /**
   * Payload allow-list: dot-paths kept in each result's payload, applied
   * server-side before serialization (e.g. `["relativePath",
   * "git.file.commitCount"]`). Omitted → the full payload, exactly as before.
   * A path that matched no result comes back on `fieldsWarning`.
   */
  fields?: string[];
}

// ---------------------------------------------------------------------------
// Search result types
// ---------------------------------------------------------------------------

// The row lives in contracts so the explore domain that produces it need not
// import the api layer (bd tea-rags-mcp-g7w8f).
export type { SearchResult } from "../../../contracts/types/search-result.js";

/**
 * A rerank preset's DEFAULT filter narrowed the candidate set, and the caller
 * never wrote it. Emitted ONLY for that case: an explicit `filter` param, an
 * explicit `filter: {}` clear, and a default that was dropped for excluding
 * the caller's own scope all leave this absent.
 *
 * `excluded` is deliberately optional and is omitted today: the search issues
 * one Qdrant query, so the unfiltered candidate count is not at hand and
 * obtaining it would cost a second round-trip on every search
 * (bd tea-rags-mcp-0qfpi).
 */
export interface PresetFilterNotice {
  /** Rerank preset whose default filter applied, e.g. "techDebt". */
  preset: string;
  /**
   * What narrowed: the filter-preset name(s) the default names, then the
   * payload keys the compiled filter constrains — e.g. `production (isTest)`.
   * A default written as a raw Qdrant filter has no name, so it reads
   * `raw filter (<keys>)`.
   */
  by: string;
  /** The literal search param that clears the default. Always `filter: {}`. */
  clearWith: string;
  /** Candidates the default removed. Present only when the count came free. */
  excluded?: number;
}

// ---------------------------------------------------------------------------
// Search response types
// ---------------------------------------------------------------------------

/** The project rules a read should be checked against: their tags, and the tool that answers them. */
export interface RecipeTagLine {
  tags: string[];
  tool: "find_recipe";
}

export interface ExploreResponse {
  results: SearchResult[];
  /** Effective signal level used for scoring and grouping. Present when level was explicitly resolved. */
  level?: SignalLevel;
  /**
   * Match quality read against the collection's own similarity scale. Present
   * only for the tools whose score is a genuine similarity (semantic_search,
   * find_similar) and only when that scale has been measured. Absent for
   * hybrid_search (RRF scores are rank-derived), rank_chunks and find_symbol.
   * Advisory — never filters results.
   */
  confidence?: SearchConfidence;
  /**
   * Present only when an OPTIONAL codegraph lookup was skipped because the
   * codegraph store cannot be reached from this process (daemon from another
   * build, build skew, daemon unreachable, lock held). Names the error code and
   * the remedy. The answer stays valid for what Qdrant holds but may miss what
   * the lookup would have added. Today: find_symbol's collapsed-symbol fallback.
   */
  codegraphWarning?: string;
  /**
   * Present only when a rerank preset's DEFAULT filter — one the caller never
   * wrote — narrowed the candidate set. Names the preset, the condition and
   * how to clear it, so a thin or empty answer is attributable without having
   * read the preset's definition first.
   */
  presetFilterNotice?: PresetFilterNotice;
  /**
   * Present only when a `fields` path matched NO result. The payload shape is
   * not statically knowable — `git.*` exists only where git enrichment ran —
   * so a miss is reported rather than rejected, and the message names any path
   * in the returned payloads carrying the same leaf. Results still return.
   */
  fieldsWarning?: string;
  /**
   * Which working tree the answer read and how far it is from the index (bd
   * tea-rags-mcp-xi2r9). Present whenever the server wires the overlay — on
   * every return path, empty results and `metaOnly` included. `degraded` names
   * what could not be measured.
   */
  workingTree?: WorkingTreeMarker;
  /**
   * Present only on a hybrid_search answer ranked by its BM25 leg alone: the
   * embedding provider could not embed the query. `reason` is the provider's
   * error. Same name and shape as `WorkingTreeMarker#denseUnavailable`, which
   * says the same of the tree's rows. semantic_search has no other leg and
   * fails with the provider's error instead.
   */
  denseUnavailable?: { reason: string };
  /**
   * Present only when `results` is empty: why, in a closed reason code, plus
   * concrete alternatives (agent turn economy N6). Absent on every non-empty
   * answer.
   */
  empty?: EmptyAnswerExplanation;
  /**
   * find_symbol `symbols` batch only: the addresses no symbol answered. Kept
   * beside `results`, not in it — a miss has no id, payload or score, so as a
   * row it would put empty columns in every answered row's table. Absent
   * outside batch mode.
   */
  missing?: SymbolBatchMiss[];
  /**
   * find_symbol `contains:` only (bd tea-rags-mcp-d0z7b.6): matched lines and
   * members counted before paging, whether the match stopped at its hit cap,
   * and the matched lines no indexed chunk encloses. Each row's
   * `payload.hitLines` names its own matched lines.
   */
  contains?: ContainsMatchSummary;
  /**
   * find_symbol `symbols` batch only, and only when a path entry answered
   * as an outline or refused — a file outlined over 150 lines and 9000 chars, one outlined
   * past the batch's full-text char budget, or a directory refused into
   * `missing` (bd tea-rags-mcp-yz10n) — naming those paths and why. One line,
   * never per entry.
   */
  batchNotice?: string;
  /**
   * Federated search only (bd tea-rags-mcp-a9b3, spec §7): the targets pruned
   * by type before searching — reached through `*` or a group, and of a type
   * the request's `testFile` / `documentation` / production filter excludes.
   */
  skipped?: FederatedTargetSkip[];
  /**
   * Federated search only: the targets that failed, each with its original
   * error code and message; the merged `results` come from the others.
   */
  degraded?: FederatedTargetDegradation[];
  /**
   * find_symbol only, when `relativePath` names a directory of indexed files:
   * what the `results` rows (one per file: relativePath, language, top-level
   * symbols) are a listing of, and the subdirectories one level down. The
   * files stay `results` so the usual table, `treeState` stamping and
   * working-tree marker apply to them unchanged.
   */
  directory?: DirectoryOutline;
  /**
   * find_symbol `symbol: "table:<name>"` only: the Rails table's current state
   * folded from its `change`/`up` migration operations in version order
   * (`down` ignored). `results` stays empty; every fact carries the migration
   * chunk id it came from, drillable as `find_symbol(symbol: "migration:…")`.
   * A partial index carries its `where` predicate as written; a foreign key
   * carries `onDelete` / `onUpdate` when the migration declares them.
   * A `symbols` batch never sets this slot: each `table:<name>` entry answers
   * a row (`id` / `payload.symbolId` / `payload.request` = the address) whose
   * `payload.tableState` holds the same state (`payload.table` = the table name,
   * as on a migration chunk row), and an unanswered one lands in
   * `missing` with the single-mode message (bd tea-rags-mcp-7dcty.2).
   */
  table?: RailsTableState;
  /**
   * find_symbol only (bd tea-rags-mcp-hyp8y.1.9): tags of the project's recipes
   * whose area covers a file this answer read, most frequent first. Absent
   * when no recipe covers one, and when the files read are recipes themselves.
   */
  recipes?: RecipeTagLine;
}

// ---------------------------------------------------------------------------
// Schema descriptor types (for MCP Zod schema generation)
// ---------------------------------------------------------------------------

export interface SignalDescriptor {
  name: string;
  description: string;
}

export interface PresetDetail {
  name: string;
  description: string;
  /** Weight key names available in this preset. */
  weights: string[];
  /** Tool names this preset is available for. */
  tools: string[];
}

export interface PresetDescriptors {
  /** Preset names keyed by tool name (e.g. { semantic_search: ["relevance", "techDebt"] }) */
  presetNames: Record<string, string[]>;
  /** Full preset details keyed by tool name */
  presetDetails: Record<string, PresetDetail[]>;
  /** All derived signal descriptors available for custom weights */
  signalDescriptors: SignalDescriptor[];
  /** All payload signal descriptors (for dynamic resource generation) */
  payloadSignals: PayloadSignalDescriptor[];
}
