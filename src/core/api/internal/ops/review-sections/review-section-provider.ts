/**
 * The review-section port (bd tea-rags-mcp-89k7k.1.4, F3): one diff-scoped
 * report behind one id. Sections are independent providers — adding one must
 * not touch the others — and the orchestration (`ReviewChangesOps`) knows them
 * only through this interface: `isBuilt` decides from the build context, `run`
 * answers over the run context. The MCP enum is derived from the live provider
 * registry, so an id whose provider has not shipped fails loud at the boundary.
 *
 * Absence contract: a section's missing substrate is `built: false` with a
 * reason — never an exception, never a silent empty answer; a file the section
 * could not judge is a `notJudged` entry, never a zero.
 */

import type { GitFileMaintenanceSignals } from "../../../../contracts/types/architecture-report.js";
import type { EnvVariableReadFact } from "../../../../contracts/types/codegraph-extraction.js";
import type { GraphDbClient, RelPath, TemporalCochangeGraph } from "../../../../contracts/types/codegraph.js";
import type { CollectionScope } from "../../../../contracts/types/collection-route.js";
import type { DocHistory } from "../../../../contracts/types/doc-history.js";
import type { DocSectionSplitter } from "../../../../contracts/types/doc-section-splitter.js";
import type { TrackedEnvNames } from "../../../../contracts/types/tracked-env-names.js";
import type { ReviewEdgeOverlay } from "../../../../domains/trajectory/codegraph/symbols/index.js";
import type { ReviewSectionId } from "../../../public/dto/review.js";
import type { IndexedRecipe } from "../../infra/payload-recipe-reader.js";
import type {
  DeclaredTestDependencyLookup,
  IndexedFileImportLookup,
  ProductionArchitectureGraph,
  TreeFileTextLookup,
} from "../architecture-facts.js";
import type { ArchitectureReportGraphDb } from "../architecture-graph-facts.js";
import type { DiffDetectorBaseEdgeReader, DiffDetectorBoundaryReading } from "../diff-families/diff-family-detector.js";
import type { DiffScopeRead, DiffScopeRequest, DiffTreeLag } from "../diff-scope-reader.js";
import type { NamingLexiconOps } from "../naming-lexicon-ops.js";
import type { ReviewEdgeExtractionDeps } from "../review-edge-overlay.js";
import type { ReviewEdgesAtBase } from "../review-edges-at-base.js";

/**
 * The indexed graph reads a review section may perform: the temporal
 * sub-graph's two reads, plus every read the whole-repo report judges from
 * (`ArchitectureReportGraphDb` — the `architecture` section runs the full
 * detector set over the index and over the overlaid tree, bd
 * tea-rags-mcp-89k7k.1.7).
 */
export type ReviewGraphDb = Pick<GraphDbClient, "readTemporalCochangeGraph" | "readTemporalSymbolCommits"> &
  ArchitectureReportGraphDb &
  Partial<ReviewDocReferenceGraphDb> &
  // The stored doc target hashes (bd tea-rags-mcp-bwilt.2 T7): the `docReferences` section's member
  // surface verdicts; a reader without them keeps the body-overlap behaviour.
  Partial<Pick<GraphDbClient, "listDocTargetHashes">> &
  // The env variable inventory and the env names stored docs cite (bd tea-rags-mcp-rgogz); a reader
  // without them leaves the change's env variables not judged.
  Partial<
    Pick<
      GraphDbClient,
      | "listEnvVariableReads"
      | "getEnvVariableReadCoverage"
      | "listEnvSampleNames"
      | "readDocReferenceMeta"
      | "docReferencesMentioning"
      | "storedDocResolutionKeys"
    >
  >;

/**
 * The `docReferences` section's reads (bd tea-rags-mcp-kv08a): the stored doc
 * references, plus the symbol table and file list a changed doc's mentions are
 * re-resolved against. Optional on {@link ReviewGraphDb} — every
 * `GraphDbClient` answers them, a reader without them leaves the section
 * not built.
 */
export type ReviewDocReferenceGraphDb = Pick<
  GraphDbClient,
  | "docReferencesToSymbols"
  | "docReferencesToFiles"
  | "docBrokenReferences"
  | "docReferenceEdgesOf"
  | "docReferenceSummary"
  | "storedDocReferenceFiles"
  | "listAllSymbols"
  | "listFileContentHashes"
>;

