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
} from "../../../contracts/types/codegraph-storage.js";
import type { SymbolDefinition } from "../../../contracts/types/codegraph.js";
import type { PhysicalCollectionName } from "../../../contracts/types/collection-identity.js";
import type { CollectionScope } from "../../../contracts/types/collection-route.js";
import type { DocDriftIgnoreLookup } from "../../../contracts/types/project-config.js";
import type { RegistryLookup } from "../../../contracts/types/registry.js";
import type { WorkingTree } from "../../../contracts/types/working-tree.js";
import type { WorkingTreeOverlay } from "../../../domains/explore/index.js";
import {
  decodeDocTargetKey,
  decodeHistoricalStamp,
  DOC_ARCHIVE_GLOBS,
  encodeDocTargetKey,
  treeDocTargetHashes,
  type DocDriftTarget,
  type TreeDocTargetHash,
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
  DocDriftChangedTarget,
  DocDriftKind,
  DocDriftPage,
  DocDriftReport,
  DocDriftSection,
  ReviewDocsRequest,
} from "../../public/dto/doc-drift.js";
import { InvalidParameterError } from "../../public/errors.js";
import { resolveIndexedWorkingTree, type IndexExistenceCheck } from "../collection-resolver.js";
import { SubCollectionGraphOps } from "./sub-collection-graph-ops.js";

