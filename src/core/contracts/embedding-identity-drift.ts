/**
 * The one-line warning an index run prints for an embedding model it was told
 * to use but kept the index's own instead (bd tea-rags-mcp-fl2q.1.4). The CLI
 * index command and the MCP `index_codebase` result render the same line, so
 * the remedy reads identically on both surfaces.
 */

import type { EmbeddingIdentityDrift } from "./types/project-config.js";

/** Where the remedy command points: the project alias when known, else the path. */
export interface EmbeddingIdentityDriftTarget {
  project?: string | null;
  path: string;
  /** A sub-collection's drift: its remedy rebuilds that collection alone (bd tea-rags-mcp-bp46g.2). */
  collection?: string;
}

export function formatEmbeddingIdentityDriftLine(
  drift: EmbeddingIdentityDrift,
  target: EmbeddingIdentityDriftTarget,
): string {
  const project = target.project ? `--project ${target.project}` : `--path ${target.path}`;
  const address = target.collection ? `${project} --collection ${target.collection}` : project;
  return (
    `[config] declared ${drift.key}=${drift.declared} (${drift.source}), index built with ${drift.indexed}` +
    ` — Run: tea-rags index-codebase ${address} --force`
  );
}
