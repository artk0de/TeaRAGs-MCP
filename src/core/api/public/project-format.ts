/** Pure project renderers; importing them must not initialize backend adapters. */
import {
  formatEmbeddingIdentityDriftLine,
  type EmbeddingIdentityDriftTarget,
} from "../../contracts/embedding-identity-drift.js";
import type { DocDriftSummary } from "../../contracts/types/codegraph-storage.js";
import {
  DEFAULT_MAIN_COLLECTION_DESCRIPTION,
  MAIN_COLLECTION_NAME,
  type CollectionContentType,
  type EmbeddingIdentityDrift,
} from "../../contracts/types/project-config.js";
import type { CollectionEntry } from "../../contracts/types/registry.js";
import type { RejectedRecipeFile, UnmatchedRecipePath } from "../../types.js";
import type { CollectionIndexOutcome } from "./dto/ingest.js";

export { formatIndexHolesLine } from "../../contracts/index-holes.js";
export { formatRustcDriverLine } from "../../contracts/rustc-driver-status.js";
export { formatLlamaServerPoolHealthLine } from "../../contracts/types/llama-server-pool-health.js";
export { isOptimizerFailure, renderOptimizerRecoveryCommand } from "../../contracts/optimizer-recovery.js";
export { formatResolveRate } from "../../contracts/resolve-rate.js";

/**
 * One sub-collection project run line (bd tea-rags-mcp-fl2q.2.7/.10): the CLI
 * report and the `index_codebase` tool print it identically. A failed
 * collection appends its error code and message.
 */
export function formatCollectionIndexOutcomeLine(c: CollectionIndexOutcome): string {
  const line = `${c.collection}: ${c.status} · ${c.filesRouted} files · ${c.chunksCount ?? 0} chunks`;
  if (c.error) return `${line} — ${c.error.code}: ${c.error.message}`;
  return c.skipReason ? `${line} — ${c.skipReason}` : line;
}

/**
 * A sub-collection's embedding-identity drift (bd tea-rags-mcp-bp46g.2): one
 * line per drifted key, tagged with the collection and its scoped remedy. The
 * index result, get_index_status and prime print the same lines.
 */
export function formatCollectionIdentityDriftLines(
  collection: string,
  drift: readonly EmbeddingIdentityDrift[] | undefined,
  target: Omit<EmbeddingIdentityDriftTarget, "collection">,
): string[] {
  return (drift ?? []).map((d) => `${collection}: ${formatEmbeddingIdentityDriftLine(d, { ...target, collection })}`);
}

/** Recipe files printed per collection and per kind of report; the rest are counted. */
const RECIPE_LINES_MAX = 20;

/**
 * One line per recipe file a collection rejected, with the field and reason (bd
 * tea-rags-mcp-hyp8y). The index result, get_index_status and the CLI report
 * print the same lines; none rejected → no line.
 */
export function formatRejectedRecipeFileLines(
  collection: string,
  rejectedRecipeFiles: readonly RejectedRecipeFile[] = [],
): string[] {
  const lines = rejectedRecipeFiles
    .slice(0, RECIPE_LINES_MAX)
    .map(({ path, field, reason }) => `${collection}: rejected ${path} — ${field} ${reason}`);
  const more = rejectedRecipeFiles.length - lines.length;
  return more > 0 ? [...lines, `${collection}: +${more} more rejected`] : lines;
}

/** One line per `paths` glob of a collection's recipes that names no project file (bd tea-rags-mcp-hyp8y). */
export function formatUnmatchedRecipePathLines(
  collection: string,
  unmatchedRecipePaths: readonly UnmatchedRecipePath[] = [],
): string[] {
  const lines = unmatchedRecipePaths
    .slice(0, RECIPE_LINES_MAX)
    .map(({ path, glob }) => `${collection}: warning ${path} — paths glob "${glob}" matches no file`);
  const more = unmatchedRecipePaths.length - lines.length;
  return more > 0 ? [...lines, `${collection}: +${more} more warnings`] : lines;
}

/** A registered sub-collection the project no longer declares: reported, never indexed or deleted. */
export function formatOrphanCollectionLine(name: string, alias: string): string {
  return `orphan collection ${name} — Run: tea-rags collections remove ${alias} ${name}`;
}

/** Every orphan of a project on one line — prime's digest form (bd tea-rags-mcp-bp46g.8). */
export function formatOrphanCollectionsLine(names: readonly string[], alias: string): string {
  return `orphan collections ${names.join(", ")} — Run: tea-rags collections remove ${alias} <name>`;
}

