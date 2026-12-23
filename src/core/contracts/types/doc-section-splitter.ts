/**
 * Splits one markdown document into its heading sections (code blocks excluded,
 * prepended breadcrumb stripped). Implemented in bootstrap over the production
 * markdown chunker so the codegraph trajectory never imports the chunker
 * (bd tea-rags-mcp-kv08a).
 */
export interface DocSection {
  relPath: string;
  headingPath: string[];
  startLine: number;
  endLine: number;
  text: string;
  /**
   * The section's fenced code, without the fence lines (bd
   * tea-rags-mcp-rgogz). Absent when it has none. Kept apart from `text`: only
   * env assignments are read there, a code identifier in a fence cites nothing.
   */
  fencedText?: string;
}

export interface DocSectionSplitter {
  split: (relPath: string, content: string) => Promise<DocSection[]>;
}
