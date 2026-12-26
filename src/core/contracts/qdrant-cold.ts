/**
 * Cold-Qdrant contract — which failures mean "Qdrant is not answering yet"
 * (bd tea-rags-mcp-zqg1i).
 *
 * Judged by the error's `code`, so a consumer of the contract surface asks
 * without reaching the adapter's error classes.
 */

import type { TeaRagsErrorContract } from "./errors.js";

const QDRANT_COLD_ERROR_CODES: ReadonlySet<string> = new Set([
  "INFRA_QDRANT_UNAVAILABLE",
  "INFRA_QDRANT_STARTING",
  "INFRA_QDRANT_RECOVERING",
  "INFRA_QDRANT_TIMEOUT",
]);

/**
 * True when the error says Qdrant itself is not answering yet — unreachable,
 * still binding its port, recovering shards, or timing out. Those are the
 * states a caller may present as "warm-up pending"; every other failure is a
 * real error and must be shown as one.
 */
export function isQdrantColdError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { code } = error as Partial<TeaRagsErrorContract>;
  return code !== undefined && QDRANT_COLD_ERROR_CODES.has(code);
}
