/**
 * Working-tree vocabulary (bd tea-rags-mcp-xi2r9) shared by the resolver that
 * picks the tree (`api/internal/collection-resolver.ts`), the explore overlay
 * that measures it (`domains/explore/working-tree/`), and the DTOs that carry
 * the answer (`api/public/dto/working-tree.ts`). It lives in contracts because
 * the explore domain may not import the api layer that names the request.
 */

import type { PhysicalCollectionName } from "./collection-identity.js";

/** The tree a request reads, and the index it reads that tree against. */
export interface WorkingTree {
  /**
   * realpath of the tree's counterpart of the index root: the git toplevel the
   * caller stands in, joined with the index root's path below ITS toplevel — so
   * an index registered at `<repo>/sub` reads `<tree>/sub` (live P2-2). Paths
   * the overlay names are relative to it, like the index's own.
   */
  root: string;
  /** lower layer the tree is read against */
  baseIndex: { collectionName: string; root: string | undefined };
}

/**
 * A read path on which the tree's own data replaced the base's: delta chunks
 * for the base chunks of delta files (`chunks`, `sparse`), delta rows ranked by
 * their own dense vectors (`dense`, WTO-5), or the tree graph for the base
 * graph (`codegraph`, WTO-7).
 *
 * `codegraph` (live round-4 B1): a graph tool claims it for any answer the tree
 * graph computed, empty included; a search/symbol tool claims it only when a
 * returned row is a changed file's row carrying tree-graph data (its codegraph
 * signals, a definition the tree placed, visibility the tree declares). An
 * empty answer or untouched-file rows claim nothing: the tree graph holds the
 * index's data for every untouched file.
 */
export type WorkingTreeFloor = "chunks" | "sparse" | "dense" | "codegraph";

/**
 * Which tree an answer read and how far it is from the index. Attached to every
 * read answer as `workingTree`. `changedFiles: 0` means the delta was measured
 * and is empty; anything that could not be measured carries `degraded`.
 */
export interface WorkingTreeMarker {
  tree: string;
  indexedCommit: string | null;
  treeCommit: string | null;
  indexedDirty: boolean;
  changedFiles: number;
  deletedFiles: number;
  floors: WorkingTreeFloor[];
  /**
   * Registry alias of the index that answered (bd tea-rags-mcp-iqx9x) — the
   * `project` a caller that addressed the tree by path alone passes next. A
   * linked worktree names its base repository's alias. Absent when the index
   * has no registered alias (a raw collection or an unregistered path). A
   * sub-collection child names its PARENT's alias, beside `collection`.
   */
  project?: string;
  /**
   * The sub-collection that answered, when it is a child (bd
   * tea-rags-mcp-glhrl) — the `collection` a caller passes next beside
   * `project`. Absent for a project's own (`main`) collection.
   */
  collection?: string;
  degraded?: { reason: string; remedy: string };
  /**
   * Changed files the overlay does not re-read — ingest chunks them without an
   * AST (config, data, unknown extensions). Counted in `changedFiles`; their
   * rows are the INDEX's, marked `treeState: "modified"`. Absent when zero.
   */
  indexOnlyFiles?: number;
  /**
   * Re-read files not yet warm (chunked) when the answer was made — the view
   * waits at most {@link WORKING_TREE_WARM_WAIT_MS} for them. Counted in
   * `changedFiles`; their rows are the INDEX's, marked `treeState:
   * "modified"`, and they keep warming for the next call. Absent when zero.
   */
  pendingFiles?: number;
  /**
   * Changed files the chunker could not read or parse: they contribute no delta
   * rows. Set once the delta chunks were read; one bad file never degrades the
   * whole answer.
   */
  unparsed?: string[];
  /**
   * Why graph data in this answer came from the INDEX's graph although the
   * tree changed files (WTO-7): the tree graph was still building past the
   * caller's wait (`building`), its build had not started because it waits
   * behind other builds (`queued: N builds ahead`), its build failed, or
   * codegraph is off. Set only while
   * `floors` lacks `"codegraph"`: the graph edges and codegraph signals then
   * describe the indexed commit, not the tree.
   */
  treeGraphUnavailable?: string;
  /**
   * Why some of the tree's rows were left out of this answer's dense ranking
   * (WTO-5): their vectors were still being made past the wait, or the
   * embedding provider failed. Set only by an answer that ranked by vectors;
   * the touched files' base rows are excluded either way, so a row named here
   * is simply absent from the dense leg.
   */
  denseUnavailable?: { reason: string };
  /**
   * Why some of the tree's rows in this answer lack the git signals they would
   * carry: their on-demand git (the `git.file` / `git.chunk` no base point
   * answers) was still being computed past the answer deadline
   * ({@link WORKING_TREE_ANSWER_BUDGET_MS}). Those rows keep only what they
   * inherit; the computation runs on and persists, so a later call carries
   * it. Absent when no row's git was pending.
   */
  gitUnavailable?: { reason: string };
}

