/**
 * Type pruning of federated search targets (spec 2026-12-15 §7 step 1a): a
 * request filter that can only match some collection content types skips the
 * targets of the other types before any search runs. Pure.
 */
import type { FederatedTargetSkip } from "../../../contracts/types/federated-search.js";
import { MAIN_COLLECTION_NAME, type CollectionContentType } from "../../../contracts/types/project-config.js";

export interface TypePruningRequest {
  testFile?: "only" | "exclude" | "include";
  documentation?: "only" | "exclude" | "include";
  impliesProduction: boolean;
}

interface PruningRow {
  applies: (request: TypePruningRequest) => boolean;
  keeps: readonly CollectionContentType[];
  reason: string;
}

/** First applicable row wins; none applicable keeps every target. */
const PRUNING_ROWS: readonly PruningRow[] = [
  { applies: (r) => r.testFile === "only", keeps: ["tests", "code"], reason: "testFile=only" },
  { applies: (r) => r.documentation === "only", keeps: ["docs", "other"], reason: "documentation=only" },
  { applies: (r) => r.impliesProduction, keeps: ["code", "config"], reason: "production filter" },
];

export function pruneTargetsByType<
  T extends { type: CollectionContentType; explicit: boolean; project: string; collection: string },
>(targets: readonly T[], request: TypePruningRequest): { kept: T[]; skipped: FederatedTargetSkip[] } {
  const row = PRUNING_ROWS.find((r) => r.applies(request));
  if (!row) return { kept: [...targets], skipped: [] };

  const kept: T[] = [];
  const skipped: FederatedTargetSkip[] = [];
  for (const target of targets) {
    // `main` is the remainder: it holds whatever no sub-collection claimed, so
    // its type only labels it in the catalog — pruning it would drop content a
    // plain project search returns (live 2026-12-17, `*` + documentation=only).
    if (target.explicit || target.collection === MAIN_COLLECTION_NAME || row.keeps.includes(target.type)) {
      kept.push(target);
    } else {
      skipped.push({ project: target.project, collection: target.collection, type: target.type, reason: row.reason });
    }
  }
  return { kept, skipped };
}
