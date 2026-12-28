/**
 * ReviewChangesOps (bd tea-rags-mcp-89k7k.1.4, F3 slice 1): the orchestration
 * behind `review_changes` — resolve the addressed collection and the working
 * tree, read the diff ONCE with the F0 reader, acquire ONE codegraph reader
 * for every section that needs the index, then run the REQUESTED section
 * providers in registry order and assemble the keyed map.
 *
 * Selection contract (owner-confirmed 2026-10-01): `sections` is an allowlist,
 * default every registered section; an id with no provider fails loud here
 * too (the MCP enum already rejects it, direct callers must not slip through);
 * a section not requested is OMITTED from the map — absence is not not-built.
 *
 * Reader semantics mirror `GraphFacade#withReadHandle`: a collection with no
 * codegraph database answers with its sections not built (graph reads have no
 * substrate), while a database that exists but cannot be read FAILS the review
 * — a lock or a corrupt file must not pass for a clean one. The one reader is
 * closed after every section has answered.
 *
 * Sections run sequentially — naming is the slow one; fine for v1.
 */

import type { CollectionGraphHandle, GraphDbClientPool } from "../../../adapters/duckdb/pool.js";
import { withSharedWorkTreeListings } from "../../../adapters/filesystem/dependency-manifests.js";
import type { GitFileMaintenanceSignals } from "../../../contracts/types/architecture-report.js";
import type { BoundaryPolicy, BoundaryPolicyLookup } from "../../../contracts/types/boundary-policy.js";
import type { RelPath } from "../../../contracts/types/codegraph.js";
import type { PhysicalCollectionName } from "../../../contracts/types/collection-identity.js";
import type { DocHistory, DocHistoryOpener } from "../../../contracts/types/doc-history.js";
import type { DocSectionSplitter } from "../../../contracts/types/doc-section-splitter.js";
import type { DocDriftIgnoreLookup } from "../../../contracts/types/project-config.js";
import type { RegistryLookup } from "../../../contracts/types/registry.js";
import type { TrackedEnvNames } from "../../../contracts/types/tracked-env-names.js";
import type { WorkingTree } from "../../../contracts/types/working-tree.js";
import type { WorkingTreeOverlay } from "../../../domains/explore/index.js";
import { resolvePhysicalCollection } from "../../../primitives/ids/index.js";
import type { CollectionRouteMatcher } from "../../../primitives/paths/index.js";
import type {
  ReviewChangesRequest,
  ReviewChangesResult,
  ReviewSectionId,
  ReviewSectionResult,
} from "../../public/dto/review.js";
import { InvalidParameterError } from "../../public/errors.js";
import { resolveIndexedWorkingTree, type IndexExistenceCheck } from "../collection-resolver.js";
import type { DeclaredCollectionsReader } from "../search-target-resolver.js";
import {
  readProductionArchitectureGraph,
  type DeclaredTestDependencyLookup,
  type IndexedFileImportLookup,
  type TreeFileTextLookup,
} from "./architecture-facts.js";
import { readOnce } from "./architecture-report-ops.js";
import type { StaleBoundaryLinterFiles } from "./boundary-linter-ops.js";
import { narrowDiffScope, readDiffScope, readTreeLag, type DiffScopeRead } from "./diff-scope-reader.js";
import {
  docLinkTargetAdmission,
  mergeCollectionReviews,
  reviewCollectionOwners,
  withSectionFromReview,
  type ReviewCollectionOwner,
} from "./review-collection-partition.js";
import { readDocDriftIgnore, readReviewConfigErrors } from "./review-config-errors.js";
import type { ReviewEdgeExtractionDeps } from "./review-edge-overlay.js";
import { hoistNotJudgedFiles } from "./review-not-judged-files.js";
import { resolveReviewRecipeCollections, type CollectionDeclarationsReader } from "./review-recipe-collections.js";
import {
  readReviewChangeEdges,
  REVIEW_SECTION_PROVIDERS,
  reviewSectionIds,
  shareRecipeReads,
  type IndexedRecipe,
  type ReviewChangeEdges,
  type ReviewGraphDb,
  type ReviewNamingLexicon,
  type ReviewRecipeCollection,
  type ReviewRecipeSource,
  type ReviewSectionBuildContext,
  type ReviewSectionProvider,
  type ReviewTreeChunkRow,
} from "./review-sections/index.js";
import { readIndexedSymbolRows, withFileEdgePass1Rows, type IndexedSymbolRowsRead } from "./review-symbol-table.js";