/**
 * How long a view waits for its re-read files to warm (be chunked) before it
 * answers: files still warming are served from the index and counted in
 * `WorkingTreeMarker#pendingFiles`.
 */
export const WORKING_TREE_WARM_WAIT_MS = 2_000;

/**
 * How long a search or symbol lookup waits for the tree graph before falling
 * back to the index (spec: 3 s): delta rows' codegraph signals inherit the
 * base's, and a find_symbol lookup reads the base graph with
 * `treeGraphUnavailable` naming why. Graph tools wait for the build instead —
 * their answer IS the graph.
 */
export const WORKING_TREE_SEARCH_GRAPH_WAIT_MS = 3_000;

/**
 * The total time one search answer may spend WAITING on the tree's layers —
 * the warm wait, the tree-graph lookups, the dense vectors — counted from the
 * view's creation (`WorkingTreeView#remainingWaitMs`). Each search-side wait is
 * its own budget clamped to what is left of this one, so the waits of one
 * request never add up past it (live: a cold find_symbol outline on a
 * 1419-file delta waited 2.3 s warming, then 3 s for the graph twice in
 * series). A wait clamped to 0 still answers the layer's current state. Graph
 * tools are not clamped: their answer IS the tree graph.
 */
export const WORKING_TREE_ANSWER_BUDGET_MS = WORKING_TREE_SEARCH_GRAPH_WAIT_MS;

/** How a base row of a delta file differs from the tree, where no floor replaced it. */
export type WorkingTreeState = "modified" | "deleted";

/**
 * One request for the working tree's codegraph (WTO-7): the delta the overlay
 * measured and the fingerprint naming it. Same tree + fingerprint + base graph
 * = one build, shared by every caller.
 */
export interface WorkingTreeGraphRequest {
  tree: WorkingTree;
  /** Files the tree adds or modifies against the base, relative to `tree.root`. */
  changed: readonly string[];
  /** Files the base holds and the tree does not (a rename's old path included). */
  deleted: readonly string[];
  fingerprint: string;
}

/**
 * The tree graph, or why the reader serves the base graph instead. Every
 * variant but `built` is a product answer — the reader degrades and names the
 * reason — never an error: still building (or still queued behind other
 * builds) when the wait lapsed, a failed /
 * timed-out / heap-exhausted child, no base graph, codegraph off.
 */
export type WorkingTreeGraphState =
  | {
      kind: "built";
      /** Self-contained DuckDB file (no WAL) holding the tree's graph; open it READ_ONLY. */
      dbPath: string;
      /** The base graph's physical collection — the tree graph keeps its name. */
      physicalCollectionName: PhysicalCollectionName;
      /**
       * Why the changed files' model edges (`origin: "model"`) are missing from
       * this graph — the verdict store could not be read when it was built.
       * Absent when they were re-applied, or the project has none.
       */
      modelEdgesUnavailable?: string;
    }
  | { kind: "unavailable"; reason: string };

/**
 * Port to the tree-graph cache. `graphFor(request, 0)` starts (or joins) the
 * build and returns at once — the overlay's warm-up; a positive `waitMs` bounds
 * how long the caller waits before it is told the graph is still building (the
 * build continues, the next call joins it). Never rejects.
 */
export interface WorkingTreeGraphSource {
  graphFor: (request: WorkingTreeGraphRequest, waitMs: number) => Promise<WorkingTreeGraphState>;
}

/**
 * A view's access to its tree graph: wait at most `waitMs` for the graph of the
 * view's delta. Present only on a view whose measured delta is non-empty — a
 * clean or degraded view has no tree graph to read. Never rejects.
 */
export type WorkingTreeGraphReader = (waitMs: number) => Promise<WorkingTreeGraphState>;

/** One row the tree holds and the index does not — a delta chunk as the overlay yields it. */
export interface WorkingTreeDeltaRow {
  id: string | number;
  payload: Record<string, unknown>;
}

