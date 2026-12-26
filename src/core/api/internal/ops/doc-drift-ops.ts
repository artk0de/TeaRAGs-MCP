/**
 * The doc drift audit and its acknowledgement (bd tea-rags-mcp-ltqx3, spec
 * decisions 1, 6, 7): `review_docs` reads the stored drift of the addressed
 * collection's codegraph, `acknowledge_doc_sections` re-stamps named sections.
 * Reads and writes are separate methods (command–query separation); the store
 * owns the queries, this class the archive scope, the line ranges, and the
 * response shape.
 *
 * Line ranges are not section identity (decision 2), so the store's dirty rows
 * carry none: they come from the doc's stored edges (`cg_doc_edges`) — the
 * edge of the same heading path citing a changed target places the section;
 * same-heading sections citing it are told apart by ordinal.
 */

import { docPathScope } from "../../../adapters/duckdb/doc-reference-store.js";
import type { CollectionGraphHandle, GraphDbClientPool } from "../../../adapters/duckdb/pool.js";
import type {
  DirtyDocSectionRow,
  DocBrokenReferenceGroup,
  DocDriftPageFilter,
  DocReferenceEdgeRow,
  DocSectionLocator,
  DocSectionTargetStamp,
  DocTargetHashRow,
  DocTargetSnapshot,
} from "../../../contracts/types/codegraph-storage.js";
import type { SymbolDefinition } from "../../../contracts/types/codegraph.js";
import type { PhysicalCollectionName } from "../../../contracts/types/collection-identity.js";
import type { CollectionScope } from "../../../contracts/types/collection-route.js";
import type { DocSectionSplitter } from "../../../contracts/types/doc-section-splitter.js";
import type { LinguistGeneratedFiles } from "../../../contracts/types/linguist-generated-files.js";
import type { DocDriftIgnoreLookup } from "../../../contracts/types/project-config.js";
import type { RegistryLookup } from "../../../contracts/types/registry.js";
import type { WorkingTree } from "../../../contracts/types/working-tree.js";
import type { WorkingTreeOverlay } from "../../../domains/explore/index.js";
import {
  decodeDocTargetKey,
  decodeHistoricalStamp,
  diffDocTargetSnapshots,
  DOC_ARCHIVE_GLOBS,
  encodeDocTargetKey,
  isSubtreeMember,
  readUndocumentedEnvVariables,
  treeDocTargetHashesWithSnapshots,
  type DocDriftPathTarget,
  type DocDriftTarget,
  type TreeDocTargetHash,
  type TreeDocTargetHashes,
  type UndocumentedEnvVariableReport,
} from "../../../domains/trajectory/codegraph/doc-references/index.js";
import {
  extractFileInMemory,
  symbolDefinitionsOf,
  type InMemoryExtractionDeps,
} from "../../../domains/trajectory/codegraph/index.js";
import { resolvePhysicalCollection } from "../../../primitives/ids/index.js";
import type {
  AcknowledgeDocSectionsRequest,
  AcknowledgeDocSectionsResult,
  AmbiguousDocSection,
  DocDriftChangedTarget,
  DocDriftKind,
  DocDriftPage,
  DocDriftReport,
  DocDriftSection,
  ReviewDocsRequest,
  UndocumentedEnvPage,
} from "../../public/dto/doc-drift.js";
import { AmbiguousDocSectionsError, InvalidParameterError } from "../../public/errors.js";
import { resolveIndexedWorkingTree, type IndexExistenceCheck } from "../collection-resolver.js";
import { sectionKeyOf, TreeEditedDocSections } from "./doc-drift-tree-edits.js";
import { SubCollectionGraphOps } from "./sub-collection-graph-ops.js";
import { undocumentedEnvRowOf } from "./undocumented-env-row.js";

/** Rows per kind when the request names no limit. */
export const DOC_DRIFT_DEFAULT_LIMIT = 20;
const ALL_KINDS: readonly DocDriftKind[] = ["dirty", "broken", "unlinked", "undocumentedEnv"];
/** Every dirty row is read before paging: the response sorts by line, which the store cannot. */
const UNBOUNDED = Number.MAX_SAFE_INTEGER;

export interface DocDriftQueryDeps {
  pool: Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
  collectionRegistry: RegistryLookup;
  /** Alias → active versioned collection (see `GraphFacadeDeps.resolveActiveCollection`). */
  resolveActiveCollection?: (collectionName: string) => Promise<PhysicalCollectionName>;
  /** Whether the resolved index exists; absent (unit wiring): not checked. */
  indexExists?: IndexExistenceCheck;
  /** The project's docDrift.ignore scopes of a collection — left out even with `includeArchive`. Absent → none. */
  docDriftIgnoreLookup?: DocDriftIgnoreLookup;
  /**
   * The request's working tree as it departs from the index (bd
   * tea-rags-mcp-31pvm) — what an acknowledgement stamps a cited target the
   * tree changed with. Absent, or `undefined` for a tree it cannot measure →
   * the index hashes are stamped.
   */
  readDocTargetTree?: (workingTree: WorkingTree, project: string | undefined) => Promise<DocTargetTreeView | undefined>;
  /**
   * The index's doc section splitter (bd tea-rags-mcp-jlt9n): in the tree view
   * a doc the tree edited is re-split, and a stored dirty or broken section the
   * edit overtook reads as pending the next index. Absent → not re-split.
   */
  docSectionSplitter?: DocSectionSplitter;
}

