/**
 * Working-tree file edges for one diff-scoped review — slice A of F1
 * (bd tea-rags-mcp-89k7k.1.2): `readWorkingTreeFileEdges` walks ONE changed
 * file's text with the same in-memory extraction the index runs
 * (`extractFileInMemory` over the naming-review trio), resolves its imports to
 * project files through the language facade's `resolveFileEdges`, and gates
 * every target on WORKING-TREE existence — the review judges the tree as it
 * stands, so a file the index holds but the tree lost is never a target.
 * This module is one PRODUCER of `ReviewEdgeOverlay` reads; the overlay value
 * itself — the diff's files masked out of the indexed graph, plus this
 * review's own edges — is pure domain logic and lives in the codegraph domain
 * (`domains/trajectory/codegraph/symbols/edge-overlay`, bd
 * tea-rags-mcp-89k7k.35.19).
 *
 * Which languages resolve edges here: every language whose facade forwards
 * `resolveFileEdges` (bd tea-rags-mcp-vdhjc). A resolver that answers from
 * the symbol table (import mappers gating on `hasFile`, Ruby's Zeitwerk and
 * ancestor constants) reads the review's table — the index's rows hydrated and
 * the working tree overlaid (`review-symbol-table.ts`), handed in through
 * {@link ReviewEdgeReadContext}. When no table could be hydrated, the context
 * carries a table that THROWS on every read: a resolver that never reads it
 * (TypeScript probes disk) still resolves, one that does lands in
 * `indexedSymbolsUnavailable` with the cause — never read as "the project
 * holds nothing". Likewise a resolver deriving file edges from its resolved
 * calls reads method edges a review does not resolve, and lands in
 * `resolvedCallsUnavailable`. Nothing here decides membership by language
 * name: what the resolver reads decides it.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  collectDependencyManifestSources,
  readDeclaredDependenciesByLanguage,
} from "../../../adapters/filesystem/dependency-manifests.js";
import { reexportBindingsField, unionReexportBindings } from "../../../contracts/reexport-bindings.js";
import type { ReviewFileEdge } from "../../../contracts/types/codegraph-storage.js";
import type { CallContext, FileExtraction, GlobalSymbolTable, GraphEdges } from "../../../contracts/types/codegraph.js";
import type {
  CollectSymbolsFn,
  LanguageFactoryDescriptor,
  SymbolIdComposer,
} from "../../../contracts/types/language.js";
import {
  extractFileInMemory,
  type CodegraphExclusionOptions,
  type InMemoryExtractionContext,
} from "../../../domains/trajectory/codegraph/index.js";
import {
  hasImportEvidence,
  runtimeImportExtraction,
  typeOnlyImportExtraction,
  type FileEdgeRunMaps,
  type ReviewFileEdgeRead,
} from "../../../domains/trajectory/codegraph/symbols/index.js";

/**
 * One working-tree file edge: the changed file imports/knows the target file.
 * Declared in `contracts/types/codegraph-storage` (bd tea-rags-mcp-89k7k.1.2) —
 * the edges' DuckDB persistence is adapter code, and adapters may not import
 * api — and re-exported here so this module's public surface is unchanged.
 */
export type { ReviewFileEdge };

/**
 * What a review hands every file read: the extraction context the index's
 * walks get, plus the review's symbol table — hydrated from the index and
 * overlaid with the working tree, or why it could not be. Absent table = not
 * hydrated: the table-reading resolvers skip, never resolve against nothing.
 */
export interface ReviewEdgeReadContext extends InMemoryExtractionContext {
  symbolTable?: ReviewSymbolTableRead;
  /** The run-global maps file edges read, over the same files as the table. Absent → no reviewed language reads one. */
  fileEdgeRunMaps?: FileEdgeRunMaps;
  /**
   * The file set imports resolve against and every target must be in: the
   * reviewed tree's ({@link workingTreeFileProbe}) or the merge-base's. Absent →
   * the resolver's own probe, and targets that exist under the work tree.
   */
  projectFileExists?: (relPath: string) => boolean;
  /**
   * The caller's whole import list, for a read of one of its imports alone: a
   * resolver may consult the others. Absent → the extraction's own imports.
   */
  callerImports?: FileExtraction["imports"];
  /** The languages {@link reloadProjectConfiguration} could not load, and why: their files are skipped. */
  unloadedLanguages?: ReadonlyMap<string, string>;
}

/**
 * Whether a path is a file of the reviewed tree, each path asked once. Made per
 * review: the tree changes between two reviews of one server process.
 */