export interface ReviewChangesOpsDeps {
  /**
   * The reader's whole-graph reads — the symbol rows, the file and co-change
   * graphs — are held across reviews by the pool itself, per database write
   * stamp (bd tea-rags-mcp-lnor0, `withStampKeyedGraphReads`).
   */
  pool: Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
  collectionRegistry: RegistryLookup;
  /**
   * Resolve an addressed collection name to the ACTIVE underlying collection
   * (the codegraph pool opens a DuckDB file by literal name; see
   * `GraphFacadeDeps.resolveActiveCollection`). Absent → the addressed name
   * against no aliases.
   */
  resolveActiveCollection?: (collectionName: string) => Promise<PhysicalCollectionName>;
  /** The naming lexicon the `naming` section forwards to — the SAME instance the endpoint uses. */
  lexiconOps: ReviewNamingLexicon;
  /**
   * The working-tree edge extraction trio the `architecture` section walks
   * changed files with — the same wires `createNamingReviewExtractor` uses,
   * threaded from the composition root (which holds the languageFactory).
   * Absent → the section answers not built.
   */
  reviewEdgeExtraction?: ReviewEdgeExtractionDeps;
  /**
   * The indexed payload's import specifiers for given files (bd
   * tea-rags-mcp-2wsnt) — the SAME `readPayloadImportSpecifiers` read the
   * whole-repo report's second silent-coupling pass uses, over the addressed
   * collection. Bound to the review's collection before a section sees it.
   * Absent (unit wiring) → the section's silent-coupling facts are the
   * single-pass verdict.
   */
  readImportSpecifiers?: (
    collectionName: string,
    relPaths: readonly RelPath[],
  ) => Promise<ReadonlyMap<RelPath, readonly string[]>>;
  /**
   * Every file's git maintenance readings over the addressed collection (bd
   * tea-rags-mcp-r8hme.20) — the SAME `readPayloadFileMaintenanceSignals` read
   * the whole-repo report ranks by. Bound to the review's collection before a
   * section sees it. Absent → the architecture findings stay unranked.
   */
  readFileMaintenanceSignals?: (collectionName: string) => Promise<ReadonlyMap<RelPath, GitFileMaintenanceSignals>>;
  /**
   * Every indexed file's module specifiers (and whether it is a test) over the addressed collection (bd
   * tea-rags-mcp-89k7k.35.3) — the SAME `readPayloadIndexedFileImports`
   * read the whole-repo report derives test support from. Bound to the
   * review's collection before a section sees it. Absent → no test support is
   * excluded from the production graph.
   */
  readIndexedFileImports?: (collectionName: string) => ReturnType<IndexedFileImportLookup>;
  /**
   * The development-only and runtime packages the manifests under the reviewed
   * tree declare (bd tea-rags-mcp-89k7k.35.3, tea-rags-mcp-r8hme.55.1),
   * bound to the review's work tree before a section sees it. Absent → the manifests add nothing.
   */
  readDeclaredTestDependencies?: (root: string) => ReturnType<DeclaredTestDependencyLookup>;
  /**
   * One file's text under the reviewed tree (bd tea-rags-mcp-r8hme.52.19),
   * bound to the review's work tree like the manifests — the development
   * roots' path literals. Absent → no literal names a directory.
   */
  readTreeFileText?: (root: string, relPath: RelPath) => ReturnType<TreeFileTextLookup>;
  /**
   * The given files' chunk rows as the reviewed working tree holds them (bd
   * tea-rags-mcp-89k7k.34) — the composition root binds the working-tree
   * chunk layer find_symbol's `chunks` floor reads, under the base index's
   * chunker config. Bound to the review's tree before a section sees it.
   * Absent → no file is read from the tree.
   */
  readTreeChunks?: (
    workingTree: WorkingTree,
    relPaths: readonly RelPath[],
  ) => Promise<ReadonlyMap<RelPath, readonly { payload: Record<string, unknown> }[]>>;
  /** The temporal walk's history window (the git trajectory's `chunkMaxAgeMonths`). */
  windowMonths: number;
  /**
   * Measures the tree the review reads against its index (bd tea-rags-mcp-xi2r9).
   * Present → every answer carries `workingTree`; absent (unit wiring) → none.
   */
  workingTreeOverlay?: Pick<WorkingTreeOverlay, "view">;
  /**
   * Whether the resolved index exists — a read of one that does not is refused
   * with the typed not-found error (live round-3 D3, `resolveIndexedWorkingTree`).
   * Absent (unit wiring): not checked.
   */
  indexExists?: IndexExistenceCheck;
  /**
   * The ingest admission rule for files under a work tree (`FileScanner#accepts`)
   * — the SAME filter the working-tree overlay measures a tree with (bd
   * tea-rags-mcp-9f0yn.10). Absent (unit wiring) → every untracked path is reviewed.
   */
  createFileFilter?: (root: string) => Promise<(relativePath: string) => boolean>;
  /**
   * The sub-collection route of a collection (bd tea-rags-mcp-bp46g.1) — the
   * SAME `createWorkingTreeCollectionRoute` the working-tree overlay and the
   * contains drill attribute files with: each changed file is judged against
   * the collection whose route admits it. Absent (unit wiring), or a project
   * without sub-collections → every file is judged against the addressed one.
   */
  collectionRoute?: (collectionName: string) => CollectionRouteMatcher | undefined;
  /**
   * The sub-collection names a project root's collections.yml declares (bd
   * tea-rags-mcp-8q6st B3) — the reader search resolves orphans with. A
   * registered child it no longer declares owns no changed file. Absent, or an
   * unreadable declaration → every registered child owns its route.
   */
  declaredCollectionsOf?: DeclaredCollectionsReader;
  /**
   * Splits a markdown file into heading sections (bd tea-rags-mcp-kv08a) — the
   * `docReferences` section re-extracts changed docs with it. Absent → changed
   * docs are `notJudged`.
   */
  docSectionSplitter?: DocSectionSplitter;
  /**
   * Whether a path exists under the reviewed tree (bd tea-rags-mcp-kv08a),
   * bound to the review's work tree before a section sees it. Absent → a
   * changed doc's link outside the index is broken.
   */
  treePathExists?: (root: string, relPath: RelPath) => boolean;
  /**
   * The git history of a tree (bd tea-rags-mcp-ze483), bound to the review's
   * work tree before a section sees it — `docReferences` judges a changed
   * doc's dead inline path by it. Absent → every such path is broken.
   */
  docHistory?: DocHistoryOpener;
  /** What a tree's tracked files say of env variable names (bd tea-rags-mcp-rgogz). Absent → no cited env name is broken. */
  trackedEnvNames?: TrackedEnvNames;
  /**
   * The project's docDrift.ignore scopes of a collection — `docReferences`
   * lists no doc they route. Absent → none.
   */
  docDriftIgnoreLookup?: DocDriftIgnoreLookup;
  /**
   * The sub-collections a tree root's collections.yml declares, with their
   * types (bd tea-rags-mcp-hyp8y.1.10) — which of them hold recipes. Absent, or
   * an unreadable declaration → the registered children say it.
   */
  collectionDeclarationsOf?: CollectionDeclarationsReader;
  /** The declaration of the reviewed tree's `.tea-rags/boundaries.yml` (bd tea-rags-mcp-r8hme.55.11). Absent → no boundary is judged. */
  readBoundaryPolicy?: BoundaryPolicyLookup;
  /**
   * The generated linter files under a tree root whose bytes differ from what
   * the policy renders, per linter. It must run no project code: a review never
   * executes a linter or its config. Absent → no generated file is checked.
   */
  staleGeneratedFiles?: (
    root: string,
    policy: BoundaryPolicy,
  ) => Promise<readonly Pick<StaleBoundaryLinterFiles, "relPaths" | "missingRelPaths">[]>;
  /** One recipes collection's points by scroll, for the recipe sections. Absent → they are not built. */
  readRecipes?: (collectionName: string) => Promise<readonly IndexedRecipe[]>;
}