/** The working tree an acknowledgement reads, against its index. */
export interface DocTargetTreeView {
  /** Files the tree holds with other content than the index: modified or added. */
  changedPaths: ReadonlySet<string>;
  deletedPaths: ReadonlySet<string>;
  /** A file's text as the tree has it; undefined when the tree cannot yield it. */
  readFile: (relPath: string) => Promise<string | undefined>;
  /** The definitions the index walk would store for `text` as the file at `relPath`. */
  definitionsOf: (relPath: string, text: string) => readonly SymbolDefinition[];
}

export class DocDriftQuery {
  private readonly subCollections: SubCollectionGraphOps;

  constructor(private readonly deps: DocDriftQueryDeps) {
    this.subCollections = new SubCollectionGraphOps(
      deps.collectionRegistry,
      undefined,
      async () => undefined,
      async (name) => deps.pool.hasDatabase(await this.activePhysical(name)),
    );
  }

  /** The requested kinds' pages; a docs child with no graph names main instead (bd tea-rags-mcp-8q6st). */
  async reviewDocs(req: ReviewDocsRequest): Promise<DocDriftReport> {
    const workingTree = await resolveIndexedWorkingTree(this.deps.collectionRegistry, req, this.deps.indexExists);
    const { collectionName } = workingTree.baseIndex;
    const kinds = new Set(req.kinds ?? ALL_KINDS);
    const missingGraph = await this.subCollections.explainMissingGraph(collectionName);
    if (missingGraph) return { empty: missingGraph };
    const filter: DocDriftPageFilter = {
      ...(req.pathPattern === undefined ? {} : { pathPattern: req.pathPattern }),
      excludeGlobs: req.includeArchive === true ? [] : [...DOC_ARCHIVE_GLOBS],
      ...ignoredScopesFilter(this.deps.docDriftIgnoreLookup?.(collectionName) ?? []),
      limit: req.limit ?? DOC_DRIFT_DEFAULT_LIMIT,
      offset: req.offset ?? 0,
    };
    // bd tea-rags-mcp-6yrab: a tree that departs from the index reads its delta's targets at the tree's hashes.
    const treeView =
      kinds.has("dirty") || kinds.has("broken")
        ? await this.deps.readDocTargetTree?.(workingTree, req.project)
        : undefined;
    const tree = nonEmptyTree(treeView);
    const report = await this.withGraph(collectionName, async ({ graphDb }) => {
      const answer: DocDriftReport = {};
      const stamps = tree === undefined ? [] : await graphDb.storedDocSectionStamps();
      const treeHashes =
        tree === undefined
          ? undefined
          : await treeTargetHashesOf(graphDb, [...new Set(stamps.map((stamp) => stamp.targetKey))], tree);
      const hashes = treeHashes?.hashes;
      const inScope = docPathScope(filter);
      // bd tea-rags-mcp-jlt9n: a section the tree's doc edit overtook is pending the next index.
      // Read from the tree, not its delta: a docs child's doc never shows in this collection's delta.
      const edits =
        treeView === undefined
          ? undefined
          : TreeEditedDocSections.over(treeView, this.deps.docSectionSplitter, graphDb);
      if (kinds.has("dirty")) {
        const all = await graphDb.listDirtyDocSections({ ...filter, limit: UNBOUNDED, offset: 0 });
        const rows = hashes === undefined ? all.rows : treeDirtySections(all.rows, stamps, hashes, inScope);
        const kept = (await edits?.keepDirty(rows)) ?? { rows, pendingEdited: 0 };
        const sections = await placeDirtySections(graphDb, kept.rows);
        const page = sections.slice(filter.offset, filter.offset + filter.limit);
        const diffed = await withSnapshotDiffs(graphDb, page, treeHashes?.snapshots ?? []);
        answer.dirty = withPendingEdited(pageOf(diffed, sections.length, filter), kept.pendingEdited);
      }
      if (kinds.has("broken")) {
        if (hashes === undefined && edits === undefined) {
          const page = await graphDb.listStoredBrokenDocReferences(filter);
          answer.broken = pageOf(page.rows, page.total, filter);
        } else {
          const stored = await graphDb.listStoredBrokenDocReferences({ ...filter, limit: UNBOUNDED, offset: 0 });
          const groups =
            hashes === undefined ? stored.rows : await treeBrokenGroups(graphDb, stored.rows, stamps, hashes, inScope);
          const kept = (await edits?.keepBroken(groups)) ?? { rows: groups, pendingEdited: 0 };
          const page = pageOf(kept.rows.slice(filter.offset, filter.offset + filter.limit), kept.rows.length, filter);
          answer.broken = withPendingEdited(page, kept.pendingEdited);
        }
      }
      if (kinds.has("unlinked")) {
        const stored = await graphDb.listUnlinkedDocs({ ...filter, limit: UNBOUNDED, offset: 0 });
        // bd tea-rags-mcp-ltqx3.7: a page declaring `covers: []` describes no code, so nothing is missing.
        const codeFree = new Set((await graphDb.storedDocResolutionKeys("codeFree")).map((key) => key.docRelPath));
        const rows = stored.rows.filter((row) => !codeFree.has(row.docRelPath));
        answer.unlinked = pageOf(rows.slice(filter.offset, filter.offset + filter.limit), rows.length, filter);
      }
      if (kinds.has("undocumentedEnv")) {
        answer.undocumentedEnv = undocumentedEnvPageOf(await readUndocumentedEnvVariables(graphDb), filter);
      }
      return answer;
    });
    return report ?? emptyReport(kinds);
  }

