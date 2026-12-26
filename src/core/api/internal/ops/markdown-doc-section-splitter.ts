/**
 * `DocSectionSplitter` over the production `MarkdownChunker` (bd
 * tea-rags-mcp-kv08a) — the ONE implementation of the port, shared by the
 * doc-reference completion hook (index build) and the review's
 * `docReferences` section (working-tree re-extraction), so both see the SAME
 * section boundaries. Code-block chunks are dropped whatever their fence
 * language (a ```markdown fence carries `language: "markdown"` too), the
 * prepended breadcrumb is stripped, a heading path keeps ancestry only, and a
 * document under the chunker's size floor is one whole-document section
 * (bd tea-rags-mcp-ac9l0).
 *
 * A page that declares the code it describes gets one more section per
 * declaration, and its own sections say what of their text stays tracked
 * (`doc-code-bindings.ts`, bd tea-rags-mcp-ltqx3.7).
 *
 * Lives in `api/` because the composition root may not reach the ingest
 * chunker or the trajectory's extraction directly (domain-boundaries).
 */

import type { DocSection, DocSectionSplitter } from "../../../contracts/types/doc-section-splitter.js";
import { MarkdownChunker } from "../../../domains/ingest/pipeline/chunker/markdown-chunker.js";
import { stripBreadcrumb } from "../../../domains/trajectory/codegraph/doc-references/index.js";
import { readDocCodeBindings, type PlacedDocCodeBinding } from "./doc-code-bindings.js";

/** The name `MarkdownChunker#buildCodeBlockChunks` gives a fenced block: `Code: <lang>` or `Code block`. */
type MarkdownChunk = Awaited<ReturnType<MarkdownChunker["chunk"]>>[number];