export function workingTreeFileProbe(workTree: string): (relPath: string) => boolean {
  const answers = new Map<string, boolean>();
  return (relPath) => {
    let isFile = answers.get(relPath);
    if (isFile === undefined) {
      try {
        isFile = statSync(join(workTree, relPath)).isFile();
      } catch {
        isFile = false;
      }
      answers.set(relPath, isFile);
    }
    return isFile;
  };
}

/** The review's hydrated table, or the reason none could be built. */
export type ReviewSymbolTableRead = { readonly table: GlobalSymbolTable } | { readonly unavailable: string };

/** Thrown by {@link unavailableSymbolTable} on a read; caught by the file read and turned into a skip. */
class ReviewSymbolTableUnavailableError extends Error {}

/** Thrown when a resolver reads the resolved method edges a review does not compute. */
class ReviewResolvedCallsUnavailableError extends Error {}

/**
 * A table that answers no question: every read throws, carrying why the index
 * rows are missing. Lets the resolver itself say whether it needs the table —
 * one that never reads it (a disk-probing mapper) resolves as before.
 */
function unavailableSymbolTable(reason: string): GlobalSymbolTable {
  const refuse = (): never => {
    throw new ReviewSymbolTableUnavailableError(reason);
  };
  return Object.freeze({
    upsertFile: refuse,
    removeFile: refuse,
    lookup: refuse,
    lookupByShortName: refuse,
    hasFile: refuse,
    hasFilesUnder: refuse,
    size: refuse,
    hydrate: refuse,
    shortNameDefCounts: refuse,
    listFiles: refuse,
    hasDefinitionsIn: refuse,
  });
}

/**
 * The resolved method edges a review hands `resolveFileEdges`: none were
 * resolved (a review resolves no call sites), so any read throws rather than
 * answering "this file's calls land nowhere" — a language deriving its file
 * graph from calls would otherwise report the file edge-free and mask its
 * indexed edges as removed.
 */
const UNRESOLVED_METHOD_EDGES: GraphEdges["methodEdges"] = new Proxy([], {
  get: () => {
    throw new ReviewResolvedCallsUnavailableError("a review resolves no call sites");
  },
});

/** Extracts one working-tree file's import edges. deps = the naming-review-extraction trio. */
export interface ReviewEdgeExtractionDeps {
  languageFactory: LanguageFactoryDescriptor;
  collectSymbols: CollectSymbolsFn;
  composer: SymbolIdComposer;
  /** What the codegraph provider's exclusion is built from. Absent → no custom patterns. */
  exclusion?: CodegraphExclusionOptions;
}

/**
 * Reads one file's import edges from the working tree. Never throws: a file
 * that cannot be read, walked or resolved lands in `skip`, so one bad file
 * never kills the review batch. `context` is the run-level context the index
 * path hands every walk plus the review's symbol table — build it once per
 * review and pass it to every file.
 */
export async function readWorkingTreeFileEdges(
  deps: ReviewEdgeExtractionDeps,
  workTree: string,
  relPath: string,
  context: ReviewEdgeReadContext = {},
): Promise<ReviewFileEdgeRead> {
  const extracted = extractWorkingTreeFile(deps, workTree, relPath, context);
  return isWalkedReviewFile(extracted) ? resolveReviewFileEdges(deps, workTree, extracted, context) : extracted;
}

/**
 * One working-tree file walked by the index's in-memory extraction, or the
 * skip read naming why it could not be — the first half of
 * {@link readWorkingTreeFileEdges}, split out so a review can overlay every
 * walked file's definitions on its table before resolving any of them.
 */
export function extractWorkingTreeFile(
  deps: ReviewEdgeExtractionDeps,
  workTree: string,
  relPath: string,
  context: InMemoryExtractionContext = {},
): FileExtraction | ReviewFileEdgeRead {
  let text: string;
  try {
    text = readFileSync(join(workTree, relPath), "utf8");
  } catch (error) {
    return { relPath, edges: [], skip: { reason: "unreadable", detail: messageOf(error) } };
  }
  return extractReviewFile(deps, relPath, text, context);
}

/**
 * {@link readWorkingTreeFileEdges} over text the caller already holds — the same
 * walk and resolution, so a revision's blob (the diff base's, bd
 * tea-rags-mcp-89k7k.1.16) extracts exactly as the working-tree file does.
 * Resolution answers from `workTree`'s filesystem and from the context's
 * table: an import is mapped to the file the TREE holds at that path, which is
 * what "the same edge at the base" needs — a pair compared against the tree's
 * own overlay. Never throws.
 */