  /**
   * Re-stamp the named sections with their targets' hashes as the request's
   * working tree has them (bd tea-rags-mcp-31pvm): a target the tree changed
   * is stamped with the hash the next index will compute from the tree, any
   * other with the index's. Every locator is checked against the stored
   * stamps first; one naming no section, one omitting the ordinal of a
   * heading path several stamped sections share (bd tea-rags-mcp-lku7o), or a
   * section citing a target the tree no longer holds, refuses the whole call,
   * so a refused call writes nothing.
   */
  async acknowledgeDocSections(req: AcknowledgeDocSectionsRequest): Promise<AcknowledgeDocSectionsResult> {
    const workingTree = await resolveIndexedWorkingTree(this.deps.collectionRegistry, req, this.deps.indexExists);
    const { collectionName } = workingTree.baseIndex;
    const locators: DocSectionLocator[] = req.sections.map((s) => ({
      docRelPath: s.docRelPath,
      headingPath: s.headingPath,
      ...(s.ordinal === undefined ? {} : { sectionOrdinal: s.ordinal }),
    }));
    const outcome = await this.withGraph(collectionName, async ({ graphDb }) => {
      const stamps = await graphDb.storedDocSectionStamps([...new Set(locators.map((l) => l.docRelPath))]);
      const unknown = locators.filter((locator) => !stamps.some((stamp) => locates(locator, stamp)));
      if (unknown.length > 0) throw unknownSectionsError(unknown);
      const ambiguous = await ambiguousDocSections(graphDb, locators, stamps);
      if (ambiguous.length > 0) throw new AmbiguousDocSectionsError(ambiguous);
      const acked = stamps.filter((stamp) => locators.some((locator) => locates(locator, stamp)));
      const tree = await this.deps.readDocTargetTree?.(workingTree, req.project);
      const { overrides, snapshots } =
        tree === undefined ? { overrides: [], snapshots: [] } : await treeTargetHashOverrides(graphDb, acked, tree);
      return graphDb.acknowledgeDocSectionsWithSnapshots(locators, overrides, snapshots);
    });
    if (outcome === undefined) throw unknownSectionsError(locators);
    return { sections: outcome.sections, stamps: outcome.stamps };
  }

  /** The audit with no codegraph wired: every requested kind empty. */
  static empty(req: Pick<ReviewDocsRequest, "kinds">): DocDriftReport {
    return emptyReport(new Set(req.kinds ?? ALL_KINDS));
  }

  /** The acknowledgement with no codegraph wired: no section is known. */
  static refuse(req: Pick<AcknowledgeDocSectionsRequest, "sections">): never {
    throw unknownSectionsError(
      req.sections.map((s) => ({
        docRelPath: s.docRelPath,
        headingPath: s.headingPath,
        ...(s.ordinal === undefined ? {} : { sectionOrdinal: s.ordinal }),
      })),
    );
  }

  /** `read` over the collection's graph; undefined when the collection has no graph database at all. */
  private async withGraph<T>(
    collectionName: string,
    read: (handle: CollectionGraphHandle) => Promise<T>,
  ): Promise<T | undefined> {
    const physical = await this.activePhysical(collectionName);
    let handle: CollectionGraphHandle;
    try {
      handle = await this.deps.pool.acquireReader(physical);
    } catch (error) {
      // A graph that exists but cannot be read must not pass for "no drift".
      if (this.deps.pool.hasDatabase(physical)) throw error;
      return undefined;
    }
    try {
      return await read(handle);
    } finally {
      await handle.graphDb.close().catch(() => undefined);
    }
  }

  /** Alias → the active versioned collection; the addressed name resolved against no aliases on failure. */
  private async activePhysical(collectionName: string): Promise<PhysicalCollectionName> {
    return this.deps.resolveActiveCollection
      ? this.deps.resolveActiveCollection(collectionName).catch(() => resolvePhysicalCollection(collectionName, []))
      : resolvePhysicalCollection(collectionName, []);
  }
}

/**
 * The committed side of a tree's linguist-generated files (bd
 * tea-rags-mcp-rjoki) — the port the index's doc-target hashing reads too (bd
 * tea-rags-mcp-yvicp), so both views judge one text. Asked once per delta;
 * paths are relative to the tree `root`.
 */
export type LinguistGeneratedTreeFiles = LinguistGeneratedFiles;

