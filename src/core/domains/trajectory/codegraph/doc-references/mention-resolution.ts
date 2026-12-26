/**
 * Mention resolution (bd tea-rags-mcp-kv08a): a link / repo-path mention
 * against the repo's file set, an identifier mention against the codegraph
 * symbol table. Pure — the caller hands in the symbol definitions
 * (`listAllSymbols()`) and the repo's file paths; ported from the kv08a.1 spike.
 */
import { posix } from "node:path";

import type { DocReferenceResolution } from "../../../../contracts/types/codegraph-storage.js";
import type { SymbolDefinition } from "../../../../contracts/types/codegraph-symbols.js";
import type { EnvVariableVerdict } from "./env-variable-inventory.js";
import {
  isAnchoredPath,
  isSiteRoot,
  linkReadings,
  PAGE_SUFFIXES,
  routeIndexPage,
  siteRootPages,
} from "./link-readings.js";
import { declaresMember, definitionBodyText } from "./member-declaration.js";
import { isBuiltinTypeName, type LinkMention, type SymbolMentionShape } from "./mention-extraction.js";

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
  /** Directories whose path ends in `/<suffix>`; absent = no directory suffix fallback. */
  dirsEndingWith?: (suffix: string) => string[];
  /** Files whose basename is `name`; absent = no file-name lookup. */
  filesNamed?: (name: string) => string[];
  /** Every file at any depth below a directory; absent = no subtree lookup. */
  filesUnder?: (dir: string) => string[];
}

/** Every proper tail of ≥2 segments of `path` → `path`, into `byTail`. */
function indexTails(byTail: Map<string, string[]>, path: string): void {
  const segments = path.split("/");
  for (let start = 1; start <= segments.length - 2; start++) {
    const tail = segments.slice(start).join("/");
    const held = byTail.get(tail);
    if (held === undefined) byTail.set(tail, [path]);
    else held.push(path);
  }
}

