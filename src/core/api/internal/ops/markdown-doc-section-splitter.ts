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
 * Lives in `api/` because the composition root may not reach the ingest
 * chunker or the trajectory's extraction directly (domain-boundaries).
 */

import type { DocSection, DocSectionSplitter } from "../../../contracts/types/doc-section-splitter.js";
import { MarkdownChunker } from "../../../domains/ingest/pipeline/chunker/markdown-chunker.js";
import { stripBreadcrumb } from "../../../domains/trajectory/codegraph/doc-references/index.js";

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
    if (chunks.length === 0) return wholeDocumentSection(relPath, content);
    const fencedLines = fencedLineNumbers(content.split("\n"));
    return chunks
      .filter((chunk) => chunk.metadata.language === "markdown" && !isCodeBlockChunk(chunk, fencedLines))
      .map((chunk) => ({
        relPath,
        headingPath: ancestryHeadingPath(chunk.metadata.headingPath ?? []),
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        text: stripBreadcrumb(chunk.content),
      }));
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