/**
 * The acknowledgement's tree read (bd tea-rags-mcp-31pvm): the SAME
 * working-tree overlay `review_changes` measures the request's tree with, and
 * a changed file walked by the extraction the index path runs
 * (`extractFileInMemory` → `symbolDefinitionsOf`), so a definition's line
 * range is the one the next index stores. The overlay's re-read and its
 * index-served files are both changed — what the answer serves does not move
 * what the tree holds. A degraded view measures nothing: undefined.
 *
 * A linguist-generated file in the delta reads its COMMITTED text (bd
 * tea-rags-mcp-rjoki): a build regenerates it in place, so neither its tree
 * copy nor an index taken over a regenerated copy is what a doc cites. One
 * HEAD does not hold reads the tree. No `generatedFiles`, or a failed
 * attribute read → the delta as the overlay measured it.
 */
export function workingTreeDocTargetTree(
  overlay: Pick<WorkingTreeOverlay, "view">,
  extraction: InMemoryExtractionDeps,
  generatedFiles?: LinguistGeneratedTreeFiles,
): NonNullable<DocDriftQueryDeps["readDocTargetTree"]> {
  return async (workingTree, project) => {
    const view = await overlay.view(workingTree, project);
    const { readTreeFile } = view;
    if (view.marker.degraded !== undefined || readTreeFile === undefined) return undefined;
    const delta = [...new Set([...view.touchedPaths, ...(view.indexServedPaths ?? []), ...view.deletedPaths])];
    const generated =
      generatedFiles === undefined || delta.length === 0
        ? new Set<string>()
        : await generatedFiles.generatedPaths(workingTree.root, delta).catch(() => new Set<string>());
    const changedPaths = new Set(delta.filter((relPath) => generated.has(relPath) || !view.deletedPaths.has(relPath)));
    const deletedPaths = new Set([...view.deletedPaths].filter((relPath) => !generated.has(relPath)));
    const readFile =
      generatedFiles === undefined || generated.size === 0
        ? readTreeFile
        : async (relPath: string): Promise<string | undefined> =>
            (generated.has(relPath) ? await generatedFiles.readCommittedText(workingTree.root, relPath) : undefined) ??
            readTreeFile(relPath);
    return {
      changedPaths,
      deletedPaths,
      readFile,
      definitionsOf: (relPath, text) => {
        const extracted = extractFileInMemory(extraction, relPath, text);
        return extracted === null ? [] : symbolDefinitionsOf(extracted);
      },
    };
  };
}

/** The filter's `ignoredScopes`, present only when the project declares one — no declaration, no change in the read. */
function ignoredScopesFilter(scopes: readonly CollectionScope[]): Pick<DocDriftPageFilter, "ignoredScopes"> {
  return scopes.length === 0 ? {} : { ignoredScopes: scopes };
}

function pageOf<Row>(rows: Row[], total: number, filter: DocDriftPageFilter): DocDriftPage<Row> {
  const truncated = filter.offset + rows.length < total;
  return { rows, total, truncated, ...(truncated && { nextOffset: filter.offset + rows.length }) };
}

/** A page with the rows the tree's doc edits took out; none → the page as it was. */
function withPendingEdited<Row>(page: DocDriftPage<Row>, pendingEdited: number): DocDriftPage<Row> {
  return pendingEdited > 0 ? { ...page, pendingEdited } : page;
}

function emptyReport(kinds: ReadonlySet<DocDriftKind>): DocDriftReport {
  const none = { rows: [], total: 0, truncated: false };
  return {
    ...(kinds.has("dirty") ? { dirty: none } : {}),
    ...(kinds.has("broken") ? { broken: none } : {}),
    ...(kinds.has("unlinked") ? { unlinked: none } : {}),
    ...(kinds.has("undocumentedEnv") ? { undocumentedEnv: { ...none, notBuilt: true as const } } : {}),
  };
}

/** The `undocumentedEnv` page: `pathPattern` keeps the reads of matching files, a row without one is left out. */
function undocumentedEnvPageOf(report: UndocumentedEnvVariableReport, filter: DocDriftPageFilter): UndocumentedEnvPage {
  if (!report.built) return { ...pageOf([], 0, filter), notBuilt: true };
  // The stores' own glob rule, over the reading file: the archive and ignored scopes route docs, not code.
  const isReadIn = docPathScope({ ...filter, excludeGlobs: [], ignoredScopes: [] });
  const rows = report.rows
    .map((row) => ({ ...row, reads: row.reads.filter((read) => isReadIn(read.relPath)) }))
    .filter((row) => row.reads.length > 0);
  const { coveredFiles, trackedFiles } = report.coverage;
  return {
    ...pageOf(rows.slice(filter.offset, filter.offset + filter.limit).map(undocumentedEnvRowOf), rows.length, filter),
    ...(coveredFiles < trackedFiles ? { coveredFiles, trackedFiles } : {}),
  };
}

/** The two hashes a directory or surface target's snapshot diff reads (bd tea-rags-mcp-bwilt.2). */
interface DocTargetSnapshotPair {
  kind: "directory" | "surface";
  stampedHash: string;
  currentHash: string;
}

/** A placed dirty section, with the snapshot pair of each of its targets that can carry a diff. */
interface PlacedDocDriftSection {
  section: DocDriftSection;
  snapshotPairs: Map<DocDriftChangedTarget, DocTargetSnapshotPair>;
}

