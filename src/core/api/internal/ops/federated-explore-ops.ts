/**
 * FederatedExploreOps (bd tea-rags-mcp-a9b3, spec §7) — one semantic_search /
 * hybrid_search / find_symbol over several collections: a project's
 * sub-collections (`collection: [..]` / `*`) or a project group.
 *
 * Every target runs through the single-collection ExploreOps pipeline, one
 * AFTER the other: ExploreOps loads a collection's stats into ONE shared
 * Reranker slot that its filter compiler and rerank read back, so two targets
 * in flight would score against each other's stats. A find_symbol `contains:`
 * never reranks, so its targets run together (bd tea-rags-mcp-zfchm) and share
 * the scope's literal match. The targets of one call
 * share an ExploreRequestScope, so the query is embedded once per embedding
 * identity. Rows merge by RRF ({@link mergeFederatedLists}) and carry their
 * provenance; a failing target becomes a `degraded` entry with its original
 * error, and only a call whose every target failed throws (the first error).
 */

import { CONTAINS_DEFAULT_LIMIT } from "../../../contracts/types/contains-match.js";
import type { DirectoryOutline, DirectoryOutlineSubdir } from "../../../contracts/types/directory-outline.js";
import type { FederatedSearchTarget, FederatedTargetDegradation } from "../../../contracts/types/federated-search.js";
import { MAIN_COLLECTION_NAME } from "../../../contracts/types/project-config.js";
import type { SearchResult } from "../../../contracts/types/search-result.js";
import {
  ExploreRequestScope,
  mergeFederatedLists,
  pruneTargetsByType,
  type FederatedRankedList,
} from "../../../domains/explore/index.js";
import { Semaphore } from "../../../primitives/concurrency/index.js";
import type { CollectionRouteMatcher } from "../../../primitives/paths/index.js";
import type {
  CollectionIdentifier,
  ExploreResponse,
  FindSymbolRequest,
  HybridSearchRequest,
  SemanticSearchRequest,
  WithCollectionSelector,
} from "../../public/dto/index.js";
import type { ExploreOps } from "./explore-ops.js";

/** The single-collection pipeline each target runs through. */
export type FederatedExplorePipeline = Pick<
  ExploreOps,
  "semanticSearch" | "hybridSearch" | "findSymbol" | "impliesProductionFilter"
>;

/** A federated resolution's targets, and the group members that failed to resolve. */
export interface FederatedExploreTargets {
  targets: readonly FederatedSearchTarget[];
  degraded: readonly FederatedTargetDegradation[];
}

/** semantic_search / hybrid_search rows a call returns when it names no `limit`. */
const DEFAULT_SEARCH_LIMIT = 10;
/** find_symbol rows a call returns when it names no `limit` (as `buildFindSymbolContext`). */
const DEFAULT_FIND_SYMBOL_LIMIT = 50;

type TargetRun<Request> = (
  request: Request,
  scope: ExploreRequestScope,
  target: FederatedSearchTarget,
) => Promise<ExploreResponse>;

/** One target's answer to a federated call. */
interface TargetAnswer {
  target: FederatedSearchTarget;
  response: ExploreResponse;
}

/**
 * What a federated find_symbol reuses: the caller's request scope, and a
 * target it already read (an owner probe) — that target is not read again.
 */
interface FederatedFindSymbolReads {
  scope?: ExploreRequestScope;
  answered?: TargetAnswer;
}

/**
 * Target reads a contains fan-out runs at once (bd tea-rags-mcp-zfchm): a
 * project family is main plus a handful of children, each read a few Qdrant
 * scrolls and one shared tree measurement.
 */
const FEDERATED_CONTAINS_CONCURRENCY = 4;

/** Each target's read, `concurrency` at a time, settled in target order. */
async function settledInTargetOrder(
  targets: readonly FederatedSearchTarget[],
  read: (target: FederatedSearchTarget) => Promise<ExploreResponse>,
  concurrency: number,
): Promise<PromiseSettledResult<ExploreResponse>[]> {
  const slots = new Semaphore(concurrency);
  return Promise.allSettled(
    targets.map(async (target) => {
      const release = await slots.acquire();
      try {
        return await read(target);
      } finally {
        release();
      }
    }),
  );
}

