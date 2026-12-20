/**
 * Whether a DEAD inline path mention — a prose `path` or a scheme-less
 * `<autolink>` that resolved to nothing and is not on disk — is a broken
 * reference (bd tea-rags-mcp-ze483). Pure.
 *
 * A doc names many paths that were never meant to exist in this repository: a
 * placeholder (`src/auth/`, `docs/billing.md`), a dotted field path
 * (`workingTree.project`), a glob or a template (`<x.y.z>`, `src/**`). The
 * discriminator is HISTORY: a path someone once committed and that is gone now
 * is a reference that rotted, a path git never knew is an illustration. So a
 * dead mention is broken only when it is path-shaped, carries no placeholder
 * syntax, and one of its readings — or, for a directory, a path under it — was
 * ever tracked. History unavailable (`everTracked` absent) keeps the previous
 * verdict, broken: the rule may only drop a row it can prove is noise.
 * A markdown link is never judged here — its target is an explicit claim.
 */
import { posix } from "node:path";

import type { DocCommit } from "../../../../contracts/types/doc-history.js";
import { linkReadings } from "./link-readings.js";
import { FILE_NAME_EXTENSIONS } from "./mention-extraction.js";

/** Placeholder / glob / template syntax no real repo path in prose carries. */
const PLACEHOLDER_SYNTAX = /[*?<>{}]|\.\.\./u;

function hasFileNameExtension(target: string): boolean {
  const dot = target.lastIndexOf(".");
  return dot > 0 && FILE_NAME_EXTENSIONS.has(target.slice(dot + 1).toLowerCase());
}

/**
 * The ever-tracked predicate over one history pass (`DocHistory#lastCommitByPath`):
 * every path the history names, and every directory above one. A pass with no
 * committed path is a history that could not be read → `undefined`, so the
 * caller keeps the defensive "broken" verdict.
 */
export function everTrackedPaths(
  lastCommitByPath: ReadonlyMap<string, DocCommit>,
): ((repoRelPath: string) => boolean) | undefined {
  const tracked = new Set<string>();
  let committed = false;
  for (const [relPath, commit] of lastCommitByPath) {
    if (commit.sha !== null) committed = true;
    for (let path = relPath; path !== "." && path !== "" && !tracked.has(path); path = posix.dirname(path)) {
      tracked.add(path);
    }
  }
  return committed ? (repoRelPath) => tracked.has(repoRelPath) : undefined;
}

/**
 * `target` is the mention's path part (anchor and `:line` stripped); `raw` the
 * mention as written. `everTracked` answers whether a repo-relative path — a
 * file, or a directory some ever-tracked file lay under — appears in git
 * history; absent when history cannot be read.
 */
export function isBrokenPathMention(
  docRelPath: string,
  target: string,
  raw: string,
  everTracked: ((repoRelPath: string) => boolean) | undefined,
): boolean {
  const trimmed = target.replace(/\/+$/u, "");
  const hasDirectoryPart = trimmed.includes("/") || target.endsWith("/");
  // A bare dotted token (`workingTree.project`) has neither, so it stops here.
  if (!hasDirectoryPart && !hasFileNameExtension(trimmed)) return false;
  if (PLACEHOLDER_SYNTAX.test(raw)) return false;
  if (everTracked === undefined) return true;
  return linkReadings(docRelPath, target).some((reading) => everTracked(reading));
}