/**
 * Live-doc drift on one line — prime's digest form (bd tea-rags-mcp-ltqx3,
 * u7u5o: it names `review_docs`, the tool that lists stored drift), plus the
 * undocumented env variables when any is reported; undefined when every count
 * is zero.
 */
export function formatDocDriftLine(summary: DocDriftSummary | undefined): string | undefined {
  if (summary === undefined) return undefined;
  const { dirtySections, brokenReferences, docs } = summary;
  const { reported, total } = summary.undocumentedEnvVariables ?? { reported: 0, total: 0 };
  if (dirtySections <= 0 && brokenReferences <= 0 && docs <= 0 && reported <= 0) return undefined;
  const env = `, ${reported} undocumented env variables${total === reported ? "" : ` (${total} in all)`}`;
  return `doc drift: ${dirtySections} dirty sections, ${brokenReferences} broken refs in ${docs} docs${reported > 0 ? env : ""} — review_docs`;
}

/** A routing stamp differs from the current declarations: the project's reindex re-routes it. */
export function formatRoutingChangedLine(alias: string): string {
  return `routing changed since last index — Run: tea-rags index-codebase --project ${alias}`;
}

export interface CollectionCatalogRow {
  name: string;
  type: CollectionContentType;
  description: string;
  model: string;
  files?: number;
  chunks?: number;
  freshness?: string;
}

/**
 * Join lines under a character (and optional line) budget. When lines are
 * dropped, a tail line from `cap.more(droppedCount)` is appended and counted
 * against `maxChars`; if even the first line plus the tail does not fit, only
 * the tail remains.
 */
export function formatCappedLines(
  lines: string[],
  cap: { maxLines?: number; maxChars: number; more: (k: number) => string },
): string {
  const maxLines = cap.maxLines ?? Number.POSITIVE_INFINITY;
  const joined = lines.join("\n");
  if (lines.length <= maxLines && joined.length <= cap.maxChars) return joined;
  for (let kept = Math.min(maxLines, lines.length - 1); kept > 0; kept--) {
    const out = [...lines.slice(0, kept), cap.more(lines.length - kept)].join("\n");
    if (out.length <= cap.maxChars) return out;
  }
  return cap.more(lines.length);
}

/** Cut to `max` characters, the last one being "…". */
export function truncateCollectionDescription(text: string, max = 100): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * `<name> [<type>] — <desc…> · <files> files · <chunks> chunks · <model> · indexed <freshness>`;
 * files, chunks and freshness are omitted when the row does not carry them.
 */
export function formatCollectionCatalogLine(row: CollectionCatalogRow, maxDescription = 100): string {
  const parts = [truncateCollectionDescription(row.description, maxDescription)];
  if (row.files !== undefined) parts.push(`${row.files} files`);
  if (row.chunks !== undefined) parts.push(`${row.chunks} chunks`);
  parts.push(row.model);
  if (row.freshness !== undefined) parts.push(`indexed ${row.freshness}`);
  return `${row.name} [${row.type}] — ${parts.join(" · ")}`;
}

/** Tail of a capped catalog: where the dropped rows are read. */
export function formatCollectionCatalogMore(dropped: number): string {
  return `+${dropped} more — list_projects(project, collection: "<name>")`;
}

/**
 * Catalog rows of a project from its registry entries alone: `main` (the
 * parent) plus every child, sorted by files desc, ties by name in code-unit
 * order.
 */
export function collectionCatalogRowsOf(
  parent: CollectionEntry,
  children: readonly CollectionEntry[],
): CollectionCatalogRow[] {
  return [parent, ...children].map(collectionCatalogRowOf).sort(compareCatalogRows);
}

/** One registry entry as a catalog row: a child by its declared name, the parent as `main`. */
export function collectionCatalogRowOf(entry: CollectionEntry): CollectionCatalogRow {
  const isChild = entry.parent !== undefined;
  return {
    name: isChild ? (entry.childName ?? entry.collectionName) : MAIN_COLLECTION_NAME,
    type: entry.collectionType ?? (isChild ? "other" : "code"),
    description: entry.description ?? (isChild ? "" : DEFAULT_MAIN_COLLECTION_DESCRIPTION),
    model: entry.embeddingModel,
    ...(entry.filesCount !== undefined ? { files: entry.filesCount } : {}),
    chunks: entry.chunksCount,
    freshness: entry.indexedAt,
  };
}

function compareCatalogRows(a: CollectionCatalogRow, b: CollectionCatalogRow): number {
  const byFiles = (b.files ?? 0) - (a.files ?? 0);
  if (byFiles !== 0) return byFiles;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}
