/**
 * The key a doc section's drift stamp names its target by (bd
 * tea-rags-mcp-ltqx3) — the `target_key` of `cg_doc_section_stamps` and
 * `cg_doc_target_hashes`.
 *
 * Format, NUL-separated like the resolution keys (`resolution-keys.ts`):
 *
 *   - symbol target: `symbol\u0000<relPath>\u0000<symbolId>` — the file the
 *     definition lives in, then its symbol id. The path rides in the key so a
 *     consumer shows the changed target's file without a symbol-table lookup,
 *     and so the same id defined in two files stays two targets.
 *   - file target:   `file\u0000<relPath>`.
 *   - directory target: `directory\u0000<relPath>` (bd tea-rags-mcp-bwilt) —
 *     the directory's direct-level membership (`directory-membership.ts`).
 *     `relPath` is never empty and carries no trailing slash.
 *   - surface target: `surface\u0000<relPath>\u0000<symbolId>` (bd
 *     tea-rags-mcp-bwilt.2) — a type-like definition's surface: its own header
 *     plus the headers of its direct members, not their bodies.
 *   - lines target: `lines\u0000<relPath>\u0000<start>-<end>` (bd
 *     tea-rags-mcp-bwilt.2) — a line-anchored link (`#L40`, `#L40-58`); a
 *     single line encodes as `40-40`. Both ends are 1-based and `end >= start`.
 *   - env target: `env\u0000<NAME>` (bd tea-rags-mcp-rgogz) — an env variable,
 *     hashed over its reads' expressions. It names no file: a variable is read
 *     from anywhere.
 *
 * `relPath` is project-relative POSIX. Stable: the key is a pure function of
 * the target. Only a lines key names a line range, and that range is the doc's
 * literal anchor, so it stays stable while the doc text is unchanged; every
 * other key keeps through a line shift.
 */

/** What a target key names. */
export type DocDriftTarget =
  | { kind: "symbol"; relPath: string; symbolId: string }
  | { kind: "file"; relPath: string }
  | { kind: "directory"; relPath: string }
  | { kind: "surface"; relPath: string; symbolId: string }
  | { kind: "lines"; relPath: string; startLine: number; endLine: number }
  | { kind: "env"; name: string };

const SEPARATOR = "\u0000";

/** Canonical decimal ends only — no leading zero — so a decoded key re-encodes to itself. */
const LINE_RANGE_PATTERN = /^([1-9]\d*)-([1-9]\d*)$/u;

function isValidLineRange(startLine: number, endLine: number): boolean {
  return Number.isInteger(startLine) && Number.isInteger(endLine) && startLine >= 1 && endLine >= startLine;
}

/** `<start>-<end>` of a lines key; `null` when it is not a valid 1-based, ordered range. */
function decodeLineRange(range: string): { startLine: number; endLine: number } | null {
  const match = LINE_RANGE_PATTERN.exec(range);
  if (!match) return null;
  const startLine = Number(match[1]);
  const endLine = Number(match[2]);
  return isValidLineRange(startLine, endLine) ? { startLine, endLine } : null;
}

/** A target that lives in one file or directory: every kind but an env variable. */
export type DocDriftPathTarget = Exclude<DocDriftTarget, { kind: "env" }>;

/**
 * The stable key of `target`. Throws on an empty or slash-terminated directory
 * path, and on a lines range below 1, inverted or fractional — caller bugs.
 */
export function encodeDocTargetKey(target: DocDriftTarget): string {
  switch (target.kind) {
    case "symbol":
      return ["symbol", target.relPath, target.symbolId].join(SEPARATOR);
    case "file":
      return ["file", target.relPath].join(SEPARATOR);
    case "directory":
      if (target.relPath === "") throw new Error("directory target key: relPath must not be empty");
      if (target.relPath.endsWith("/")) {
        throw new Error(`directory target key: relPath must not end in a trailing slash: ${target.relPath}`);
      }
      return ["directory", target.relPath].join(SEPARATOR);
    case "surface":
      return ["surface", target.relPath, target.symbolId].join(SEPARATOR);
    case "lines":
      if (!isValidLineRange(target.startLine, target.endLine)) {
        throw new Error(
          `lines target key: range must be 1-based integers with end >= start: ${target.startLine}-${target.endLine}`,
        );
      }
      return ["lines", target.relPath, `${target.startLine}-${target.endLine}`].join(SEPARATOR);
    case "env":
      return ["env", target.name].join(SEPARATOR);
  }
}

/** The target `key` names; `null` for a key this codec did not write. */
export function decodeDocTargetKey(key: string): DocDriftTarget | null {
  const parts = key.split(SEPARATOR);
  if (parts[0] === "file" && parts.length === 2 && parts[1] !== "") return { kind: "file", relPath: parts[1] };
  if (parts[0] === "env" && parts.length === 2 && parts[1] !== "") return { kind: "env", name: parts[1] };
  if (parts[0] === "directory" && parts.length === 2 && parts[1] !== "") {
    return { kind: "directory", relPath: parts[1] };
  }
  if (parts[0] === "symbol" && parts.length === 3 && parts[1] !== "" && parts[2] !== "") {
    return { kind: "symbol", relPath: parts[1], symbolId: parts[2] };
  }
  if (parts[0] === "surface" && parts.length === 3 && parts[1] !== "" && parts[2] !== "") {
    return { kind: "surface", relPath: parts[1], symbolId: parts[2] };
  }
  if (parts[0] === "lines" && parts.length === 3 && parts[1] !== "") {
    const range = decodeLineRange(parts[2]);
    return range ? { kind: "lines", relPath: parts[1], ...range } : null;
  }
  return null;
}