/** Rows per kind when the request names no limit. */
export const DOC_DRIFT_DEFAULT_LIMIT = 20;
const ALL_KINDS: readonly DocDriftKind[] = ["dirty", "broken", "unlinked"];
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
    const tree =
      kinds.has("dirty") || kinds.has("broken")
        ? nonEmptyTree(await this.deps.readDocTargetTree?.(workingTree, req.project))
        : undefined;
    const report = await this.withGraph(collectionName, async ({ graphDb }) => {
      const answer: DocDriftReport = {};
      const stamps = tree === undefined ? [] : await graphDb.storedDocSectionStamps();
      const hashes =
        tree === undefined
          ? undefined
          : await treeTargetHashesOf(graphDb, [...new Set(stamps.map((stamp) => stamp.targetKey))], tree);
      const inScope = docPathScope(filter);
      if (kinds.has("dirty")) {
        const all = await graphDb.listDirtyDocSections({ ...filter, limit: UNBOUNDED, offset: 0 });
        const rows = hashes === undefined ? all.rows : treeDirtySections(all.rows, stamps, hashes, inScope);
        const sections = await placeDirtySections(graphDb, rows);
        answer.dirty = pageOf(sections.slice(filter.offset, filter.offset + filter.limit), sections.length, filter);
      }
      if (kinds.has("broken")) {
        if (hashes === undefined) {
          const page = await graphDb.listStoredBrokenDocReferences(filter);
          answer.broken = pageOf(page.rows, page.total, filter);
        } else {
          const stored = await graphDb.listStoredBrokenDocReferences({ ...filter, limit: UNBOUNDED, offset: 0 });
          const groups = await treeBrokenGroups(graphDb, stored.rows, stamps, hashes, inScope);
          answer.broken = pageOf(groups.slice(filter.offset, filter.offset + filter.limit), groups.length, filter);
        }
      }
      if (kinds.has("unlinked")) {
        const page = await graphDb.listUnlinkedDocs(filter);
        answer.unlinked = pageOf(page.rows, page.total, filter);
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
   * stamps first; one naming no section, or a section citing a target the
   * tree no longer holds, refuses the whole call, so a refused call writes
   * nothing.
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
      const acked = stamps.filter((stamp) => locators.some((locator) => locates(locator, stamp)));
      const tree = await this.deps.readDocTargetTree?.(workingTree, req.project);
      const overrides = tree === undefined ? [] : await treeTargetHashOverrides(graphDb, acked, tree);
      return graphDb.acknowledgeDocSections(locators, overrides);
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
 * The acknowledgement's tree read (bd tea-rags-mcp-31pvm): the SAME
 * working-tree overlay `review_changes` measures the request's tree with, and
 * a changed file walked by the extraction the index path runs
 * (`extractFileInMemory` → `symbolDefinitionsOf`), so a definition's line
 * range is the one the next index stores. The overlay's re-read and its
 * index-served files are both changed — what the answer serves does not move
 * what the tree holds. A degraded view measures nothing: undefined.
 */
export function workingTreeDocTargetTree(
  overlay: Pick<WorkingTreeOverlay, "view">,
  extraction: InMemoryExtractionDeps,
): NonNullable<DocDriftQueryDeps["readDocTargetTree"]> {
  return async (workingTree, project) => {
    const view = await overlay.view(workingTree, project);
    const { readTreeFile } = view;
    if (view.marker.degraded !== undefined || readTreeFile === undefined) return undefined;
    const changedPaths = new Set(
      [...view.touchedPaths, ...(view.indexServedPaths ?? [])].filter((relPath) => !view.deletedPaths.has(relPath)),
    );
    return {
      changedPaths,
      deletedPaths: view.deletedPaths,
      readFile: readTreeFile,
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

function emptyReport(kinds: ReadonlySet<DocDriftKind>): DocDriftReport {
  const none = { rows: [], total: 0, truncated: false };
  return {
    ...(kinds.has("dirty") ? { dirty: none } : {}),
    ...(kinds.has("broken") ? { broken: none } : {}),
    ...(kinds.has("unlinked") ? { unlinked: none } : {}),
  };
}

/** Dirty rows with line ranges from their docs' stored edges and decoded targets, by doc then line. */
async function placeDirtySections(
  graphDb: CollectionGraphHandle["graphDb"],
  rows: readonly DirtyDocSectionRow[],
): Promise<DocDriftSection[]> {
  if (rows.length === 0) return [];
  const docRelPaths = [...new Set(rows.map((r) => r.docRelPath))];
  const edges = await graphDb.docReferenceEdgesOf({ docRelPaths, limit: UNBOUNDED });
  const sections = rows.map((row) => {
    const range = sectionRange(row, edges.rows);
    const changedTargets: DocDriftSection["changedTargets"] = [];
    for (const { targetKey, stampedHash } of row.changedTargets) {
      const target = decodeDocTargetKey(targetKey);
      if (target === null) continue;
      if (target.kind === "directory") {
        // A directory's hash is its membership: whatever the stamp's origin, membership is what moved.
        changedTargets.push({
          kind: "directory",
          relPath: target.relPath,
          ...historicalCause(stampedHash),
          cause: "directory membership changed",
        });
        continue;
      }
      changedTargets.push({ ...changedTargetIdentity(target), ...historicalCause(stampedHash) });
    }
    return {
      docRelPath: row.docRelPath,
      headingPath: row.headingPath,
      ordinal: row.sectionOrdinal,
      ...(range ?? {}),
      changedTargets,
    };
  });
  return sections.sort(
    (a, b) =>
      a.docRelPath.localeCompare(b.docRelPath) ||
      (a.startLine ?? Number.MAX_SAFE_INTEGER) - (b.startLine ?? Number.MAX_SAFE_INTEGER),
  );
}

/** The cause fields of a historical first stamp (spec decision 5); none for an ordinary stamp. */
/** The identity fields of a non-directory changed target, one shape per target kind. */
function changedTargetIdentity(target: Exclude<DocDriftTarget, { kind: "directory" }>): DocDriftChangedTarget {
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
  row: DirtyDocSectionRow,
  edges: readonly DocReferenceEdgeRow[],
): { startLine: number; endLine: number } | undefined {
  const heading = JSON.stringify(row.headingPath);
  const sameHeading = edges.filter((e) => e.docRelPath === row.docRelPath && JSON.stringify(e.headingPath) === heading);
  const changed = new Set(row.changedTargets.map((t) => t.targetKey));
  const citing = sameHeading.filter((e) => edgeTargetKeys(e).some((key) => changed.has(key)));
  if (citing.length === 0) return undefined;
  const starts = [...new Set(sameHeading.map((e) => e.sectionStart))].sort((a, b) => a - b);
  const byOrdinal = citing.find((e) => e.sectionStart === starts[row.sectionOrdinal]);
  const chosen = byOrdinal ?? citing.reduce((first, e) => (e.sectionStart < first.sectionStart ? e : first));
  return { startLine: chosen.sectionStart, endLine: chosen.sectionEnd };
}

/**
 * The target keys a stored edge can stand for. A stored row carries no kind,
 * so a symbol-less edge matches both the file and the directory key of its
 * path (bd tea-rags-mcp-bwilt); the empty path has no directory key.
 */
function edgeTargetKeys(edge: DocReferenceEdgeRow): string[] {
  if (edge.targetSymbolId !== null) {
    return [encodeDocTargetKey({ kind: "symbol", relPath: edge.targetRelPath, symbolId: edge.targetSymbolId })];
  }
  const fileKey = encodeDocTargetKey({ kind: "file", relPath: edge.targetRelPath });
  if (edge.targetRelPath === "") return [fileKey];
  return [fileKey, encodeDocTargetKey({ kind: "directory", relPath: edge.targetRelPath })];
}

/**
 * The tree hashes of the acknowledged stamps' targets the tree delta touches
 * (bd tea-rags-mcp-31pvm). A target the tree no longer holds refuses the
 * call, naming every section citing one.
 */
async function treeTargetHashOverrides(
  graphDb: CollectionGraphHandle["graphDb"],
  acked: readonly DocSectionTargetStamp[],
  tree: DocTargetTreeView,
): Promise<DocTargetHashRow[]> {
  const hashes = await treeTargetHashesOf(graphDb, [...new Set(acked.map((stamp) => stamp.targetKey))], tree);
  const gone = acked.filter((stamp) => hashes.get(stamp.targetKey)?.kind === "gone");
  if (gone.length > 0) throw goneTargetsError(gone);
  return [...hashes].flatMap(([targetKey, hash]) =>
    hash.kind === "hash" ? [{ targetKey, targetHash: hash.hash }] : [],
  );
}

/**
 * The tree hash of every target in `targetKeys` the tree delta touches, by
 * key; an untouched target is absent. The index's file set and definitions
 * are read only when a cited directory is touched.
 */
async function treeTargetHashesOf(
  graphDb: CollectionGraphHandle["graphDb"],
  targetKeys: readonly string[],
  tree: DocTargetTreeView,
): Promise<Map<string, TreeDocTargetHash>> {
  const targets = targetKeys.map(decodeDocTargetKey).filter((target) => target !== null);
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
  return treeDocTargetHashes({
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

const sectionKeyOf = (row: Pick<DocSectionTargetStamp, "docRelPath" | "headingPath" | "sectionOrdinal">): string =>
  `${row.docRelPath}\u0000${JSON.stringify(row.headingPath)}\u0000${row.sectionOrdinal}`;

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