/**
 * One base-index point of a file the tree touched, with the payload subset of
 * the read's tier ({@link WorkingTreeBasePointTier}).
 */
export interface WorkingTreeBasePoint {
  id: string | number;
  payload: Record<string, unknown>;
}

/**
 * The base points of a view's touched files (changed ∪ deleted), by path, in
 * path order; a path the base index never held has no entry.
 */
export type WorkingTreeTouchedBasePointsByPath = ReadonlyMap<string, readonly WorkingTreeBasePoint[]>;

/**
 * How much payload a touched-base-point read carries:
 * - `light` — `relativePath`, `symbolId`, `startLine`, `endLine`: ids and spans
 *   (hybrid's `has_id` exclusion, the dense floor's span match). Cheap, and
 *   kept across processes.
 * - `full` — light plus `git` and `codegraph`: what delta rows inherit. Heavy;
 *   asked only for the paths whose rows are being signalled.
 */
export type WorkingTreeBasePointTier = "light" | "full";

/** What a consumer asks a view's touched-base-point reader for. */
export interface WorkingTreeTouchedBasePointsQuery {
  tier: WorkingTreeBasePointTier;
  /**
   * The touched paths to read. Absent → every touched path of the view. A path
   * the view did not touch reads nothing.
   */
  paths?: Iterable<string>;
}

/**
 * A view's read of its touched files' base points, by tier and path. Each
 * consumer asks for the minimum it reads; the reader behind it caches per
 * (index revision, path), so a path is scrolled once per revision whichever
 * consumer asked first.
 */
export type WorkingTreeTouchedBasePointsReader = (
  query: WorkingTreeTouchedBasePointsQuery,
) => Promise<WorkingTreeTouchedBasePointsByPath>;

/** Everything the signal source needs to enrich one view's delta rows. */
export interface WorkingTreeDeltaSignalRequest {
  tree: WorkingTree;
  /** Delta rows of changed files; returned enriched, in the same order. */
  rows: readonly WorkingTreeDeltaRow[];
  /** The view's tree graph; absent when no graph source is wired. */
  readTreeGraph?: WorkingTreeGraphReader;
  /**
   * What is left of the view's answer budget ({@link WORKING_TREE_ANSWER_BUDGET_MS}),
   * never negative: the tree-graph wait is clamped to it, and the wait for
   * on-demand git is bounded by it. Absent → only the source's own wait bounds
   * the graph, and on-demand git is waited for in full.
   */
  remainingWaitMs?: () => number;
  /**
   * The view's touched-file base points, the source of inherited git /
   * codegraph payload. Absent → no base reader wired: rows inherit nothing.
   */
  readTouchedBasePoints?: WorkingTreeTouchedBasePointsReader;
  /**
   * The delta's moves: a changed path → the deleted path git pairs it with
   * (`WorkingTreeDelta#renamedFrom`). A moved file's history is its OLD path's,
   * so its rows inherit git from the old path's base points. Absent → no moves.
   */
  renamedFrom?: ReadonlyMap<string, string>;
  /**
   * The commit the base index was stamped at. A file a commit on either side
   * of `indexedCommit...HEAD` touched has a history at HEAD its base points do
   * not describe — commits they never saw, or commits the tree lacks — so its
   * git is recomputed, not inherited (live G1). Absent → every file inherits.
   */
  indexedCommit?: string;
}

/**
 * Enriched delta rows, and the tree-graph state their codegraph block was
 * decided by: `built` — computed from the tree graph; `unavailable` — inherited
 * from the base points. Absent when no tree graph could be asked.
 */
export interface WorkingTreeDeltaSignalResult {
  rows: WorkingTreeDeltaRow[];
  treeGraph?: WorkingTreeGraphState;
  /**
   * How many of `rows` wanted on-demand git that had not arrived by the
   * answer deadline (`remainingWaitMs`): they carry what they inherit, as on a
   * failure. Absent when none.
   */
  gitPendingRows?: number;
}

/**
 * Port that gives delta rows the trajectory payload ingest would have given
 * them (WTO-6/7). The chunk layer yields structure only, so without it every
 * delta row ranks as a file with no history and no graph — the live probe had a
 * modified `hybrid.ts` at #24 under `hotspots`, scored as zero-git. Implemented
 * in `api/internal` (it reads Qdrant and the codegraph), injected into the
 * overlay so every consumer of delta rows gets them enriched. A missing base
 * point or graph is not an error — the row carries less. Never rejects.
 */