/** The naming lexicon operations, as a review section needs them. */
export type ReviewNamingLexicon = Pick<NamingLexiconOps, "getNamingLexicon">;

/** One collection of type `recipes` the reviewed project has, declared or registered. */
export interface ReviewRecipeCollection {
  /** The child name collections.yml declares it by. */
  name: string;
  /** The collection its recipes are read from; absent → declared and never indexed. */
  collectionName?: string;
  /** Whether the collection indexes the path: such a file is a recipe, not code a recipe governs. */
  admits: (relPath: string) => boolean;
}

/**
 * What a section needs to DECIDE whether it can build. Assembled once per
 * review by the orchestration while the codegraph reader is open — the only
 * expensive read here (`temporalCochange`) is performed when a section that
 * may need it was requested.
 */
export interface ReviewSectionBuildContext {
  /** The change under review, as the F0 reader read it. */
  scope: DiffScopeRead;
  /**
   * The index's lag behind the reviewed tree's HEAD (`readTreeLag`), absent
   * when they agree or either is unknown — the `architecture` section's base
   * IS the index, so a lag can put already-committed changes in "introduced".
   */
  indexLag?: DiffTreeLag;
  /** The acquired indexed-graph reader; `undefined` when the collection has no codegraph database. */
  graphDb: ReviewGraphDb | undefined;
  /**
   * The indexed temporal co-change graph, read once for a review that asked
   * for a section consuming it: `null` = no build has run, `undefined` = not
   * read for this review.
   */
  temporalCochange: TemporalCochangeGraph | null | undefined;
  /** Why the temporal graph could not be read, when it could not. */
  temporalCochangeError: string | undefined;
  /** The naming lexicon operations; `undefined` when not wired (codegraph off). */
  lexiconOps: ReviewNamingLexicon | undefined;
  /**
   * The working-tree edge extraction trio (languageFactory + collectSymbols +
   * composer) the `architecture` section walks changed files with — the same
   * wires `createNamingReviewExtractor` uses; `undefined` when not wired.
   */
  reviewEdgeExtraction: ReviewEdgeExtractionDeps | undefined;
  /**
   * The change's edges on both sides (`readReviewChangeEdges`), read once per
   * review and shared by every section that walks the diff (bd
   * tea-rags-mcp-nehn5): the walk, the symbol table hydrated from the index's
   * rows (bd tea-rags-mcp-vdhjc) and the base read run once, not once per
   * section — the overlay and the base reader are immutable. Absent (unit
   * wiring) → the section reads them itself with no indexed rows, so the
   * table-reading languages skip with the reason.
   */
  readReviewChangeEdges?: () => Promise<ReviewChangeEdges>;
  /**
   * The indexed payload's import specifiers per file (bd tea-rags-mcp-2wsnt)
   * — the SAME read the whole-repo report's second silent-coupling pass uses
   * (`readPayloadImportSpecifiers`, bd tea-rags-mcp-rbnkp), bound to this
   * review's collection. The `architecture` section asks it only about the
   * walked endpoints of diff-touching one-walked violations, so its cost is
   * bounded by the diff, never by the graph. Absent (unit wiring) → the
   * section's silent-coupling facts are the single-pass verdict.
   */
  readImportSpecifiers?: (relPaths: readonly RelPath[]) => Promise<ReadonlyMap<RelPath, readonly string[]>>;
  /**
   * Every file's git maintenance readings (bd tea-rags-mcp-r8hme.20) — the
   * SAME read the whole-repo report ranks its violations by
   * (`readPayloadFileMaintenanceSignals`), bound to this review's collection.
   * The `architecture` section reads it once, only when it has findings to
   * rank. Absent (unit wiring) → findings list in the run's order, untagged.
   */
  readFileMaintenanceSignals?: () => Promise<ReadonlyMap<RelPath, GitFileMaintenanceSignals>>;
  /**
   * Every indexed file's module specifiers (and whether it is a test) (bd tea-rags-mcp-89k7k.35.3) — the
   * SAME read the whole-repo report derives test support from
   * (`readPayloadIndexedFileImports`), bound to this review's
   * collection. The `architecture` section reads it once with the production
   * graph. Absent (unit wiring) → no test support is excluded.
   */
  readIndexedFileImports?: IndexedFileImportLookup;
  /**
   * The development-only and runtime packages the reviewed tree's manifests
   * declare (bd tea-rags-mcp-89k7k.35.3, tea-rags-mcp-r8hme.55.1),
   * evidence for the same test-support exclusion. Absent → the manifests add nothing.
   */
  readDeclaredTestDependencies?: DeclaredTestDependencyLookup;
  /**
   * One file's text in the reviewed tree (bd tea-rags-mcp-r8hme.52.19) — the
   * development roots' path literals, for the same exclusion. Absent → no
   * literal names a directory.
   */
  readTreeFileText?: TreeFileTextLookup;
  /**
   * The production graph (`readProductionArchitectureGraph` over this review's
   * `graphDb` and the two lookups above), read on first use and shared by the
   * `architecture` and `norms` sections (bd tea-rags-mcp-pqdw4): one whole-graph
   * read, one whole-index import read, one manifest read per review. Consumers
   * never mutate it. Absent (unit wiring) → each section reads its own.
   */
  readProductionGraph?: () => Promise<ProductionArchitectureGraph>;
  /**
   * The given files' chunk rows as the reviewed WORKING TREE holds them (bd
   * tea-rags-mcp-89k7k.34) — the tree-side re-chunk find_symbol's `chunks`
   * floor reads (`WorkingTreeChunkLayer`), so a test file the diff adds or
   * edits answers with its current scopes and imports, never the index's copy.
   * A file that could not be read or parsed has no entry. Absent (unit
   * wiring) → no file is read from the tree.
   */
  readTreeChunks?: ReviewTreeChunkReader;
  /**
   * Splits a markdown file into its heading sections (bd tea-rags-mcp-kv08a) —
   * the `docReferences` section re-extracts a changed doc from the tree with
   * it. Absent → changed docs are not re-extracted (each is `notJudged`).
   */
  docSectionSplitter?: DocSectionSplitter;
  /**
   * Whether a repo-relative path (file or directory) exists under the reviewed
   * tree (bd tea-rags-mcp-kv08a) — a changed doc's link to a tracked but
   * unindexed path is not broken. Absent → every path outside the index is.
   */
  treePathExists?: (relPath: string) => boolean;
  /**
   * The reviewed tree's git history (bd tea-rags-mcp-ze483), bound to the
   * review's work tree — a changed doc's dead inline path is broken only when
   * history once tracked it, as the index judges it. Opened only when a changed
   * doc has such a mention. Absent or `undefined` → every such path is broken.
   */
  openTreeHistory?: () => Promise<DocHistory | undefined>;
  /**
   * What the tree's tracked files say of env variable names (bd
   * tea-rags-mcp-rgogz), asked with the review's work tree. Absent → no env
   * name is broken, and env samples answer from the index.
   */
  trackedEnvNames?: TrackedEnvNames;
  /**
   * Every collection of type `recipes` the project has (bd
   * tea-rags-mcp-hyp8y.1.10), whichever collection the review addresses. Absent
   * or empty → the project has none.
   */
  recipeCollections?: readonly ReviewRecipeCollection[];
  /**
   * The boundaries the reviewed tree declares and the generated linter files
   * that fell behind them (bd tea-rags-mcp-r8hme.55.11). Absent → the
   * `architecture` section judges none.
   */
  readDeclaredBoundaries?: () => Promise<
    Pick<DiffDetectorBoundaryReading, "read" | "staleGeneratedFiles" | "generatedFilesCheckFailure">
  >;
  /** One recipes collection's points, read by scroll: no embedding call. Absent (unit wiring) → the recipe sections are not built. */
  readRecipes?: (collectionName: string) => Promise<readonly IndexedRecipe[]>;
}

