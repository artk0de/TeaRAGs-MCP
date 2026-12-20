/**
 * Member surface (bd tea-rags-mcp-bwilt.2): what a doc section citing a type —
 * a class, interface, enum, type alias or module — is stamped against.
 *
 * The surface of a definition D is D's own text with the range of each DIRECT
 * member row replaced by that member's header, plus the headers of direct
 * members outside D's range in the same file (a Rust `impl`, a Ruby reopen).
 * Snapshot lines:
 *
 *   m\u0000<memberKey>\u0000<header>   each direct member
 *   r\u0000<n>\u0000<line>             each residual surface line, n = its order
 *
 * The hash is a sha256 over those lines sorted by UTF-16 code unit. A member
 * body edit does not move it; a header, the member set, a field or a property
 * line does. A member in another file is never part of the surface.
 *
 * A direct member whose row records `visibility: "private"` (bd
 * tea-rags-mcp-lfj89) has no `m` line, and its range is still cut from the
 * residual together with the comment block directly above it, so its header,
 * body and doc comment never reach the hash: no outside reader can
 * depend on it. Protected and public members stay. Which declarations read as
 * private is the walker's (`SymbolDefinition.visibility`); a row with no
 * recorded visibility is kept.
 * Limitation: a Go receiver method in another file of the package is excluded.
 *
 * No walker records where a body starts, so the header is lexed from the
 * member's text (`memberHeader`). Pure: the caller hands in the symbol rows
 * and the file reader.
 */
import type { SymbolDefinition, SymbolDefinitionKind } from "../../../../contracts/types/codegraph.js";
import { fileContentHash } from "../../../../primitives/ids/index.js";
import { SCOPE_SEPARATORS } from "./directory-membership.js";

/** What a member surface index is built from. */
export interface MemberSurfaceInput {
  /** All rows of the file(s) concerned. */
  definitions: readonly SymbolDefinition[];
  readFile: (relPath: string) => string | undefined;
  /**
   * The revision-11 recipe: private members keep their `m` line. Only the
   * stamp migration reads it, to tell a stamp that was clean under that recipe.
   */
  includesPrivateMembers?: boolean;
}

type SurfaceLineRange = { startLine: number; endLine: number };

interface MemberSurfaceLayout {
  lines: string[];
  /** `undefined` when a type definition carries no lines (hashed as its whole file). */
  ranges: SurfaceLineRange[] | undefined;
}

/** A lexed member header and how many source lines it spans. */
interface LexedMemberHeader {
  text: string;
  lineCount: number;
}

const SEPARATOR = "\u0000";

/** Kinds whose mention drifts on the member surface rather than the body. */
const SURFACE_KINDS: ReadonlySet<SymbolDefinitionKind> = new Set([
  "class",
  "interface",
  "enum",
  "type_alias",
  "module",
]);

/** A header running past this many lines is replaced by the whole member text. */
const HEADER_LINE_CAP = 40;

/** What may join a type's fqName to a member's name in a symbolId: the method forms plus the scope separators. */
const MEMBER_ID_SEPARATORS = ["#", ...SCOPE_SEPARATORS] as const;

/** Languages whose header ends at a depth-0 line end (or Python's `:`) instead of a body brace. */
const LINE_HEADER_LANGUAGES: ReadonlySet<string> = new Set(["python", "ruby", "elixir"]);

/** The extensions whose language changes the lexing; every other file lexes as a brace language. */
const HEADER_LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  py: "python",
  pyi: "python",
  rb: "ruby",
  rake: "ruby",
  ex: "elixir",
  exs: "elixir",
  rs: "rust",
};

const OPENERS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set([")", "]", "}"]);
const RUST_CHAR_LITERAL = /^'(?:\\.|\\u\{[0-9a-fA-F]+\}|[^\\'\n])'/u;

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

function headerLanguageOf(relPath: string): string {
  const dot = relPath.lastIndexOf(".");
  return dot === -1 ? "" : (HEADER_LANGUAGE_BY_EXTENSION[relPath.slice(dot + 1).toLowerCase()] ?? "");
}

/**
 * Walks `text` outside string and char literals and comments, calling `visit`
 * with each code character and the bracket depth BEFORE it; `visit` returning
 * true stops the walk. `<`/`>` is never tracked: `=>` and comparisons break it.
 */