/** Dirty rows with line ranges from their docs' stored edges and decoded targets, by doc then line. */
async function placeDirtySections(
  graphDb: CollectionGraphHandle["graphDb"],
  rows: readonly DirtyDocSectionRow[],
): Promise<PlacedDocDriftSection[]> {
  if (rows.length === 0) return [];
  const docRelPaths = [...new Set(rows.map((r) => r.docRelPath))];
  const edges = await graphDb.docReferenceEdgesOf({ docRelPaths, limit: UNBOUNDED });
  const sections = rows.map((row): PlacedDocDriftSection => {
    const range = sectionRange(row, edges.rows);
    const changedTargets: DocDriftSection["changedTargets"] = [];
    const snapshotPairs = new Map<DocDriftChangedTarget, DocTargetSnapshotPair>();
    for (const { targetKey, stampedHash, currentHash } of row.changedTargets) {
      const target = decodeDocTargetKey(targetKey);
      if (target === null) continue;
      const changed = changedTargetOf(target, stampedHash, (name) => envReadingFile(edges.rows, row.docRelPath, name));
      changedTargets.push(changed);
      // A historical sentinel names no hash a snapshot was written under.
      const diffable = target.kind === "directory" || target.kind === "surface";
      if (diffable && decodeHistoricalStamp(stampedHash) === null) {
        snapshotPairs.set(changed, { kind: target.kind, stampedHash, currentHash });
      }
    }
    const section = {
      docRelPath: row.docRelPath,
      headingPath: row.headingPath,
      ordinal: row.sectionOrdinal,
      ...(range ?? {}),
      changedTargets,
    };
    return { section, snapshotPairs };
  });
  return sections.sort(
    ({ section: a }, { section: b }) =>
      a.docRelPath.localeCompare(b.docRelPath) ||
      (a.startLine ?? Number.MAX_SAFE_INTEGER) - (b.startLine ?? Number.MAX_SAFE_INTEGER),
  );
}

/** The file an env edge of `docRelPath` names as reading `envName`; `""` when the doc no longer has that edge. */
function envReadingFile(edges: readonly DocReferenceEdgeRow[], docRelPath: string, envName: string): string {
  const edge = edges.find((e) => e.docRelPath === docRelPath && e.kind === "env" && e.mention === envName);
  return edge?.targetRelPath ?? "";
}

/** A changed target's response row: its identity, a historical stamp's cause, and its kind's cause. */
function changedTargetOf(
  target: DocDriftTarget,
  stampedHash: string,
  readingFileOf: (envName: string) => string,
): DocDriftChangedTarget {
  if (target.kind === "env") {
    return {
      kind: "env",
      relPath: readingFileOf(target.name),
      envName: target.name,
      cause: "env variable read changed",
    };
  }
  if (target.kind === "directory") {
    // A directory's hash is its membership: whatever the stamp's origin, membership is what moved.
    return {
      kind: "directory",
      relPath: target.relPath,
      ...historicalCause(stampedHash),
      cause: "directory membership changed",
    };
  }
  const changed = { ...changedTargetIdentity(target), ...historicalCause(stampedHash) };
  // A surface hash is the type's own and its direct members' headers (bd tea-rags-mcp-bwilt.2).
  return target.kind === "surface" ? { ...changed, cause: "member surface changed" } : changed;
}

/**
 * The page's sections with each directory and surface target's snapshot diff
 * (bd tea-rags-mcp-bwilt.2, spec §3). Snapshots are read for the page's hashes
 * only; a tree hash's lines come from the tree. A target either of whose
 * snapshots is missing keeps its row as it was.
 */
async function withSnapshotDiffs(
  graphDb: CollectionGraphHandle["graphDb"],
  page: readonly PlacedDocDriftSection[],
  treeSnapshots: readonly DocTargetSnapshot[],
): Promise<DocDriftSection[]> {
  const pairs = page.flatMap(({ snapshotPairs }) => [...snapshotPairs.values()]);
  if (pairs.length === 0) return page.map(({ section }) => section);
  const lines = new Map(treeSnapshots.map((snapshot) => [snapshot.hash, snapshot.lines]));
  const unread = [...new Set(pairs.flatMap((pair) => [pair.stampedHash, pair.currentHash]))].filter(
    (hash) => !lines.has(hash),
  );
  if (unread.length > 0) {
    for (const snapshot of await graphDb.readDocTargetSnapshots(unread)) lines.set(snapshot.hash, snapshot.lines);
  }
  return page.map(({ section, snapshotPairs }) => {
    if (snapshotPairs.size === 0) return section;
    const changedTargets = section.changedTargets.map((target) => {
      const pair = snapshotPairs.get(target);
      const stamped = pair && lines.get(pair.stampedHash);
      const current = pair && lines.get(pair.currentHash);
      if (pair === undefined || stamped === undefined || current === undefined) return target;
      return { ...target, diff: diffDocTargetSnapshots(stamped, current, pair.kind) };
    });
    return { ...section, changedTargets };
  });
}

