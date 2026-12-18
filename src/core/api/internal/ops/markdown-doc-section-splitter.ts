/**
 * The `DocSectionSplitter` port over the production `MarkdownChunker` (bd
 * tea-rags-mcp-kv08a): the doc-reference hook sees the same sections an index
 * holds, and the codegraph trajectory never imports the chunker.
 *
 * Per chunk: fenced code blocks are dropped (the chunker cuts them into chunks
 * tagged with the fence language), the heading chain becomes its texts, and the
 * breadcrumb the chunker prepends is stripped.
 */
import type { DocSection, DocSectionSplitter } from "../../../contracts/types/doc-section-splitter.js";
import { MarkdownChunker } from "../../../domains/ingest/pipeline/chunker/markdown-chunker.js";
import { stripBreadcrumb } from "../../../domains/trajectory/codegraph/doc-references/index.js";

export class MarkdownDocSectionSplitter implements DocSectionSplitter {
  private readonly chunker: MarkdownChunker;

  /** `maxChunkSize` = the ingest chunk size, so sections match the indexed ones. */
  constructor(config: { maxChunkSize: number }) {
    this.chunker = new MarkdownChunker({ maxChunkSize: config.maxChunkSize });
  }

  split = async (relPath: string, content: string): Promise<DocSection[]> => {
    const sections: DocSection[] = [];
    for (const chunk of await this.chunker.chunk(content, relPath, "markdown")) {
      if (chunk.metadata.language !== "markdown") continue;
      sections.push({
        relPath,
        headingPath: (chunk.metadata.headingPath ?? []).map((heading) => heading.text),
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        text: stripBreadcrumb(chunk.content),
      });
    }
    return sections;
  };
}
