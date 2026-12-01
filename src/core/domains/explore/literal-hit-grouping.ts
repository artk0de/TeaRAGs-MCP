/**
 * Folds the lines `find_symbol(contains:)` matched into the members enclosing
 * them (bd tea-rags-mcp-d0z7b.6) — pure: the caller supplies the chunks of each
 * hit file, from the index or the working tree.
 *
 * A line belongs to the SMALLEST chunk whose range covers it, so a method wins
 * over its class and a `#partN` window over nothing larger. A class-body line no
 * chunk covers (between members: a field, a blank, a comment the chunker left
 * out) belongs to its class's header chunk — the chunk carrying the container's
 * own symbolId — when the class's member span covers the line. Anything else is
 * uncovered: config, DSL, files the indexer skips.
 */

import { CONTAINS_UNCOVERED_TEXT_MAX_LINES, type UncoveredHits } from "../../contracts/types/contains-match.js";
import type { LiteralHit } from "../../contracts/types/literal-match.js";
import type { ScrollChunk } from "./chunk-grouping/types.js";

/** One member enclosing matched lines. */
export interface ChunkHits {
  chunk: ScrollChunk;
  /** 1-based, ascending, distinct. */
  hitLines: number[];
}

export interface LiteralHitGrouping {
  /** Code before documentation (`isDocumentation`); within each, by relativePath, then startLine. */
  members: ChunkHits[];
  /** Ordered by relativePath. */
  uncovered: UncoveredHits[];
}

interface RangedChunk {
  chunk: ScrollChunk;
  startLine: number;
  endLine: number;
}

/** A class's member span and the header chunk a stray body line answers to. */
interface ContainerSpan {
  startLine: number;
  endLine: number;
  header: RangedChunk;
}

export function groupHitsByChunk(
  hits: readonly LiteralHit[],
  chunksByFile: ReadonlyMap<string, readonly ScrollChunk[]>,
): LiteralHitGrouping {
  const linesByFile = new Map<string, Set<number>>();
  const textByFileLine = new Map<string, string>();
  for (const { relativePath, line, text } of hits) {
    const lines = linesByFile.get(relativePath) ?? new Set<number>();
    lines.add(line);
    linesByFile.set(relativePath, lines);
    if (text !== undefined) textByFileLine.set(fileLineKey(relativePath, line), text);
  }

  const members: ChunkHits[] = [];
  const uncovered: UncoveredHits[] = [];
  for (const [relativePath, lineSet] of linesByFile) {
    const ranged = rangedChunks(chunksByFile.get(relativePath) ?? []);
    const containers = containerSpans(ranged);
    const byChunk = new Map<RangedChunk, number[]>();
    const stray: number[] = [];
    for (const line of [...lineSet].sort((a, b) => a - b)) {
      const owner = smallestCovering(ranged, line) ?? headerOfEnclosingContainer(containers, line);
      if (!owner) {
        stray.push(line);
        continue;
      }
      const lines = byChunk.get(owner) ?? [];
      lines.push(line);
      byChunk.set(owner, lines);
    }
    for (const [owner, hitLines] of byChunk) members.push({ chunk: owner.chunk, hitLines });
    if (stray.length > 0) uncovered.push({ relativePath, lines: stray });
  }

  members.sort(
    (a, b) =>
      Number(isDocumentation(a.chunk)) - Number(isDocumentation(b.chunk)) ||
      compareText(pathOf(a.chunk), pathOf(b.chunk)) ||
      (a.chunk.payload.startLine as number) - (b.chunk.payload.startLine as number),
  );
  uncovered.sort((a, b) => compareText(a.relativePath, b.relativePath));
  return { members, uncovered: quoteUncoveredLines(uncovered, textByFileLine) };
}

/**
 * Attaches each uncovered line's text, in answer order, until
 * {@link CONTAINS_UNCOVERED_TEXT_MAX_LINES} lines are quoted; `lineTexts` stops at the
 * first line without text so it stays an index-aligned prefix of `lines`.
 */
function quoteUncoveredLines(
  uncovered: readonly UncoveredHits[],
  textByFileLine: ReadonlyMap<string, string>,
): UncoveredHits[] {
  let quota = CONTAINS_UNCOVERED_TEXT_MAX_LINES;
  return uncovered.map((entry) => {
    const lineTexts: string[] = [];
    for (const line of entry.lines) {
      const text = textByFileLine.get(fileLineKey(entry.relativePath, line));
      if (quota === 0 || text === undefined) break;
      lineTexts.push(text);
      quota -= 1;
    }
    return lineTexts.length > 0 ? { ...entry, lineTexts } : entry;
  });
}

function fileLineKey(relativePath: string, line: number): string {
  return `${relativePath}\u0000${String(line)}`;
}

function rangedChunks(chunks: readonly ScrollChunk[]): RangedChunk[] {
  return chunks.flatMap((chunk) => {
    const { startLine, endLine } = chunk.payload;
    return typeof startLine === "number" && typeof endLine === "number" ? [{ chunk, startLine, endLine }] : [];
  });
}

/** Narrowest range covering `line`; a tie goes to the later start (the inner one). */
function smallestCovering(chunks: readonly RangedChunk[], line: number): RangedChunk | undefined {
  let best: RangedChunk | undefined;
  for (const candidate of chunks) {
    if (line < candidate.startLine || line > candidate.endLine) continue;
    if (!best || isNarrower(candidate, best)) best = candidate;
  }
  return best;
}

function isNarrower(a: { startLine: number; endLine: number }, b: { startLine: number; endLine: number }): boolean {
  const width = a.endLine - a.startLine;
  const bestWidth = b.endLine - b.startLine;
  return width < bestWidth || (width === bestWidth && a.startLine > b.startLine);
}

/**
 * Each container with a header chunk, spanning its header and member chunks.
 * The header is the container's own symbolId chunk that starts first.
 */
function containerSpans(chunks: readonly RangedChunk[]): ContainerSpan[] {
  const headers = new Map<string, RangedChunk>();
  for (const ranged of chunks) {
    const { symbolId } = ranged.chunk.payload;
    if (typeof symbolId !== "string") continue;
    const held = headers.get(symbolId);
    if (!held || ranged.startLine < held.startLine) headers.set(symbolId, ranged);
  }
  const spans = new Map<string, ContainerSpan>();
  for (const ranged of chunks) {
    const parent = ranged.chunk.payload.parentSymbolId;
    const containerId = typeof parent === "string" && headers.has(parent) ? parent : undefined;
    if (!containerId) continue;
    const header = headers.get(containerId) as RangedChunk;
    const span = spans.get(containerId) ?? { startLine: header.startLine, endLine: header.endLine, header };
    span.startLine = Math.min(span.startLine, ranged.startLine);
    span.endLine = Math.max(span.endLine, ranged.endLine);
    spans.set(containerId, span);
  }
  return [...spans.values()];
}

function headerOfEnclosingContainer(spans: readonly ContainerSpan[], line: number): RangedChunk | undefined {
  let best: ContainerSpan | undefined;
  for (const span of spans) {
    if (line < span.startLine || line > span.endLine) continue;
    if (!best || isNarrower(span, best)) best = span;
  }
  return best?.header;
}

/** The payload flag the `documentation` search filter reads. */
function isDocumentation(row: ScrollChunk): boolean {
  return row.payload.isDocumentation === true;
}

function pathOf(row: ScrollChunk): string {
  return typeof row.payload.relativePath === "string" ? row.payload.relativePath : "";
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