export function extractReviewFileEdges(
  deps: ReviewEdgeExtractionDeps,
  workTree: string,
  relPath: string,
  text: string,
  context: ReviewEdgeReadContext = {},
): ReviewFileEdgeRead {
  const extracted = extractReviewFile(deps, relPath, text, context);
  return isWalkedReviewFile(extracted) ? resolveReviewFileEdges(deps, workTree, extracted, context) : extracted;
}

/**
 * The paths the change deleted: every touched path the working tree no longer
 * holds — a deletion, or the old side of a move.
 */
export function deletedReviewPaths(workTree: string, touchedFiles: Iterable<string>): readonly string[] {
  return [...touchedFiles].filter((relPath) => !existsSync(join(workTree, relPath)));
}

/** Whether {@link extractWorkingTreeFile} walked the file (an extraction), not a skip read. */
export function isWalkedReviewFile(read: FileExtraction | ReviewFileEdgeRead): read is FileExtraction {
  return !("edges" in read);
}

/**
 * One text walked, or why not — walk only, nothing resolved, so the text may
 * be a revision's blob named by any path (the diff base's second read hands a
 * touched target's base blob under its tree path, bd tea-rags-mcp-slsia).
 */
export function extractReviewFile(
  deps: ReviewEdgeExtractionDeps,
  relPath: string,
  text: string,
  context: InMemoryExtractionContext,
): FileExtraction | ReviewFileEdgeRead {
  let extraction: FileExtraction | null;
  try {
    extraction = extractFileInMemory(deps, relPath, text, context);
  } catch (error) {
    // A thrown walk (a missing grammar package, an extractor bug): one file's
    // parse failure, carried as detail. Tree-sitter's error tolerance means a
    // merely syntax-broken file does NOT land here — it extracts.
    return { relPath, edges: [], skip: { reason: "parseFailed", detail: messageOf(error) } };
  }
  if (extraction === null) {
    return { relPath, edges: [], skip: { reason: "noCodegraphLanguage" } };
  }
  return extraction;
}

/**
 * One walked file's edges through its language facade's `resolveFileEdges`,
 * against the context's table. Never throws: a resolver reading what the
 * review could not supply lands in the matching skip.
 */
export function resolveReviewFileEdges(
  deps: ReviewEdgeExtractionDeps,
  workTree: string,
  extraction: FileExtraction,
  context: ReviewEdgeReadContext = {},
): ReviewFileEdgeRead {
  const { relPath, language } = extraction;
  const loadFailure = context.unloadedLanguages?.get(language);
  if (loadFailure !== undefined) {
    return {
      relPath,
      language,
      edges: [],
      skip: {
        reason: "unsupportedLanguage",
        detail: `the ${language} project configuration did not load: ${loadFailure}`,
      },
    };
  }
  const { resolver } = deps.languageFactory.create(language);
  if (resolver?.resolveFileEdges === undefined) {
    return {
      relPath,
      language,
      edges: [],
      skip: { reason: "unsupportedLanguage", detail: `the ${language} facade forwards no resolveFileEdges` },
    };
  }
  const resolveFileEdges = resolver.resolveFileEdges.bind(resolver);
  const tableRead = context.symbolTable ?? { unavailable: "no indexed symbol table was hydrated for this review" };
  const symbolTable = "table" in tableRead ? tableRead.table : unavailableSymbolTable(tableRead.unavailable);
  const { projectFileExists, callerImports, fileEdgeRunMaps } = context;
  const environment: ReviewFileEdgeEnvironment = {
    workTree,
    symbolTable,
    declaredDependencies: context.declaredDependencies?.get(language),
    projectFileExists,
    callerImports,
    fileEdgeRunMaps,
  };
  try {
    // Runtime channel first, type-only second — the order the index merges them
    // in (`CallEdgeResolutionRunner#resolve`), so a target both reach keeps the
    // runtime statement's names first once `reviewEdgesOfFile` collapses it. The
    // type-only channel gets no method edges, as in the index.
    const runtime = runtimeImportExtraction(extraction);
    const typeOnly = typeOnlyImportExtraction(extraction);
    const runtimeEdges = resolveFileEdges(
      runtime,
      reviewFileEdgeContext(runtime, environment),
      UNRESOLVED_METHOD_EDGES,
    );
    const fileEdges = [
      ...runtimeEdges,
      ...(typeOnly === undefined ? [] : resolveFileEdges(typeOnly, reviewFileEdgeContext(typeOnly, environment), [])),
    ];
    const runtimeTargets = new Set(runtimeEdges.map((edge) => edge.targetRelPath));
    const edges = reviewEdgesOfFile(
      relPath,
      fileEdges,
      projectFileExists ?? ((target) => existsSync(join(workTree, target))),
    );
    const typeOnlyTargets = edges.map((edge) => edge.targetRelPath).filter((target) => !runtimeTargets.has(target));
    return {
      relPath,
      language,
      edges,
      ...(typeOnlyTargets.length > 0 ? { typeOnlyTargets } : {}),
    };
  } catch (error) {
    if (error instanceof ReviewSymbolTableUnavailableError) {
      return { relPath, language, edges: [], skip: { reason: "indexedSymbolsUnavailable", detail: error.message } };
    }
    if (error instanceof ReviewResolvedCallsUnavailableError) {
      return {
        relPath,
        language,
        edges: [],
        skip: {
          reason: "resolvedCallsUnavailable",
          detail: `${language} derives file edges from resolved calls; ${error.message}`,
        },
      };
    }
    throw error;
  }
}

