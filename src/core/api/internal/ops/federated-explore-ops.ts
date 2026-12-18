/**
 * FederatedExploreOps (bd tea-rags-mcp-a9b3, spec §7) — one semantic_search /
 * hybrid_search / find_symbol over several collections: a project's
 * sub-collections (`collection: [..]` / `*`) or a project group.
 *
 * Every target runs through the single-collection ExploreOps pipeline, one
 * AFTER the other: ExploreOps loads a collection's stats into ONE shared
 * Reranker slot that its filter compiler and rerank read back, so two targets
 * in flight would score against each other's stats. The targets of one call
 * share an ExploreRequestScope, so the query is embedded once per embedding
 * identity. Rows merge by RRF ({@link mergeFederatedLists}) and carry their
 * provenance; a failing target becomes a `degraded` entry with its original
 * error, and only a call whose every target failed throws (the first error).
 */

import { CONTAINS_DEFAULT_LIMIT } from "../../../contracts/types/contains-match.js";
import type { FederatedSearchTarget, FederatedTargetDegradation } from "../../../contracts/types/federated-search.js";
import type { SearchResult } from "../../../contracts/types/search-result.js";
import {
  ExploreRequestScope,
  mergeFederatedLists,
  pruneTargetsByType,
  type FederatedRankedList,
} from "../../../domains/explore/index.js";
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

type TargetRun<Request> = (request: Request, scope: ExploreRequestScope) => Promise<ExploreResponse>;

export class FederatedExploreOps {
  constructor(private readonly explore: FederatedExplorePipeline) {}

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
  ): Promise<ExploreResponse> {
    const limit =
      request.limit ?? (request.contains !== undefined ? CONTAINS_DEFAULT_LIMIT : DEFAULT_FIND_SYMBOL_LIMIT);
    // find_symbol embeds nothing: rows without a score merge by position.
    return this.federate(request, federation, limit, async (target) => this.explore.findSymbol(target));
  }

  private async federate<Request extends CollectionIdentifier>(
    request: WithCollectionSelector<Request>,
    federation: FederatedExploreTargets,
    limit: number,
    run: TargetRun<Request>,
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
    const scope = new ExploreRequestScope();
    const answered: { target: FederatedSearchTarget; response: ExploreResponse }[] = [];
    const degraded: FederatedTargetDegradation[] = [...federation.degraded];
    // The pipeline throws typed errors (`.claude/rules/typed-errors.md`); the first one is rethrown as is.
    let firstError: Error | undefined;
    for (const target of kept) {
      // Serial by contract: see the module header (shared Reranker stats slot).
      try {
        answered.push({ target, response: await run(targetRequest(request, target), scope) });
      } catch (error) {
        firstError ??= error as Error;
        degraded.push({ project: target.project, collection: target.collection, error: errorSummaryOf(error) });
      }
    }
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
  return {
    ...frame,
    ...(contains ? { contains } : {}),
    results,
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
function missingInEveryTarget(responses: readonly ExploreResponse[]): ExploreResponse["missing"] {
  const [first, ...others] = responses;
  if (!first?.missing) return undefined;
  const missing = first.missing.filter((miss) =>
    others.every((response) => response.missing?.some((other) => other.request === miss.request) ?? false),
  );
  return missing.length > 0 ? missing : undefined;
}
