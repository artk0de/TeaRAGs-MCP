/**
 * Pure parts of the kv08a.1 doc→code edge spike (bd tea-rags-mcp-kv08a.1):
 * mention extraction over a doc section's text, link-target resolution against
 * the repo's file set, symbol resolution against the codegraph symbol table,
 * the yield summary and the labelled-sample score. No I/O here — the script
 * (`scripts/kv08a-doc-edges.ts`) feeds it.
 */
import { posix } from "node:path";

// ---------------------------------------------------------------------------
// Section text
// ---------------------------------------------------------------------------

const HEADING_LINE = /^(#{1,6})\s+\S/u;
const MULTI_PART_BREADCRUMB = /^#{1,6} .* > #{1,6} /u;

/**
 * The markdown chunker prepends a breadcrumb of ANCESTOR headings to every
 * section (`MarkdownChunker#buildBreadcrumb`): `# Title > ## Section\n` when
 * there are several, `# Title\n` when there is one. Left in, an identifier in a
 * title is credited to every section of the file. Drops every multi-part
 * breadcrumb line, and a single leading heading line when the next non-blank
 * line is a deeper heading or the same heading repeated (the single-ancestor
 * breadcrumb shape).
 */
export function stripBreadcrumb(content: string): string {
  const lines = content.split("\n").filter((line) => !MULTI_PART_BREADCRUMB.test(line));
  const first = lines[0];
  const firstDepth = first === undefined ? null : HEADING_LINE.exec(first)?.[1]?.length;
  if (first !== undefined && firstDepth !== undefined && firstDepth !== null) {
    let next = 1;
    while (next < lines.length && lines[next]?.trim() === "") next++;
    const following = lines[next];
    const followingDepth = following === undefined ? undefined : HEADING_LINE.exec(following)?.[1]?.length;
    if (following === first || (followingDepth !== undefined && followingDepth > firstDepth)) {
      lines.splice(0, next);
    }
  }
  return lines.join("\n").trim();
}

/** Genre proxy: the doc's first two directories (`(root)` for a top-level file). */
export function genreOf(relativePath: string): string {
  const dirs = relativePath.split("/").slice(0, -1);
  return dirs.length === 0 ? "(root)" : dirs.slice(0, 2).join("/");
}

// ---------------------------------------------------------------------------
// Symbol mentions
// ---------------------------------------------------------------------------

export type SymbolMentionShape = "qualified" | "member" | "camel" | "lowerCamel" | "snake" | "dotted-tail";
export type SymbolMentionContext = "backtick" | "prose";

export interface SymbolMention {
  /** The name handed to resolution. */
  mention: string;
  /** The text it was read from (`actor.firm_id` for the dotted-tail `firm_id`). */
  raw: string;
  shape: SymbolMentionShape;
  context: SymbolMentionContext;
  /** Character offset of `raw` in the section text. */
  offset: number;
}

const IDENT = "[A-Za-z_][A-Za-z0-9_]*";
/** An identifier expression: segments joined by `::`, `.` or `#`, the last may end in `?`/`!`/`=`. */
const IDENT_EXPR = new RegExp(`^(?:::)?${IDENT}(?:(?:::|\\.|#)${IDENT})*[?!]?`, "u");
const BACKTICK_SPAN = /`([^`\n]+)`/gu;
const MARKDOWN_LINK = /!?\[[^\]\n]*\]\(([^)\s]*)(?:\s+"[^"]*")?\)/gu;
const AUTOLINK = /<([^<>\s]+)>/gu;
const WEB_URL = /\b(?:https?|ftp|mailto):[^\s)>\]]+/gu;
/** Prose shapes strong enough to read without backticks: `A::B`, `Camel#method`, `Camel.method`. */
const PROSE_QUALIFIED = new RegExp(
  `(?<![\\w/.:#-])(?:${IDENT}(?:::${IDENT})+|[A-Z][A-Za-z0-9_]*(?:#|\\.)[a-z_][A-Za-z0-9_]*[?!]?)(?![\\w/:#-]|\\.[A-Za-z_])`,
  "gu",
);
const LITERALS = new Set([
  "nil",
  "null",
  "true",
  "false",
  "undefined",
  "self",
  "this",
  "super",
  "None",
  "True",
  "False",
]);
const CAMEL = /^[A-Z][A-Za-z0-9_]*$/u;
const LOWER_CAMEL = /^[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*$/u;
const SNAKE = /^_?[a-z][a-z0-9]*(?:_[a-z0-9]+)+[?!]?$|^[a-z][a-z0-9]*[?!]$/u;

function classify(expr: string): { mention: string; shape: SymbolMentionShape } | null {
  const name = expr.startsWith("::") ? expr.slice(2) : expr;
  const segments = name.split(/::|\.|#/u);
  const head = segments[0] ?? "";
  if (segments.length > 1) {
    if (/^[A-Z]/u.test(head)) {
      return { mention: name, shape: name.includes("::") && !/[.#]/u.test(name) ? "qualified" : "member" };
    }
    // A lowercase receiver (`actor.firm_id`, `git.ageDays`) names no type: read the tail.
    const tail = segments[segments.length - 1] ?? "";
    const tailShape = classify(tail);
    return tailShape === null ? null : { mention: tailShape.mention, shape: "dotted-tail" };
  }
  if (name.length < 3 || LITERALS.has(name)) return null;
  if (CAMEL.test(name)) return { mention: name, shape: "camel" };
  if (LOWER_CAMEL.test(name)) return { mention: name, shape: "lowerCamel" };
  if (SNAKE.test(name)) return { mention: name, shape: "snake" };
  return null;
}

/** Replace every match with spaces so offsets of the rest stay put. */
function mask(text: string, pattern: RegExp): string {
  return text.replace(pattern, (match) => " ".repeat(match.length));
}

/**
 * Identifier mentions in a section: every backticked span whose leading
 * expression is an identifier (`ClientPolicy.authorize!(…)` → `ClientPolicy.authorize!`),
 * plus prose mentions of the strongly qualified shapes only — a bare
 * capitalised word in prose is English far more often than a class.
 */
export function extractSymbolMentions(text: string): SymbolMention[] {
  const found: SymbolMention[] = [];
  for (const match of text.matchAll(BACKTICK_SPAN)) {
    const span = (match[1] ?? "").trim();
    const expr = IDENT_EXPR.exec(span)?.[0];
    if (expr === undefined) continue;
    // `npm run build`, `a + b`: an identifier followed by more words is a command, not a name.
    const rest = span.slice(expr.length);
    if (rest !== "" && !/^(?:\(|\s*[=<>!]=|\s*$|:\d|\[)/u.test(rest) && /^\s+\S/u.test(rest)) continue;
    const verdict = classify(expr);
    if (verdict === null) continue;
    found.push({ ...verdict, raw: expr.replace(/^::/u, ""), context: "backtick", offset: (match.index ?? 0) + 1 });
  }
  let prose = mask(text, BACKTICK_SPAN);
  prose = mask(prose, MARKDOWN_LINK);
  prose = mask(prose, AUTOLINK);
  prose = mask(prose, WEB_URL);
  for (const match of prose.matchAll(PROSE_QUALIFIED)) {
    const expr = match[0];
    const verdict = classify(expr);
    if (verdict === null || verdict.shape === "dotted-tail") continue;
    found.push({ ...verdict, raw: expr, context: "prose", offset: match.index ?? 0 });
  }
  return found.sort((a, b) => a.offset - b.offset);
}

// ---------------------------------------------------------------------------
// Links and paths
// ---------------------------------------------------------------------------

export type LinkMentionForm = "markdown" | "autolink" | "path";

export interface LinkMention {
  form: LinkMentionForm;
  /** The path / URL part, anchor and query stripped; `""` for an anchor-only link. */
  target: string;
  anchor: string | null;
  raw: string;
  offset: number;
}

/** A repo path: at least one `/`, ends in a file extension or a slash. */
const REPO_PATH =
  /(?<![\w/.:@-])((?:\.{1,2}\/)*[\w@-][\w.@-]*(?:\/[\w.@-]+)+(?:\.[A-Za-z0-9]{1,8}|\/))(?::\d+(?:-\d+)?)?(?![\w/])/gu;

function splitAnchor(raw: string): { target: string; anchor: string | null } {
  const hash = raw.indexOf("#");
  const base = hash === -1 ? raw : raw.slice(0, hash);
  const anchor = hash === -1 ? null : raw.slice(hash + 1) || null;
  const query = base.indexOf("?");
  return { target: query === -1 ? base : base.slice(0, query), anchor };
}

const isWebLike = (target: string): boolean => /^[a-z][a-z0-9+.-]*:/iu.test(target) || target.startsWith("//");

export function extractLinkMentions(text: string): LinkMention[] {
  const found: LinkMention[] = [];
  for (const match of text.matchAll(MARKDOWN_LINK)) {
    const raw = match[1] ?? "";
    found.push({ form: "markdown", ...splitAnchor(raw), raw, offset: match.index ?? 0 });
  }
  const withoutLinks = mask(text, MARKDOWN_LINK);
  for (const match of withoutLinks.matchAll(AUTOLINK)) {
    const raw = match[1] ?? "";
    // `<br>`, `<T>`: an autolink holds a URL or a path, never a bare word.
    if (!raw.includes("/") && !raw.includes(":") && !raw.includes(".")) continue;
    found.push({ form: "autolink", ...splitAnchor(raw), raw, offset: match.index ?? 0 });
  }
  const proseOnly = mask(mask(withoutLinks, AUTOLINK), WEB_URL);
  for (const match of proseOnly.matchAll(REPO_PATH)) {
    const raw = match[1] ?? "";
    found.push({ form: "path", target: raw, anchor: null, raw: match[0], offset: match.index ?? 0 });
  }
  return found.sort((a, b) => a.offset - b.offset);
}

export interface RepoFileSet {
  hasFile: (relPath: string) => boolean;
  hasDir: (relPath: string) => boolean;
  /** Tracked files whose path ends in `/<suffix>`; absent = no suffix fallback. */
  filesEndingWith?: (suffix: string) => string[];
}

export type LinkTargetKind = "file" | "doc" | "dir";
/** `exact` = the literal path; `*-suffix` = an abbreviated path matched by its tail. */
export type LinkTargetMatch = "exact" | "unique-suffix" | "ambiguous-suffix";
export type LinkResolution =
  | {
      status: "resolved";
      path: string;
      targetKind: LinkTargetKind;
      anchor: string | null;
      match: LinkTargetMatch;
      candidates: number;
    }
  | { status: "external" | "anchor-only" | "dead" };

const DOC_EXTENSIONS = /\.(?:md|mdx|markdown|rst|adoc|txt)$/iu;

/** Resolve a link / path mention against the repo: the doc's directory first, then the repo root. */
export function resolveLinkTarget(
  docRelPath: string,
  link: Pick<LinkMention, "target" | "anchor">,
  files: RepoFileSet,
): LinkResolution {
  if (isWebLike(link.target)) return { status: "external" };
  if (link.target === "") return { status: "anchor-only" };
  let { target } = link;
  try {
    target = decodeURIComponent(target);
  } catch {
    // A malformed escape (`%zz`) is matched as written.
  }
  const bases = target.startsWith("/") ? [""] : [posix.dirname(docRelPath), ""];
  for (const base of bases) {
    const candidate = posix
      .normalize(posix.join(base === "." ? "" : base, target.replace(/^\/+/u, "")))
      .replace(/\/$/u, "");
    if (candidate.startsWith("..") || candidate === ".") continue;
    if (files.hasFile(candidate)) {
      return {
        status: "resolved",
        path: candidate,
        targetKind: DOC_EXTENSIONS.test(candidate) ? "doc" : "file",
        anchor: link.anchor,
        match: "exact",
        candidates: 1,
      };
    }
    if (files.hasDir(candidate)) {
      return {
        status: "resolved",
        path: candidate,
        targetKind: "dir",
        anchor: link.anchor,
        match: "exact",
        candidates: 1,
      };
    }
  }
  // An abbreviated path (`contracts/types/x.ts` for `src/core/contracts/types/x.ts`): match by its tail.
  const tail = posix
    .normalize(target)
    .replace(/^(?:\.\.?\/)+/u, "")
    .replace(/^\/+|\/$/gu, "");
  // A docs-site route (`/usage/collections`) names a page without its extension.
  const tails = /\.[A-Za-z0-9]{1,8}$/u.test(tail)
    ? [tail]
    : [tail, `${tail}.md`, `${tail}.mdx`, `${tail}/index.md`, `${tail}/README.md`];
  let hits: string[] = [];
  for (const candidate of tails) {
    if (!candidate.includes("/") || tail === "") continue;
    hits = files.filesEndingWith?.(candidate) ?? [];
    if (hits.length > 0) break;
  }
  if (hits.length === 0) return { status: "dead" };
  const [path = ""] = [...hits].sort(
    (a, b) => sharedDirDepth(docRelPath, b) - sharedDirDepth(docRelPath, a) || a.localeCompare(b),
  );
  return {
    status: "resolved",
    path,
    targetKind: DOC_EXTENSIONS.test(path) ? "doc" : "file",
    anchor: link.anchor,
    match: hits.length === 1 ? "unique-suffix" : "ambiguous-suffix",
    candidates: hits.length,
  };
}

// ---------------------------------------------------------------------------
// Symbol resolution
// ---------------------------------------------------------------------------

export interface CodegraphSymbolRow {
  symbolId: string;
  shortName: string;
  relPath: string;
  startLine: number;
  endLine: number;
}

export type SymbolEdgeResolution = "exact" | "unique-name" | "ambiguous";

export interface SymbolMentionResolution {
  resolution: SymbolEdgeResolution;
  candidates: number;
  /** The chosen candidate: the only one, else the one closest to the doc by path. */
  target: string;
  targetPath: string;
  targetLine: number;
  /** `owner` when only the owner of `Owner.member` resolved. */
  matchedPart: "full" | "owner";
  candidateSample: string[];
}

const SEPARATORS = /::|\.|#/u;

function sharedDirDepth(a: string, b: string): number {
  const left = posix.dirname(a).split("/");
  const right = posix.dirname(b).split("/");
  let depth = 0;
  while (depth < left.length && depth < right.length && left[depth] === right[depth]) depth++;
  return depth;
}

/** The codegraph symbol table, indexed for doc-mention lookup. */
export class SymbolMentionIndex {
  private readonly byId = new Map<string, CodegraphSymbolRow>();
  private readonly byShort = new Map<string, string[]>();

  constructor(rows: Iterable<CodegraphSymbolRow>) {
    for (const row of rows) {
      if (this.byId.has(row.symbolId)) continue;
      this.byId.set(row.symbolId, row);
      const ids = this.byShort.get(row.shortName);
      if (ids === undefined) this.byShort.set(row.shortName, [row.symbolId]);
      else ids.push(row.symbolId);
    }
  }

  get size(): number {
    return this.byId.size;
  }

  row(symbolId: string): CodegraphSymbolRow | undefined {
    return this.byId.get(symbolId);
  }

  resolve(mention: string, shape: SymbolMentionShape, docRelPath: string): SymbolMentionResolution | null {
    const full = this.lookup(mention, shape, docRelPath);
    if (full !== null) return { ...full, matchedPart: "full" };
    if (shape !== "member") return null;
    const owner = mention.split(/\.|#/u)[0] ?? "";
    const ownerHit = this.lookup(owner, owner.includes("::") ? "qualified" : "camel", docRelPath);
    return ownerHit === null ? null : { ...ownerHit, matchedPart: "owner" };
  }

  private lookup(
    mention: string,
    shape: SymbolMentionShape,
    docRelPath: string,
  ): Omit<SymbolMentionResolution, "matchedPart"> | null {
    const exact = this.byId.get(mention);
    if (exact !== undefined) return this.verdict("exact", [mention], docRelPath);
    const segments = mention.split(SEPARATORS);
    const last = segments[segments.length - 1] ?? mention;
    const pool = this.byShort.get(last) ?? [];
    let ids: string[];
    if (shape === "qualified" || shape === "member") {
      // Suffix match, the `.`/`#` separator read loosely (docs write `Class.method` for instance methods).
      const tail = mention.replace(/[.#]/gu, "\u0000");
      ids = pool.filter((id) => {
        const loose = id.replace(/[.#]/gu, "\u0000");
        return loose === tail || loose.endsWith(`::${tail}`) || loose.endsWith(`\u0000${tail}`);
      });
    } else {
      ids = pool;
    }
    if (ids.length === 0) return null;
    return this.verdict(ids.length === 1 ? "unique-name" : "ambiguous", ids, docRelPath);
  }

  private verdict(
    resolution: SymbolEdgeResolution,
    ids: string[],
    docRelPath: string,
  ): Omit<SymbolMentionResolution, "matchedPart"> {
    const ranked = [...ids].sort((a, b) => {
      const rowA = this.byId.get(a);
      const rowB = this.byId.get(b);
      const depth = sharedDirDepth(docRelPath, rowB?.relPath ?? "") - sharedDirDepth(docRelPath, rowA?.relPath ?? "");
      return depth || a.length - b.length || a.localeCompare(b);
    });
    const chosen = ranked[0] ?? "";
    const row = this.byId.get(chosen);
    return {
      resolution,
      candidates: ids.length,
      target: chosen,
      targetPath: row?.relPath ?? "",
      targetLine: row?.startLine ?? 0,
      candidateSample: ranked.slice(0, 5),
    };
  }
}

// ---------------------------------------------------------------------------
// Edges, yield, funnel
// ---------------------------------------------------------------------------

export type DocEdgeKind = "link" | "symbol";

export interface DocEdge {
  kind: DocEdgeKind;
  sourcePointId: string;
  sourcePath: string;
  sourceHeading: string;
  mention: string;
  targetKind: LinkTargetKind | "symbol";
  target: string;
  candidates: number;
  resolution: SymbolEdgeResolution;
  [extra: string]: unknown;
}

/** Per edge kind: how many mentions reached each outcome. */
export type DocEdgeFunnel = Record<string, Record<string, number>>;

export function bumpFunnel(funnel: DocEdgeFunnel, kind: string, outcome: string): void {
  const row = (funnel[kind] ??= { mentions: 0 });
  row.mentions = (row.mentions ?? 0) + 1;
  row[outcome] = (row[outcome] ?? 0) + 1;
}

export interface DocYieldCell {
  files: number;
  sections: number;
  filesPct: number;
  sectionsPct: number;
}

export interface DocGenreYield {
  files: number;
  filesWithEdge: number;
  filesWithCodeEdge: number;
  sections: number;
  sectionsWithEdge: number;
  sectionsWithCodeEdge: number;
}

export interface DocEdgeYieldReport {
  totals: { files: number; sections: number };
  /** ≥1 edge of any kind (doc→doc links included). */
  any: DocYieldCell;
  /** ≥1 doc→CODE edge: a symbol edge or a link to a non-doc file / directory. */
  code: DocYieldCell;
  byKind: Record<string, DocYieldCell>;
  byGenre: Record<string, DocGenreYield>;
  funnel: DocEdgeFunnel;
}

const isCodeEdge = (edge: DocEdge): boolean => edge.kind === "symbol" || edge.targetKind !== "doc";

export function summarizeDocEdgeYield(
  sections: readonly { pointId: string; relativePath: string }[],
  edges: readonly DocEdge[],
  funnel: DocEdgeFunnel,
): DocEdgeYieldReport {
  const files = new Set(sections.map((s) => s.relativePath));
  const cell = (pick: (edge: DocEdge) => boolean): DocYieldCell => {
    const hitSections = new Set<string>();
    const hitFiles = new Set<string>();
    for (const edge of edges) {
      if (!pick(edge)) continue;
      hitSections.add(edge.sourcePointId);
      hitFiles.add(edge.sourcePath);
    }
    return {
      files: hitFiles.size,
      sections: hitSections.size,
      filesPct: files.size === 0 ? 0 : hitFiles.size / files.size,
      sectionsPct: sections.length === 0 ? 0 : hitSections.size / sections.length,
    };
  };
  const byKind: Record<string, DocYieldCell> = {};
  for (const kind of new Set(edges.map((e) => e.kind))) byKind[kind] = cell((e) => e.kind === kind);

  const sectionsWithEdge = new Set(edges.map((e) => e.sourcePointId));
  const sectionsWithCode = new Set(edges.filter(isCodeEdge).map((e) => e.sourcePointId));
  const filesWithEdge = new Set(edges.map((e) => e.sourcePath));
  const filesWithCode = new Set(edges.filter(isCodeEdge).map((e) => e.sourcePath));
  const byGenre: Record<string, DocGenreYield> = {};
  const seenFiles = new Set<string>();
  for (const section of sections) {
    const genre = (byGenre[genreOf(section.relativePath)] ??= {
      files: 0,
      filesWithEdge: 0,
      filesWithCodeEdge: 0,
      sections: 0,
      sectionsWithEdge: 0,
      sectionsWithCodeEdge: 0,
    });
    genre.sections++;
    if (sectionsWithEdge.has(section.pointId)) genre.sectionsWithEdge++;
    if (sectionsWithCode.has(section.pointId)) genre.sectionsWithCodeEdge++;
    if (seenFiles.has(section.relativePath)) continue;
    seenFiles.add(section.relativePath);
    genre.files++;
    if (filesWithEdge.has(section.relativePath)) genre.filesWithEdge++;
    if (filesWithCode.has(section.relativePath)) genre.filesWithCodeEdge++;
  }
  return {
    totals: { files: files.size, sections: sections.length },
    any: cell(() => true),
    code: cell(isCodeEdge),
    byKind,
    byGenre,
    funnel,
  };
}

/** Sampling stratum: edge kind × resolution. */
export const docEdgeStratum = (edge: Pick<DocEdge, "kind" | "resolution">): string => `${edge.kind}|${edge.resolution}`;

// ---------------------------------------------------------------------------
// Score
// ---------------------------------------------------------------------------

export type DocEdgeLabel = "correct" | "wrong" | "unsure";

export interface LabelledDocEdgeRow {
  stratum: string;
  kind: string;
  resolution: string;
  label: DocEdgeLabel | null;
}

export interface DocEdgePrecisionCell {
  n: number;
  correct: number;
  wrong: number;
  unsure: number;
  /** correct / (correct + wrong). */
  precision: number;
  /** [unsure counted wrong, unsure counted correct]. */
  unsureInterval: [number, number];
}

export interface DocEdgeScore {
  labelled: number;
  overall: DocEdgePrecisionCell;
  byKind: Record<string, DocEdgePrecisionCell>;
  byStratum: Record<string, DocEdgePrecisionCell>;
  /** Precision re-weighted to the pool's stratum shares; null without a pool. */
  weighted: { precision: number; poolCoverage: number; byKind: Record<string, number> } | null;
}

export interface DocEdgePool {
  total: number;
  byStratum: Record<string, number>;
}

function precisionCell(rows: readonly LabelledDocEdgeRow[]): DocEdgePrecisionCell {
  const correct = rows.filter((r) => r.label === "correct").length;
  const wrong = rows.filter((r) => r.label === "wrong").length;
  const unsure = rows.filter((r) => r.label === "unsure").length;
  const n = correct + wrong + unsure;
  const ratio = (a: number, b: number): number => (b === 0 ? 0 : a / b);
  return {
    n,
    correct,
    wrong,
    unsure,
    precision: ratio(correct, correct + wrong),
    unsureInterval: [ratio(correct, n), ratio(correct + unsure, n)],
  };
}

function cellsBy(
  rows: readonly LabelledDocEdgeRow[],
  keyOf: (row: LabelledDocEdgeRow) => string,
): Record<string, DocEdgePrecisionCell> {
  const groups = new Map<string, LabelledDocEdgeRow[]>();
  for (const row of rows) groups.set(keyOf(row), [...(groups.get(keyOf(row)) ?? []), row]);
  return Object.fromEntries([...groups].sort(([a], [b]) => a.localeCompare(b)).map(([k, g]) => [k, precisionCell(g)]));
}

export function scoreLabelledDocEdges(rows: readonly LabelledDocEdgeRow[], pool?: DocEdgePool): DocEdgeScore {
  const labelled = rows.filter((r) => r.label !== null && r.label !== undefined);
  const byStratum = cellsBy(labelled, (r) => r.stratum);
  let weighted: DocEdgeScore["weighted"] = null;
  if (pool !== undefined) {
    const sum = (pick: (stratum: string) => boolean): { value: number; mass: number } => {
      let value = 0;
      let mass = 0;
      for (const [stratum, size] of Object.entries(pool.byStratum)) {
        const c = byStratum[stratum];
        if (!pick(stratum) || c === undefined || c.correct + c.wrong === 0) continue;
        value += size * c.precision;
        mass += size;
      }
      return { value: mass === 0 ? 0 : value / mass, mass };
    };
    const all = sum(() => true);
    const kinds = new Set(Object.keys(pool.byStratum).map((s) => s.split("|")[0] ?? ""));
    weighted = {
      precision: all.value,
      poolCoverage: pool.total === 0 ? 0 : all.mass / pool.total,
      byKind: Object.fromEntries([...kinds].map((k) => [k, sum((s) => s.startsWith(`${k}|`)).value])),
    };
  }
  return {
    labelled: labelled.length,
    overall: precisionCell(labelled),
    byKind: cellsBy(labelled, (r) => r.kind),
    byStratum,
    weighted,
  };
}

// ---------------------------------------------------------------------------
// Acceptance gates (bd tea-rags-mcp-kv08a)
// ---------------------------------------------------------------------------

/**
 * What the gates need to know about the repo beyond the edge itself. The
 * production primitive answers it from the file set; the rescore harness from
 * `git ls-files`.
 */
export interface DocReferenceContext {
  /** True when at least one code file lies under `dir` (repo-relative, no trailing slash). */
  hasCodeUnder: (dir: string) => boolean;
}

export interface DocReferenceVerdict {
  accepted: boolean;
  /** The gate that decided, `<kind>:<rule>` — the rescore groups by it. */
  rule: string;
}

/** Directory names that hold prose about the code around them, never the code itself. */
const DOC_CONTAINER_SEGMENTS = new Set(["docs", "doc", ".claude", "artifacts", "references"]);
const FIXTURE_SEGMENTS = new Set(["fixtures", "fixture", "__fixtures__", ".benchmarks", "testdata"]);
const TEST_SEGMENTS = new Set(["test", "tests", "spec", "__tests__"]);
const TEST_FILE = /\.(?:test|spec)\.[A-Za-z]+$|_(?:spec|test)\.[A-Za-z]+$|(?:^|\/)test_[^/]+\.py$/u;
const BARE_SHAPES = new Set(["camel", "lowerCamel", "snake"]);

const isUnder = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);
const segmentsOf = (path: string): string[] => path.split("/").filter(Boolean);

/**
 * The code tree a doc is embedded in: its directory cut at the first
 * doc-container segment (`app/services/billing/docs/glossary/x.md` →
 * `app/services/billing`). Null when nothing is left (a top-level `docs/`
 * tree, a root README) or no code lives under it (`plugins/x/rules/`): such a
 * doc speaks about the whole repo, not about a neighbourhood.
 */
export function docLocalityRoot(docRelPath: string, context: DocReferenceContext): string | null {
  const dirs = segmentsOf(posix.dirname(docRelPath)).filter((s) => s !== ".");
  const cut = dirs.findIndex((segment) => DOC_CONTAINER_SEGMENTS.has(segment));
  const kept = cut === -1 ? dirs : dirs.slice(0, cut);
  // A single top-level directory (`website/`, `app/`) is the repo, not a neighbourhood.
  if (kept.length < 2) return null;
  const root = kept.join("/");
  return context.hasCodeUnder(root) ? root : null;
}

const domainToken = (segment: string): string => segment.toLowerCase().replace(/[-_]/gu, "");

/**
 * A target outside the doc's locality root that still sits in the same DOMAIN:
 * past the path prefix the two share, the target's directories carry one of the
 * root's own segments (layers skipped — the root's first two segments are
 * `app/services`, `src/core`-style layer names). `app/services/billing/gateway`
 * → `app/models/billing/charge.rb` shares `billing`; a sibling fork
 * `…/gallery/dash` → `…/gallery/dash-2/x.ts` shares nothing past `gallery`.
 */
function sharesDomainSegment(root: string, targetPath: string): boolean {
  const rootSegments = segmentsOf(root);
  const targetDirs = segmentsOf(posix.dirname(targetPath));
  let common = 0;
  while (common < rootSegments.length && common < targetDirs.length && rootSegments[common] === targetDirs[common]) {
    common++;
  }
  const domain = new Set(rootSegments.slice(Math.max(common, 2)).map(domainToken));
  return targetDirs.slice(common).some((segment) => domain.has(domainToken(segment)));
}

const isFixturePath = (path: string): boolean =>
  segmentsOf(path).some((s) => FIXTURE_SEGMENTS.has(s)) || /(?:^|\/)(?:spec|test)\/dummy\//u.test(path);
const isTestPath = (path: string): boolean =>
  segmentsOf(path).some((s) => TEST_SEGMENTS.has(s)) || TEST_FILE.test(path);

/** `A::B#m` → `A::B`; `foo` → null. */
function ownerOf(symbolId: string): string | null {
  const at = Math.max(symbolId.lastIndexOf("#"), symbolId.lastIndexOf("."), symbolId.lastIndexOf("::"));
  return at <= 0 ? null : symbolId.slice(0, at);
}

const lastSegment = (name: string): string => name.split(SEPARATORS).pop() ?? name;
const normalizedName = (name: string): string => name.toLowerCase().replace(/_/gu, "");

/** `order.paid?` against `Order#paid?`: the lowercase receiver must name the owner (plural allowed). */
function receiverNamesOwner(mention: string, target: string): boolean {
  const receiver = normalizedName(mention.split(SEPARATORS)[0] ?? "");
  const owner = ownerOf(target);
  if (owner === null || receiver === "") return false;
  const ownerName = normalizedName(lastSegment(owner));
  return ownerName === receiver || `${ownerName}s` === receiver;
}

/**
 * Decide whether a doc→code edge is kept by the production primitive. Each
 * rule was cut against the labelled kv08a.1 samples (tea-rags, taxdome,
 * graphql-ruby); `research/kv08a-spike-2026-12-18/GATES.md` holds the counts.
 * Order matters: the target-path gates fire before the mention-shape gates.
 *
 * Links (doc→doc links pass untouched — they are not doc→code references):
 * - `link:fixture-target` ✗ target under a fixture / benchmark / dummy-app tree
 * - `link:resolved` ✓ exact or unique-suffix path
 * - `link:ambiguous-local` ✓ / `link:ambiguous-remote` ✗ — ambiguous suffix,
 *   kept only when the chosen file is under the doc's locality root
 *
 * Symbols:
 * - `symbol:fixture-target` ✗, `symbol:test-target` ✗ (a test doc may name tests)
 * - `symbol:local-binding` ✗ target owned by a function (`enrichRow.fileLines`)
 * - `symbol:qualified` ✓ `A::B` / `Class#m` / `Class.m` whose full name resolved
 * - `symbol:owner-only` ✓ / `symbol:owner-only-ambiguous` ✗ — only `Owner` of
 *   `Owner.member` resolved
 * - `symbol:receiver-match` ✓ / `symbol:receiver-mismatch` ✗ — `recv.member`
 *   kept only when `recv` names the target's owner
 * - `symbol:schema-vocabulary` ✗ bare snake_case without `?`/`!` (columns,
 *   tables, enum values, event and tool names)
 * - `symbol:bare-ambiguous-local` ✓ / `symbol:bare-ambiguous` ✗
 * - `symbol:bare-embedded-remote` ✗ a bare name in a doc embedded in a code
 *   tree that resolves outside that tree (doc-local / prototype identifiers)
 * - `symbol:bare` ✓ the rest: exact / unique bare names
 */
export function acceptDocReference(edge: DocEdge, context: DocReferenceContext): DocReferenceVerdict {
  const verdict = (accepted: boolean, rule: string): DocReferenceVerdict => ({
    accepted,
    rule: `${edge.kind}:${rule}`,
  });
  const targetPath = typeof edge.targetPath === "string" ? edge.targetPath : "";
  const localRoot = (): string | null => docLocalityRoot(edge.sourcePath, context);
  const targetIsLocal = (): boolean => {
    const root = localRoot();
    return root !== null && isUnder(targetPath, root);
  };

  if (edge.kind === "link") {
    if (edge.targetKind === "doc") return verdict(true, "doc-target");
    if (isFixturePath(targetPath)) return verdict(false, "fixture-target");
    if (edge.resolution !== "ambiguous") return verdict(true, "resolved");
    return targetIsLocal() ? verdict(true, "ambiguous-local") : verdict(false, "ambiguous-remote");
  }

  if (isFixturePath(targetPath)) return verdict(false, "fixture-target");
  if (isTestPath(targetPath) && !isTestPath(edge.sourcePath)) return verdict(false, "test-target");
  const shape = typeof edge.shape === "string" ? edge.shape : "";
  const owner = ownerOf(edge.target);
  if (shape !== "qualified" && shape !== "member" && owner !== null && /^[a-z_]/u.test(lastSegment(owner))) {
    return verdict(false, "local-binding");
  }
  if (shape === "qualified" || shape === "member") {
    if (edge.matchedPart !== "owner") return verdict(true, "qualified");
    return edge.resolution === "ambiguous" ? verdict(false, "owner-only-ambiguous") : verdict(true, "owner-only");
  }
  if (shape === "dotted-tail") {
    return receiverNamesOwner(edge.mention, edge.target)
      ? verdict(true, "receiver-match")
      : verdict(false, "receiver-mismatch");
  }
  if (!BARE_SHAPES.has(shape)) return verdict(true, "bare");
  if (shape === "snake" && !/[?!]$/u.test(edge.mention)) return verdict(false, "schema-vocabulary");
  if (edge.resolution === "ambiguous") {
    return targetIsLocal() ? verdict(true, "bare-ambiguous-local") : verdict(false, "bare-ambiguous");
  }
  const root = localRoot();
  if (root !== null && !targetIsLocal()) {
    return sharesDomainSegment(root, targetPath)
      ? verdict(true, "bare-embedded-domain")
      : verdict(false, "bare-embedded-remote");
  }
  return verdict(true, "bare");
}

// ---------------------------------------------------------------------------
// Rescore: the gates applied to a labelled sample and to the full edge pool
// ---------------------------------------------------------------------------

export interface DocReferenceRuleTally {
  accepted: boolean;
  /** Doc→code edges of the full pool the rule decided. */
  pool: number;
  correct: number;
  wrong: number;
  unsure: number;
}

export interface DocReferenceRescoreInput {
  labelled: readonly { edge: DocEdge; label: DocEdgeLabel | null }[];
  edges: readonly DocEdge[];
  /** Doc sections per genre (`genreOf`) — the yield denominator. */
  sections: Record<string, number>;
  context: DocReferenceContext;
}

export interface DocReferenceGenreYield {
  sections: number;
  /** Sections with ≥1 doc→code edge before / after the gates. */
  before: number;
  after: number;
}

export interface DocReferenceRescore {
  byRule: Record<string, DocReferenceRuleTally>;
  /** Labelled doc→code rows, split by the gates' verdict. */
  labelled: { kept: DocEdgePrecisionCell; dropped: DocEdgePrecisionCell };
  keptByStratum: Record<string, DocEdgePrecisionCell>;
  droppedByStratum: Record<string, DocEdgePrecisionCell>;
  pool: { codeBefore: number; codeKept: number; keptByStratum: Record<string, number> };
  /**
   * Kept precision re-weighted to the KEPT pool's stratum shares, the unsure
   * rows as an interval; coverage = share of the kept pool whose stratum has
   * kept labelled rows.
   */
  weighted: { precision: number; unsureInterval: [number, number]; coverage: number };
  yield: {
    sectionsBefore: number;
    sectionsAfter: number;
    filesBefore: number;
    filesAfter: number;
    byGenre: Record<string, DocReferenceGenreYield>;
  };
}

export function summarizeDocReferenceRescore(input: DocReferenceRescoreInput): DocReferenceRescore {
  const byRule: Record<string, DocReferenceRuleTally> = {};
  const tally = (verdict: DocReferenceVerdict): DocReferenceRuleTally =>
    (byRule[verdict.rule] ??= { accepted: verdict.accepted, pool: 0, correct: 0, wrong: 0, unsure: 0 });

  const keptPool: Record<string, number> = {};
  const before = { sections: new Set<string>(), files: new Set<string>() };
  const after = { sections: new Set<string>(), files: new Set<string>() };
  const genreSections: Record<string, { before: Set<string>; after: Set<string> }> = {};
  let codeBefore = 0;
  let codeKept = 0;
  for (const edge of input.edges) {
    if (!isCodeEdge(edge)) continue;
    codeBefore++;
    const verdict = acceptDocReference(edge, input.context);
    tally(verdict).pool++;
    const genre = (genreSections[genreOf(edge.sourcePath)] ??= { before: new Set(), after: new Set() });
    before.sections.add(edge.sourcePointId);
    before.files.add(edge.sourcePath);
    genre.before.add(edge.sourcePointId);
    if (!verdict.accepted) continue;
    codeKept++;
    keptPool[docEdgeStratum(edge)] = (keptPool[docEdgeStratum(edge)] ?? 0) + 1;
    after.sections.add(edge.sourcePointId);
    after.files.add(edge.sourcePath);
    genre.after.add(edge.sourcePointId);
  }

  const kept: LabelledDocEdgeRow[] = [];
  const dropped: LabelledDocEdgeRow[] = [];
  for (const { edge, label } of input.labelled) {
    if (label === null || !isCodeEdge(edge)) continue;
    const verdict = acceptDocReference(edge, input.context);
    tally(verdict)[label]++;
    const row: LabelledDocEdgeRow = {
      stratum: docEdgeStratum(edge),
      kind: edge.kind,
      resolution: edge.resolution,
      label,
    };
    (verdict.accepted ? kept : dropped).push(row);
  }
  const keptByStratum = cellsBy(kept, (r) => r.stratum);

  let value = 0;
  let decided = 0;
  let low = 0;
  let high = 0;
  let covered = 0;
  for (const [stratum, size] of Object.entries(keptPool)) {
    const cell = keptByStratum[stratum];
    if (cell === undefined || cell.n === 0) continue;
    covered += size;
    low += size * cell.unsureInterval[0];
    high += size * cell.unsureInterval[1];
    if (cell.correct + cell.wrong === 0) continue;
    value += size * cell.precision;
    decided += size;
  }

  const byGenre: Record<string, DocReferenceGenreYield> = {};
  for (const [genre, sections] of Object.entries(input.sections)) {
    byGenre[genre] = {
      sections,
      before: genreSections[genre]?.before.size ?? 0,
      after: genreSections[genre]?.after.size ?? 0,
    };
  }
  return {
    byRule,
    labelled: { kept: precisionCell(kept), dropped: precisionCell(dropped) },
    keptByStratum,
    droppedByStratum: cellsBy(dropped, (r) => r.stratum),
    pool: { codeBefore, codeKept, keptByStratum: keptPool },
    weighted: {
      precision: decided === 0 ? 0 : value / decided,
      unsureInterval: covered === 0 ? [0, 0] : [low / covered, high / covered],
      coverage: codeKept === 0 ? 0 : covered / codeKept,
    },
    yield: {
      sectionsBefore: before.sections.size,
      sectionsAfter: after.sections.size,
      filesBefore: before.files.size,
      filesAfter: after.files.size,
      byGenre,
    },
  };
}
