/**
 * What a doc's declared code binding names (bd tea-rags-mcp-ltqx3.7). Paths
 * are project-relative and exact, symbol ids are exact: an author's
 * declaration is never completed by a suffix or a short name, so an entry that
 * names nothing, or a symbol id that several files define, is broken.
 *
 *   dir | dir/            the directory
 *   dir/**                every file below, and every directory level
 *   file | file#L10-L20   the file, or the definitions covering the lines
 *   Id | file#Id          a symbol, or the one that file defines
 *
 * Every question goes through the resolver, so it is recorded as a resolution
 * key and a page re-extracts when its answer moves.
 */
import { posix } from "node:path";

import { parseLineAnchor, type DocLineRange } from "./line-anchor.js";
import type { DocReferenceResolver } from "./mention-resolution.js";

/** One target of an entry, in the terms a stored edge has. */
export interface DeclaredDocReference {
  targetSymbolId: string | null;
  targetRelPath: string;
  targetKind?: "dir";
  lineRange?: DocLineRange;
}

const SUBTREE = /^([^*]+?)\/+\*\*$/u;

/**
 * Whether `targetRelPath` came from expanding the subtree entry `mention`,
 * its root excepted. Its deletion is a membership change, not a broken entry.
 */
export function isSubtreeMember(mention: string, targetRelPath: string): boolean {
  const root = SUBTREE.exec(mention)?.[1];
  return root !== undefined && root !== targetRelPath;
}

/** The targets `entry` names; `undefined` when it names nothing, or not one thing. */
export function resolveDeclaredReference(
  entry: string,
  resolver: Pick<DocReferenceResolver, "files" | "symbols">,
): DeclaredDocReference[] | undefined {
  const { files, symbols } = resolver;
  const subtree = SUBTREE.exec(entry)?.[1];
  if (subtree !== undefined) return subtreeReferences(subtree, files.filesUnder?.(subtree) ?? []);

  if (files.hasFile(entry)) return [{ targetSymbolId: null, targetRelPath: entry }];
  const dir = entry.replace(/\/+$/u, "");
  if (dir !== "" && files.hasDir(dir)) return [{ targetSymbolId: null, targetRelPath: dir, targetKind: "dir" }];

  const definitions = symbols.definitionsWithId(entry) ?? [];
  const [only] = definitions;
  if (only !== undefined) {
    return definitions.length === 1 ? [{ targetSymbolId: only.symbolId, targetRelPath: only.relPath }] : undefined;
  }
  const hash = entry.indexOf("#");
  const file = entry.slice(0, Math.max(hash, 0));
  if (file === "" || !files.hasFile(file)) return undefined;
  const anchor = entry.slice(hash + 1);
  const lineRange = parseLineAnchor(anchor);
  if (lineRange !== undefined) return [{ targetSymbolId: null, targetRelPath: file, lineRange }];
  const definedHere = (symbols.definitionsWithId(anchor) ?? []).some((row) => row.relPath === file);
  return definedHere ? [{ targetSymbolId: anchor, targetRelPath: file }] : undefined;
}

/** A directory target per level, for what is added or removed, and a file target per file, for what changes. */
function subtreeReferences(root: string, filePaths: readonly string[]): DeclaredDocReference[] | undefined {
  if (filePaths.length === 0) return undefined;
  const dirs = new Set([root]);
  for (const file of filePaths) {
    for (let dir = posix.dirname(file); !dirs.has(dir); dir = posix.dirname(dir)) dirs.add(dir);
  }
  return [
    ...[...dirs].sort().map((dir) => ({ targetSymbolId: null, targetRelPath: dir, targetKind: "dir" as const })),
    ...[...filePaths].sort().map((file) => ({ targetSymbolId: null, targetRelPath: file })),
  ];
}