function scanCode(
  text: string,
  language: string,
  visit: (index: number, char: string, depth: number) => boolean,
): void {
  const hashComments = LINE_HEADER_LANGUAGES.has(language);
  const stack: string[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    if (hashComments && char === "#") {
      index = endOfLine(text, index);
      continue;
    }
    if (!hashComments && char === "/" && next === "/") {
      index = endOfLine(text, index);
      continue;
    }
    if (!hashComments && char === "/" && next === "*") {
      const close = text.indexOf("*/", index + 2);
      index = close === -1 ? text.length : close + 2;
      continue;
    }
    if (char === "'" && language === "rust") {
      const literal = RUST_CHAR_LITERAL.exec(text.slice(index));
      if (literal === null) {
        if (visit(index, char, stack.length)) return;
        index += 1;
      } else index += literal[0].length;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      index = endOfString(text, index, char);
      continue;
    }
    if (visit(index, char, stack.length)) return;
    if (OPENERS[char] !== undefined) stack.push(OPENERS[char]);
    else if (CLOSERS.has(char) && stack.length > 0) stack.pop();
    index += 1;
  }
}

function endOfLine(text: string, index: number): number {
  const newline = text.indexOf("\n", index);
  return newline === -1 ? text.length : newline;
}

function endOfString(text: string, open: number, quote: string): number {
  let index = open + 1;
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") index += 2;
    else if (char === quote) return index + 1;
    else if (char === "\n" && quote !== "`") return index;
    else index += 1;
  }
  return text.length;
}

/** Whether the `(` at `index` is a decorator call (`@Input(`), not a parameter list. */
function isDecoratorParen(text: string, index: number): boolean {
  let start = index;
  while (start > 0 && /[\w.$]/u.test(text[start - 1])) start -= 1;
  return start < index && text[start - 1] === "@";
}

/**
 * Brace languages: the body is the LAST top-level `{…}` group, the one whose
 * `}` closes the member; failing that, a depth-0 `=` / `=>` after the
 * parameter list's `)` opens an expression body. Returns the header's end.
 */
function braceHeaderEnd(text: string, language: string): number | undefined {
  let groupOpen = -1;
  let lastGroup: { open: number; close: number } | undefined;
  let paramsClosed = false;
  let paramsOpen = false;
  let opener: number | undefined;
  scanCode(text, language, (index, char, depth) => {
    if (char === "{" && depth === 0) groupOpen = index;
    else if (char === "}" && depth === 1 && groupOpen !== -1) lastGroup = { open: groupOpen, close: index };
    else if (char === "(" && depth === 0 && !paramsClosed && !isDecoratorParen(text, index)) paramsOpen = true;
    else if (char === ")" && depth === 1 && paramsOpen && !paramsClosed) paramsClosed = true;
    else if (char === "=" && depth === 0 && paramsClosed && opener === undefined && opensExpressionBody(text, index)) {
      opener = index;
    }
    return false;
  });
  if (lastGroup !== undefined && /^[\s;,]*$/u.test(text.slice(lastGroup.close + 1))) {
    // `foo(): { a: number };` — a brace group right after `:` is a type, not a body.
    if (!text.slice(0, lastGroup.open).trimEnd().endsWith(":")) return lastGroup.open;
  }
  return opener;
}

/** An `=` that is an assignment or `=>`, not part of `==`, `!=`, `<=`, `>=`. */
function opensExpressionBody(text: string, index: number): boolean {
  const before = text[index - 1];
  const after = text[index + 1];
  if (before === "=" || before === "!" || before === "<" || before === ">") return false;
  return after !== "=";
}

/**
 * Indentation and `end`-delimited languages: the header runs to the first
 * depth-0 line end — or Python's `:`, or a Ruby `;` — after any leading
 * decorator lines. A Ruby name (`def x=(v)`, `def []=(k, v)`) stays intact
 * because `=` opens nothing here.
 */