export class ReviewChangesOps {
  constructor(private readonly deps: ReviewChangesOpsDeps) {}

  /**
   * The codegraph-off fallback: no reader, no registry reads — every requested
   * section not built, envelope zeroed. Honest empty for "this server has no
   * review substrate", never a fake clean review. It knows no project, so its
   * default set is the one of a project without recipes.
   */
  static empty(request: ReviewChangesRequest): ReviewChangesResult {
    const sections: Partial<Record<ReviewSectionId, ReviewSectionResult>> = {};
    for (const id of request.sections ?? defaultProviders([]).map((provider) => provider.id)) {
      sections[id] = { built: false, reason: "codegraph not wired — no review substrate" };
    }
    return {
      review: {
        workTree: "",
        base: request.changes?.base ?? "HEAD",
        mergeBase: "",
        changedFiles: 0,
        sections,
      },
    };
  }

  async reviewChanges(req: ReviewChangesRequest): Promise<ReviewChangesResult> {
    const requested = req.sections === undefined ? undefined : this.requestedProviders(req.sections);
    // One addressing rule (bd tea-rags-mcp-xi2r9): index reads address the base index, git
    // reads the tree the caller stands in — `path` alone at a linked worktree reaches both.
    const workingTree = await resolveIndexedWorkingTree(this.deps.collectionRegistry, req, this.deps.indexExists);
    const recipeCollections = await resolveReviewRecipeCollections(
      { ...this.deps, registry: this.deps.collectionRegistry },
      workingTree.baseIndex.collectionName,
      workingTree.root || undefined,
    );
    // One read per collection for the whole review: the recipe sections of a project with sub-collections run apart.
    const recipeSource = shareRecipeReads({ recipeCollections, readRecipes: this.deps.readRecipes });
    const providers = requested ?? defaultProviders(recipeCollections);
    // Every read answer carries the marker (bd tea-rags-mcp-xi2r9, live probe P2-4).
    // `indexLag` inside the review block stays until the marker supersedes it.
    const view = this.deps.workingTreeOverlay?.view(workingTree, req.project);
    // One listing scope per review (bd tea-rags-mcp-uqkn5): the declared-dependency
    // read and the test-dependency read see one work tree and list it once. The
    // scope opens here so every promise the review creates — the early symbol-row
    // and production-graph reads included — is bound to it.
    const { collectionRoute } = this.deps;
    const owners =
      collectionRoute === undefined
        ? undefined
        : reviewCollectionOwners(
            this.deps.collectionRegistry,
            collectionRoute,
            workingTree.baseIndex.collectionName,
            this.deps.declaredCollectionsOf,
            workingTree.root || undefined,
          );
    const result = await withSharedWorkTreeListings(async () =>
      owners === undefined
        ? this.reviewWorkingTree(req, providers, workingTree, recipeSource)
        : this.reviewOwningCollections(req, providers, workingTree, owners, recipeSource),
    );
    const configErrors = readReviewConfigErrors(
      providers.map(({ id }) => id),
      this.deps,
      { workTree: workingTree.root || undefined, collectionName: workingTree.baseIndex.collectionName },
    );
    const answer = configErrors.length === 0 ? result : { ...result, review: { ...result.review, configErrors } };
    return view ? { ...answer, workingTree: (await view).marker } : answer;
  }