export interface WorkingTreeDeltaSignalSource {
  enrich: (request: WorkingTreeDeltaSignalRequest) => Promise<WorkingTreeDeltaSignalResult>;
}

/** One delta row whose `git.chunk` is computed on demand, in the TREE file's lines. */
export interface WorkingTreeGitChunkTarget {
  /** The caller's key for the row; the answer is keyed by it. */
  key: string;
  startLine: number;
  endLine: number;
}

/**
 * One delta file the git trajectory is asked about: its history, and what of it
 * no base point answers.
 */
export interface WorkingTreeGitSignalTarget {
  /** The HISTORY path, relative to the tree root: the file's own, or a move's old path. */
  relativePath: string;
  /** The tree file the rows were chunked from (relative to the tree root) — where their lines are read. */
  treePath: string;
  /** Last line the file's rows reach — the line count ingest computes file signals over. */
  maxEndLine: number;
  /**
   * The tree file's line count as ingest's enrichment policy reads it — the
   * largest `moduleLines` / `endLine` over ALL its rows (`fileLinesOf`). Absent
   * → unknown, and no size-driven decline is made.
   */
  fileLines?: number;
  /** Whether `git.file` is wanted (no base point of the history path carries one). */
  fileSignals: boolean;
  /** Rows no base point of the same symbol answers. */
  chunks: readonly WorkingTreeGitChunkTarget[];
}

/** What the git trajectory computed for one history path. */
export interface WorkingTreeGitSignals {
  /**
   * `git.file`, when asked for and the path has commit history — or the
   * `{ skippedAs }` stamp when ingest's enrichment policy declines the file.
   */
  file?: Record<string, unknown>;
  /**
   * `git.chunk` by row key; a row whose lines hold no committed history holds
   * the chunk walk's zero block, as ingest writes it (live G4), and a row of a
   * file the policy declines at chunk level (`"oversized"`, a doc) its
   * `{ skippedAs }` stamp.
   */
  chunks: ReadonlyMap<string, Record<string, unknown>>;
}

/**
 * Port to the git trajectory's own signal computation (bd tea-rags-mcp-xi2r9,
 * D12), for what no base point answers: `git.file` of a file the base never
 * chunked (below the chunk floor, committed after the index), `git.chunk` of a
 * row whose symbol the base never held. Answers the blocks ingest would have
 * written — the file backfill's history and blame, the chunk walk's
 * hunk→range attribution — keyed by `relativePath`. A row's lines are the
 * tree file's; lines the working file added hold no history, so a row made only
 * of them gets the walk's zero block, and a path never committed no `git.file`.
 * Implemented in `api/internal` over the git trajectory and wired at the
 * composition root, so explore never imports trajectory. Never rejects.
 */
export interface WorkingTreeGitSignalSource {
  /**
   * `sinceCommit` — the base index's stamp. A path's blocks depend only on the
   * commits that touched it, so with the stamp a path no commit since touched
   * reads the answer computed at any HEAD past the stamp, and a commit touching
   * one file leaves every other file's answer valid (bd tea-rags-mcp-xi2r9).
   * Absent → answers are valid for one HEAD.
   *
   * `indexRoot` — the base index's checkout (`WorkingTree#baseIndex.root`). The
   * blocks are computed with the git config THAT index was written with (its
   * project's registry env), so they share the base rows' windows and limits.
   * Absent → the source's own config.
   */
  signalsOf: (
    root: string,
    targets: readonly WorkingTreeGitSignalTarget[],
    sinceCommit?: string,
    indexRoot?: string,
  ) => Promise<ReadonlyMap<string, WorkingTreeGitSignals>>;
  /**
   * The paths, relative to `root`, whose history at HEAD differs from their
   * history at `sinceCommit`: touched by a commit on EITHER side of
   * `sinceCommit...HEAD` — one HEAD adds, or one HEAD lacks because it does not
   * descend from the stamp (a worktree branched from an older main than the
   * index's tip). Both sides of a committed move; paths outside `root` are
   * dropped. One git call per (repository, stamp, HEAD). Undefined when git
   * cannot answer (an unknown commit, no repository). Never rejects.
   */
  pathsCommittedSince: (root: string, sinceCommit: string) => Promise<ReadonlySet<string> | undefined>;
}