/** The cause fields of a historical first stamp (spec decision 5); none for an ordinary stamp. */
/** The identity fields of a non-directory changed target, one shape per target kind. */
function changedTargetIdentity(target: Exclude<DocDriftPathTarget, { kind: "directory" }>): DocDriftChangedTarget {
  switch (target.kind) {
    case "symbol":
    case "surface":
      return { kind: target.kind, relPath: target.relPath, symbolId: target.symbolId };
    case "file":
      return { kind: "file", relPath: target.relPath };
    case "lines":
      return { kind: "lines", relPath: target.relPath, startLine: target.startLine, endLine: target.endLine };
  }
}

function historicalCause(stampedHash: string): Partial<DocDriftChangedTarget> {
  const stamp = decodeHistoricalStamp(stampedHash);
  if (stamp === null) return {};
  const dateOf = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);
  return {
    cause: "target changed after section was written",
    targetCommit: stamp.targetCommit === null ? "uncommitted" : stamp.targetCommit.slice(0, 7),
    ...(stamp.targetTime === null ? {} : { targetCommitDate: dateOf(stamp.targetTime) }),
    sectionDate: dateOf(stamp.sectionTime),
  };
}

/**
 * The section's lines: the edges of its doc and heading path that cite one of
 * its changed targets. Several same-heading sections citing it → the one whose
 * position among the heading's sections is the ordinal, else the first.
 */
function sectionRange(
  row: Pick<DirtyDocSectionRow, "docRelPath" | "headingPath" | "sectionOrdinal"> & {
    changedTargets: readonly { targetKey: string }[];
  },
  edges: readonly DocReferenceEdgeRow[],
): { startLine: number; endLine: number } | undefined {
  const heading = JSON.stringify(row.headingPath);
  const sameHeading = edges.filter((e) => e.docRelPath === row.docRelPath && JSON.stringify(e.headingPath) === heading);
  const changed = new Set(row.changedTargets.map((t) => t.targetKey));
  // A stored link edge has no line range (it rides in memory only): a lines key matches the link to its file.
  const anchoredFiles = new Set(
    row.changedTargets.flatMap(({ targetKey }) => {
      const target = decodeDocTargetKey(targetKey);
      return target?.kind === "lines" ? [target.relPath] : [];
    }),
  );
  const citing = sameHeading.filter(
    (e) =>
      edgeTargetKeys(e).some((key) => changed.has(key)) || (e.kind === "link" && anchoredFiles.has(e.targetRelPath)),
  );
  if (citing.length === 0) return undefined;
  const starts = [...new Set(sameHeading.map((e) => e.sectionStart))].sort((a, b) => a - b);
  const byOrdinal = citing.find((e) => e.sectionStart === starts[row.sectionOrdinal]);
  const chosen = byOrdinal ?? citing.reduce((first, e) => (e.sectionStart < first.sectionStart ? e : first));
  return { startLine: chosen.sectionStart, endLine: chosen.sectionEnd };
}

/**
 * The target keys a stored edge can stand for. A stored row carries no kind,
 * so a symbol-less edge matches both the file and the directory key of its
 * path (bd tea-rags-mcp-bwilt); the empty path has no directory key. A symbol
 * edge matches both the symbol and the surface key of its definition (bd
 * tea-rags-mcp-bwilt.2).
 * An env edge stands for its variable alone, never its
 * reading file (bd tea-rags-mcp-rgogz).
 */
function edgeTargetKeys(edge: DocReferenceEdgeRow): string[] {
  if (edge.kind === "env") return [encodeDocTargetKey({ kind: "env", name: edge.mention })];
  if (edge.targetSymbolId !== null) {
    const definition = { relPath: edge.targetRelPath, symbolId: edge.targetSymbolId };
    return [
      encodeDocTargetKey({ kind: "symbol", ...definition }),
      encodeDocTargetKey({ kind: "surface", ...definition }),
    ];
  }
  const fileKey = encodeDocTargetKey({ kind: "file", relPath: edge.targetRelPath });
  if (edge.targetRelPath === "") return [fileKey];
  return [fileKey, encodeDocTargetKey({ kind: "directory", relPath: edge.targetRelPath })];
}

/**
 * The tree hashes of the acknowledged stamps' targets the tree delta touches
 * (bd tea-rags-mcp-31pvm). A target the tree no longer holds refuses the
 * call, naming every section citing one. The snapshots of the directory and
 * surface hashes among them ride along, so the ack writes each stamp with its
 * snapshot (bd tea-rags-mcp-bwilt.2).
 */
async function treeTargetHashOverrides(
  graphDb: CollectionGraphHandle["graphDb"],
  acked: readonly DocSectionTargetStamp[],
  tree: DocTargetTreeView,
): Promise<{ overrides: DocTargetHashRow[]; snapshots: DocTargetSnapshot[] }> {
  const { hashes, snapshots } = await treeTargetHashesOf(
    graphDb,
    [...new Set(acked.map((stamp) => stamp.targetKey))],
    tree,
  );
  const gone = acked.filter((stamp) => hashes.get(stamp.targetKey)?.kind === "gone");
  if (gone.length > 0) throw goneTargetsError(gone);
  const overrides = [...hashes].flatMap(([targetKey, hash]) =>
    hash.kind === "hash" ? [{ targetKey, targetHash: hash.hash }] : [],
  );
  return { overrides, snapshots };
}

