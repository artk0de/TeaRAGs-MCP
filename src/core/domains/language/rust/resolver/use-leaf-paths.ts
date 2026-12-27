/**
 * One `use` statement as the paths it names (bd tea-rags-mcp-d9z2r.1): groups
 * expanded, comments, renames and raw-identifier marks taken off. The binding
 * reader call resolution uses (`rustImportBindings`) answers another question,
 * the local names, and gives up on a whole statement it cannot read in full.
 */

import { flattenRustUseTree } from "./strategies/shared.js";

export interface RustUseLeafPath {
  /** The path's segments, `r#` removed; a glob's own `*` and a group's `self` are left out. */
  readonly segments: readonly string[];
  /** The path ends in `*`: it opens the module (or enum) the segments name. */
  readonly glob: boolean;
  /** Written with a leading `::`, so its head is a crate, never a module. */
  readonly fromCrateNames: boolean;
  /** The name the path binds in its module; `*` for a glob. */
  readonly localName: string;
}

const RUST_COMMENTS = /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
const RUST_USE_RENAME = /^([\s\S]+?)\s+as\s+(\S+)$/;
const RUST_USE_SEGMENT = /^(?:r#)?[\p{L}_][\p{L}\p{N}_]*$/u;

function rustUseLeafPathOf(leafText: string): RustUseLeafPath | undefined {
  const rename = RUST_USE_RENAME.exec(leafText.trim());
  const segments = (rename?.[1] ?? leafText).split("::").map((segment) => segment.trim());
  const fromCrateNames = segments[0] === "";
  if (fromCrateNames) segments.shift();
  const glob = segments.at(-1) === "*";
  if (glob) segments.pop();
  if (!segments.every((segment) => RUST_USE_SEGMENT.test(segment))) return undefined;
  // `a::{self as b}` names module `a`; a lone `self` names the module itself.
  if (segments.length > 1 && segments.at(-1) === "self") segments.pop();
  if (segments.length === 0) return undefined;
  const plain = segments.map((segment) => segment.replace(/^r#/, ""));
  return { segments: plain, glob, fromCrateNames, localName: glob ? "*" : (rename?.[2] ?? plain[plain.length - 1]) };
}

/** Every path `importText` (the statement without `use`) names; empty when its braces do not match. */
export function rustUseLeafPaths(importText: string): RustUseLeafPath[] {
  const leaves = flattenRustUseTree(importText.replace(RUST_COMMENTS, " "), "", false) ?? [];
  return leaves.flatMap((leaf) => rustUseLeafPathOf(leaf.path) ?? []);
}