/** What both import channels of one review file resolve under. */
interface ReviewFileEdgeEnvironment {
  workTree: string;
  symbolTable: GlobalSymbolTable;
  declaredDependencies: ReadonlySet<string> | undefined;
  projectFileExists: ReviewEdgeReadContext["projectFileExists"];
  callerImports: ReviewEdgeReadContext["callerImports"];
  fileEdgeRunMaps: ReviewEdgeReadContext["fileEdgeRunMaps"];
}

/**
 * The `CallContext` one import channel of a review file resolves under — the
 * fields the index's `CallEdgeResolutionRunner#fileEdgeContext` gives it that a
 * review can supply: the file's own imports and top-level scope, its
 * association types, the tree's declared dependencies, the review's table and
 * the working tree's root. Of the run-global pass-1 maps it carries the ones
 * file edges read ({@link FileEdgeRunMaps}); the others answer calls, which a
 * review does not resolve.
 */
function reviewFileEdgeContext(
  extraction: FileExtraction,
  {
    workTree,
    symbolTable,
    declaredDependencies,
    projectFileExists,
    callerImports,
    fileEdgeRunMaps,
  }: ReviewFileEdgeEnvironment,
): CallContext {
  return {
    ...fileEdgeRunMaps,
    callerFile: extraction.relPath,
    callerScope: extraction.fileScope,
    imports: callerImports ?? extraction.imports,
    symbolTable,
    ...(extraction.associationTypes !== undefined ? { associationTypes: extraction.associationTypes } : {}),
    ...(declaredDependencies !== undefined ? { declaredDependencies } : {}),
    projectRoot: workTree,
    ...(projectFileExists !== undefined ? { projectFileExists } : {}),
  };
}

/**
 * Makes the resolvers read the project's configuration as the tree holds it
 * now (bd tea-rags-mcp-d9z2r). They keep what they read for the life of the
 * process, and `prepareResolvePass` is where an index run renews it. Called
 * once at the start of a review; no file or call count is announced, so
 * nothing sized by a run is built. Answers the languages that did not load and
 * why: one of them must not stop the review of the others.
 */
export function reloadProjectConfiguration(
  { languageFactory }: Pick<ReviewEdgeExtractionDeps, "languageFactory">,
  workTree: string,
  languages: Iterable<string>,
): ReadonlyMap<string, string> {
  const unloaded = new Map<string, string>();
  for (const language of languages) {
    try {
      languageFactory.create(language).resolver?.prepareResolvePass?.({ expectedFileCount: 0, projectRoot: workTree });
    } catch (error) {
      unloaded.set(language, messageOf(error));
    }
  }
  return unloaded;
}

/**
 * The factory without the languages it cannot create, such as one whose grammar
 * package is not installed: a reader of every language's declarations then goes
 * on with the others.
 */
export function creatableLanguages(
  languageFactory: LanguageFactoryDescriptor,
): Pick<LanguageFactoryDescriptor, "supported" | "create"> {
  const canCreate = (language: string): boolean => {
    try {
      languageFactory.create(language);
      return true;
    } catch {
      return false;
    }
  };
  return {
    supported: () => languageFactory.supported().filter(canCreate),
    create: (language) => languageFactory.create(language),
  };
}

/**
 * The run-level context every walk of one review shares — the working tree's
 * `Gemfile` and the dependencies its manifests declare, the same wiring
 * `naming-review-extraction.ts` gives its walks (kept local here because that
 * module's copy is closure-private). Read once per review, then handed to
 * every {@link readWorkingTreeFileEdges} call.
 */