/**
 * The tree hash of every target in `targetKeys` the tree delta touches, by
 * key; an untouched target is absent. The index's file set and definitions
 * are read only when a cited directory is touched. The snapshots of the
 * directory and surface hashes it computed come with them.
 */
async function treeTargetHashesOf(
  graphDb: CollectionGraphHandle["graphDb"],
  targetKeys: readonly string[],
  tree: DocTargetTreeView,
): Promise<TreeDocTargetHashes> {
  const targets = targetKeys
    .map(decodeDocTargetKey)
    .filter((target): target is DocDriftPathTarget => target !== null && target.kind !== "env");
  const directories = targets.filter((target) => target.kind === "directory").map((target) => target.relPath);
  const cited = new Set(targets.filter((target) => target.kind !== "directory").map((target) => target.relPath));
  const under = (relPath: string): boolean => directories.some((dir) => dir === "" || relPath.startsWith(`${dir}/`));
  const read = [...tree.changedPaths].filter((relPath) => cited.has(relPath) || under(relPath));
  const changed = new Map<string, { text: string; symbols: readonly SymbolDefinition[] }>();
  const deleted = new Set(tree.deletedPaths);
  for (const relPath of read) {
    const text = await tree.readFile(relPath);
    // A changed file the tree cannot yield is not there to stamp against.
    if (text === undefined) deleted.add(relPath);
    else changed.set(relPath, { text, symbols: tree.definitionsOf(relPath, text) });
  }
  // A directory's membership hash spans the index's whole file map; read it only when the delta moves one.
  const directoryTouched = [...changed.keys(), ...deleted].some(under);
  const [indexSymbols, contentHashes, docFiles] = directoryTouched
    ? await Promise.all([graphDb.listAllSymbols(), graphDb.listFileContentHashes(), graphDb.storedDocReferenceFiles()])
    : [[], [], []];
  return treeDocTargetHashesWithSnapshots({
    targetKeys,
    indexSymbols,
    indexFilePaths: [...contentHashes, ...docFiles].map((row) => row.relPath),
    tree: { changed, deleted },
  });
}

/** The tree's departure from the index, or undefined when it departs in nothing. */
function nonEmptyTree(tree: DocTargetTreeView | undefined): DocTargetTreeView | undefined {
  return tree !== undefined && (tree.changedPaths.size > 0 || tree.deletedPaths.size > 0) ? tree : undefined;
}

/**
 * The dirty sections as the tree has them (bd tea-rags-mcp-6yrab): a stamp
 * whose target the tree delta touches is compared with the TREE hash — what
 * an acknowledgement from the tree stamped, and what the next index computes
 * — every other stamp keeps the index's verdict. A target the tree no longer
 * holds has no current hash: its section is broken, never dirty.
 */
function treeDirtySections(
  indexRows: readonly DirtyDocSectionRow[],
  stamps: readonly DocSectionTargetStamp[],
  hashes: ReadonlyMap<string, TreeDocTargetHash>,
  inScope: (docRelPath: string) => boolean,
): DirtyDocSectionRow[] {
  const sections = new Map<string, DirtyDocSectionRow>();
  for (const row of indexRows) {
    const changedTargets = row.changedTargets.filter((target) => !hashes.has(target.targetKey));
    sections.set(sectionKeyOf(row), { ...row, changedTargets });
  }
  for (const stamp of stamps) {
    const hash = hashes.get(stamp.targetKey);
    if (hash?.kind !== "hash" || hash.hash === stamp.stampedHash || !inScope(stamp.docRelPath)) continue;
    const key = sectionKeyOf(stamp);
    const { docRelPath, headingPath, sectionOrdinal } = stamp;
    const row = sections.get(key) ?? { docRelPath, headingPath, sectionOrdinal, changedTargets: [] };
    row.changedTargets.push({ targetKey: stamp.targetKey, stampedHash: stamp.stampedHash, currentHash: hash.hash });
    sections.set(key, row);
  }
  return [...sections.values()]
    .filter((row) => row.changedTargets.length > 0)
    .map((row) => ({ ...row, changedTargets: row.changedTargets.sort((a, b) => compare(a.targetKey, b.targetKey)) }))
    .sort(
      (a, b) =>
        compare(a.docRelPath, b.docRelPath) ||
        compare(JSON.stringify(a.headingPath), JSON.stringify(b.headingPath)) ||
        a.sectionOrdinal - b.sectionOrdinal,
    );
}

/**
 * The stored broken references plus, as the tree has them (bd
 * tea-rags-mcp-6yrab), every stored edge whose target the tree no longer
 * holds — what the next index records broken for it.
 */