export class FederatedExploreOps {
  constructor(
    private readonly explore: FederatedExplorePipeline,
    /**
     * The sub-collection route of a collection — the one the indexer, overlay
     * and contains drill attribute files with. Absent → no file has a known
     * owner, so an address is looked up across the whole family.
     */
    private readonly collectionRoute?: (collectionName: string) => CollectionRouteMatcher | undefined,
  ) {}

  /**
   * find_symbol at an exact address over one project's collection family (main
   * first, then the children — `addressFamilyTargets`), the read a project
   * with sub-collections answers when the request names no `collection`
   * (spec §6 Addressing). A `relativePath` is read from the collection whose
   * route owns it (the first child admitting it, else main — then
   * `singleRequest`, byte-identical to the single-collection read); a directory,
   * an unknown path or a failing owner is answered across the whole family.
   * A symbol, a batch or `contains` is looked up in every collection and merged.
   */
  async findSymbolAtAddress(
    request: WithCollectionSelector<FindSymbolRequest>,
    family: readonly FederatedSearchTarget[],
    singleRequest: FindSymbolRequest,
  ): Promise<ExploreResponse> {
    // One scope for the owner probe and the family pass: the tree is measured once.
    const scope = new ExploreRequestScope();
    const acrossFamily = async (answered?: TargetAnswer) =>
      this.findSymbol(request, { targets: family, degraded: [] }, { scope, ...(answered ? { answered } : {}) });
    const { relativePath } = request;
    if (relativePath === undefined) return acrossFamily();
    const owner = this.ownerOf(family, relativePath);
    if (owner === undefined) return acrossFamily();
    const ownedByMain = owner.collection === MAIN_COLLECTION_NAME;
    let response: ExploreResponse;
    try {
      response = ownedByMain
        ? await this.explore.findSymbol(singleRequest, scope)
        : await this.findSymbol(request, { targets: [owner], degraded: [] }, { scope });
    } catch {
      // The owner's failure is reported by the family read as its `degraded` entry.
      return acrossFamily();
    }
    if (answersAddressAlone(response)) return response;
    // Main's probe IS main's answer in the family read: a directory is not read twice.
    return acrossFamily(ownedByMain ? { target: owner, response } : undefined);
  }

  /** The family member whose route owns `relativePath`: the first child admitting it, else main; undefined without a route. */
  private ownerOf(family: readonly FederatedSearchTarget[], relativePath: string): FederatedSearchTarget | undefined {
    if (!this.collectionRoute) return undefined;
    const main = family.find((target) => target.collection === MAIN_COLLECTION_NAME);
    const child = family.find(
      (target) => target !== main && this.collectionRoute?.(target.collectionName)?.(relativePath) === true,
    );
    return child ?? main;
  }

  async semanticSearch(
    request: WithCollectionSelector<SemanticSearchRequest>,
    federation: FederatedExploreTargets,
  ): Promise<ExploreResponse> {
    return this.federate(request, federation, request.limit ?? DEFAULT_SEARCH_LIMIT, async (target, scope) =>
      this.explore.semanticSearch(target, scope),
    );
  }

  async hybridSearch(
    request: WithCollectionSelector<HybridSearchRequest>,
    federation: FederatedExploreTargets,
  ): Promise<ExploreResponse> {
    return this.federate(request, federation, request.limit ?? DEFAULT_SEARCH_LIMIT, async (target, scope) =>
      this.explore.hybridSearch(target, scope),
    );
  }

  async findSymbol(
    request: WithCollectionSelector<FindSymbolRequest>,
    federation: FederatedExploreTargets,
    reads: FederatedFindSymbolReads = {},
  ): Promise<ExploreResponse> {
    const contains = request.contains !== undefined;
    const limit = request.limit ?? (contains ? CONTAINS_DEFAULT_LIMIT : DEFAULT_FIND_SYMBOL_LIMIT);
    const { answered } = reads;
    // find_symbol embeds nothing: rows without a score merge by position.
    return this.federate(
      request,
      federation,
      limit,
      async (targetRequest, scope, target) =>
        target === answered?.target ? answered.response : this.explore.findSymbol(targetRequest, scope),
      {
        ...(reads.scope ? { scope: reads.scope } : {}),
        // A contains read never reranks, so it holds no Reranker stats slot: its targets run together.
        concurrency: contains ? FEDERATED_CONTAINS_CONCURRENCY : 1,
      },
    );
  }

