/**
 * Doc drift audit DTOs — `review_docs` and `acknowledge_doc_sections` (bd
 * tea-rags-mcp-ltqx3, spec decisions 6 and 7).
 *
 * - `dirty` — doc sections whose cited code changed since the section was
 *   last written or acknowledged, one row per section;
 * - `broken` — stored broken references, grouped by doc;
 * - `unlinked` — docs with no edge to code, those declaring `covers: []` left out;
 * - `undocumentedEnv` — env variables the code reads and no live doc or env
 *   sample names (bd tea-rags-mcp-rgogz), one row per variable.
 *
 * Archive docs (`DOC_ARCHIVE_GLOBS`: plans, specs, plugin benchmark records) are
 * left out unless `includeArchive` is set.
 */

import type {
  DocBrokenReferenceGroup,
  DocTargetSnapshotDiff,
  UnlinkedDocRow,
} from "../../../contracts/types/codegraph-storage.js";
import type { EmptyAnswerExplanation } from "../../../contracts/types/empty-answer.js";

export type {
  DocBrokenReferenceGroup,
  DocTargetSnapshotDiff,
  UnlinkedDocRow,
} from "../../../contracts/types/codegraph-storage.js";

/** A kind of doc drift `review_docs` lists. */
export type DocDriftKind = "dirty" | "broken" | "unlinked" | "undocumentedEnv";

interface DocDriftAddressing {
  /** Project alias from the collection registry — RECOMMENDED. */
  project?: string;
  /** Explicit Qdrant collection name — highest priority. */
  collection?: string;
  /** Filesystem path to the indexed codebase — backward-compat fallback. */
  path?: string;
}

export interface ReviewDocsRequest extends DocDriftAddressing {
  /** Kinds to list; default all. */
  kinds?: DocDriftKind[];
  /** Glob over the doc path; over the reading file for `undocumentedEnv`. */
  pathPattern?: string;
  /** Include archive docs; default false. */
  includeArchive?: boolean;
  /** Rows per kind; default 20. */
  limit?: number;
  offset?: number;
}

/** One dirty section: identity, line range, and each cited target that changed. */
export interface DocDriftSection {
  docRelPath: string;
  headingPath: string[];
  /** Separates sections with the same heading path in one doc; pass it back to acknowledge. */
  ordinal: number;
  /** The section's lines from its stored edges; absent when no edge places it. */
  startLine?: number;
  endLine?: number;
  changedTargets: DocDriftChangedTarget[];
}

/**
 * One changed target of a dirty section. A target without `cause` changed
 * since the section was stamped. A section's first stamp comes from git
 * history (spec decision 5): when the target's newest commit is newer than the
 * section's text, `cause` says so, with the target's commit (short sha, or
 * `uncommitted`) and the two dates (`YYYY-MM-DD`, UTC). A `directory` target
 * (a cited directory, `relPath` without a trailing slash) always carries
 * `cause: "directory membership changed"` — a file or type declaration was
 * added to it or removed from it (bd tea-rags-mcp-bwilt). A `surface` target
 * (a type-like definition's own header plus its direct members' headers)
 * carries `symbolId` and `cause: "member surface changed"`; a `lines` target
 * (a line-anchored link) carries the anchored `startLine`/`endLine` (bd
 * tea-rags-mcp-bwilt.2). A directory or surface target whose stamped and
 * current hashes both have a stored snapshot carries `diff`: what moved
 * between them. A file, symbol or lines target never does.
 */
export interface DocDriftChangedTarget {
  kind: "symbol" | "file" | "directory" | "surface" | "lines" | "env";
  relPath: string;
  /** An `env` target's variable; its `relPath` is one file reading it, the first by path. */
  envName?: string;
  symbolId?: string;
  /** A `lines` target's 1-based inclusive anchored range. */
  startLine?: number;
  endLine?: number;
  cause?:
    | "target changed after section was written"
    | "directory membership changed"
    | "member surface changed"
    | "env variable read changed";
  targetCommit?: string;
  /** Absent when the target change is uncommitted. */
  targetCommitDate?: string;
  sectionDate?: string;
  /** A directory or surface target's snapshot diff; absent when either snapshot is missing. */
  diff?: DocTargetSnapshotDiff;
}

/** One kind's page: `truncated` when the page is short of `total`. */
export interface DocDriftPage<Row> {
  rows: Row[];
  total: number;
  truncated: boolean;
  /** Set when `truncated`: the offset of the first withheld row — the next page's `offset`. */
  nextOffset?: number;
  /**
   * Tree view only: rows left out because the working tree edited their doc
   * section (or fixed the mention) after the index — pending the next index.
   * Absent when none.
   */
  pendingEdited?: number;
}

/** An env variable the code reads and no live doc or env sample names (bd tea-rags-mcp-rgogz). */
export interface UndocumentedEnvVariableRow {
  name: string;
  /** Another name of its family (`POOL_*`) is documented: this one was likely forgotten. Such rows come first. */
  familyDocumented?: true;
  /** Where the code reads it, at most 3. */
  reads: { relPath: string; line: number; symbolId?: string }[];
  /** Every read site; set when `reads` is short of them. */
  readsTotal?: number;
}

export interface UndocumentedEnvPage extends DocDriftPage<UndocumentedEnvVariableRow> {
  /** The index holds no env variable reads yet: the empty page says nothing about the docs. */
  notBuilt?: true;
  /** Set together while some files' reads are not collected: the rows are true but may be missing some. */
  coveredFiles?: number;
  trackedFiles?: number;
}

export interface DocDriftReport {
  dirty?: DocDriftPage<DocDriftSection>;
  /** `total` counts docs. */
  broken?: DocDriftPage<DocBrokenReferenceGroup>;
  unlinked?: DocDriftPage<UnlinkedDocRow>;
  undocumentedEnv?: UndocumentedEnvPage;
  /** The addressed collection holds no doc drift of its own (a docs child) — names where it lives. */
  empty?: EmptyAnswerExplanation;
}

export interface AcknowledgeDocSectionsRequest extends DocDriftAddressing {
  sections: { docRelPath: string; headingPath: string[]; ordinal?: number }[];
}

export interface AcknowledgeDocSectionsResult {
  sections: number;
  stamps: number;
}

/**
 * A locator without `ordinal` whose heading path names more than one stored
 * section (bd tea-rags-mcp-lku7o): the sections it could mean, each with the
 * ordinal to retry with and its line range when the doc's edges place it.
 */
export interface AmbiguousDocSection {
  docRelPath: string;
  headingPath: string[];
  candidates: { ordinal: number; startLine?: number; endLine?: number }[];
}