export function workingTreeExtractionContext(
  workTree: string,
  languageFactory: LanguageFactoryDescriptor,
): InMemoryExtractionContext {
  return {
    declaredDependencies: readDeclaredDependenciesByLanguage(
      workTree,
      collectDependencyManifestSources(creatableLanguages(languageFactory)),
    ),
  };
}

/**
 * `GraphEdges.fileEdges` → deduped `ReviewFileEdge[]` of one file: self-edges
 * dropped (the review judges a file's COUPLING, not its self-reference),
 * targets `admitsTarget` refuses dropped (those the read side's file set does not hold:
 * the mapper's unverified extension fallback must not name a deleted file), duplicates collapsed —
 * `./b` and `./b.js` from one file are one dependency. The export names each
 * statement takes and forwards SURVIVE the collapse (bd
 * tea-rags-mcp-89k7k.1.6): one edge per target carries the UNION of its
 * statements' names in first-seen order, each list absent when no statement
 * recorded one — the facade-contract detector judges the tree's re-export
 * surface against the indexed demand, and "not recorded" must never reach it
 * as "names nothing". `fileEdges` holds BOTH import channels — runtime, then
 * type-only: F2's detectors judge the same graph `cg_symbols_edges_file`
 * persists, and since bd tea-rags-mcp-89k7k.31 a type-only import's resolved
 * edge joins that table (bd tea-rags-mcp-c9a40). A target both channels reach
 * is one edge carrying both statements' names.
 */
function reviewEdgesOfFile(
  relPath: string,
  fileEdges: readonly GraphEdges["fileEdges"][number][],
  admitsTarget: (targetRelPath: string) => boolean,
): readonly ReviewFileEdge[] {
  // First-seen target order preserved: Map iteration is insertion order, so
  // the emitted edges keep the order the statements were walked in.
  const namesByTarget = new Map<
    string,
    { imported?: string[]; reexported?: string[]; reexportBindings?: Record<string, string> }
  >();
  const importedTargets = new Set<string>();
  for (const edge of fileEdges) {
    if (edge.targetRelPath === relPath) continue;
    if (!admitsTarget(edge.targetRelPath)) continue;
    if (hasImportEvidence(edge)) importedTargets.add(edge.targetRelPath);
    const names = namesByTarget.get(edge.targetRelPath);
    if (names === undefined) {
      namesByTarget.set(edge.targetRelPath, {
        ...(edge.importedExportNames !== undefined ? { imported: [...edge.importedExportNames] } : {}),
        ...(edge.reexportedExportNames !== undefined ? { reexported: [...edge.reexportedExportNames] } : {}),
        ...(edge.reexportedExportBindings !== undefined
          ? { reexportBindings: { ...edge.reexportedExportBindings } }
          : {}),
      });
      continue;
    }
    // bd tea-rags-mcp-zl3so — read both sides' tables BEFORE the name union moves `reexported`.
    names.reexportBindings = unionReexportBindings(
      { reexportedExportNames: names.reexported, reexportedExportBindings: names.reexportBindings },
      edge,
    );
    names.imported = unionRecordedNames(names.imported, edge.importedExportNames);
    names.reexported = unionRecordedNames(names.reexported, edge.reexportedExportNames);
  }
  const edges: ReviewFileEdge[] = [];
  for (const [targetRelPath, names] of namesByTarget) {
    edges.push({
      sourceRelPath: relPath,
      targetRelPath,
      ...(names.imported !== undefined ? { importedExportNames: names.imported } : {}),
      ...(names.reexported !== undefined ? { reexportedExportNames: names.reexported } : {}),
      ...reexportBindingsField(names.reexportBindings),
      ...(importedTargets.has(targetRelPath) ? {} : { withoutImportText: true as const }),
    });
  }
  return Object.freeze(edges);
}

/**
 * Union of two recorded name lists in first-seen order; `undefined` only when
 * neither side recorded one — a second statement of the same target adds its
 * names, it never erases the first's.
 */
function unionRecordedNames(first: string[] | undefined, second: readonly string[] | undefined): string[] | undefined {
  if (second === undefined) return first;
  if (first === undefined) return [...second];
  const seen = new Set(first);
  for (const name of second) {
    if (seen.has(name)) continue;
    seen.add(name);
    first.push(name);
  }
  return first;
}

/** An unknown thrown value's message, for a skip detail. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
