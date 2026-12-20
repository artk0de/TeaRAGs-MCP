/**
 * Whether a symbol's body declares a member (bd tea-rags-mcp-n2qwk). The
 * codegraph symbol table has no row for an interface or type-alias property,
 * nor for a class field, so a doc mention `CallRef.dispatch` resolves only its
 * owner. It is a reference to that owner — not a broken one — when the owner's
 * own lines declare the member; a typo (`CallRef.dispatchh`) stays broken.
 * Pure: the text comes from the resolver's injected reader.
 */

/** A member name a mention can carry: one identifier, optionally `?` / `!` suffixed (Ruby). */
const MEMBER_NAME = /^[A-Za-z_$][\w$]*[?!]?$/u;

/** Declaration modifiers that may precede a member name at the start of its line. */
const MODIFIERS = [
  "public",
  "private",
  "protected",
  "readonly",
  "static",
  "abstract",
  "override",
  "declare",
  "async",
  "get",
  "set",
  "def",
  "pub",
  "fn",
  "func",
  "fun",
  "var",
  "let",
  "const",
  "val",
].join("|");

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/**
 * True when a line of `ownerBody` DECLARES `member`: the name opens the line
 * (after indentation and declaration modifiers) and is followed by a type
 * annotation, a parameter list, type parameters, an initializer, or the line's
 * end (`def refund`). A name that only appears in prose or as a call
 * (`this.member(...)`) is no declaration.
 */
export function declaresMember(ownerBody: string, member: string): boolean {
  if (!MEMBER_NAME.test(member) || ownerBody === "") return false;
  const name = escapeRegExp(member.replace(/[?!]$/u, ""));
  const pattern = new RegExp(`^\\s*(?:(?:${MODIFIERS})\\s+)*(?:self\\.)?${name}(?![\\w$])[?!]?\\s*(?:[:(<=]|$)`, "mu");
  return pattern.test(ownerBody);
}

/**
 * The 1-based inclusive line range `startLine`–`endLine` of `fileText`; an
 * absent end reads to the file's end, an absent start locates nothing (`""`).
 */
export function definitionBodyText(
  fileText: string,
  startLine: number | undefined,
  endLine: number | undefined,
): string {
  if (startLine === undefined) return "";
  const lines = fileText.split("\n");
  return lines.slice(Math.max(0, startLine - 1), endLine ?? lines.length).join("\n");
}

/** The member a `Owner.member` / `Owner#member` mention names after its owner, or `null` when there is none. */
export function mentionedMember(mention: string): string | null {
  const at = mention.search(/\.|#/u);
  if (at <= 0) return null;
  const member = mention.slice(at + 1);
  return MEMBER_NAME.test(member) ? member : null;
}
