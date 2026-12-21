/**
 * `find_symbol(contains:)` (bd tea-rags-mcp-d0z7b.6): the members enclosing
 * the lines of the addressed tree that contain any of up to five literals —
 * the grep -> read chain answered in one call.
 *
 * The matcher reads the TREE (dirty and untracked files included), so the
 * members must be the tree's too: a file the working tree re-read answers its
 * delta rows, never the index's version of it; every other hit file answers its
 * index chunks from ONE scroll (`relativePathExact` MatchAny where the
 * collection serves it, text+value pairs otherwise — the TestSetupHydrator
 * shape). Rows are budgeted like a `symbols` batch: bodies in member order
 * while their summed text stays within {@link BATCH_FULL_TEXT_CHAR_BUDGET}, a
 * body past it cut to its first line (the signature) and named in the notice.
 *
 * The matcher greps the whole tree, so a hit is the target collection's only
 * when its sub-collection route admits the path (bd tea-rags-mcp-vuv1h): a child
 * keeps its scope, a parent the remainder — one hit, one collection, before any
 * total is counted.
 */

import { relativePathExactFilter } from "../../adapters/qdrant/filters/relative-path-exact.js";
import { exactMatchOnTextIndexed } from "../../adapters/qdrant/filters/text-indexed-exact.js";
import type { QdrantPointReader } from "../../adapters/qdrant/ports.js";
import type { ContainsMatchSummary } from "../../contracts/types/contains-match.js";
import {
  CONTAINS_MAX_HITS,
  type LiteralHit,
  type LiteralMatcher,
  type LiteralMatchRequest,
} from "../../contracts/types/literal-match.js";
import type { ExploreResult } from "../../contracts/types/search-result.js";
import { BATCH_FULL_TEXT_CHAR_BUDGET } from "../../contracts/types/symbol-batch.js";
import type { CollectionRouteMatcher } from "../../primitives/paths/index.js";
import type { ScrollChunk } from "./chunk-grouping/types.js";
import { groupHitsByChunk, type ChunkHits } from "./literal-hit-grouping.js";
import type { ExploreContext } from "./strategies/types.js";
import type { WorkingTreeView } from "./working-tree/overlay.js";
import { workingTreeStateOf } from "./working-tree/substitute.js";
import { claimWorkingTreeFloors } from "./working-tree/tree-graph-marker.js";

/** Ceiling on chunks the one hit-file scroll reads — the file-outline scroll's ceiling. */
const CONTAINS_SCROLL_LIMIT = 10_000;

export interface ContainsDrillInput {
  /** Absolute root of the addressed working tree. */
  root: string;
  literals: readonly string[];
  ignoreCase: boolean;
  pathPattern?: string;
  /** Keeps the files whose chunks are this language; files with no chunks stay `uncovered`. */
  language?: string;
}

export interface ContainsDrillAnswer {
  /** The page of member rows, each payload carrying `hitLines`. */
  rows: ExploreResult[];
  contains: ContainsMatchSummary;
  /** Present when a body was cut to its first line by the full-text budget. */
  budgetNotice?: string;
}

type ContainsQdrant = Pick<QdrantPointReader, "scrollFiltered"> &
  Partial<Pick<QdrantPointReader, "servesRelativePathExact">>;

export class ContainsDrill {
  /**
   * `servesRelativePathExact` absent → the hit files are named by text+value pairs.
   * `collectionRoute` absent, or undefined for the collection → every hit is the collection's.
   */
  constructor(
    private readonly qdrant: ContainsQdrant,
    private readonly matcher: LiteralMatcher,
    private readonly collectionRoute?: (
      collectionName: string,
      treeRoot?: string,
    ) => CollectionRouteMatcher | undefined,
  ) {}

  async execute(input: ContainsDrillInput, ctx: ExploreContext): Promise<ContainsDrillAnswer> {
    const untrackedPaths = await this.untrackedPathsOf(ctx);
    const request: LiteralMatchRequest = {
      root: input.root,
      literals: input.literals,
      ignoreCase: input.ignoreCase,
      ...(input.pathPattern !== undefined ? { pathPattern: input.pathPattern } : {}),
      maxHits: CONTAINS_MAX_HITS,
      // Uncovered config/DSL lines are quoted in the answer, so the agent needs no read for them.
      withLineText: true,
      ...(untrackedPaths.length > 0 ? { untrackedPaths } : {}),
    };
    const outcome = await this.matcher.match(request);
    const route = this.collectionRoute?.(ctx.collectionName, input.root);
    const distinct = distinctHits(outcome.hits);
    const matched = route ? distinct.filter((hit) => route(hit.relativePath)) : distinct;
    const files = [...new Set(matched.map((hit) => hit.relativePath))];
    const chunksByFile = files.length > 0 ? await this.chunksOf(files, ctx) : new Map<string, ScrollChunk[]>();
    const hits = input.language ? inLanguage(matched, chunksByFile, input.language) : matched;
    const { members, uncovered } = groupHitsByChunk(hits, chunksByFile);

    const offset = ctx.offset ?? 0;
    const page = members.slice(offset, offset + ctx.limit);
    const { rows, overBudget } = withinFullTextBudget(page, ctx);
    return {
      rows,
      contains: { totalHits: hits.length, totalMembers: members.length, truncated: outcome.truncated, uncovered },
      ...(overBudget.length > 0 ? { budgetNotice: budgetNoticeOf(overBudget) } : {}),
    };
  }