  /**
   * A project with sub-collections (bd tea-rags-mcp-bp46g.1): the change is
   * read once and each changed file judged against the collection that owns
   * it. No `collection` → one review per owning collection, merged; an
   * explicit `collection` → that collection's files only, the rest named in
   * `filesInOtherCollections`. A section that judges the whole change runs
   * once, over everything this review judges.
   */
  private async reviewOwningCollections(
    req: ReviewChangesRequest,
    requested: readonly ReviewSectionProvider[],
    workingTree: WorkingTree,
    owners: readonly ReviewCollectionOwner[],
    recipeSource: ReviewRecipeSource,
  ): Promise<ReviewChangesResult> {
    const providers = requested.filter((provider) => !provider.judgesWholeChange);
    const order = requested.map((provider) => provider.id);
    const scope = await this.readReviewScope(workingTree.root || undefined, req);
    const reviewAgainst = async (
      owner: ReviewCollectionOwner,
      graphCollectionName: string,
      sectionProviders: readonly ReviewSectionProvider[],
      checksGeneratedFiles: boolean,
    ) =>
      this.reviewWorkingTree(
        req,
        sectionProviders,
        { ...workingTree, baseIndex: { ...workingTree.baseIndex, collectionName: graphCollectionName } },
        recipeSource,
        {
          scope: narrowDiffScope(scope, owner.admits),
          collection: graphCollectionName,
          admitsDocLinkTarget: docLinkTargetAdmission(owners, graphCollectionName),
          checksGeneratedFiles,
        },
      );
    // A child without a graph of its own (a docs child, usually run with
    // codegraph off) has its markdown's doc references in the PARENT's graph
    // (bd tea-rags-mcp-u7z8h), so its docReferences section is judged there;
    // every other section keeps the owner (bd tea-rags-mcp-8q6st B2).
    const docReferences = providers.find((provider) => provider.id === DOC_REFERENCES_SECTION_ID);
    const parentName = owners[0].collectionName;
    const reviewOwner = async (
      owner: ReviewCollectionOwner,
      checksGeneratedFiles: boolean,
    ): Promise<ReviewChangesResult> => {
      if (docReferences === undefined || !(await this.judgesDocReferencesInParent(owner, parentName))) {
        return reviewAgainst(owner, owner.collectionName, providers, checksGeneratedFiles);
      }
      const rest = providers.filter((provider) => provider !== docReferences);
      const [own, docs] = await Promise.all([
        rest.length > 0 ? reviewAgainst(owner, owner.collectionName, rest, checksGeneratedFiles) : undefined,
        reviewAgainst(owner, parentName, [docReferences], false),
      ]);
      return own === undefined ? docs : withSectionFromReview(own, docs, DOC_REFERENCES_SECTION_ID, order);
    };
    const withWholeChangeSections = async (
      partitioned: Promise<ReviewChangesResult>,
      judged: DiffScopeRead,
    ): Promise<ReviewChangesResult> => {
      const collection = workingTree.baseIndex.collectionName;
      const [result, answers] = await Promise.all([
        partitioned,
        Promise.all(
          requested
            .filter((provider) => provider.judgesWholeChange)
            .map(async (provider) => ({
              id: provider.id,
              review: await this.reviewWorkingTree(req, [provider], workingTree, recipeSource, {
                scope: judged,
                collection,
                admitsDocLinkTarget: undefined,
                checksGeneratedFiles: false,
              }),
            })),
        ),
      ]);
      return answers.reduce((merged, { id, review }) => withSectionFromReview(merged, review, id, order), result);
    };
    if (req.collection === undefined) {
      const owning = owners.filter((owner) => scope.files.some((relPath) => owner.admits(relPath)));
      const reviewed = owning.length > 0 ? owning : owners.slice(0, 1);
      const checksGeneratedFiles = await this.firstOwnerWithGraph(reviewed);
      const parts = Promise.all(
        reviewed.map(async (owner) => ({
          label: owner.label,
          // A generated linter file belongs to the tree, not to a collection: one review lists it.
          result: await reviewOwner(owner, owner === checksGeneratedFiles),
        })),
      );
      return withWholeChangeSections(
        parts.then((reviews) => mergeCollectionReviews(reviews, scope)),
        scope,
      );
    }
    const addressed = workingTree.baseIndex.collectionName;
    const own = owners.find((owner) => owner.collectionName === addressed) ?? owners[0];
    const elsewhere = owners.flatMap((owner) => {
      const relPaths = owner === own ? [] : scope.files.filter((relPath) => owner.admits(relPath));
      return relPaths.length > 0 ? [{ collection: owner.label, relPaths }] : [];
    });
    const result = await withWholeChangeSections(reviewOwner(own, true), narrowDiffScope(scope, own.admits));
    const notices = [
      ...scope.notices,
      ...(elsewhere.length > 0 ? [filesInOtherCollectionsNotice(own.label, elsewhere)] : []),
    ];
    return {
      ...result,
      review: {
        ...result.review,
        ...(notices.length > 0 ? { notices } : {}),
        ...(elsewhere.length > 0 ? { filesInOtherCollections: elsewhere } : {}),
      },
    };
  }