  private async federate<Request extends CollectionIdentifier>(
    request: WithCollectionSelector<Request>,
    federation: FederatedExploreTargets,
    limit: number,
    run: TargetRun<Request>,
    options: { scope?: ExploreRequestScope; concurrency?: number } = {},
  ): Promise<ExploreResponse> {
    const scoped = request as WithCollectionSelector<Request> & {
      testFile?: "only" | "exclude" | "include";
      documentation?: "only" | "exclude" | "include";
    };
    const { kept, skipped } = pruneTargetsByType(federation.targets, {
      testFile: scoped.testFile,
      documentation: scoped.documentation,
      impliesProduction: this.explore.impliesProductionFilter(
        request as Parameters<FederatedExplorePipeline["impliesProductionFilter"]>[0],
      ),
    });
    const scope = options.scope ?? new ExploreRequestScope();
    const answered: TargetAnswer[] = [];
    const degraded: FederatedTargetDegradation[] = [...federation.degraded];
    // The pipeline throws typed errors (`.claude/rules/typed-errors.md`); the first one is rethrown as is.
    let firstError: Error | undefined;
    // Serial unless the caller says otherwise: see the module header (shared Reranker stats slot).
    const outcomes = await settledInTargetOrder(
      kept,
      async (target) => run(targetRequest(request, target), scope, target),
      options.concurrency ?? 1,
    );
    outcomes.forEach((outcome, i) => {
      const target = kept[i];
      if (outcome.status === "fulfilled") {
        answered.push({ target, response: outcome.value });
        return;
      }
      firstError ??= outcome.reason as Error;
      degraded.push({ project: target.project, collection: target.collection, error: errorSummaryOf(outcome.reason) });
    });
    if (answered.length === 0 && firstError !== undefined) throw firstError;
    return mergedResponse(answered, limit, { skipped, degraded });
  }
}

/**
 * One target's single-collection request: its collection, its tree (the target's
 * own, else the caller's checkout, else the project root), no group and no
 * `project` / `path` list (bd tea-rags-mcp-xjw2c).
 */
function targetRequest<Request extends CollectionIdentifier>(
  request: WithCollectionSelector<Request>,
  target: FederatedSearchTarget,
): Request {
  const { group: _group, collection: _collection, project, path, ...rest } = request;
  // A scalar `path` beside one project is a checkout of every target; a list carries one tree per target.
  const callerTree = typeof path === "string" ? path : undefined;
  return {
    ...rest,
    ...(typeof project === "string" ? { project } : {}),
    collection: target.collectionName,
    path: target.workingTreePath ?? callerTree ?? target.path,
  } as unknown as Request;
}

function errorSummaryOf(error: unknown): FederatedTargetDegradation["error"] {
  const { code } = error as { code?: unknown };
  const message = error instanceof Error ? error.message : String(error);
  return { code: typeof code === "string" ? code : "UNKNOWN_ERROR", message };
}

function locateRow(row: SearchResult): { relativePath?: string; startLine?: number; endLine?: number } {
  const payload = row.payload ?? {};
  return {
    relativePath: typeof payload.relativePath === "string" ? payload.relativePath : undefined,
    startLine: typeof payload.startLine === "number" ? payload.startLine : undefined,
    endLine: typeof payload.endLine === "number" ? payload.endLine : undefined,
  };
}

/**
 * The merged answer: RRF rows tagged with provenance, the first answering
 * target's frame (workingTree, level, notices), `empty` only when nothing
 * merged, and a batch `missing` address only when no target answered it.
 * `confidence` is dropped — it reads one collection's similarity scale.
 */
