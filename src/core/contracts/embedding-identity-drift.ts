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
}

export function formatEmbeddingIdentityDriftLine(
  drift: EmbeddingIdentityDrift,
  target: EmbeddingIdentityDriftTarget,
): string {
  const address = target.project ? `--project ${target.project}` : `--path ${target.path}`;
  return (
    `[config] declared ${drift.key}=${drift.declared} (${drift.source}), index built with ${drift.indexed}` +
    ` — Run: tea-rags index-codebase ${address} --force`
  );
}