  /**
   * The change under review. Untracked paths are admitted by the ingest rule
   * the index was built with (bd tea-rags-mcp-9f0yn.10): a build copy left in
   * the tree is not the change, unless `files` lists it.
   */
  private async readReviewScope(workTree: string | undefined, req: ReviewChangesRequest): Promise<DiffScopeRead> {
    const { createFileFilter } = this.deps;
    const admitsUntracked =
      createFileFilter === undefined || workTree === undefined ? undefined : await createFileFilter(workTree);
    return readDiffScope(workTree, {
      base: req.changes?.base,
      files: req.files,
      ...(admitsUntracked === undefined ? {} : { admitsUntracked }),
    });
  }

  private async reviewWorkingTree(
    req: ReviewChangesRequest,
    providers: readonly ReviewSectionProvider[],
    workingTree: WorkingTree,
    recipeSource: ReviewRecipeSource,
    owned?: {
      scope: DiffScopeRead;
      collection: string;
      admitsDocLinkTarget: ((relPath: string) => boolean) | undefined;
      checksGeneratedFiles: boolean;
    },
  ): Promise<ReviewChangesResult> {
    const { collectionName } = workingTree.baseIndex;
    const addressing = { project: req.project, collection: owned?.collection ?? req.collection, path: req.path };
    const workTree = workingTree.root || undefined;
    // The graph reader opens, and the index's symbol rows are read, while the
    // diff is read (bd tea-rags-mcp-nehn5): the rows do not depend on the diff.
    const reader = this.acquireGraphReader(collectionName);
    const symbolRows = providers.some((provider) => provider.consumesReviewChangeEdges)
      ? reader.then(async ({ handle }) => readIndexedSymbolRows(handle?.graphDb))
      : undefined;
    // A reader that fails rejects `symbolRows` too — the review throws the
    // reader's failure below, so this branch must not surface unhandled.
    symbolRows?.catch(() => undefined);
    const [readerOutcome, scopeOutcome] = await Promise.allSettled([
      reader,
      owned === undefined ? this.readReviewScope(workTree, req) : owned.scope,
    ]);
    if (scopeOutcome.status === "rejected") {
      if (readerOutcome.status === "fulfilled") {
        await symbolRows?.catch(() => undefined);
        await readerOutcome.value.handle?.graphDb.close().catch(() => undefined);
      }
      throw scopeOutcome.reason;
    }
    if (readerOutcome.status === "rejected") throw readerOutcome.reason;
    const scope = scopeOutcome.value;
    const { handle } = readerOutcome.value;
    const indexLag =
      workTree === undefined ? undefined : readTreeLag(this.deps.collectionRegistry, collectionName, workTree);

    try {
      const graphDb: ReviewGraphDb | undefined = handle?.graphDb;
      let temporalCochange: Awaited<ReturnType<ReviewGraphDb["readTemporalCochangeGraph"]>> | undefined;
      let temporalCochangeError: string | undefined;
      // ONE read per call for every consumer: any section that declares
      // `consumesTemporalCochange` (incompleteChange, architecture) shares
      // this snapshot — the coupling reader never re-reads what a sibling
      // already holds.
      if (graphDb !== undefined && providers.some((provider) => provider.consumesTemporalCochange)) {
        try {
          temporalCochange = await graphDb.readTemporalCochangeGraph();
        } catch (error) {
          temporalCochangeError = error instanceof Error ? error.message : String(error);
        }
      }
      // Bound to THIS review's collection — the section addresses no index of
      // its own (bd tea-rags-mcp-2wsnt).
      const { readImportSpecifiers, readFileMaintenanceSignals, readIndexedFileImports } = this.deps;
      const importSpecifiers =
        readImportSpecifiers === undefined
          ? undefined
          : async (relPaths: readonly RelPath[]) => readImportSpecifiers(collectionName, relPaths);
      const maintenanceSignals =
        readFileMaintenanceSignals === undefined ? undefined : async () => readFileMaintenanceSignals(collectionName);
      const indexedFileImports =
        readIndexedFileImports === undefined ? undefined : async () => readIndexedFileImports(collectionName);
      const { readTreeChunks } = this.deps;
      const treeChunks =
        readTreeChunks === undefined
          ? undefined
          : async (relPaths: readonly RelPath[]) => toReviewTreeChunkRows(await readTreeChunks(workingTree, relPaths));
      const { readDeclaredTestDependencies } = this.deps;
      const declaredTestDependencies =
        readDeclaredTestDependencies === undefined || workTree === undefined
          ? undefined
          : () => readDeclaredTestDependencies(workTree);
      const { readTreeFileText, treePathExists, docHistory } = this.deps;
      // bd tea-rags-mcp-ze483: one history pass per review, opened on first ask.
      let treeHistory: Promise<DocHistory | undefined> | undefined;
      const treeFileText: TreeFileTextLookup | undefined =
        readTreeFileText === undefined || workTree === undefined
          ? undefined
          : (relPath) => readTreeFileText(workTree, relPath);
      // The production graph, read on first use and shared by architecture and
      // norms (bd tea-rags-mcp-pqdw4): the whole-graph and whole-index reads
      // run once per review, not once per section.
      const readProductionGraphOnce =
        graphDb === undefined
          ? undefined
          : readOnce(async () =>
              readProductionArchitectureGraph(graphDb, indexedFileImports, declaredTestDependencies, treeFileText),
            );
      // The change's edges, read on first use and shared (bd tea-rags-mcp-nehn5):
      // every section that walks the diff resolves against one hydrated table
      // (bd tea-rags-mcp-vdhjc) and one walk, and a review asking for none of
      // them reads nothing.
      const { reviewEdgeExtraction, readBoundaryPolicy, staleGeneratedFiles } = this.deps;
      let changeEdges: Promise<ReviewChangeEdges> | undefined;
      const readReviewChangeEdgesOnce =
        reviewEdgeExtraction === undefined
          ? undefined
          : async (): Promise<ReviewChangeEdges> =>
              (changeEdges ??= (async () =>
                readReviewChangeEdges(
                  scope,
                  reviewEdgeExtraction,
                  await withFileEdgePass1Rows(await (symbolRows ?? NO_SYMBOL_ROWS), handle?.graphDb, [
                    ...scope.files,
                    ...scope.touchedFiles,
                  ]),
                ))());
      const buildContext: ReviewSectionBuildContext = {
        scope,
        graphDb,
        temporalCochange,
        temporalCochangeError,
        lexiconOps: this.deps.lexiconOps,
        reviewEdgeExtraction,
        ...(readReviewChangeEdgesOnce === undefined ? {} : { readReviewChangeEdges: readReviewChangeEdgesOnce }),
        ...(indexLag === undefined ? {} : { indexLag }),
        ...(importSpecifiers === undefined ? {} : { readImportSpecifiers: importSpecifiers }),
        ...(maintenanceSignals === undefined ? {} : { readFileMaintenanceSignals: maintenanceSignals }),
        ...(indexedFileImports === undefined ? {} : { readIndexedFileImports: indexedFileImports }),
        ...(declaredTestDependencies === undefined ? {} : { readDeclaredTestDependencies: declaredTestDependencies }),
        ...(treeFileText === undefined ? {} : { readTreeFileText: treeFileText }),
        ...(readProductionGraphOnce === undefined ? {} : { readProductionGraph: readProductionGraphOnce }),
        ...(treeChunks === undefined ? {} : { readTreeChunks: treeChunks }),
        ...(this.deps.docSectionSplitter === undefined ? {} : { docSectionSplitter: this.deps.docSectionSplitter }),
        ...(treePathExists === undefined || workTree === undefined
          ? {}
          : { treePathExists: (relPath: string) => treePathExists(workTree, relPath) }),
        ...(docHistory === undefined || workTree === undefined
          ? {}
          : { openTreeHistory: async () => (treeHistory ??= docHistory(workTree)) }),
        ...(this.deps.trackedEnvNames === undefined ? {} : { trackedEnvNames: this.deps.trackedEnvNames }),
        ...(readBoundaryPolicy === undefined || workTree === undefined
          ? {}
          : {
              readDeclaredBoundaries: async () => {
                const read = readBoundaryPolicy(workTree);
                const isChecked = read.state === "declared" && (owned?.checksGeneratedFiles ?? true);
                if (!isChecked) return { read, staleGeneratedFiles: [] };
                try {
                  const stale = (await staleGeneratedFiles?.(workTree, read.policy)) ?? [];
                  return { read, staleGeneratedFiles: staleLinterFilesOfChange(stale, scope.touchedFiles) };
                } catch (error) {
                  return {
                    read,
                    staleGeneratedFiles: [],
                    generatedFilesCheckFailure: `checking the generated linter files failed: ${messageOf(error)}`,
                  };
                }
              },
            }),
        ...recipeSource,
      };
      const { scopes: docDriftIgnoredScopes } = readDocDriftIgnore(this.deps.docDriftIgnoreLookup, collectionName);
      // The sections are independent reads of one snapshot, so they run
      // together; the envelope lists them in the requested order whatever
      // order they finish in. The shared `graphDb` handle takes concurrent
      // calls: the daemon client multiplexes them by request id, an in-process
      // session queues its writes (`DuckDbGraphSession#serialize`) and a
      // section's own reads already overlap (`judgeDrafts`' Promise.all).
      // Every section settles before the handle closes in `finally`; a failed
      // one then fails the review with the first failure in requested order.
      const settled = await Promise.allSettled(
        providers.map(async (provider): Promise<ReviewSectionResult> => {
          const verdict = provider.isBuilt(buildContext);
          if (!verdict.built) {
            return { built: false, ...(verdict.reason !== undefined ? { reason: verdict.reason } : {}) };
          }
          const payload = await provider.run({
            ...buildContext,
            addressing,
            collectionName,
            windowMonths: this.deps.windowMonths,
            diffRequest: { base: req.changes?.base, files: owned && req.files ? scope.files : req.files },
            docDriftIgnoredScopes,
            ...(owned?.admitsDocLinkTarget ? { admitsDocLinkTarget: owned.admitsDocLinkTarget } : {}),
          });
          // Spread AFTER `built: true`: a provider that fails at run time may
          // answer its own `{ built: false, reason }`, and that verdict wins.
          return { built: true, ...(payload as object) };
        }),
      );
      const sections: Partial<Record<ReviewSectionId, ReviewSectionResult>> = {};
      providers.forEach((provider, i) => {
        const outcome = settled[i];
        if (outcome.status === "rejected") throw outcome.reason;
        sections[provider.id] = outcome.value;
      });
      const hoisted = hoistNotJudgedFiles(sections);
      return {
        review: {
          workTree: scope.workTree,
          base: scope.base,
          mergeBase: scope.mergeBase,
          changedFiles: scope.changedFiles,
          ...(indexLag !== undefined ? { indexLag } : {}),
          ...(scope.notices.length > 0 ? { notices: [...scope.notices] } : {}),
          ...(hoisted.notJudged !== undefined ? { notJudged: hoisted.notJudged } : {}),
          sections: hoisted.sections,
        },
      };
    } finally {
      if (handle !== undefined) await handle.graphDb.close().catch(() => undefined);
    }
  }

