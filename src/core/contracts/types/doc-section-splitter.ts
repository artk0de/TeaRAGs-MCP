/**
 * Splits one markdown document into its heading sections (code blocks excluded,
 * prepended breadcrumb stripped). Implemented in bootstrap over the production
 * markdown chunker so the codegraph trajectory never imports the chunker
 * (bd tea-rags-mcp-kv08a).
 */
/**
 * The code a doc declares in frontmatter that a page or one heading's text
 * describes (bd tea-rags-mcp-ltqx3.7).
 */
export interface DocCodeBinding {
  /** The entries as written: a path, `dir/**`, `file#L1-L2`, a symbol id, `file#id`. */
  targets: string[];
  /** What could not be read as a binding: an entry that is no string, a heading the page lacks or repeats. */
  invalid: string[];
}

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
  /**
   * Set on the extra section a binding adds beside the document's own: its
   * references are the declared ones, `text` is the prose they stand for.
   */
  codeBinding?: DocCodeBinding;
  /**
   * The part of `text` no binding covers, `""` when all of it is covered.
   * Only references found there are drift targets. Absent → the whole text.
   */
  trackedText?: string;
}

export interface DocSectionSplitter {
  split: (relPath: string, content: string) => Promise<DocSection[]>;
}