/** A {@link RepoFileSet} over a list of repo-relative file paths, suffix and file-name lookups included. */
export function createRepoFileSet(relPaths: Iterable<string>): RepoFileSet {
  const files = new Set(relPaths);
  const dirs = new Set<string>();
  const byTail = new Map<string, string[]>();
  const dirsByTail = new Map<string, string[]>();
  const byName = new Map<string, string[]>();
  for (const file of files) {
    for (let dir = posix.dirname(file); dir !== "." && !dirs.has(dir); dir = posix.dirname(dir)) {
      dirs.add(dir);
      // A directory's own last segment counts as a tail segment: `a/b/c` ends in `b/c`.
      indexTails(dirsByTail, `${dir}/`);
    }
    indexTails(byTail, file);
    const name = posix.basename(file);
    const named = byName.get(name);
    if (named === undefined) byName.set(name, [file]);
    else named.push(file);
  }
  return {
    hasFile: (p) => files.has(p),
    hasDir: (p) => dirs.has(p),
    filesEndingWith: (t) => byTail.get(t) ?? [],
    dirsEndingWith: (t) => (dirsByTail.get(`${t}/`) ?? []).map((dir) => dir.slice(0, -1)),
    filesNamed: (name) => byName.get(name) ?? [],
    filesUnder: (dir) => (dirs.has(dir) ? [...files].filter((file) => file.startsWith(`${dir}/`)) : []),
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
  /**
   * `ambiguous` = an abbreviated directory path several directories end in: no edge, not broken.
   * `outside-project` = every anchored reading escapes the project root (`../../x.ts` from a
   * top-level doc): no edge, not broken — the project cannot see the target (bd tea-rags-mcp-ac9l0).
   * `unanchored` = a missed path whose first directory exists under no ancestor of the doc
   * (`app/services/`, `CODEX_HOME/plugins/`), or a site root `/` with no index page: an example,
   * not a reference — no edge, not broken.
   */
  | { status: "external" | "anchor-only" | "dead" | "ambiguous" | "outside-project" | "unanchored" };

const DOC_EXTENSIONS = /\.(?:md|mdx|markdown|rst|adoc|txt)$/iu;
const HAS_EXTENSION = /\.[A-Za-z0-9]{1,8}$/u;

const isWebLike = (target: string): boolean => /^[a-z][a-z0-9+.-]*:/iu.test(target) || target.startsWith("//");

function decodeTarget(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    // A malformed escape (`%zz`) is matched as written.
    return target;
  }
}

/** Whether both anchored readings of a relative target climb above the project root. */
function escapesProjectRoot(docRelPath: string, target: string): boolean {
  if (target.startsWith("/")) return false;
  return [posix.dirname(docRelPath), ""].every((base) => {
    const reading = posix.normalize(posix.join(base === "." ? "" : base, target));
    return reading === ".." || reading.startsWith("../");
  });
}

/**
 * Whether a link target that missed the known files exists on disk under any
 * of its readings (a file or a directory), or — for an extensionless route —
 * as one of the pages it names: a tracked but unindexed path is not a broken
 * reference.
 */
export function linkTargetExists(
  docRelPath: string,
  target: string,
  pathExists: (repoRelPath: string) => boolean,
): boolean {
  const decoded = decodeTarget(target);
  if (isSiteRoot(decoded)) return siteRootPages(docRelPath).some((page) => pathExists(page));
  const readings = linkReadings(docRelPath, decoded);
  const suffixes = HAS_EXTENSION.test(decoded.replace(/\/$/u, "")) ? [""] : ["", ...PAGE_SUFFIXES];
  return suffixes.some((suffix) => readings.some((reading) => pathExists(`${reading}${suffix}`)));
}

/** The site root `/`: the nearest ancestor's index page, else no reference. */
function resolveSiteRoot(docRelPath: string, anchor: string | null, files: RepoFileSet): LinkResolution {
  const page = siteRootPages(docRelPath).find((candidate) => files.hasFile(candidate));
  if (page === undefined) return { status: "unanchored" };
  return { status: "resolved", path: page, targetKind: "doc", anchor, match: "exact", candidates: 1 };
}

/**
 * A slash-less file name (`SKILL.md`): resolved only when exactly one known
 * file carries that basename; anything else is `dead` — the caller never
 * reports a file name as broken.
 */
export function resolveFileNameMention(name: string, anchor: string | null, files: RepoFileSet): LinkResolution {
  const named = files.filesNamed?.(name) ?? [];
  const [path] = named;
  if (named.length !== 1 || path === undefined) return { status: "dead" };
  return {
    status: "resolved",
    path,
    targetKind: DOC_EXTENSIONS.test(path) ? "doc" : "file",
    anchor,
    match: "unique-suffix",
    candidates: 1,
  };
}

/** Resolve a link / path mention against the repo along its {@link linkReadings}: the doc's directory and ancestors, then the root. */
export function resolveLinkTarget(
  docRelPath: string,
  link: Pick<LinkMention, "target" | "anchor">,
  files: RepoFileSet,
): LinkResolution {
  if (isWebLike(link.target)) return { status: "external" };
  if (link.target === "") return { status: "anchor-only" };
  const target = decodeTarget(link.target);
  if (isSiteRoot(target)) return resolveSiteRoot(docRelPath, link.anchor, files);
  const anchored = linkReadings(docRelPath, target);
  const isRoute = target.startsWith("/") && !target.endsWith("/") && !HAS_EXTENSION.test(target);
  for (const candidate of anchored) {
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
      // A route (`/guide`) to a directory holding an index page names that page.
      const indexPage = isRoute ? routeIndexPage(candidate, files) : undefined;
      if (indexPage !== undefined) {
        return {
          status: "resolved",
          path: indexPage,
          targetKind: "doc",
          anchor: link.anchor,
          match: "exact",
          candidates: 1,
        };
      }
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
  // A docs-site route (`./data-model`, `../guide/intro`) names a page without its extension.
  if (!HAS_EXTENSION.test(target.replace(/\/$/u, ""))) {
    for (const suffix of PAGE_SUFFIXES) {
      const page = anchored.map((candidate) => `${candidate}${suffix}`).find((candidate) => files.hasFile(candidate));
      if (page !== undefined) {
        return {
          status: "resolved",
          path: page,
          targetKind: "doc",
          anchor: link.anchor,
          match: "exact",
          candidates: 1,
        };
      }
    }
  }
  // An abbreviated path (`contracts/types/x.ts` for `src/core/contracts/types/x.ts`): match by its tail.
  const tail = posix
    .normalize(target)
    .replace(/^(?:\.\.?\/)+/u, "")
    .replace(/^\/+|\/$/gu, "");
  const tails = HAS_EXTENSION.test(tail) ? [tail] : [tail, ...PAGE_SUFFIXES.map((suffix) => `${tail}${suffix}`)];
  let hits: string[] = [];
  for (const candidate of tails) {
    if (!candidate.includes("/") || tail === "") continue;
    hits = files.filesEndingWith?.(candidate) ?? [];
    if (hits.length > 0) break;
  }
  if (hits.length === 0 && tail.includes("/")) {
    // An abbreviated directory (`domains/ingest/`): a unique tail is the directory, several name none.
    const dirs = files.dirsEndingWith?.(tail) ?? [];
    const [dir] = dirs;
    if (dirs.length > 1) return { status: "ambiguous" };
    if (dir !== undefined) {
      return {
        status: "resolved",
        path: dir,
        targetKind: "dir",
        anchor: link.anchor,
        match: "unique-suffix",
        candidates: 1,
      };
    }
  }
  if (hits.length === 0) {
    if (escapesProjectRoot(docRelPath, target)) return { status: "outside-project" };
    return isAnchoredPath(docRelPath, target, files) ? { status: "dead" } : { status: "unanchored" };
  }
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
 *
 * A symbol id is unique per FILE, not per repo: `Firm` can be a Ruby model and
 * a TypeScript prototype model at once. Every lookup therefore counts
 * DEFINITIONS (one per id and file), so an id defined in two files is
 * `ambiguous` with both files as candidates, and the ambiguous locality gates
 * decide (bd tea-rags-mcp-bbkic).
 */
export class SymbolMentionIndex {
  private readonly byId = new Map<string, DocSymbolEntry[]>();
  private readonly byShort = new Map<string, DocSymbolEntry[]>();

  /**
   * `onResolutionKey` hears every table lookup a resolution makes — the
   * `id` / `short` {@link docResolutionKey}s — so a caller can record what a
   * doc's rows depend on (bd tea-rags-mcp-2ni6t).
   */
  constructor(
    rows: Iterable<DocSymbolEntry>,
    private readonly onResolutionKey?: (key: string) => void,
  ) {
    for (const row of rows) {
      if (row.isSchemaColumn === true) continue;
      const sameId = this.byId.get(row.symbolId);
      if (sameId?.some((held) => held.relPath === row.relPath)) continue;
      if (sameId === undefined) this.byId.set(row.symbolId, [row]);
      else sameId.push(row);
      const sameShort = this.byShort.get(row.shortName);
      if (sameShort === undefined) this.byShort.set(row.shortName, [row]);
      else sameShort.push(row);
    }
  }

  /** Distinct symbol ids. */
  get size(): number {
    return this.byId.size;
  }

  /** The first definition of `symbolId`. */
  row(symbolId: string): DocSymbolEntry | undefined {
    return this.byId.get(symbolId)?.[0];
  }

  /** Every definition (one per file) of exactly `symbolId`; the lookup is heard as an `id` key. */
  definitionsWithId(symbolId: string): readonly DocSymbolEntry[] | undefined {
    this.onResolutionKey?.(docResolutionKey("id", symbolId));
    return this.byId.get(symbolId);
  }

  /** Every definition whose short name is `shortName`; the lookup is heard as a `short` key. */
  definitionsWithShortName(shortName: string): readonly DocSymbolEntry[] | undefined {
    this.onResolutionKey?.(docResolutionKey("short", shortName));
    return this.byShort.get(shortName);
  }

  resolve(mention: string, shape: SymbolMentionShape, docRelPath: string): SymbolMentionResolution | null {
    const full = this.lookup(mention, shape, docRelPath);
    if (full !== null) return { ...full, matchedPart: "full" };
    if (shape !== "member") return null;
    const owner = mention.split(/\.|#/u)[0] ?? "";
    const ownerHit = this.lookup(owner, owner.includes("::") ? "qualified" : "camel", docRelPath);
    return ownerHit === null ? null : { ...ownerHit, matchedPart: "owner" };
  }

  /**
   * Whether the container of a qualified mention — the part before its last
   * `::` / `#` / `.` — is an in-project symbol, by exact qualified name or by a
   * unique short name. `Promise.all`, `ActiveRecord::QueryMethods` and the
   * placeholder `A::B` name no project container: a doc that misspells them is
   * not a broken reference to this repo.
   */
  containerResolves(mention: string): boolean {
    const name = mention.replace(/^::/u, "").replace(/[?!=]$/u, "");
    const at = Math.max(name.lastIndexOf("::"), name.lastIndexOf("#"), name.lastIndexOf("."));
    if (at <= 0) return false;
    const container = name.slice(0, at);
    if (this.definitionsWithId(container) !== undefined) return true;
    const short = container.split(SEPARATORS).pop() ?? container;
    return new Set((this.definitionsWithShortName(short) ?? []).map((row) => row.symbolId)).size === 1;
  }

  private lookup(
    mention: string,
    shape: SymbolMentionShape,
    docRelPath: string,
  ): Omit<SymbolMentionResolution, "matchedPart"> | null {
    const exact = this.definitionsWithId(mention);
    if (exact !== undefined) return this.verdict(exact.length === 1 ? "exact" : "ambiguous", exact, docRelPath);
    // A builtin type word (`String`, `Error`) resolves by its exact id or not at all.
    if (!SEPARATORS.test(mention) && isBuiltinTypeName(mention)) return null;
    const segments = mention.split(SEPARATORS);
    const last = segments[segments.length - 1] ?? mention;
    const pool = this.definitionsWithShortName(last) ?? [];
    let entries: readonly DocSymbolEntry[];
    if (shape === "qualified" || shape === "member") {
      // Suffix match, the `.`/`#` separator read loosely (docs write `Class.method` for instance methods).
      const tail = mention.replace(/[.#]/gu, "\u0000");
      entries = pool.filter(({ symbolId }) => {
        const loose = symbolId.replace(/[.#]/gu, "\u0000");
        return loose === tail || loose.endsWith(`::${tail}`) || loose.endsWith(`\u0000${tail}`);
      });
    } else {
      entries = pool;
    }
    if (entries.length === 0) return null;
    return this.verdict(entries.length === 1 ? "unique-name" : "ambiguous", entries, docRelPath);
  }

  private verdict(
    resolution: DocReferenceResolution,
    entries: readonly DocSymbolEntry[],
    docRelPath: string,
  ): Omit<SymbolMentionResolution, "matchedPart"> {
    const ranked = [...entries].sort((a, b) => {
      const depth = sharedDirDepth(docRelPath, b.relPath) - sharedDirDepth(docRelPath, a.relPath);
      return (
        depth ||
        a.symbolId.length - b.symbolId.length ||
        a.symbolId.localeCompare(b.symbolId) ||
        a.relPath.localeCompare(b.relPath)
      );
    });
    const chosen = ranked[0];
    return {
      resolution,
      candidates: entries.length,
      target: chosen?.symbolId ?? "",
      targetPath: chosen?.relPath ?? "",
      targetLine: chosen?.startLine ?? 0,
      candidateSample: ranked.slice(0, 5).map((entry) => entry.symbolId),
      candidatePaths: ranked.map((entry) => entry.relPath),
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
  /** Whether a repo-relative path (file or directory) exists on disk; absent = a missed path is broken. */
  pathExists?: (repoRelPath: string) => boolean;
  /**
   * Whether the definition of `ownerSymbolId` in `ownerRelPath` declares
   * `member` in its own lines (bd tea-rags-mcp-n2qwk) — an interface or type
   * property and a class field have no symbol row, so `Owner.member` resolves
   * only its owner. Heard as a `member` key. Absent without a file reader.
   */
  declaresMember?: (ownerSymbolId: string, ownerRelPath: string, member: string) => boolean;
  /**
   * Whether git history ever tracked a repo-relative path — a file, or a
   * directory some tracked file lay under (bd tea-rags-mcp-ze483). Heard as a
   * `tracked` key. Absent when history is unavailable: a dead inline path then
   * stays broken.
   */
  everTracked?: (repoRelPath: string) => boolean;
  /**
   * What a documented env variable name resolves to (bd tea-rags-mcp-rgogz).
   * Heard as an `env` key. Absent → env names are no reference.
   */
  envVerdict?: (name: string) => EnvVariableVerdict;
  /**
   * Told of a doc that declares it describes no code (bd
   * tea-rags-mcp-ltqx3.7). Heard as a `codeFree` key, which is how the
   * declaration is stored with the doc's rows. Absent → not recorded.
   */
  noteCodeFree?: (docRelPath: string) => void;
}

export interface DocReferenceResolverInput {
  /** The codegraph symbol table (`listAllSymbols()`). */
  symbols: Iterable<DocSymbolEntry>;
  /** Every repo file a link may target (code and non-code); symbol files are added. */
  filePaths: Iterable<string>;
  /**
   * The repo's on-disk existence check, for paths outside the indexed file set
   * (unindexed scripts, harness data, `coverage/`). Absent → every path that
   * misses `filePaths` is broken.
   */
  pathExists?: (repoRelPath: string) => boolean;
  /**
   * Hears every lookup the resolver answers from the symbol table or the file
   * set, as a {@link docResolutionKey} (bd tea-rags-mcp-2ni6t). `pathExists`
   * is the disk, not graph state, and is never heard.
   */
  /**
   * One code file's text (bd tea-rags-mcp-n2qwk), the builder's injected
   * reader. Given, the resolver answers {@link DocReferenceResolver.declaresMember};
   * absent, a member with no symbol row of its own stays broken, as before.
   */
  readFile?: (relPath: string) => string | undefined;
  /**
   * The ever-tracked path set of git history (bd tea-rags-mcp-ze483), built
   * once per doc build. Given, the resolver answers
   * {@link DocReferenceResolver.everTracked}; absent, every dead inline path
   * stays broken, as before.
   */
  everTracked?: (repoRelPath: string) => boolean;
  /** {@link DocReferenceResolver.envVerdict}; absent, env names are no reference. */
  envVerdict?: (name: string) => EnvVariableVerdict;
  onResolutionKey?: (key: string) => void;
}

/**
 * The lookups a doc resolution reads, one kind per question asked of the graph
 * state (bd tea-rags-mcp-2ni6t): symbol definitions by exact id or short name,
 * file / directory existence, the files or directories a path tail ends,
 * the files carrying a basename, whether code lies under a directory, and
 * whether an owner's body declares a member (`member`, argument
 * `<owner id> NUL <owner file> NUL <member>`, bd tea-rags-mcp-n2qwk).
 */
export type DocResolutionKeyKind =
  | "id"
  | "short"
  | "file"
  | "dir"
  | "tail"
  | "dirTail"
  | "name"
  | "code"
  | "member"
  | "tracked"
  | "env"
  | "tree"
  | "codeFree";

/** A lookup's key: its kind and argument, NUL-separated. */
export function docResolutionKey(kind: DocResolutionKeyKind, argument: string): string {
  return `${kind}\u0000${argument}`;
}

/** `lookup`, heard as `kind` keys before it answers. */
function heardLookup<T>(
  hear: (key: string) => void,
  kind: DocResolutionKeyKind,
  lookup: (argument: string) => T,
): (argument: string) => T {
  return (argument) => {
    hear(docResolutionKey(kind, argument));
    return lookup(argument);
  };
}

/** `files`, with each lookup heard as its key. */
function keyedRepoFileSet(files: RepoFileSet, hear: (key: string) => void): RepoFileSet {
  const { filesEndingWith, dirsEndingWith, filesNamed, filesUnder } = files;
  return {
    hasFile: heardLookup(hear, "file", files.hasFile),
    hasDir: heardLookup(hear, "dir", files.hasDir),
    ...(filesEndingWith ? { filesEndingWith: heardLookup(hear, "tail", filesEndingWith) } : {}),
    ...(dirsEndingWith ? { dirsEndingWith: heardLookup(hear, "dirTail", dirsEndingWith) } : {}),
    ...(filesNamed ? { filesNamed: heardLookup(hear, "name", filesNamed) } : {}),
    ...(filesUnder ? { filesUnder: heardLookup(hear, "tree", filesUnder) } : {}),
  };
}

/** A `member` key's argument: owner id, owner file and member, NUL-separated. */
export function memberKeyArgument(ownerSymbolId: string, ownerRelPath: string, member: string): string {
  return [ownerSymbolId, ownerRelPath, member].join("\u0000");
}

/**
 * `declaresMember` over the symbol table's definition ranges and the injected
 * reader, each file read once per resolver. An owner with no definition in
 * that file, or a file that cannot be read, declares nothing.
 */
function memberDeclarationLookup(
  symbols: readonly DocSymbolEntry[],
  readFile: (relPath: string) => string | undefined,
): (ownerSymbolId: string, ownerRelPath: string, member: string) => boolean {
  const texts = new Map<string, string | undefined>();
  const textOf = (relPath: string): string | undefined => {
    if (!texts.has(relPath)) texts.set(relPath, readFile(relPath));
    return texts.get(relPath);
  };
  let definitions: Map<string, DocSymbolEntry> | undefined;
  return (ownerSymbolId, ownerRelPath, member) => {
    if (definitions === undefined) {
      definitions = new Map();
      for (const row of symbols) {
        const key = memberKeyArgument(row.symbolId, row.relPath, "");
        if (row.isSchemaColumn !== true && !definitions.has(key)) definitions.set(key, row);
      }
    }
    const owner = definitions.get(memberKeyArgument(ownerSymbolId, ownerRelPath, ""));
    const text = owner === undefined ? undefined : textOf(ownerRelPath);
    if (owner === undefined || text === undefined) return false;
    return declaresMember(definitionBodyText(text, owner.startLine, owner.endLine), member);
  };
}

export function createDocReferenceResolver(input: DocReferenceResolverInput): DocReferenceResolver {
  const symbols = [...input.symbols];
  const codeFiles = new Set(symbols.filter((s) => s.isSchemaColumn !== true).map((s) => s.relPath));
  const codeDirs = new Set<string>();
  for (const file of codeFiles) {
    for (let dir = posix.dirname(file); dir !== "." && !codeDirs.has(dir); dir = posix.dirname(dir)) codeDirs.add(dir);
  }
  const files = createRepoFileSet(new Set([...input.filePaths, ...codeFiles]));
  const hear = input.onResolutionKey;
  const hasCodeUnder = (dir: string): boolean => codeDirs.has(dir);
  const declares = input.readFile ? memberDeclarationLookup(symbols, input.readFile) : undefined;
  return {
    files: hear ? keyedRepoFileSet(files, hear) : files,
    symbols: new SymbolMentionIndex(symbols, hear),
    hasCodeUnder: hear ? heardLookup(hear, "code", hasCodeUnder) : hasCodeUnder,
    ...(hear ? { noteCodeFree: heardLookup(hear, "codeFree", () => undefined) } : {}),
    ...(input.pathExists ? { pathExists: input.pathExists } : {}),
    ...(input.everTracked
      ? { everTracked: hear ? heardLookup(hear, "tracked", input.everTracked) : input.everTracked }
      : {}),
    ...(input.envVerdict ? { envVerdict: hear ? heardLookup(hear, "env", input.envVerdict) : input.envVerdict } : {}),
    ...(declares
      ? {
          declaresMember: (ownerSymbolId: string, ownerRelPath: string, member: string): boolean => {
            hear?.(docResolutionKey("member", memberKeyArgument(ownerSymbolId, ownerRelPath, member)));
            return declares(ownerSymbolId, ownerRelPath, member);
          },
        }
      : {}),
  };
}