/** One working-tree chunk row, as a review section reads it: its id, test flag, module specifiers and lines. */
export interface ReviewTreeChunkRow {
  symbolId?: string;
  isTest?: boolean;
  imports?: readonly string[];
  startLine?: number;
  endLine?: number;
}

/** Reads files' chunk rows from the reviewed working tree, by path. */
export type ReviewTreeChunkReader = (
  relPaths: readonly RelPath[],
) => Promise<ReadonlyMap<RelPath, readonly ReviewTreeChunkRow[]>>;

/**
 * The change's edges on both sides: the working tree's reads of the scope
 * files, and the diff base's targets of the same files.
 */
export interface ReviewChangeEdges {
  overlay: ReviewEdgeOverlay;
  baseEdges: DiffDetectorBaseEdgeReader | undefined;
  /**
   * The same files' merge-base edges as an overlay over the index, in the
   * index's path space (bd tea-rags-mcp-8ieb8) — the change's base side when
   * the index was built at another commit than the merge-base. Absent when the
   * diff base could not be read.
   */
  baseOverlay?: ReviewEdgeOverlay;
  /**
   * The same files' edges resolved against the merge-base's own file set, in
   * base paths (bd tea-rags-mcp-r8hme.55.11). Read on call: only a review that
   * judges declared boundaries pays for it. Absent when the diff base could not
   * be read.
   */
  readEdgesAtBase?: () => Promise<ReviewEdgesAtBase>;
  /** The env variable reads of the files both walks covered (bd tea-rags-mcp-rgogz). */
  envVariableReads?: ReviewEnvVariableReads;
}

