/**
 * Mention extraction over one doc section's text (bd tea-rags-mcp-kv08a): the
 * code-looking identifiers and the links / repo paths a markdown section
 * names. Pure — ported from the kv08a.1 spike, whose script library
 * (`scripts/lib/kv08a/doc-edges-core.ts`) now imports it.
 */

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

const IDENTIFIER = "[A-Za-z_][A-Za-z0-9_]*";
/** An identifier expression: segments joined by `::`, `.` or `#`, the last may end in `?`/`!`/`=`. */
const IDENTIFIER_EXPR = new RegExp(`^(?:::)?${IDENTIFIER}(?:(?:::|\\.|#)${IDENTIFIER})*[?!]?`, "u");
export const BACKTICK_SPAN = /`([^`\n]+)`/gu;
const MARKDOWN_LINK = /!?\[[^\]\n]*\]\(([^)\s]*)(?:\s+"[^"]*")?\)/gu;
const AUTOLINK = /<([^<>\s]+)>/gu;
const WEB_URL = /\b(?:https?|ftp|mailto):[^\s)>\]]+/gu;
/** `<!-- … -->`: hidden from the rendered page, so nothing in it is a reference (bd tea-rags-mcp-ac9l0). */
export const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/gu;
/** `x@y.z` inside `<…>` is an email address, never a repo path. */
const EMAIL_ADDRESS = /^[^\s@/:]+@[^\s@/:]+\.[A-Za-z]{2,}$/u;
const HAS_FILE_EXTENSION = /\.[A-Za-z0-9]{1,8}$/u;

/**
 * `<…>` content that is HTML/JSX markup rather than an autolink: a closing tag
 * (`</summary>` → `/summary`: one leading slash, no other, no extension), a
 * self-closing tag (`<br/>` → `br/`: one trailing slash, no other) or an email
 * address (bd tea-rags-mcp-ac9l0).
 */
function isMarkupNotAutolink(raw: string): boolean {
  const slashes = raw.split("/").length - 1;
  if (raw.startsWith("/") && slashes === 1 && !HAS_FILE_EXTENSION.test(raw)) return true;
  if (raw.endsWith("/") && slashes === 1) return true;
  return EMAIL_ADDRESS.test(raw);
}
/** Prose shapes strong enough to read without backticks: `A::B`, `Camel#method`, `Camel.method`. */
const PROSE_QUALIFIED = new RegExp(
  `(?<![\\w/.:#-])(?:${IDENTIFIER}(?:::${IDENTIFIER})+|[A-Z][A-Za-z0-9_]*(?:#|\\.)[a-z_][A-Za-z0-9_]*[?!]?)(?![\\w/:#-]|\\.[A-Za-z_])`,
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
/**
 * Builtin and stdlib type names. A doc writes them as type words (a table's
 * type column, a signature) far more often than it names the one in-project
 * class that happens to share the short name (`String` →
 * `Crm::CustomFields::Types::String`), so the resolver never reaches them
 * through a unique short name (bd tea-rags-mcp-bbkic).
 */
const BUILTIN_TYPE_NAMES: ReadonlySet<string> = new Set([
  "String",
  "Integer",
  "Float",
  "Number",
  "Boolean",
  "Bool",
  "Array",
  "Hash",
  "Object",
  "Symbol",
  "Date",
  "Time",
  "DateTime",
  "Error",
  "Exception",
  "Promise",
  "Map",
  "Set",
  "Record",
  "Function",
  "Class",
  "Module",
  "Struct",
  "Nil",
  "Null",
  "Any",
  "Void",
  "Never",
  "Unknown",
  "BigInt",
  "Decimal",
  "JSON",
  "Range",
  "Proc",
]);

/** A single-segment mention that is a builtin / stdlib type word. */
export const isBuiltinTypeName = (mention: string): boolean => BUILTIN_TYPE_NAMES.has(mention);

const CAMEL = /^[A-Z][A-Za-z0-9_]*$/u;
const LOWER_CAMEL = /^[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*$/u;
const SNAKE = /^_?[a-z][a-z0-9]*(?:_[a-z0-9]+)+[?!]?$|^[a-z][a-z0-9]*[?!]$/u;

/**
 * The file extensions that make a dotted name a FILE name: `README.md`,
 * `foo.test.ts`, `Node.js` name files, never `Class.method`.
 */
export const FILE_NAME_EXTENSIONS: ReadonlySet<string> = new Set([
  "md",
  "mdx",
  "ts",
  "tsx",
  "js",
  "mjs",
  "cjs",
  "json",
  "yml",
  "yaml",
  "sh",
  "rb",
  "py",
  "rs",
  "go",
  "swift",
  "txt",
  "toml",
  "sql",
  "lock",
]);

/** A dot-joined name (no `::`/`#`) whose last segment is a {@link FILE_NAME_EXTENSIONS} entry. */
function isFileName(name: string): boolean {
  if (/::|#|\//u.test(name)) return false;
  const dot = name.lastIndexOf(".");
  return dot > 0 && FILE_NAME_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

function classify(expr: string): { mention: string; shape: SymbolMentionShape } | null {
  const name = expr.startsWith("::") ? expr.slice(2) : expr;
  if (isFileName(name)) return null;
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
export function mask(text: string, pattern: RegExp): string {
  return text.replace(pattern, (match) => " ".repeat(match.length));
}

/**
 * Identifier mentions in a section: every backticked span whose leading
 * expression is an identifier (`ClientPolicy.authorize!(…)` → `ClientPolicy.authorize!`),
 * plus prose mentions of the strongly qualified shapes only — a bare
 * capitalised word in prose is English far more often than a class.
 */
export function extractSymbolMentions(sectionText: string): SymbolMention[] {
  const found: SymbolMention[] = [];
  const text = mask(sectionText, HTML_COMMENT);
  for (const match of text.matchAll(BACKTICK_SPAN)) {
    const span = (match[1] ?? "").trim();
    const expr = IDENTIFIER_EXPR.exec(span)?.[0];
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

/** `file-name` = a slash-less file name (`SKILL.md`), resolved by its basename alone. */
export type LinkMentionForm = "markdown" | "autolink" | "path" | "file-name";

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

/** A slash-less dotted name; {@link isFileName} decides whether its extension makes it a file. */
const FILE_NAME = /(?<![\w/.:@#-])[\w@-][\w.@-]*\.[A-Za-z0-9]{1,8}(?![\w/@-]|\.[A-Za-z0-9])/gu;

function splitAnchor(raw: string): { target: string; anchor: string | null } {
  const hash = raw.indexOf("#");
  const base = hash === -1 ? raw : raw.slice(0, hash);
  const anchor = hash === -1 ? null : raw.slice(hash + 1) || null;
  const query = base.indexOf("?");
  return { target: query === -1 ? base : base.slice(0, query), anchor };
}

export function extractLinkMentions(sectionText: string): LinkMention[] {
  const found: LinkMention[] = [];
  const text = mask(sectionText, HTML_COMMENT);
  for (const match of text.matchAll(MARKDOWN_LINK)) {
    const raw = match[1] ?? "";
    found.push({ form: "markdown", ...splitAnchor(raw), raw, offset: match.index ?? 0 });
  }
  const withoutLinks = mask(text, MARKDOWN_LINK);
  for (const match of withoutLinks.matchAll(AUTOLINK)) {
    const raw = match[1] ?? "";
    // `<br>`, `<T>`: an autolink holds a URL or a path, never a bare word.
    if (!raw.includes("/") && !raw.includes(":") && !raw.includes(".")) continue;
    if (isMarkupNotAutolink(raw)) continue;
    found.push({ form: "autolink", ...splitAnchor(raw), raw, offset: match.index ?? 0 });
  }
  const proseOnly = mask(mask(withoutLinks, AUTOLINK), WEB_URL);
  for (const match of proseOnly.matchAll(REPO_PATH)) {
    const raw = match[1] ?? "";
    found.push({ form: "path", target: raw, anchor: null, raw: match[0], offset: match.index ?? 0 });
  }
  for (const match of mask(proseOnly, REPO_PATH).matchAll(FILE_NAME)) {
    const raw = match[0];
    if (!isFileName(raw)) continue;
    found.push({ form: "file-name", target: raw, anchor: null, raw, offset: match.index ?? 0 });
  }
  return found.sort((a, b) => a.offset - b.offset);
}