function lineHeaderEnd(text: string, language: string): number | undefined {
  let end: number | undefined;
  let lineStart = 0;
  scanCode(text, language, (index, char, depth) => {
    if (depth > 0) return false;
    if ((char === ":" && language === "python" && text[index + 1] !== "=") || (char === ";" && language === "ruby")) {
      end = index;
      return true;
    }
    if (char !== "\n") return false;
    if (text.slice(lineStart, index).trim().startsWith("@")) {
      lineStart = index + 1;
      return false;
    }
    end = index;
    return true;
  });
  return end;
}

function lexMemberHeader(memberText: string, language: string): LexedMemberHeader {
  const wholeText = { text: collapseWhitespace(memberText), lineCount: memberText.split("\n").length };
  const end = LINE_HEADER_LANGUAGES.has(language)
    ? lineHeaderEnd(memberText, language)
    : braceHeaderEnd(memberText, language);
  if (end === undefined) return wholeText;
  const header = memberText.slice(0, end);
  const lineCount = header.trimEnd().split("\n").length;
  return lineCount > HEADER_LINE_CAP ? wholeText : { text: collapseWhitespace(header), lineCount };
}

/** The header of a member's text, whitespace runs collapsed; the whole text when it has no body or runs past the cap. */
export function memberHeader(memberText: string, language: string): string {
  return lexMemberHeader(memberText, language).text;
}

/** The member surface hash of a snapshot's lines. */
export function memberSurfaceHash(lines: readonly string[]): string {
  return fileContentHash(lines.join("\n"));
}

/** Whether a mention of a definition of `kind` drifts on its member surface; an unknown kind never does. */
export function isMemberSurfaceKind(kind: SymbolDefinitionKind | undefined): boolean {
  return kind !== undefined && SURFACE_KINDS.has(kind);
}

function isSurfaceKind(def: SymbolDefinition): boolean {
  return isMemberSurfaceKind(def.symbolKind);
}

/**
 * Exact scope equality, never a prefix: a nested type's members belong to the
 * nested type. A scope-less row is a member when its symbolId is `fqName`, one
 * separator and a tail holding none — the walker encodes a Go receiver there.
 */
function isDirectMember(def: SymbolDefinition, fqName: string): boolean {
  if (def.scope.length > 0) return SCOPE_SEPARATORS.some((separator) => def.scope.join(separator) === fqName);
  return MEMBER_ID_SEPARATORS.some((separator) => {
    if (!def.symbolId.startsWith(fqName + separator)) return false;
    const tail = def.symbolId.slice(fqName.length + separator.length);
    return tail !== "" && MEMBER_ID_SEPARATORS.every((other) => !tail.includes(other));
  });
}

/** A source line holding only a comment: `#` in the line-header languages, `//`, `/*` or a `*` continuation elsewhere. */
function isCommentLine(line: string, language: string): boolean {
  const trimmed = line.trimStart();
  if (LINE_HEADER_LANGUAGES.has(language)) return trimmed.startsWith("#");
  return trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*");
}

/** A member the surface leaves out: its walker recorded it private (bd tea-rags-mcp-lfj89). */
function isPrivateMember(def: SymbolDefinition): boolean {
  return def.visibility === "private";
}

function byStartLine(a: SymbolDefinition, b: SymbolDefinition): number {
  return (a.startLine ?? Number.MAX_SAFE_INTEGER) - (b.startLine ?? Number.MAX_SAFE_INTEGER);
}

/** Sorted line numbers coalesced into inclusive ranges. */
function coalesceLines(lineNumbers: Iterable<number>): SurfaceLineRange[] {
  const ranges: SurfaceLineRange[] = [];
  for (const line of [...new Set(lineNumbers)].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last !== undefined && line === last.endLine + 1) last.endLine = line;
    else ranges.push({ startLine: line, endLine: line });
  }
  return ranges;
}

/** One pass over the rows grouped per file, then a surface per type definition on demand. */
export class MemberSurfaceIndex {
  private readonly definitionsByFile = new Map<string, SymbolDefinition[]>();
  private readonly layouts = new Map<string, MemberSurfaceLayout | undefined>();

  constructor(private readonly input: MemberSurfaceInput) {
    for (const def of input.definitions) {
      if (def.isSchemaColumn === true) continue;
      const defs = this.definitionsByFile.get(def.relPath);
      if (defs === undefined) this.definitionsByFile.set(def.relPath, [def]);
      else defs.push(def);
    }
  }

