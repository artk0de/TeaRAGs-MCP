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

import type { CollectionGraphHandle, GraphDbClientPool } from "../../../adapters/duckdb/pool.js";
import type {
  DirtyDocSectionRow,
  DocDriftPageFilter,
  DocReferenceEdgeRow,
  DocSectionLocator,
  DocSectionTargetStamp,
} from "../../../contracts/types/codegraph-storage.js";
import type { PhysicalCollectionName } from "../../../contracts/types/collection-identity.js";
import type { CollectionScope } from "../../../contracts/types/collection-route.js";
import type { DocDriftIgnoreLookup } from "../../../contracts/types/project-config.js";
import type { RegistryLookup } from "../../../contracts/types/registry.js";
import {
  decodeDocTargetKey,
  decodeHistoricalStamp,
  DOC_ARCHIVE_GLOBS,
  encodeDocTargetKey,
} from "../../../domains/trajectory/codegraph/doc-references/index.js";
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
    const collectionName = await this.collectionOf(req);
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
    const report = await this.withGraph(collectionName, async ({ graphDb }) => {
      const answer: DocDriftReport = {};
      if (kinds.has("dirty")) {
        const all = await graphDb.listDirtyDocSections({ ...filter, limit: UNBOUNDED, offset: 0 });
        const sections = await placeDirtySections(graphDb, all.rows);
        answer.dirty = pageOf(sections.slice(filter.offset, filter.offset + filter.limit), sections.length, filter);
      }
      if (kinds.has("broken")) {
        const page = await graphDb.listStoredBrokenDocReferences(filter);
        answer.broken = pageOf(page.rows, page.total, filter);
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
   * Re-stamp the named sections with their targets' current hashes. Every
   * locator is checked against the stored stamps first; one naming no section
   * refuses the whole call, so a refused call writes nothing.
   */
  async acknowledgeDocSections(req: AcknowledgeDocSectionsRequest): Promise<AcknowledgeDocSectionsResult> {
    const collectionName = await this.collectionOf(req);
    const locators: DocSectionLocator[] = req.sections.map((s) => ({
      docRelPath: s.docRelPath,
      headingPath: s.headingPath,
      ...(s.ordinal === undefined ? {} : { sectionOrdinal: s.ordinal }),
    }));
    const outcome = await this.withGraph(collectionName, async ({ graphDb }) => {
      const stamps = await graphDb.storedDocSectionStamps([...new Set(locators.map((l) => l.docRelPath))]);
      const unknown = locators.filter((locator) => !stamps.some((stamp) => locates(locator, stamp)));
      if (unknown.length > 0) throw unknownSectionsError(unknown);
      return graphDb.acknowledgeDocSections(locators);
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

  private async collectionOf(req: ReviewDocsRequest | AcknowledgeDocSectionsRequest): Promise<string> {
    const workingTree = await resolveIndexedWorkingTree(this.deps.collectionRegistry, req, this.deps.indexExists);
    return workingTree.baseIndex.collectionName;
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
      changedTargets.push({
        ...(target.kind === "symbol"
          ? { kind: "symbol", relPath: target.relPath, symbolId: target.symbolId }
          : { kind: "file", relPath: target.relPath }),
        ...historicalCause(stampedHash),
      });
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
