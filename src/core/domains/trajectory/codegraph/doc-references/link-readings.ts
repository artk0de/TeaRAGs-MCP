/**
 * Where a doc's link target may live: the repo paths a target is read as, the
 * pages a docs-site route names, and whether an unresolved path is anchored in
 * the doc's tree at all. Pure — the questions about the file set go through the
 * {@link RepoPathLookup} the caller hands in, so a resolver's key recorder hears
 * every one of them (bd tea-rags-mcp-2ni6t).
 */
import { posix } from "node:path";

/** The file-set questions a reading asks; a `RepoFileSet` answers them. */
export interface RepoPathLookup {
  hasFile: (relPath: string) => boolean;
  hasDir: (relPath: string) => boolean;
}

/** What a docs-site route (`./data-model`, `/usage/collections`) may name on disk. */
export const PAGE_SUFFIXES = [".md", ".mdx", "/index.md", "/index.mdx", "/README.md"];
/** What the site root `/` may name in a directory. */
const ROOT_PAGES = ["index.md", "index.mdx", "README.md"];

/** The doc's directory, each of its ancestors nearest first, then the repo root (`""`). */
function docAncestorBases(docRelPath: string): string[] {
  const bases: string[] = [];
  for (let dir = posix.dirname(docRelPath); dir !== "." && dir !== ""; dir = posix.dirname(dir)) bases.push(dir);
  bases.push("");
  return bases;
}

/**
 * The repo paths a link target is read as, in the order they are tried. An
 * explicitly doc-relative target (`./x`, `../x`) reads against the doc's
 * directory, then the repo root. A bare target (`skills/x/SKILL.md`) reads
 * against the doc's directory, each ancestor, then the root. An absolute
 * target (`/agent-integration/x`) is a site route: it reads against each
 * ancestor of the doc, nearest first, then the root. Readings escaping the repo
 * are dropped.
 */
export function linkReadings(docRelPath: string, target: string): string[] {
  const all = docAncestorBases(docRelPath);
  const bases = /^\.\.?\//u.test(target) ? [all[0] ?? "", ""] : all;
  const relative = target.replace(/^\/+/u, "");
  const readings: string[] = [];
  for (const base of bases) {
    const reading = posix.normalize(posix.join(base, relative)).replace(/\/$/u, "");
    if (reading.startsWith("..") || reading === "." || readings.includes(reading)) continue;
    readings.push(reading);
  }
  return readings;
}

/** Whether a target names the site root (`/`), which has no path of its own. */
export function isSiteRoot(target: string): boolean {
  return target !== "" && target.replace(/^\/+/u, "") === "";
}

/** The index page a site route to directory `dir` names, if `files` holds one. */
export function routeIndexPage(dir: string, files: RepoPathLookup): string | undefined {
  return ROOT_PAGES.map((page) => posix.join(dir, page)).find((page) => files.hasFile(page));
}

/** The index pages the site root `/` may name, nearest ancestor first. */
export function siteRootPages(docRelPath: string): string[] {
  return docAncestorBases(docRelPath).flatMap((base) => ROOT_PAGES.map((page) => posix.join(base, page)));
}

/**
 * Whether an unresolved path is anchored in the doc's tree: its first
 * directory segment is a file or directory, per `files`, under the doc's
 * directory, one of its ancestors or the repo root. A target with no directory
 * part reads against the doc's own directory and is always anchored. An
 * unanchored path (`app/services/`, `CODEX_HOME/plugins/`) is an example from
 * another project, not a reference.
 */
export function isAnchoredPath(docRelPath: string, target: string, files: RepoPathLookup): boolean {
  const segments = posix
    .normalize(target)
    .replace(/^(?:\.\.?\/)+/u, "")
    .replace(/^\/+|\/$/gu, "")
    .split("/");
  const [first] = segments;
  if (segments.length < 2 || first === undefined || first === "" || first === "..") return true;
  return docAncestorBases(docRelPath).some((base) => {
    const anchor = posix.join(base, first);
    return files.hasDir(anchor) || files.hasFile(anchor);
  });
}
