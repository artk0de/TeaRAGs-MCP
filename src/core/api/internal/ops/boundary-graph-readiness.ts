import { CODEGRAPH_SYMBOLS_PROVIDER_KEY } from "../../../contracts/codegraph-payload.js";
import type { IndexStatus } from "../../public/dto/ingest.js";

/**
 * Why the code graph of an index cannot be trusted to be whole, or `undefined`
 * when its enrichment finished. A level with a few unenriched chunks is whole;
 * one whose collection-wide completion step failed is not, as that step is what
 * resolves the graph's edges.
 */
export function describeUnfinishedCodegraph({
  status,
  enrichment,
}: Pick<IndexStatus, "status" | "enrichment">): string | undefined {
  if (status !== "indexed") return `The index is not complete (status: ${status})`;
  const health = enrichment?.[CODEGRAPH_SYMBOLS_PROVIDER_KEY];
  if (!health) return undefined;
  for (const { status: state, degradedReason, message } of [health.file, health.chunk]) {
    const unfinished = state === "in_progress" || state === "failed" || degradedReason === "completion-hook-failed";
    if (unfinished) return `Codegraph enrichment is ${state}${message ? `. ${message}` : ""}`;
  }
  return undefined;
}