async function treeBrokenGroups(
  graphDb: CollectionGraphHandle["graphDb"],
  stored: readonly DocBrokenReferenceGroup[],
  stamps: readonly DocSectionTargetStamp[],
  hashes: ReadonlyMap<string, TreeDocTargetHash>,
  inScope: (docRelPath: string) => boolean,
): Promise<DocBrokenReferenceGroup[]> {
  const gone = new Set([...hashes].flatMap(([targetKey, hash]) => (hash.kind === "gone" ? [targetKey] : [])));
  const docRelPaths = [
    ...new Set(stamps.filter((s) => gone.has(s.targetKey) && inScope(s.docRelPath)).map((s) => s.docRelPath)),
  ];
  if (docRelPaths.length === 0) return [...stored];
  const edges = await graphDb.docReferenceEdgesOf({ docRelPaths, limit: UNBOUNDED });
  const byDoc = new Map(stored.map((group) => [group.docRelPath, [...group.references]]));
  for (const edge of edges.rows) {
    if (isSubtreeMember(edge.mention, edge.targetRelPath)) continue;
    if (!edgeTargetKeys(edge).some((key) => gone.has(key))) continue;
    const references = byDoc.get(edge.docRelPath) ?? [];
    references.push({
      docRelPath: edge.docRelPath,
      sectionStart: edge.sectionStart,
      sectionEnd: edge.sectionEnd,
      headingPath: [...edge.headingPath],
      kind: edge.kind,
      mention: edge.mention,
    });
    byDoc.set(edge.docRelPath, references);
  }
  return [...byDoc]
    .sort(([a], [b]) => compare(a, b))
    .map(([docRelPath, references]) => ({
      docRelPath,
      references: references.sort(
        (a, b) =>
          a.sectionStart - b.sectionStart ||
          a.sectionEnd - b.sectionEnd ||
          compare(a.kind, b.kind) ||
          compare(a.mention, b.mention),
      ),
    }));
}

/** Code-unit order — the order the store's SQL reads answer in. */
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** How a refusal names a cited target: a symbol by its id, a line anchor as `<file>#L<start>-<end>`, else its path. */
function citedTargetName(target: DocDriftTarget): string {
  switch (target.kind) {
    case "symbol":
    case "surface":
      return target.symbolId;
    case "lines":
      return `${target.relPath}#L${target.startLine}-${target.endLine}`;
    case "env":
      return target.name;
    case "file":
    case "directory":
      return target.relPath;
  }
}

function goneTargetsError(gone: readonly DocSectionTargetStamp[]): InvalidParameterError {
  const named = gone.map((stamp) => {
    const target = decodeDocTargetKey(stamp.targetKey);
    const cited = target === null ? stamp.targetKey : citedTargetName(target);
    return `${stamp.docRelPath} § ${stamp.headingPath.join(" > ")} #${stamp.sectionOrdinal} cites ${cited}`;
  });
  return new InvalidParameterError(
    "sections",
    `the working tree no longer holds a cited target, nothing acknowledged — edit the section instead: ${named.join("; ")}`,
  );
}

/**
 * The locators that omit the ordinal while their heading path names more than
 * one stamped section (bd tea-rags-mcp-lku7o), each with every candidate
 * ordinal placed by the doc's edges the way `review_docs` places a dirty row.
 * Edges are read only when some locator is ambiguous.
 */
async function ambiguousDocSections(
  graphDb: CollectionGraphHandle["graphDb"],
  sections: readonly DocSectionLocator[],
  stamps: readonly DocSectionTargetStamp[],
): Promise<AmbiguousDocSection[]> {
  const shared = sections.flatMap((locator) => {
    if (locator.sectionOrdinal !== undefined) return [];
    const byOrdinal = new Map<number, DocSectionTargetStamp[]>();
    for (const stamp of stamps.filter((s) => locates(locator, s))) {
      byOrdinal.set(stamp.sectionOrdinal, [...(byOrdinal.get(stamp.sectionOrdinal) ?? []), stamp]);
    }
    return byOrdinal.size > 1 ? [{ locator, byOrdinal }] : [];
  });
  if (shared.length === 0) return [];
  const docRelPaths = [...new Set(shared.map(({ locator }) => locator.docRelPath))];
  const edges = (await graphDb.docReferenceEdgesOf({ docRelPaths, limit: UNBOUNDED })).rows;
  return shared.map(({ locator, byOrdinal }) => ({
    docRelPath: locator.docRelPath,
    headingPath: locator.headingPath,
    candidates: [...byOrdinal.entries()]
      .sort(([a], [b]) => a - b)
      .map(([ordinal, cited]) => ({
        ordinal,
        ...(sectionRange({ ...locator, sectionOrdinal: ordinal, changedTargets: cited }, edges) ?? {}),
      })),
  }));
}

function locates(locator: DocSectionLocator, stamp: DocSectionTargetStamp): boolean {
  return (
    stamp.docRelPath === locator.docRelPath &&
    JSON.stringify(stamp.headingPath) === JSON.stringify(locator.headingPath) &&
    (locator.sectionOrdinal === undefined || stamp.sectionOrdinal === locator.sectionOrdinal)
  );
}

function unknownSectionsError(unknown: readonly DocSectionLocator[]): InvalidParameterError {
  const named = unknown.map(
    (l) =>
      `${l.docRelPath} § ${l.headingPath.join(" > ")}${l.sectionOrdinal === undefined ? "" : ` #${l.sectionOrdinal}`}`,
  );
  return new InvalidParameterError("sections", `unknown doc sections, nothing acknowledged: ${named.join("; ")}`);
}