  /** The requested providers, in registry order; an unregistered id fails loud naming it and the registered set. */
  private requestedProviders(sections: readonly ReviewSectionId[]): readonly ReviewSectionProvider[] {
    const byId = new Map(REVIEW_SECTION_PROVIDERS.map((provider) => [provider.id, provider]));
    const unknown = sections.filter((id) => !byId.has(id));
    if (unknown.length > 0) {
      throw new InvalidParameterError(
        "sections",
        `unknown section(s): ${unknown.join(", ")} — registered: ${reviewSectionIds.join(", ")}`,
      );
    }
    return sections.flatMap((id) => {
      const provider = byId.get(id);
      return provider === undefined ? [] : [provider];
    });
  }

  /**
   * One read handle on the addressed collection's graph, or `undefined` when
   * the collection has no codegraph database at all. A database that exists
   * but cannot be read rethrows — see the module docblock.
   */
  private async acquireGraphReader(collectionName: string): Promise<{ handle: CollectionGraphHandle | undefined }> {
    const activePhysicalCollectionName = await this.activePhysicalCollectionOf(collectionName);
    try {
      return { handle: await this.deps.pool.acquireReader(activePhysicalCollectionName) };
    } catch (error) {
      if (this.deps.pool.hasDatabase(activePhysicalCollectionName)) throw error;
      return { handle: undefined };
    }
  }