function mergedResponse(
  answered: readonly { target: FederatedSearchTarget; response: ExploreResponse }[],
  limit: number,
  federation: Pick<ExploreResponse, "skipped" | "degraded">,
): ExploreResponse {
  const lists: FederatedRankedList<SearchResult>[] = answered.map(({ target, response }) => ({
    target: { project: target.project, collection: target.collection },
    rows: response.results,
  }));
  const orphanTargets = new Set(
    answered.filter(({ target }) => target.orphan).map(({ target }) => `${target.project}\0${target.collection}`),
  );
  const results = mergeFederatedLists(lists, locateRow, limit).map(
    ({ row, project, collection, collections, fusedScore }) => ({
      ...row,
      score: fusedScore,
      project,
      collection,
      collections,
      // The answering collection is undeclared — its files route to main (bd tea-rags-mcp-bp46g.7).
      ...(orphanTargets.has(`${project}\0${collection}`) ? { orphan: true as const } : {}),
    }),
  );
  const first = answered[0]?.response;
  const {
    results: _results,
    confidence: _confidence,
    empty,
    missing: _missing,
    contains: _contains,
    ...frame
  } = first ?? { results: [] };
  const missing = missingInEveryTarget(answered.map(({ response }) => response));
  const contains = mergedContainsSummary(answered);
  const directory = mergedDirectoryOutline(answered.map(({ response }) => response));
  const { directory: _directory, ...rest } = frame as ExploreResponse;
  return {
    ...rest,
    ...(contains ? { contains } : {}),
    ...(directory
      ? { directory: { ...directory, truncated: directory.truncated || results.length < directory.total } }
      : {}),
    // A directory listing reads in path order, as the single-collection listing does.
    results: directory
      ? results.sort((a, b) => cmpPath(locateRow(a).relativePath, locateRow(b).relativePath))
      : results,
    ...(results.length === 0 && empty ? { empty } : {}),
    ...(missing ? { missing } : {}),
    ...(federation.skipped && federation.skipped.length > 0 ? { skipped: federation.skipped } : {}),
    ...(federation.degraded && federation.degraded.length > 0 ? { degraded: federation.degraded } : {}),
  };
}

/**
 * find_symbol `contains:` over several targets: every target's hits count — each
 * reads its own collection or tree — and an uncovered line names the target that
 * read it. Undefined when no target answered with a summary.
 */
function mergedContainsSummary(
  answered: readonly { target: FederatedSearchTarget; response: ExploreResponse }[],
): ExploreResponse["contains"] {
  const summaries = answered.filter(({ response }) => response.contains !== undefined);
  if (summaries.length === 0) return undefined;
  return {
    totalHits: summaries.reduce((sum, { response }) => sum + (response.contains?.totalHits ?? 0), 0),
    totalMembers: summaries.reduce((sum, { response }) => sum + (response.contains?.totalMembers ?? 0), 0),
    truncated: summaries.some(({ response }) => response.contains?.truncated === true),
    uncovered: summaries.flatMap(({ target, response }) =>
      (response.contains?.uncovered ?? []).map((hits) => ({
        ...hits,
        project: target.project,
        collection: target.collection,
      })),
    ),
  };
}

/** find_symbol batch: an address is missing only when no target answered it. */
/**
 * Whether the owning collection's answer settles a `relativePath` read: a file
 * it outlined or explained (`noSymbols`, `ignoredPath`). A directory listing,
 * an `unknownPath` and a silent empty answer are read across the family —
 * another collection may hold files under the path.
 */
function answersAddressAlone(response: ExploreResponse): boolean {
  if (response.directory !== undefined) return false;
  if (response.empty !== undefined) return response.empty.reason !== "unknownPath";
  return response.results.length > 0;
}

/**
 * One listing of a directory several collections hold files under: the files
 * counted together, each subdirectory once with its files summed, truncated
 * when any collection's listing was. Undefined when no answer is a listing.
 */
function mergedDirectoryOutline(responses: readonly ExploreResponse[]): DirectoryOutline | undefined {
  const outlines = responses.flatMap(({ directory }) => (directory ? [directory] : []));
  const [first] = outlines;
  if (first === undefined) return undefined;
  if (outlines.length === 1) return first;
  const fileCounts = new Map<string, number>();
  for (const { subdirs } of outlines) {
    for (const { dir, fileCount } of subdirs) fileCounts.set(dir, (fileCounts.get(dir) ?? 0) + fileCount);
  }
  const subdirs: DirectoryOutlineSubdir[] = [...fileCounts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dir, fileCount]) => ({ dir, fileCount }));
  return {
    kind: "directory",
    dir: first.dir,
    subdirs,
    total: outlines.reduce((sum, { total }) => sum + total, 0),
    truncated: outlines.some(({ truncated }) => truncated),
  };
}

function cmpPath(a: string | undefined, b: string | undefined): number {
  const left = a ?? "";
  const right = b ?? "";
  return left < right ? -1 : left > right ? 1 : 0;
}

function missingInEveryTarget(responses: readonly ExploreResponse[]): ExploreResponse["missing"] {
  const [first, ...others] = responses;
  if (!first?.missing) return undefined;
  const missing = first.missing.filter((miss) =>
    others.every((response) => response.missing?.some((other) => other.request === miss.request) ?? false),
  );
  return missing.length > 0 ? missing : undefined;
}