/** Env variable reads per scope file, by tree path; a file a side could not walk has no entry there. */
export interface ReviewEnvVariableReads {
  tree: ReadonlyMap<string, readonly EnvVariableReadFact[]>;
  /** Absent when the diff base could not be read. A file the change creates holds none. */
  base?: ReadonlyMap<string, readonly EnvVariableReadFact[]>;
}

/** What a section needs to ANSWER, once it has decided it can build. */
export interface ReviewSectionContext extends ReviewSectionBuildContext {
  /** The request's addressing, forwarded so a section can address the index itself. */
  addressing: { project?: string; collection?: string; path?: string };
  /** The collection the index reads address — never the worktree path. */
  collectionName: string;
  /**
   * The temporal walk's history window (the git trajectory's
   * `chunkMaxAgeMonths`) — the stated limit of every cohesion number.
   */
  windowMonths: number;
  /** The diff request as the caller sent it — what a section that re-reads the diff forwards. */
  diffRequest: DiffScopeRequest;
  /** The project's docDrift.ignore scopes of the collection: `docReferences` lists no doc they route. Absent → none. */
  docDriftIgnoredScopes?: readonly CollectionScope[];
  /**
   * Whether a file is a doc link target (bd tea-rags-mcp-qlyqw): a file the
   * graph that builds the doc references indexed links against
   * (`docLinkTargetAdmission`), so the tree re-extraction resolves as the index did.
   * Absent → the project has no sub-collection; every file is one.
   */
  admitsDocLinkTarget?: (relPath: string) => boolean;
}

/** Where the recipe sections of one review take the project's recipes from. */
export type ReviewRecipeSource = Pick<ReviewSectionBuildContext, "recipeCollections" | "readRecipes">;

/** One diff-scoped report provider. */
export interface ReviewSectionProvider {
  readonly id: ReviewSectionId;
  /**
   * This section consumes the pre-read temporal co-change snapshot, so the
   * orchestration reads it once for a review that requested ANY such section —
   * `incompleteChange` and `architecture` today. Absent = never read for this
   * review's sake.
   */
  readonly consumesTemporalCochange?: boolean;
  /**
   * This section walks the diff's edges (`readReviewChangeEdges`), so the
   * orchestration starts the index's symbol-row read as soon as the graph
   * reader is open, overlapping the diff read (bd tea-rags-mcp-nehn5). Absent
   * = no rows are read for this review's sake.
   */
  readonly consumesReviewChangeEdges?: boolean;
  /**
   * This section judges the change as one, whichever collection owns each file
   * (bd tea-rags-mcp-hyp8y.1.10): on a project with sub-collections it runs once
   * over the whole scope, outside the per-owner partition, so its rows are
   * neither repeated nor reordered by the merge and carry no owner tag. Absent
   * = one run per owning collection.
   */
  readonly judgesWholeChange?: boolean;
  /**
   * Whether a review that names no `sections` runs this one for the project;
   * declined → the answer does not list it. Absent = always.
   */
  readonly isInDefaultSet?: (project: Pick<ReviewSectionBuildContext, "recipeCollections">) => boolean;
  /**
   * Decide from the build context; `{ built: false, reason }` when the
   * substrate is missing. Never throws, never reads.
   */
  isBuilt: (context: ReviewSectionBuildContext) => { built: boolean; reason?: string };
  /**
   * Answer over the run context: the section's payload fields (plus its own
   * `notJudged`, which the envelope carries). Called only when `isBuilt`
   * said built — but a provider stays total and may still answer
   * `{ built: false, reason }` for a substrate that failed at run time.
   */
  run: (context: ReviewSectionContext) => Promise<unknown>;
}