  /**
   * The files the matcher must read beyond the tracked ones: the tree's changed
   * files the index holds no point of. The view does not tell an untracked file
   * from a modified one (`WorkingTreeDelta#changed` folds both), so "changed and
   * unknown to the index" stands in for "untracked" — a new file staged but not
   * committed lands here too, and the matcher's tracked read finds it again;
   * `groupHitsByChunk` dedupes the line. One locator-only scroll, none on a
   * clean tree.
   */
  private async untrackedPathsOf(ctx: ExploreContext): Promise<string[]> {
    const view = ctx.workingTreeView;
    if (!view) return [];
    const changed = [...view.touchedPaths].filter((path) => !view.deletedPaths.has(path));
    if (changed.length === 0) return [];
    const indexed = await this.scrollPaths(changed, ctx, ["relativePath"]);
    const known = new Set(indexed.map((row) => row.payload.relativePath));
    return changed.filter((path) => !known.has(path)).sort();
  }

  /** The chunks of every hit file: the tree's rows for files it re-read, the index's for the rest. */
  private async chunksOf(files: readonly string[], ctx: ExploreContext): Promise<Map<string, ScrollChunk[]>> {
    const view = ctx.workingTreeView?.readDeltaChunks ? ctx.workingTreeView : undefined;
    const treeFiles = new Set(files.filter((file) => view?.touchedPaths.has(file)));
    const indexFiles = files.filter((file) => !treeFiles.has(file));
    const [indexRows, treeRows] = await Promise.all([
      this.indexRowsOf(indexFiles, ctx),
      view && treeFiles.size > 0 ? treeRowsOf(view, treeFiles) : [],
    ]);
    const chunksByFile = new Map<string, ScrollChunk[]>();
    for (const row of [...indexRows, ...treeRows]) {
      const relativePath = row.payload.relativePath as string;
      const rows = chunksByFile.get(relativePath) ?? [];
      rows.push(row);
      chunksByFile.set(relativePath, rows);
    }
    return chunksByFile;
  }

  private async indexRowsOf(files: readonly string[], ctx: ExploreContext): Promise<ScrollChunk[]> {
    if (files.length === 0) return [];
    const scrolled = await this.scrollPaths(files, ctx);
    const view = ctx.workingTreeView;
    if (!view) return scrolled;
    return scrolled.map((row) => {
      const treeState = workingTreeStateOf(view, row.payload.relativePath as string | undefined);
      return treeState ? { ...row, treeState } : row;
    });
  }

  /** The index points of `files` in one scroll: `relativePathExact` MatchAny where served, text+value pairs otherwise. */
  private async scrollPaths(
    files: readonly string[],
    ctx: ExploreContext,
    payloadInclude?: string[],
  ): Promise<ScrollChunk[]> {
    const keyword = (await this.qdrant.servesRelativePathExact?.(ctx.collectionName).catch(() => false)) ?? false;
    const filter = keyword
      ? relativePathExactFilter(files)
      : { should: files.map((file) => ({ must: exactMatchOnTextIndexed("relativePath", file) })) };
    return this.qdrant.scrollFiltered(ctx.collectionName, filter, CONTAINS_SCROLL_LIMIT, undefined, payloadInclude);
  }
}

/** The tree's rows of `files`, signalled like any delta row an answer returns; claims the chunk floor. */
async function treeRowsOf(view: WorkingTreeView, files: ReadonlySet<string>): Promise<ScrollChunk[]> {
  const rows = ((await view.readDeltaChunks?.()) ?? []).filter((row) => files.has(row.payload.relativePath as string));
  const signalled = view.signalDeltaRows ? await view.signalDeltaRows(rows) : rows;
  claimWorkingTreeFloors(view, ["chunks"], signalled.length);
  return signalled;
}

/** One hit per (file, line): an untracked path the tracked read also saw is reported twice. */
function distinctHits(hits: readonly LiteralHit[]): LiteralHit[] {
  const seen = new Set<string>();
  return hits.filter((hit) => {
    const key = `${hit.relativePath}\n${hit.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Hits of files whose chunks are `language`, plus hits of files no chunk describes. */
function inLanguage(
  hits: readonly LiteralHit[],
  chunksByFile: ReadonlyMap<string, readonly ScrollChunk[]>,
  language: string,
): LiteralHit[] {
  return hits.filter((hit) => {
    const chunks = chunksByFile.get(hit.relativePath) ?? [];
    return chunks.length === 0 || chunks.some((chunk) => chunk.payload.language === language);
  });
}

function withinFullTextBudget(
  members: readonly ChunkHits[],
  ctx: ExploreContext,
): { rows: ExploreResult[]; overBudget: string[] } {
  let spent = 0;
  const overBudget: string[] = [];
  const rows = members.map(({ chunk, hitLines }) => {
    const { treeState } = chunk as ScrollChunk & { treeState?: ExploreResult["treeState"] };
    const content = typeof chunk.payload.content === "string" ? chunk.payload.content : undefined;
    let payload: Record<string, unknown> = { ...chunk.payload, hitLines };
    if (content !== undefined && !ctx.metaOnly) {
      const signature = content.split("\n", 1)[0];
      if (spent + content.length <= BATCH_FULL_TEXT_CHAR_BUDGET || signature.length >= content.length) {
        spent += content.length;
      } else {
        spent += signature.length;
        payload = { ...payload, content: signature };
        overBudget.push(typeof chunk.payload.symbolId === "string" ? chunk.payload.symbolId : String(chunk.id));
      }
    }
    return { id: chunk.id, score: 1, payload, ...(treeState ? { treeState } : {}) };
  });
  return { rows, overBudget };
}

function budgetNoticeOf(overBudget: readonly string[]): string {
  return (
    `contains: past the ${BATCH_FULL_TEXT_CHAR_BUDGET}-char budget, cut to their first line: ` +
    `${overBudget.join(", ")} — find_symbol(symbols:[…]) reads them whole.`
  );
}
