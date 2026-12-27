import { CODEGRAPH_SYMBOLS_PROVIDER_KEY } from "../../../contracts/codegraph-payload.js";
import type { IndexStatus } from "../../public/dto/ingest.js";

/**
 * Why the code graph of an index cannot be trusted to be whole, or `undefined`
 * when its enrichment finished. Edges are resolved by the provider's finalize
 * (`finalizeSignals`), whose failure marks the level `failed`. A `degraded` level
 * has its edges: the unenriched chunks, or the collection-completion hooks
 * (`completion-hook-failed`: co-change and doc references), add none.
 */
export function describeUnfinishedCodegraph({
  status,
  enrichment,
}: Pick<IndexStatus, "status" | "enrichment">): string | undefined {
  if (status !== "indexed") return `The index is not complete (status: ${status})`;
  const health = enrichment?.[CODEGRAPH_SYMBOLS_PROVIDER_KEY];
  if (!health) return undefined;
  for (const { status: state, message } of [health.file, health.chunk]) {
    if (state === "in_progress" || state === "failed") {
      return `Codegraph enrichment is ${state}${message ? `. ${message}` : ""}`;
    }
  }
  return undefined;
}