const CODE_BLOCK_CHUNK_NAME = /^Code(?:: .+| block)$/u;
const FENCE_LINE = /^\s{0,3}(`{3,}|~{3,})/u;
const H1_LINE = /^#\s+(.+?)\s*#*\s*$/u;
const FRONTMATTER = /^---\n[\s\S]*?\n---(?:\n|$)/u;

export class MarkdownDocSectionSplitter implements DocSectionSplitter {
  private readonly chunker: MarkdownChunker;

  constructor(config: { maxChunkSize: number }) {
    this.chunker = new MarkdownChunker(config);
  }

  async split(relPath: string, content: string): Promise<DocSection[]> {
    const chunks = await this.chunker.chunk(content, relPath, "markdown");
    const lines = content.split("\n");
    const fencedLines = fencedLineNumbers(lines);
    const bindings = readDocCodeBindings(lines, fencedLines);
    if (chunks.length === 0) {
      return withCodeBindings(relPath, withFencedText(wholeDocumentSection(relPath, content), lines), lines, bindings);
    }
    const sections = chunks
      .filter((chunk) => chunk.metadata.language === "markdown" && !isCodeBlockChunk(chunk, fencedLines))
      .map((chunk) => ({
        relPath,
        headingPath: ancestryHeadingPath(chunk.metadata.headingPath ?? []),
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        text: stripBreadcrumb(chunk.content),
      }));
    return withCodeBindings(relPath, withFencedText(sections, lines), lines, bindings);
  }
}

/**
 * A fenced code block's chunk: the code-block name, and a first line strictly
 * inside a fence. A prose section opens on its heading, outside every fence, so
 * a heading titled `Code: ts` is still read.
 */
function isCodeBlockChunk(markdownChunk: MarkdownChunk, fencedLines: ReadonlySet<number>): boolean {
  const { name } = markdownChunk.metadata;
  return name !== undefined && CODE_BLOCK_CHUNK_NAME.test(name) && fencedLines.has(markdownChunk.startLine);
}

/**
 * Give every fenced block to the section it opens in: the last one starting at
 * or above it, the first section for a block above them all. Sections of one
 * split table or list may share a start line; the last of them takes the block.
 */
function withFencedText(sections: DocSection[], lines: readonly string[]): DocSection[] {
  if (sections.length === 0) return sections;
  const inside = fencedLineNumbers(lines);
  const byStart = [...sections].sort((a, b) => a.startLine - b.startLine);
  const fenced = new Map<DocSection, string[]>();
  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    if (!inside.has(lineNumber)) return;
    const owner = byStart.findLast((section) => section.startLine <= lineNumber) ?? byStart[0];
    const block = fenced.get(owner) ?? [];
    block.push(line);
    fenced.set(owner, block);
  });
  return sections.map((section) => {
    const block = fenced.get(section);
    return block === undefined ? section : { ...section, fencedText: block.join("\n") };
  });
}

/** The document's sections, told what of them stays tracked by its text, then one section per binding. */
function withCodeBindings(
  relPath: string,
  sections: DocSection[],
  lines: readonly string[],
  bindings: readonly PlacedDocCodeBinding[],
): DocSection[] {
  const replacing = bindings.filter((placed) => placed.replacesMentions);
  const isBound = (line: number): boolean =>
    replacing.some(({ startLine, endLine }) => line >= startLine && line <= endLine);
  const tracked = sections.map((section) => {
    const own = lines.slice(section.startLine - 1, section.endLine);
    const unbound = own.filter((_line, at) => !isBound(section.startLine + at));
    return unbound.length === own.length ? section : { ...section, trackedText: unbound.join("\n").trim() };
  });
  return [
    ...tracked,
    ...bindings.map(({ headingPath, startLine, endLine, binding }) => ({
      relPath,
      headingPath,
      startLine,
      endLine,
      text: lines.slice(startLine - 1, endLine).join("\n"),
      codeBinding: binding,
    })),
  ];
}

/** 1-based lines strictly between a fence opener and its closer. */
function fencedLineNumbers(lines: readonly string[]): Set<number> {
  const inside = new Set<number>();
  let fence: string | null = null;
  lines.forEach((line, index) => {
    const marker = FENCE_LINE.exec(line)?.[1];
    if (fence === null) {
      if (marker !== undefined) fence = marker;
      return;
    }
    if (marker !== undefined && marker.startsWith(fence) && line.trim() === marker) {
      fence = null;
      return;
    }
    inside.add(index + 1);
  });
  return inside;
}

/**
 * The chunker's heading path for a merged chunk lists the opener's ancestors,
 * the opener, then every heading that joined it — siblings included. Keep the
 * chain every merged section shares: the headings shallower than the first
 * heading that does not nest under its predecessor, and all of them when each
 * nests (a section with its own subsections).
 */
function ancestryHeadingPath(path: readonly { depth: number; text: string }[]): string[] {
  const breakAt = path.findIndex((heading, i) => i > 0 && heading.depth <= (path[i - 1]?.depth ?? 0));
  if (breakAt === -1) return path.map((heading) => heading.text);
  const floor = Math.min(...path.slice(breakAt).map((heading) => heading.depth));
  return path
    .slice(0, breakAt)
    .filter((heading) => heading.depth < floor)
    .map((heading) => heading.text);
}

/**
 * A document under the chunker's size floor yields no chunk, so its mentions
 * would vanish: read it as one section, frontmatter and fenced code left out,
 * headed by its H1 when it has one.
 */
function wholeDocumentSection(relPath: string, content: string): DocSection[] {
  const frontmatter = FRONTMATTER.exec(content)?.[0] ?? "";
  const lines = content.split("\n");
  const firstBodyLine = frontmatter === "" ? 0 : frontmatter.split("\n").length - (frontmatter.endsWith("\n") ? 1 : 0);
  let inFence = false;
  const body: string[] = [];
  for (const line of lines.slice(firstBodyLine)) {
    if (FENCE_LINE.test(line)) {
      inFence = !inFence;
      continue;
    }
    body.push(inFence ? "" : line);
  }
  const text = body.join("\n").trim();
  if (text === "") return [];
  const startOffset = lines.slice(firstBodyLine).findIndex((line) => line.trim() !== "");
  let endLine = lines.length;
  while (endLine > 1 && (lines[endLine - 1] ?? "").trim() === "") endLine--;
  const h1 = body.map((line) => H1_LINE.exec(line)?.[1]).find((heading) => heading !== undefined);
  return [
    {
      relPath,
      headingPath: h1 === undefined ? [] : [h1],
      startLine: firstBodyLine + startOffset + 1,
      endLine,
      text,
    },
  ];
}