  /**
   * The active physical collection an addressed name reads — no resolver, or a
   * failed one, falls back to the name resolved against no aliases.
   */
  private async activePhysicalCollectionOf(collectionName: string): Promise<PhysicalCollectionName> {
    return this.deps.resolveActiveCollection
      ? this.deps.resolveActiveCollection(collectionName).catch(() => resolvePhysicalCollection(collectionName, []))
      : resolvePhysicalCollection(collectionName, []);
  }

  /** The first of `owners` whose `architecture` section can be built; the others list no finding of it. */
  private async firstOwnerWithGraph(
    owners: readonly ReviewCollectionOwner[],
  ): Promise<ReviewCollectionOwner | undefined> {
    for (const owner of owners) {
      if (this.deps.pool.hasDatabase(await this.activePhysicalCollectionOf(owner.collectionName))) return owner;
    }
    return undefined;
  }

  /**
   * Whether `owner`'s changed docs are judged against the parent's graph (bd
   * tea-rags-mcp-8q6st B2): a child of type `docs`, whose markdown the
   * parent's doc-reference pass builds (bd tea-rags-mcp-u7z8h), or any child
   * with no codegraph database of its own. Never the parent itself.
   */
  private async judgesDocReferencesInParent(owner: ReviewCollectionOwner, parentName: string): Promise<boolean> {
    if (owner.collectionName === parentName) return false;
    if (this.deps.collectionRegistry.get(owner.collectionName)?.collectionType === "docs") return true;
    return !this.deps.pool.hasDatabase(await this.activePhysicalCollectionOf(owner.collectionName));
  }
}

