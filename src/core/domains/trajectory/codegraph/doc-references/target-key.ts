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
 *
 * `relPath` is project-relative POSIX. Stable: the key is a pure function of
 * the target, never of a line range, so a line shift keeps every key.
 */

/** What a target key names. */
export type DocDriftTarget =
  | { kind: "symbol"; relPath: string; symbolId: string }
  | { kind: "file"; relPath: string }
  | { kind: "directory"; relPath: string };

const SEPARATOR = "\u0000";

/** The stable key of `target`. Throws on an empty or slash-terminated directory path — a caller bug. */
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
  }
}

/** The target `key` names; `null` for a key this codec did not write. */
export function decodeDocTargetKey(key: string): DocDriftTarget | null {
  const parts = key.split(SEPARATOR);
  if (parts[0] === "file" && parts.length === 2 && parts[1] !== "") return { kind: "file", relPath: parts[1] };
  if (parts[0] === "directory" && parts.length === 2 && parts[1] !== "") {
    return { kind: "directory", relPath: parts[1] };
  }
  if (parts[0] === "symbol" && parts.length === 3 && parts[1] !== "" && parts[2] !== "") {
    return { kind: "symbol", relPath: parts[1], symbolId: parts[2] };
  }
  return null;
}
