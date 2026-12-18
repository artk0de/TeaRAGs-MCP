/**
 * Mention resolution (bd tea-rags-mcp-kv08a): a link / repo-path mention
 * against the repo's file set, an identifier mention against the codegraph
 * symbol table. Pure — the caller hands in the symbol definitions
 * (`listAllSymbols()`) and the repo's file paths; ported from the kv08a.1 spike.
 */
import { posix } from "node:path";

import type { DocReferenceResolution } from "../../../../contracts/types/codegraph-storage.js";
import type { SymbolDefinition } from "../../../../contracts/types/codegraph-symbols.js";
import type { LinkMention, SymbolMentionShape } from "./mention-extraction.js";

/** Depth of the directory prefix two repo paths share. */
function sharedDirDepth(a: string, b: string): number {
  const left = posix.dirname(a).split("/");
  const right = posix.dirname(b).split("/");
  let depth = 0;
  while (depth < left.length && depth < right.length && left[depth] === right[depth]) depth++;
  return depth;
}

// ---------------------------------------------------------------------------
// Links and paths
// ---------------------------------------------------------------------------

export interface RepoFileSet {
  hasFile: (relPath: string) => boolean;
  hasDir: (relPath: string) => boolean;
  /** Tracked files whose path ends in `/<suffix>`; absent = no suffix fallback. */
  filesEndingWith?: (suffix: string) => string[];
}

/** A {@link RepoFileSet} over a list of repo-relative file paths, suffix lookup included. */
export function createRepoFileSet(relPaths: Iterable<string>): RepoFileSet {
  const files = new Set(relPaths);
  const dirs = new Set<string>();
  /** Every proper tail of ≥2 segments → the files ending in it. */
  const byTail = new Map<string, string[]>();
  for (const file of files) {
    for (let dir = posix.dirname(file); dir !== "." && !dirs.has(dir); dir = posix.dirname(dir)) dirs.add(dir);
    const segments = file.split("/");
    for (let start = 1; start <= segments.length - 2; start++) {
      const tail = segments.slice(start).join("/");
      const held = byTail.get(tail);
      if (held === undefined) byTail.set(tail, [file]);
      else held.push(file);
    }
  }
  return {
    hasFile: (p) => files.has(p),
    hasDir: (p) => dirs.has(p),
    filesEndingWith: (t) => byTail.get(t) ?? [],
  };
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
      /** Every matching file, closest to the doc first — set for an `ambiguous-suffix` match only. */
      candidatePaths?: string[];
    }
  | { status: "external" | "anchor-only" | "dead" };

const DOC_EXTENSIONS = /\.(?:md|mdx|markdown|rst|adoc|txt)$/iu;

const isWebLike = (target: string): boolean => /^[a-z][a-z0-9+.-]*:/iu.test(target) || target.startsWith("//");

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
  const ranked = [...hits].sort(
    (a, b) => sharedDirDepth(docRelPath, b) - sharedDirDepth(docRelPath, a) || a.localeCompare(b),
  );
  const [path = ""] = ranked;
  return {
    status: "resolved",
    path,
    targetKind: DOC_EXTENSIONS.test(path) ? "doc" : "file",
    anchor: link.anchor,
    ...(hits.length === 1
      ? { match: "unique-suffix" as const, candidates: 1 }
      : { match: "ambiguous-suffix" as const, candidates: hits.length, candidatePaths: ranked }),
  };
}

// ---------------------------------------------------------------------------
// Symbol resolution
// ---------------------------------------------------------------------------

/** What the mention index reads of a symbol definition. */
export type DocSymbolEntry = Pick<SymbolDefinition, "symbolId" | "shortName" | "relPath" | "startLine" | "endLine"> &
  Partial<Pick<SymbolDefinition, "isSchemaColumn">>;

export interface SymbolMentionResolution {
  resolution: DocReferenceResolution;
  candidates: number;
  /** The chosen candidate: the only one, else the one closest to the doc by path. */
  target: string;
  targetPath: string;
  targetLine: number;
  /** `owner` when only the owner of `Owner.member` resolved. */
  matchedPart: "full" | "owner";
  candidateSample: string[];
  /** The file of EVERY candidate, in the same closest-first order as `candidateSample`. */
  candidatePaths: string[];
}

const SEPARATORS = /::|\.|#/u;

/**
 * The codegraph symbol table, indexed for doc-mention lookup. A
 * schema-synthesized column accessor (`isSchemaColumn`) is left out: it has no
 * definition site in source a doc could point at.
 */
export class SymbolMentionIndex {
  private readonly byId = new Map<string, DocSymbolEntry>();
  private readonly byShort = new Map<string, string[]>();

  constructor(rows: Iterable<DocSymbolEntry>) {
    for (const row of rows) {
      if (row.isSchemaColumn === true || this.byId.has(row.symbolId)) continue;
      this.byId.set(row.symbolId, row);
      const ids = this.byShort.get(row.shortName);
      if (ids === undefined) this.byShort.set(row.shortName, [row.symbolId]);
      else ids.push(row.symbolId);
    }
  }

  get size(): number {
    return this.byId.size;
  }

  row(symbolId: string): DocSymbolEntry | undefined {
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
    resolution: DocReferenceResolution,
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
      candidatePaths: ranked.map((id) => this.byId.get(id)?.relPath ?? ""),
    };
  }
}

// ---------------------------------------------------------------------------
// Resolver
// ---------------------------------------------------------------------------

/** Everything a section's mentions are resolved and gated against. */
export interface DocReferenceResolver {
  readonly files: RepoFileSet;
  readonly symbols: SymbolMentionIndex;
  /** True when a code file — a file defining at least one symbol — lies under `dir`. */
  hasCodeUnder: (dir: string) => boolean;
}

export interface DocReferenceResolverInput {
  /** The codegraph symbol table (`listAllSymbols()`). */
  symbols: Iterable<DocSymbolEntry>;
  /** Every repo file a link may target (code and non-code); symbol files are added. */
  filePaths: Iterable<string>;
}

export function createDocReferenceResolver(input: DocReferenceResolverInput): DocReferenceResolver {
  const symbols = [...input.symbols];
  const codeFiles = new Set(symbols.filter((s) => s.isSchemaColumn !== true).map((s) => s.relPath));
  const codeDirs = new Set<string>();
  for (const file of codeFiles) {
    for (let dir = posix.dirname(file); dir !== "." && !codeDirs.has(dir); dir = posix.dirname(dir)) codeDirs.add(dir);
  }
  return {
    files: createRepoFileSet(new Set([...input.filePaths, ...codeFiles])),
    symbols: new SymbolMentionIndex(symbols),
    hasCodeUnder: (dir) => codeDirs.has(dir),
  };
}
