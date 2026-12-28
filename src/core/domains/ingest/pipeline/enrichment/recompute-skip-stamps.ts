/**
 * RecomputeSkipStamps — the `<provider>.<level>.skippedAs` stamps a recompute
 * read back with its stored chunks, judged against the CURRENT policy (bd
 * tea-rags-mcp-ckfof, tea-rags-mcp-pb435).
 *
 * A stamp is the policy's decision under the configuration of the run that wrote
 * it. The recompute decides again for every point it feeds: where the policy now
 * ENRICHES, the overlay write merges beside the old stamp, so that stamp has to
 * go first; where it still declines, `EnrichmentApplier#applySkipStamps` replaces
 * the level itself and nothing has to be retired — nor written, when the level
 * holds that stamp and no overlay ({@link RecomputeSkipStamps.standing}).
 *
 * The decision is not taken here: the file level asks `enrichmentSkipReason` and
 * the chunk level `partitionChunkEntries`, with the arguments `FilePhase` and
 * `ChunkPhase` pass — over the same batches the run is fed, because without
 * `moduleLines` a file's line count is only as complete as the batch.
 *
 * One instance per recompute; it reads and writes nothing itself.
 */

import { relative } from "node:path";

import { resolvePayloadValue } from "../../../../contracts/signal-utils.js";
import type { ChunkItem } from "../infra/index.js";
import type { BatchPayloadKeyDeleteOp } from "./batch-write.js";
import { batchChunkMap } from "./chunk-phase.js";
import { enrichmentSkipReason, partitionChunkEntries, type EnrichmentSkipReason } from "./policy.js";
import type { StandingSkipStamps } from "./run-spec.js";
import type { EnrichmentProvider } from "./types.js";

const LEVELS = ["file", "chunk"] as const;

export class RecomputeSkipStamps {
  /** `<provider>.<level>.skippedAs` → ids of the points that carry it. */
  private readonly stampedIdsByKey: ReadonlyMap<string, Set<string>>;
  private readonly standingByLevel: ReadonlyMap<string, Map<string, string>>;

  constructor(private readonly providers: readonly EnrichmentProvider[]) {
    this.stampedIdsByKey = new Map(
      providers.flatMap(({ key }) => LEVELS.map((level) => [skippedAsKey(key, level), new Set<string>()])),
    );
    this.standingByLevel = new Map(
      providers.flatMap(({ key }) => LEVELS.map((level) => [`${key}.${level}`, new Map<string, string>()])),
    );
  }

  /** Payload keys {@link record} reads; the scroll must project every one. */
  get payloadKeys(): string[] {
    return [...this.standingByLevel.keys()].flatMap((levelKey) => [`${levelKey}.skippedAs`, `${levelKey}.enrichedAt`]);
  }

  /**
   * Stamps that stand alone on their level. `enrichedAt` is what tells: every
   * overlay write carries it, and `applySkipStamps` deletes it with the overlay.
   */
  get standing(): StandingSkipStamps {
    return this.standingByLevel;
  }

  /** Points carrying a stamp of any selected provider at any level. */
  get stampedPointCount(): number {
    return new Set([...this.stampedIdsByKey.values()].flatMap((ids) => [...ids])).size;
  }

  record(pointId: string, payload: Record<string, unknown>): void {
    for (const [key, stampedIds] of this.stampedIdsByKey) {
      if (resolvePayloadValue(payload, key) !== undefined) stampedIds.add(pointId);
    }
    for (const [levelKey, reasonByPoint] of this.standingByLevel) {
      const reason = resolvePayloadValue(payload, `${levelKey}.skippedAs`);
      if (typeof reason !== "string") continue;
      if (resolvePayloadValue(payload, `${levelKey}.enrichedAt`) !== undefined) continue;
      reasonByPoint.set(pointId, reason);
    }
  }

  /**
   * The stamps to delete before the run writes: those on points the policy now
   * enriches at that level. One operation per distinct key set, so a point is
   * named once however many of its stamps go.
   *
   * @param stampsConfirmed false when the scroll read behind a queue that never
   *   drained: a stamp may be queued yet unread, so every owed point is named —
   *   deleting an absent key changes nothing.
   */
  retirements(
    feedBatches: readonly (readonly ChunkItem[])[],
    absolutePath: string,
    stampsConfirmed: boolean,
  ): BatchPayloadKeyDeleteOp[] {
    const keysByPoint = new Map<string, string[]>();
    const retire = (pointId: string, key: string): void => {
      if (stampsConfirmed && !this.stampedIdsByKey.get(key)?.has(pointId)) return;
      const keys = keysByPoint.get(pointId);
      if (keys) keys.push(key);
      else keysByPoint.set(pointId, [key]);
    };
    for (const provider of this.providers) {
      const root = provider.resolveRoot(absolutePath);
      const fileKey = skippedAsKey(provider.key, "file");
      const chunkKey = skippedAsKey(provider.key, "chunk");
      const fileReasons = new Map<string, EnrichmentSkipReason | null>();
      for (const items of feedBatches) {
        for (const item of items) {
          const relPath = relative(root, item.chunk.metadata.filePath);
          let reason = fileReasons.get(relPath);
          if (reason === undefined) {
            reason = enrichmentSkipReason(provider, relPath, "file", { projectRoot: root });
            fileReasons.set(relPath, reason);
          }
          if (reason === null) retire(item.chunkId, fileKey);
        }
        for (const [relPath, entries] of batchChunkMap(items, root)) {
          for (const { chunkId } of partitionChunkEntries(provider, relPath, entries, root).owed) {
            retire(chunkId, chunkKey);
          }
        }
      }
    }
    return groupByKeySet(keysByPoint);
  }
}

function skippedAsKey(providerKey: string, level: (typeof LEVELS)[number]): string {
  return `${providerKey}.${level}.skippedAs`;
}

function groupByKeySet(keysByPoint: ReadonlyMap<string, string[]>): BatchPayloadKeyDeleteOp[] {
  const opsByKeySet = new Map<string, BatchPayloadKeyDeleteOp>();
  for (const [pointId, keys] of keysByPoint) {
    const keySet = keys.join(" ");
    const op = opsByKeySet.get(keySet);
    if (op) op.points.push(pointId);
    else opsByKeySet.set(keySet, { keys, points: [pointId] });
  }
  return [...opsByKeySet.values()];
}
