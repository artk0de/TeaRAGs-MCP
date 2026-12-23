/**
 * Env variable names a doc section cites (bd tea-rags-mcp-rgogz): a backtick
 * span holding exactly one name (`QDRANT_URL`, `QDRANT_URL=http://…`,
 * `$QDRANT_URL`), and the assignment lines of a fenced block (`X=`,
 * `export X=`, `X:`, a JSON `"X":`).
 * A command with several words before the name, prose, and a name ending in `_`
 * (a prefix, not a name) cite none. Pure.
 */
import { posix } from "node:path";

import { BACKTICK_SPAN, HTML_COMMENT, mask } from "./mention-extraction.js";

/** An env variable's spelling — the one the read facts are collected under — minus a trailing `_`. */
const NAME = "[A-Z][A-Z0-9_]+[A-Z0-9]";
const NAME_SPAN = new RegExp(`^(${NAME})(?:=(?!=).*)?$`, "u");
/** The whole span is a shell reference: `$X`, `${X}`, `${X:-default}`. */
const SHELL_REFERENCE_SPAN = new RegExp(`^\\$(?:(${NAME})|\\{(${NAME})(?::?[-=?+][^}]*)?\\})$`, "u");
/** `X:` / `"X":` at the line's start, a list dash allowed. */
const KEY_LINE = new RegExp(`^\\s*(?:-\\s+)?(["']?)(${NAME})\\1\\s*:(?![:=])`, "u");
/** A quoted key anywhere in the line: a one-line `{ "env": { "X": "1" } }`. */
const QUOTED_KEY = new RegExp(`(["'])(${NAME})\\1\\s*:`, "gu");
/** `X=` at the line's start or after a space, so `A=1 B=2 cmd` and `docker run -e X=1` count. */
const ASSIGNMENT = new RegExp(`(?<![^\\s"'#])(${NAME})=(?!=)`, "gu");
const FENCE = /^\s*(`{3,}|~{3,})/u;
const CHANGELOG_NAME = /^(?:change[-_ ]?log|changes|history|news|releases?|release[-_ ]?notes)\b/iu;
const CHANGELOG_DIR = /^(?:change[-_]?logs?|release[-_]?notes)$/iu;

/** A record of past releases: names it cites are gone on purpose, or announced, never documented there. */
export function isChangelogDoc(docRelPath: string): boolean {
  const segments = docRelPath.split("/");
  return (
    CHANGELOG_NAME.test(posix.basename(docRelPath)) || segments.slice(0, -1).some((dir) => CHANGELOG_DIR.test(dir))
  );
}

/** The one name a backtick span spells, bare, assigned or as a shell reference. */
function spanName(span: string): string | undefined {
  const reference = SHELL_REFERENCE_SPAN.exec(span);
  return NAME_SPAN.exec(span)?.[1] ?? reference?.[1] ?? reference?.[2];
}

/** The names one line of fenced code assigns. */
function assignedNames(line: string): string[] {
  const key = KEY_LINE.exec(line)?.[2];
  return [
    ...(key === undefined ? [] : [key]),
    ...[...line.matchAll(QUOTED_KEY)].map(([, , name = ""]) => name),
    ...[...line.matchAll(ASSIGNMENT)].map(([, name = ""]) => name),
  ];
}

/**
 * The distinct env variable names a text cites, in reading order. `text` may
 * hold its fences (a whole document) or not (a `DocSection`, which carries them
 * apart as `fencedText`).
 */
export function extractEnvVariableMentions(text: string, fencedText = ""): string[] {
  const names = new Set<string>();
  let fence: string | undefined;
  for (const line of mask(text, HTML_COMMENT).split("\n")) {
    const marker = FENCE.exec(line)?.[1];
    if (fence === undefined && marker !== undefined) {
      fence = marker;
      continue;
    }
    if (fence === undefined) {
      for (const [, span = ""] of line.matchAll(BACKTICK_SPAN)) {
        const name = spanName(span.trim());
        if (name !== undefined) names.add(name);
      }
      continue;
    }
    if (marker !== undefined && marker.startsWith(fence) && line.trim() === marker) {
      fence = undefined;
      continue;
    }
    for (const name of assignedNames(line)) names.add(name);
  }
  for (const name of fencedText.split("\n").flatMap(assignedNames)) names.add(name);
  return [...names];
}

/** Every env-shaped word of a doc: a superset of what its sections can cite, however they are cut. */
export function envShapedWords(docText: string): string[] {
  return docText.match(new RegExp(`(?<![A-Za-z0-9_])${NAME}(?![A-Za-z0-9_])`, "gu")) ?? [];
}
