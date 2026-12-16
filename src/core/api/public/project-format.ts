/** Pure project renderers; importing them must not initialize backend adapters. */
import type { CollectionContentType } from "../../contracts/types/project-config.js";

export { formatIndexHolesLine } from "../../contracts/index-holes.js";
export { formatRustcDriverLine } from "../../contracts/rustc-driver-status.js";
export { formatLlamaServerPoolHealthLine } from "../../contracts/types/llama-server-pool-health.js";
export { isOptimizerFailure, renderOptimizerRecoveryCommand } from "../../contracts/optimizer-recovery.js";
export { formatResolveRate } from "../../contracts/resolve-rate.js";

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

/** `<name> [<type>] — <desc…> · <files> files · <model>`; files omitted when unknown. */
export function formatCollectionCatalogLine(row: CollectionCatalogRow, maxDescription = 100): string {
  const parts = [truncateCollectionDescription(row.description, maxDescription)];
  if (row.files !== undefined) parts.push(`${row.files} files`);
  parts.push(row.model);
  return `${row.name} [${row.type}] — ${parts.join(" · ")}`;
}