  /** Sorted snapshot lines of the surface of (relPath, symbolId); undefined when no type-kind definition exists. */
  linesOf(relPath: string, symbolId: string): string[] | undefined {
    return this.layoutOf(relPath, symbolId)?.lines;
  }

  /** Blame ranges of the surface (definition header + residual + member headers), spec §7. */
  rangesOf(relPath: string, symbolId: string): SurfaceLineRange[] | undefined {
    return this.layoutOf(relPath, symbolId)?.ranges;
  }

  private layoutOf(relPath: string, symbolId: string): MemberSurfaceLayout | undefined {
    const cacheKey = [relPath, symbolId].join(SEPARATOR);
    if (!this.layouts.has(cacheKey)) this.layouts.set(cacheKey, this.buildLayout(relPath, symbolId));
    return this.layouts.get(cacheKey);
  }

  private buildLayout(relPath: string, symbolId: string): MemberSurfaceLayout | undefined {
    const defs = this.definitionsByFile.get(relPath) ?? [];
    const types = defs.filter((def) => def.symbolId === symbolId && isSurfaceKind(def)).sort(byStartLine);
    if (types.length === 0) return undefined;
    const text = this.input.readFile(relPath);
    if (text === undefined) return undefined;
    const fileLines = text.split("\n");
    const { fqName } = types[0];
    const members = defs.filter((def) => !types.includes(def) && isDirectMember(def, fqName)).sort(byStartLine);
    const language = headerLanguageOf(relPath);

    const replaced = new Set<number>();
    for (const member of members) {
      const { startLine, endLine } = member;
      if (startLine === undefined || endLine === undefined) continue;
      // A member sharing the type's first line (an implicit constructor, a
      // one-line class) leaves those lines in the residual text.
      const container = types.find(
        (type) =>
          type.startLine !== undefined &&
          type.endLine !== undefined &&
          startLine > type.startLine &&
          endLine <= type.endLine,
      );
      if (container?.startLine === undefined) continue;
      for (let line = startLine; line <= endLine; line++) replaced.add(line);
      if (this.input.includesPrivateMembers === true || !isPrivateMember(member)) continue;
      // A private member's own comment block, directly above it, leaves with it.
      for (let line = startLine - 1; line > container.startLine; line--) {
        if (replaced.has(line) || !isCommentLine(fileLines[line - 1] ?? "", language)) break;
        replaced.add(line);
      }
    }

    const lines: string[] = [];
    const blamed: number[] = [];
    let ranged = true;
    let order = 0;
    for (const type of types) {
      const first = type.startLine ?? 1;
      const last = type.endLine ?? fileLines.length;
      if (type.startLine === undefined || type.endLine === undefined) ranged = false;
      for (let line = first; line <= last; line++) {
        if (replaced.has(line)) continue;
        const normalized = collapseWhitespace(fileLines[line - 1] ?? "");
        if (normalized === "") continue;
        lines.push(["r", String(order++), normalized].join(SEPARATOR));
        blamed.push(line);
      }
    }

    const seenKeys = new Map<string, number>();
    const surfaceMembers =
      this.input.includesPrivateMembers === true ? members : members.filter((member) => !isPrivateMember(member));
    for (const member of surfaceMembers) {
      const tail = member.symbolId.startsWith(fqName) ? member.symbolId.slice(fqName.length) : member.symbolId;
      const seen = (seenKeys.get(tail) ?? 0) + 1;
      seenKeys.set(tail, seen);
      const memberKey = seen === 1 ? tail : `${tail}~${seen}`;
      const { startLine, endLine } = member;
      if (startLine === undefined || endLine === undefined) {
        lines.push(["m", memberKey, ""].join(SEPARATOR));
        continue;
      }
      const header = lexMemberHeader(fileLines.slice(startLine - 1, endLine).join("\n"), language);
      lines.push(["m", memberKey, header.text].join(SEPARATOR));
      for (let line = startLine; line < startLine + header.lineCount; line++) blamed.push(line);
    }

    return { lines: lines.sort(compareCodeUnits), ranges: ranged ? coalesceLines(blamed) : undefined };
  }
}
