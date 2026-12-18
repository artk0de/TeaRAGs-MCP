/**
 * Search result rows (bd tea-rags-mcp-g7w8f). `ExploreResult` is the row the
 * explore strategies, the working-tree floors and the chunk groupers pass
 * between them; `SearchResult` is the row the public search DTOs carry. Both
 * live in contracts because the explore domain produces them and may import
 * neither the api layer that names the response (`api/public/dto/explore.ts`
 * re-exports `SearchResult`) nor a sibling sub-module above the one consuming
 * the row (`domains/explore/strategies/types.ts` re-exports `ExploreResult`).
 */

import type { RankingOverlay } from "./reranker.js";
import type { WorkingTreeState } from "./working-tree.js";

/** Advisory match-quality verdict attached to a search response. */
export interface SearchConfidence {
  /** Confidence in [0,1], rounded to two decimals. */
  value: number;
  /** `high` | `medium` | `low` — resolved through the shared label resolver. */
  label: string;
}

/** One explore row as the strategies, floors and groupers exchange it. */
export interface ExploreResult<P = Record<string, unknown>> {
  id?: string | number;
  score: number;
  payload?: P;
  rankingOverlay?: RankingOverlay;
  /**
   * Set on a base row of a file the working tree changed or deleted, where no
   * floor replaced it — always on a row of an index-served file.
   */
  treeState?: WorkingTreeState;
}

/** One search row as the public search responses carry it. */
export interface SearchResult {
  id: string | number;
  score: number;
  payload?: Record<string, unknown>;
  rankingOverlay?: RankingOverlay;
  /**
   * The working tree changed (`modified`) or deleted (`deleted`) this row's
   * file and the tool has no floor to answer from the tree (bd
   * tea-rags-mcp-xi2r9.3). Absent on rows the tree did not touch.
   */
  treeState?: WorkingTreeState;
  /** Federated search only (bd tea-rags-mcp-a9b3): the project alias of the collection that answered the row. */
  project?: string;
  /** Federated search only: the declared collection name (`main` = the project's own) that answered the row. */
  collection?: string;
  /** Federated search only: every collection whose overlapping row collapsed into this one, first-seen order. */
  collections?: string[];
  /**
   * Federated search only (bd tea-rags-mcp-bp46g.7): the answering collection
   * is an orphan — registered, no longer declared; its files route to main.
   */
  orphan?: true;
}
