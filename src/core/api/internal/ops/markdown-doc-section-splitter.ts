/**
 * `DocSectionSplitter` over the production `MarkdownChunker` (bd
 * tea-rags-mcp-kv08a): the review's `docReferences` section re-extracts a
 * changed doc from the working tree with the SAME section boundaries the index
 * stored. Code-block chunks are dropped (`metadata.language !== "markdown"`)
 * and the prepended breadcrumb is stripped, as the doc-reference build does.
 *
 * Lives in `api/` because the composition root may not reach the ingest
 * chunker or the trajectory's extraction directly (domain-boundaries).
 * NOTE (kv08a T3): the completion hook needs the same adapter — when both land,
 * keep ONE implementation of this port.
 */

import type { DocSection, DocSectionSplitter } from "../../../contracts/types/doc-section-splitter.js";
import { MarkdownChunker } from "../../../domains/ingest/pipeline/chunker/markdown-chunker.js";
import { stripBreadcrumb } from "../../../domains/trajectory/codegraph/doc-references/index.js";

export class MarkdownDocSectionSplitter implements DocSectionSplitter {
  private readonly chunker: MarkdownChunker;

  constructor(config: { maxChunkSize: number }) {
    this.chunker = new MarkdownChunker(config);
  }

  async split(relPath: string, content: string): Promise<DocSection[]> {
    const chunks = await this.chunker.chunk(content, relPath, "markdown");
    return chunks
      .filter((chunk) => chunk.metadata.language === "markdown")
      .map((chunk) => ({
        relPath,
        headingPath: (chunk.metadata.headingPath ?? []).map((heading) => heading.text),
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        text: stripBreadcrumb(chunk.content),
      }));
  }
}