const DOC_REFERENCES_SECTION_ID: ReviewSectionId = "docReferences";

/** What a review that names no `sections` runs, in registry order. */
function defaultProviders(recipeCollections: readonly ReviewRecipeCollection[]): readonly ReviewSectionProvider[] {
  return REVIEW_SECTION_PROVIDERS.filter((provider) => provider.isInDefaultSet?.({ recipeCollections }) ?? true);
}

/** What a review that read no symbol rows resolves against. */
const NO_SYMBOL_ROWS: Promise<IndexedSymbolRowsRead> = Promise.resolve({
  unavailable: "no indexed symbol table was read for this review",
});

/** The tree rows' payload, narrowed to the fields a section reads; a field of another shape is absent. */
function toReviewTreeChunkRows(
  rowsByPath: ReadonlyMap<RelPath, readonly { payload: Record<string, unknown> }[]>,
): ReadonlyMap<RelPath, readonly ReviewTreeChunkRow[]> {
  const narrowed = new Map<RelPath, ReviewTreeChunkRow[]>();
  for (const [relPath, rows] of rowsByPath) {
    narrowed.set(
      relPath,
      rows.map(({ payload }) => ({
        ...(typeof payload.symbolId === "string" ? { symbolId: payload.symbolId } : {}),
        ...(payload.isTest === true ? { isTest: true } : {}),
        ...(Array.isArray(payload.imports)
          ? { imports: payload.imports.filter((specifier): specifier is string => typeof specifier === "string") }
          : {}),
        ...(typeof payload.startLine === "number" ? { startLine: payload.startLine } : {}),
        ...(typeof payload.endLine === "number" ? { endLine: payload.endLine } : {}),
      })),
    );
  }
  return narrowed;
}

/** The hint a collection-addressed review carries when other collections own part of the change. */
function filesInOtherCollectionsNotice(
  addressed: string,
  elsewhere: readonly { collection: string; relPaths: readonly string[] }[],
): string {
  const count = elsewhere.reduce((sum, { relPaths }) => sum + relPaths.length, 0);
  const names = elsewhere.map(({ collection }) => collection).join(", ");
  return (
    `${count} changed file(s) belong to other collections (${names}) and were not judged against ${addressed} — ` +
    "see filesInOtherCollections; review them with that collection, or omit collection to review the whole project"
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The stale generated files a review lists. One that is out of date is listed
 * whoever left it so; one that is missing only when this change deleted it — a
 * project that never rendered it would otherwise read so in every review.
 */
function staleLinterFilesOfChange(
  staleByLinter: readonly Pick<StaleBoundaryLinterFiles, "relPaths" | "missingRelPaths">[],
  touchedFiles: ReadonlySet<string>,
): string[] {
  return staleByLinter.flatMap(({ relPaths, missingRelPaths = [] }) =>
    relPaths.filter((relPath) => !missingRelPaths.includes(relPath) || touchedFiles.has(relPath)),
  );
}
