/**
 * EnrichmentApplier — provider-agnostic payload writer for Qdrant.
 *
 * Writes enrichment data under nested structure:
 * - File-level: { [providerKey]: { file: data } }
 * - Chunk-level: { [providerKey]: { chunk: overlay } }
 *
 * Replaces git-specific MetadataApplier + chunk-churn write logic.
 */

import { relative } from "node:path";

import type { QdrantPointWriter } from "../../../../adapters/qdrant/ports.js";
import type {
  ChunkLookupEntry,
  ChunkSignalOverlay,
  EnrichmentProvider,
  FileSignalOverlay,
  FileSignalTransform,
  OptionalOverlayKeys,
} from "../../../../contracts/types/provider.js";
import { pipelineLog } from "../infra/debug-log/index.js";
import type { ChunkItem } from "../infra/index.js";
import { batchDeletePayloadWithRetry, batchSetPayloadWithRetry, type BatchWriteRetryOptions } from "./batch-write.js";
import { MissedFileTracker } from "./missed-file-tracker.js";
import { OmittedOverlayKeyCollector } from "./omitted-overlay-keys.js";
import type { EnrichmentSkipReason } from "./policy.js";
import type { StandingSkipStamps } from "./run-spec.js";
import type { MissedFileChunk } from "./types.js";

const BATCH_SIZE = 100;
const MISSED_PATH_SAMPLE_LIMIT = 10;

/**
 * The requested chunks a caller hands `applyChunkSignals` as
 * `allRequestedChunkIds` — the ones stamped bare when the overlay map omits
 * them. A provider that settles chunks explicitly omits only chunks it could
 * NOT settle, so none of its chunks may be stamped that way: undefined. Any
 * other provider (git) omits a chunk because it found nothing for it, and
 * relies on the stamp to take it out of recovery (bd tea-rags-mcp-39xca.2).
 */
export function bareStampableChunkIds(
  provider: Pick<EnrichmentProvider, "settlesChunksExplicitly">,
  chunkMap: ReadonlyMap<string, readonly ChunkLookupEntry[]>,
): Set<string> | undefined {
  if (provider.settlesChunksExplicitly) return undefined;
  const ids = new Set<string>();
  for (const entries of chunkMap.values()) {
    for (const entry of entries) ids.add(entry.chunkId);
  }
  return ids;
}

/**
 * Payload batches in flight during the deferred FILE finalize apply
 * (bd tea-rags-mcp-6aytq).
 *
 * That apply sits in the serial post-pass-2 tail, where every round-trip is
 * wall clock one-for-one, and its batches address disjoint point sets. Kept
 * deliberately small: the win here is hiding request latency, and pushing more
 * concurrent writes at Qdrant only relocates the queue — the streaming applies
 * that ran earlier were overlapped with embedding and never needed it.
 */
const FINALIZE_WRITE_CONCURRENCY = 4;

/**
 * Points one COALESCED operation may address (bd tea-rags-mcp-6aytq).
 *
 * Qdrant applies `set_payload` operations one after another, so an operation
 * carrying one point is the most expensive shape there is per point written —
 * and the terminal marker that follows is a `wait: true` write, i.e. a barrier
 * on everything queued before it (11.4s of the completion tail for the deferred
 * chunk pass's 27,555 single-point operations). Points sharing a payload belong
 * in one operation; the cap keeps a single request body bounded, matching the
 * 512 upsert idiom.
 */
const MAX_POINTS_PER_OP = 512;

/**
 * Folds writes that carry the SAME payload into one operation per distinct
 * payload. Signature is the serialized payload, so two payloads coalesce only
 * when they are byte-identical under a stable key order — the write paths here
 * build each payload from one code path, so equal content serialises equally,
 * and a mismatch costs an extra operation rather than a wrong payload.
 *
 * Insertion order is preserved: first payload seen emits first, and within a
 * payload the points keep the order they were added.
 */
class PayloadOpCoalescer {
  private readonly groups = new Map<string, { payload: Record<string, unknown>; points: (string | number)[] }>();

  add(payload: Record<string, unknown>, points: readonly (string | number)[]): void {
    if (points.length === 0) return;
    const signature = JSON.stringify(payload);
    const group = this.groups.get(signature);
    if (group === undefined) {
      this.groups.set(signature, { payload, points: [...points] });
      return;
    }
    group.points.push(...points);
  }

  /** One op per distinct payload, split so no op exceeds {@link MAX_POINTS_PER_OP}. */
  toOps(key: string): FilePayloadOp[] {
    const ops: FilePayloadOp[] = [];
    for (const { payload, points } of this.groups.values()) {
      for (let i = 0; i < points.length; i += MAX_POINTS_PER_OP) {
        ops.push({ payload, points: points.slice(i, i + MAX_POINTS_PER_OP), key });
      }
    }
    return ops;
  }
}

/**
 * Emitted once per apply batch. `applied` is the CUMULATIVE per-(provider,level)
 * value as of this batch:
 * - file level: cumulative count of distinct files processed by this provider
 *   across all batches so far (Set-deduped, so the same relPath in two batches
 *   counts as 1).
 * - chunk level: cumulative count of chunk overlays applied by this provider
 *   across all batches so far (running sum, not a delta).
 */
export interface EnrichmentApplyEvent {
  providerKey: string;
  level: "file" | "chunk";
  applied: number;
}

/** One `set_payload` operation the file pass will flush. */
type FilePayloadOp = { payload: Record<string, unknown>; points: (string | number)[]; key?: string };

/**
 * The matched `(relativePath, chunk)` an op carries, or `null` for a stamp op
 * whose file is already in the missed tracker.
 */
type FileOpResidual = { relativePath: string; chunk: MissedFileChunk } | null;

/**
 * The backfill's reference to one chunk. Carries the chunker's symbolId so the
 * backfill's chunk lookup entries keep the codegraph chunk-owner rule's anchor
 * (bd tea-rags-mcp-9i2ow); a block chunk has none.
 */
function missedChunkOf(item: ChunkItem): MissedFileChunk {
  const { symbolId, moduleLines } = item.chunk.metadata;
  return {
    chunkId: item.chunkId,
    startLine: item.chunk.startLine,
    endLine: item.chunk.endLine,
    ...(typeof symbolId === "string" ? { symbolId } : {}),
    ...(typeof moduleLines === "number" ? { moduleLines } : {}),
  };
}

/**
 * An op bound to its residual.
 *
 * These used to be two arrays kept parallel by hand, with the residual read
 * back BY INDEX after a failed flush to route matched files into backfill. A
 * desync there is silent and routes the wrong file, so the pairing is a value
 * now — the arrays are unzipped once, at the boundary that still wants them.
 */
interface FileOpEntry {
  readonly op: FilePayloadOp;
  readonly residual: FileOpResidual;
}

export class EnrichmentApplier {
  private _unchangedSkipStamps = 0;
  private readonly matchedPaths = new Set<string>();
  private readonly missedTracker = new MissedFileTracker({
    sampleLimit: MISSED_PATH_SAMPLE_LIMIT,
  });

  /**
   * Per-provider tracking for cumulative file-level progress. Keyed by
   * providerKey; Set holds relPaths seen so far (deduped across batches).
   * Populated by applyFileSignals and applyFinalizeFile; emitted as the
   * `applied` value in EnrichmentApplyEvent for level="file".
   */
  private readonly filesByProvider = new Map<string, Set<string>>();

  /**
   * Per-provider tracking for cumulative chunk-level progress. Keyed by
   * providerKey; value is the running sum of chunk overlays applied.
   * Populated by applyChunkSignals; emitted as the `applied` value in
   * EnrichmentApplyEvent for level="chunk".
   */
  private readonly chunksByProvider = new Map<string, number>();

  /**
   * Optional callback invoked once per apply batch across ALL apply methods
   * (applyFileSignals, applyChunkSignals, applyFinalizeFile).
   * Wired by the coordinator to `maybeHeartbeat` (throttled) AND to the per-run
   * enrichment-progress sink — fires at the single chokepoint all enrichment
   * writes flow through, covering streaming, post-flush enrichRemaining, deferred
   * codegraph, and backfill paths uniformly. The event carries which provider /
   * level was applied and how many point-ops this batch wrote, so the coordinator
   * can accumulate a cumulative per-(provider, level) numerator for CLI progress.
   * The coordinator owns the 30s heartbeat throttle; this callback is
   * unconditional (DRY).
   */
  onApply?: (event: EnrichmentApplyEvent) => void;

  /** Each provider's declared optional overlay keys, keyed by provider key. */
  private readonly optionalOverlayKeys: ReadonlyMap<string, OptionalOverlayKeys>;

  constructor(
    private readonly qdrant: QdrantPointWriter,
    private readonly retryOptions?: BatchWriteRetryOptions,
    /**
     * The providers whose overlays this applier writes, for the one thing it
     * needs to know about them: which overlay keys each may OMIT
     * (`EnrichmentProvider.optionalOverlayKeys`). An overlay write deletes the
     * declared keys it omits, so a key an earlier run wrote does not outlive
     * the data (bd tea-rags-mcp-9mwny). A provider absent here — or no list at
     * all — gets no delete, which is the behaviour before it existed.
     */
    overlayKeyOwners: readonly Pick<EnrichmentProvider, "key" | "optionalOverlayKeys">[] = [],
    /** See `EnrichmentRunSpec.standingSkipStamps`; empty for every run but a recompute's. */
    private readonly standingSkipStamps: StandingSkipStamps = new Map(),
  ) {
    this.optionalOverlayKeys = new Map(
      overlayKeyOwners.flatMap((owner) =>
        owner.optionalOverlayKeys ? [[owner.key, owner.optionalOverlayKeys] as const] : [],
      ),
    );
  }

  /** A fresh omission collector for one apply call's `<provider>.<level>` overlay writes. */
  private omissionCollector(providerKey: string, level: "file" | "chunk"): OmittedOverlayKeyCollector {
    return new OmittedOverlayKeyCollector(
      `${providerKey}.${level}`,
      this.optionalOverlayKeys.get(providerKey)?.[level] ?? [],
    );
  }

  /**
   * One request for the whole apply call, issued after its set batches — the
   * deleted keys are exactly the ones those batches did not write, so the two
   * never address the same leaf and their order does not matter. A failed
   * delete is not routed anywhere: the stale key stays, as it did before.
   */
  private async deleteOmittedOverlayKeys(
    collectionName: string,
    omissions: OmittedOverlayKeyCollector,
    unlanded: ReadonlySet<string | number>,
  ): Promise<void> {
    await batchDeletePayloadWithRetry(this.qdrant, collectionName, omissions.toOps(unlanded), this.retryOptions);
  }

  /** Count of unique files that received enrichment across all apply passes. */
  get matchedFiles(): number {
    return this.matchedPaths.size;
  }

  /** Count of files whose chunks landed without matching file metadata. */
  get missedFiles(): number {
    return this.missedTracker.missedCount;
  }

  /** Skip stamps {@link applySkipStamps} left alone because they already stood as asked. */
  get unchangedSkipStamps(): number {
    return this._unchangedSkipStamps;
  }

  /** Bounded sample of missed paths (capped at MISSED_PATH_SAMPLE_LIMIT). */
  get missedPathSamples(): readonly string[] {
    return this.missedTracker.samples;
  }

  /**
   * Record that the provider's policy declined these points, by writing
   * `<providerKey>.<level>.skippedAs`.
   *
   * `enrichedAt` and `skippedAs` are the two terminal states of one decision,
   * and this is the second one. Without it, "no enrichedAt" means both "we
   * missed this" and "policy declined this", so the recovery filter cannot
   * separate them server-side and drags the entire declined population over the
   * wire on every run — 51 540 of 89 336 points on taxdome, permanently.
   *
   * Grouped by reason so one Qdrant op covers every point sharing it. The
   * provider+level sub-tree is deleted (`delete_payload` on `<provider>.<level>`)
   * and then written (`set_payload` with `key`), so after a stamp the level
   * holds `skippedAs` and nothing else — the state a fresh index would have.
   *
   * A stamp already standing alone with the same reason IS that state, so it is
   * counted ({@link unchangedSkipStamps}) and not written: a recompute re-stamps
   * the whole declined population, and those writes fill the queue the terminal
   * markers then wait for (bd tea-rags-mcp-pb435).
   *
   * @returns how many stamps were written.
   */
  async applySkipStamps(
    collectionName: string,
    providerKey: string,
    level: "file" | "chunk",
    stamps: readonly { id: string | number; skippedAs: EnrichmentSkipReason }[],
  ): Promise<number> {
    const levelKey = `${providerKey}.${level}`;
    const standing = this.standingSkipStamps.get(levelKey);
    const owedStamps = standing ? stamps.filter((s) => standing.get(String(s.id)) !== s.skippedAs) : stamps;
    this._unchangedSkipStamps += stamps.length - owedStamps.length;
    if (owedStamps.length === 0) return 0;

    const pointsByReason = new Map<EnrichmentSkipReason, (string | number)[]>();
    for (const stamp of owedStamps) {
      const points = pointsByReason.get(stamp.skippedAs) ?? [];
      points.push(stamp.id);
      pointsByReason.set(stamp.skippedAs, points);
    }

    const operations = [...pointsByReason].map(([skippedAs, points]) => ({
      payload: { skippedAs },
      points,
      key: levelKey,
    }));

    let stamped = 0;
    for (let i = 0; i < operations.length; i += BATCH_SIZE) {
      const batch = operations.slice(i, i + BATCH_SIZE);
      // The stamp REPLACES the level, it does not merge into it: a point an
      // earlier run enriched (a `--force-enrichments` recompute after the policy
      // tightened) would otherwise keep its overlay and `enrichedAt` beside
      // `skippedAs` — two terminal markers, and stale numbers that read as data
      // (bd tea-rags-mcp-2brzq). `set_payload` with `key` merges, so the level's
      // subtree is deleted first; only this provider+level is addressed, the
      // sibling level and other providers stay untouched. Sequential awaits keep
      // the delete ahead of the set, the order `OmittedOverlayKeyCollector`
      // relies on too. A delete that never lands skips the stamp for that batch:
      // the point keeps its pre-stamp state rather than gaining a contradiction.
      const cleared = await batchDeletePayloadWithRetry(
        this.qdrant,
        collectionName,
        [{ keys: [levelKey], points: batch.flatMap((op) => op.points) }],
        this.retryOptions,
      );
      if (!cleared) continue;
      const ok = await batchSetPayloadWithRetry(this.qdrant, collectionName, batch, this.retryOptions);
      // A failed stamp batch is not fatal: those points simply stay in the next
      // run's scan, which is the pre-fix behaviour, not a regression.
      if (ok) stamped += batch.reduce((sum, op) => sum + op.points.length, 0);
    }
    return stamped;
  }

  /**
   * Files INTENTIONALLY left unenriched by per-file enrichment policy (a
   * provider's `shouldEnrich` returned "none" — e.g. generated db/schema.rb,
   * vendored code). Tracked SEPARATELY from `missedFiles` so health reporting
   * never confuses an intentional skip with an enrichment failure. Deduped.
   */
  private readonly ignoredPaths = new Set<string>();

  /** Count of unique files intentionally skipped by enrichment policy. */
  get ignoredFiles(): number {
    return this.ignoredPaths.size;
  }

  /**
   * Apply file-level signals to a batch of chunks.
   * Payload written as { [providerKey]: { file: data } }.
   *
   * @param transform Optional per-file transform called with (rawData, maxEndLine).
   *   Git uses this for computeFileSignals(churnData, maxEndLine).
   */
  async applyFileSignals(
    collectionName: string,
    providerKey: string,
    fileMetadata: Map<string, FileSignalOverlay>,
    pathBase: string,
    items: ChunkItem[],
    transform?: FileSignalTransform,
    enrichedAt?: string,
    /**
     * Predicate (injected by the caller, which knows the provider's policy):
     * true ⇒ the policy declines this file at that LEVEL. Keeps the applier
     * provider-agnostic (it never imports the policy itself).
     *
     * At "file" level a declined file has no overlay BY DESIGN — count it as
     * ignored (not missed) and write no `enrichedAt`. Its `skippedAs` stamp is
     * written by FilePhase, which sees the whole batch including the ones this
     * apply pass is never called for (bd tea-rags-mcp-okra9).
     *
     * At "chunk" level the answer gates the bare chunk stamp below: a file the
     * policy declines at chunk level gets `skippedAs` from ChunkPhase, and the
     * two terminal markers must not both land on the same point.
     */
    isIgnored?: (relativePath: string, level: "file" | "chunk") => boolean,
  ): Promise<void> {
    const applyStart = Date.now();
    const byFile = this.groupItemsByFile(items);
    const { operations, opResidual, omissions } = this.buildFilePayloadOps(
      byFile,
      pathBase,
      providerKey,
      fileMetadata,
      transform,
      enrichedAt,
      isIgnored,
    );
    const unlanded = await this.flushFileOps(collectionName, providerKey, pathBase, byFile, operations, opResidual);
    await this.deleteOmittedOverlayKeys(collectionName, omissions, unlanded);
    pipelineLog.addStageTime("enrichApply", Date.now() - applyStart);
  }

  /**
   * Group a chunk-item batch by full file path. The map key is the absolute
   * filePath; buildFilePayloadOps later resolves it to a relPath. Moved verbatim
   * from applyFileSignals.
   */
  private groupItemsByFile(items: ChunkItem[]): Map<string, ChunkItem[]> {
    // Group items by filePath
    const byFile = new Map<string, ChunkItem[]>();
    for (const item of items) {
      const fp = item.chunk.metadata.filePath;
      const existing = byFile.get(fp) || [];
      existing.push(item);
      byFile.set(fp, existing);
    }
    return byFile;
  }

  /**
   * Per-file payload-op assembly. Each file resolves to exactly one of two
   * outcomes — the overlay has something for it, or it does not — and the whole
   * difficulty lives in the second one, so each gets its own method.
   */
  private buildFilePayloadOps(
    byFile: Map<string, ChunkItem[]>,
    pathBase: string,
    providerKey: string,
    fileMetadata: Map<string, FileSignalOverlay>,
    transform: FileSignalTransform | undefined,
    enrichedAt: string | undefined,
    isIgnored: ((relativePath: string, level: "file" | "chunk") => boolean) | undefined,
  ): { operations: FilePayloadOp[]; opResidual: FileOpResidual[]; omissions: OmittedOverlayKeyCollector } {
    const entries: FileOpEntry[] = [];

    for (const [filePath, fileItems] of byFile) {
      const relativePath = relative(pathBase, filePath);
      const data = fileMetadata.get(relativePath);
      entries.push(
        ...(data
          ? this.matchedFileEntries(relativePath, fileItems, providerKey, data, transform, enrichedAt)
          : this.unmatchedFileEntries(relativePath, fileItems, providerKey, enrichedAt, isIgnored)),
      );
    }

    // Only a MATCHED op writes an overlay — the residual is null exactly for the
    // bare-stamp ops, which carry no overlay and must not trigger a delete.
    const omissions = this.omissionCollector(providerKey, "file");
    for (const { op, residual } of entries) {
      if (residual !== null) omissions.add(op.payload, op.points);
    }

    return { operations: entries.map((e) => e.op), opResidual: entries.map((e) => e.residual), omissions };
  }

  /**
   * Ops for a file the overlay HAS signals for: transform, stamp, one write per
   * chunk. Each op carries its residual so a failed flush can re-route the file
   * into backfill.
   */
  private matchedFileEntries(
    relativePath: string,
    fileItems: ChunkItem[],
    providerKey: string,
    data: FileSignalOverlay,
    transform: FileSignalTransform | undefined,
    enrichedAt: string | undefined,
  ): FileOpEntry[] {
    this.matchedPaths.add(relativePath);

    const maxEndLine = fileItems.reduce((max, item) => Math.max(max, item.chunk.endLine), 0);
    const finalData = transform ? transform(data, maxEndLine) : data;
    const payload = enrichedAt
      ? { ...(finalData as Record<string, unknown>), enrichedAt }
      : (finalData as Record<string, unknown>);

    return fileItems.map((item) => ({
      op: { payload, points: [item.chunkId], key: `${providerKey}.file` },
      residual: {
        relativePath,
        chunk: missedChunkOf(item),
      },
    }));
  }

  /**
   * Ops for a file the overlay has NOTHING for. Which of the three outcomes
   * applies is the decision this whole method exists to get right:
   *
   * - policy declined it ⇒ `ignored`, and NO marker from here: FilePhase writes
   *   its `skippedAs`, and a second terminal marker would contradict it;
   * - genuine gap ⇒ `missed` for backfill, plus a bare `enrichedAt` so recovery
   *   stops counting it and chunk.status stops sticking at degraded;
   * - owed at file level but declined at CHUNK level (git takes a doc's file
   *   signals, never walks its chunks) ⇒ file stamp only, chunk stamp withheld
   *   for the same no-two-markers reason.
   */
  private unmatchedFileEntries(
    relativePath: string,
    fileItems: ChunkItem[],
    providerKey: string,
    enrichedAt: string | undefined,
    isIgnored: ((relativePath: string, level: "file" | "chunk") => boolean) | undefined,
  ): FileOpEntry[] {
    if (isIgnored?.(relativePath, "file")) {
      this.ignoredPaths.add(relativePath);
      return [];
    }

    this.missedTracker.track(
      relativePath,
      fileItems.map((item) => missedChunkOf(item)),
    );

    if (!enrichedAt) return [];

    const chunkDeclined = isIgnored?.(relativePath, "chunk") === true;
    const entries: FileOpEntry[] = [];
    for (const item of fileItems) {
      // File-level stamp: marks "we tried, no git history".
      entries.push({
        op: { payload: { enrichedAt }, points: [item.chunkId], key: `${providerKey}.file` },
        residual: null,
      });
      if (chunkDeclined) continue;
      entries.push({
        op: { payload: { enrichedAt }, points: [item.chunkId], key: `${providerKey}.chunk` },
        residual: null,
      });
    }
    return entries;
  }

  /**
   * BATCH_SIZE-chunked batchSetPayloadWithRetry loop, cumulative file-progress
   * tracking, and onApply emission. A failed batch routes its matched residual
   * into the missed-file tracker so backfill re-applies it. Moved verbatim from
   * applyFileSignals.
   *
   * @returns the points of batches that never landed.
   */
  private async flushFileOps(
    collectionName: string,
    providerKey: string,
    pathBase: string,
    byFile: Map<string, ChunkItem[]>,
    operations: FilePayloadOp[],
    opResidual: FileOpResidual[],
  ): Promise<Set<string | number>> {
    const unlanded = new Set<string | number>();
    // Track every file that was processed in this batch (including missed/ignored
    // paths that produced no overlay — they were still seen). Do this BEFORE the
    // early-return so the file count advances even for stamp-only batches.
    let providerFileSet = this.filesByProvider.get(providerKey);
    if (providerFileSet === undefined) {
      providerFileSet = new Set<string>();
      this.filesByProvider.set(providerKey, providerFileSet);
    }
    const prevSize = providerFileSet.size;
    for (const filePath of byFile.keys()) {
      providerFileSet.add(relative(pathBase, filePath));
    }
    const seenNewFiles = providerFileSet.size > prevSize || byFile.size > 0;

    if (operations.length === 0) {
      // Still emit a file event if any new files were seen (e.g. all-ignored batch)
      if (seenNewFiles) {
        this.onApply?.({ providerKey, level: "file", applied: providerFileSet.size });
      }
      return unlanded;
    }

    for (let i = 0; i < operations.length; i += BATCH_SIZE) {
      const batch = operations.slice(i, i + BATCH_SIZE);
      const ok = await batchSetPayloadWithRetry(this.qdrant, collectionName, batch, this.retryOptions);
      if (!ok) {
        this.trackResidualBatch(opResidual.slice(i, i + BATCH_SIZE));
        for (const op of batch) for (const point of op.points) unlanded.add(point);
      }
    }

    this.onApply?.({ providerKey, level: "file", applied: providerFileSet.size });
    return unlanded;
  }

  /**
   * Apply file-level overlays keyed by an accumulated chunkMap
   * (relPath → ChunkLookupEntry[]) rather than a ChunkItem[] batch. Used by the
   * codegraph finalize file-apply path: the deferred chunkMap that ChunkPhase
   * assembled gives us relPath → chunkId mapping, but no ChunkItem objects.
   *
   * Mirrors EnrichmentBackfiller.runFor's file-apply loop: per file, resolve the
   * overlay, compute maxEndLine across its entries, transform, stamp enrichedAt,
   * and write one `${providerKey}.file` op per chunkId.
   *
   * @returns number of files applied (overlay present + at least one entry).
   */
  async applyFinalizeFile(
    collectionName: string,
    providerKey: string,
    fileOverlays: Map<string, FileSignalOverlay>,
    chunkMap: ReadonlyMap<string, readonly MissedFileChunk[]>,
    transform?: FileSignalTransform,
    enrichedAt?: string,
    /**
     * Policy predicate (injected by the caller, which knows the provider's
     * policy): true ⇒ this file was intentionally skipped by
     * `shouldEnrich === "none"`. bd tea-rags-mcp-yl9tv — classification of a
     * MISSING overlay must be a POLICY decision, NOT overlay-presence: a file
     * absent from `fileOverlays` because policy declined it is `ignored` (no
     * stamp); a genuine source-file gap (declined by NO policy yet still no
     * overlay — e.g. dropped under concurrency) is a real `missed` tracked for
     * backfill. Without this, a missing overlay was silently bare-stamped and
     * counted neither way, so ignoredFiles swung run-to-run with file timing.
     * Mirrors `applyFileSignals`, including its level parameter — only "file"
     * is asked here, since this path writes no chunk-level stamp. Optional so
     * existing callers stay valid; absent ⇒ legacy bare-stamp (no provider
     * policy available).
     */
    isIgnored?: (relativePath: string, level: "file" | "chunk") => boolean,
  ): Promise<number> {
    const fileKey = `${providerKey}.file`;
    // File overlays repeat across files the graph gave the same fan numbers to
    // (a leaf file's is the zero tuple), and the bare-stamp branch below emits
    // ONE payload for every miss — so files are grouped by payload, not just
    // per file. Same points, same payloads, fewer operations for the terminal
    // file marker's barrier to drain.
    const coalescer = new PayloadOpCoalescer();
    const omissions = this.omissionCollector(providerKey, "file");
    let appliedFiles = 0;

    for (const [relPath, entries] of chunkMap) {
      // Policy first, overlay second (bd tea-rags-mcp-yl9tv, extended by
      // okra9). A declined file is ignored — no `enrichedAt` here, since
      // FilePhase writes its `skippedAs` stamp — whether or not an overlay
      // exists for it. The overlay can exist: finalizeSignals reads a PERSISTED
      // graph, so a run made after `excludeTests` was turned on is still handed
      // rows for spec files indexed under the old config. Enriching one would
      // put both terminal markers on the same point.
      if (isIgnored?.(relPath, "file")) {
        this.ignoredPaths.add(relPath);
        continue;
      }
      const overlay = fileOverlays.get(relPath);
      if (!overlay) {
        // A genuine miss (declined by NO policy yet still no overlay — e.g.
        // dropped under concurrency) ⇒ track for backfill AND bare-stamp so
        // recovery doesn't count it unenriched forever.
        this.missedTracker.track(
          relPath,
          entries.map((e) => ({
            chunkId: e.chunkId,
            startLine: e.startLine,
            endLine: e.endLine,
            ...(e.symbolId !== undefined ? { symbolId: e.symbolId } : {}),
          })),
        );
        if (enrichedAt) {
          coalescer.add(
            { enrichedAt },
            entries.map((e) => e.chunkId),
          );
        }
        continue;
      }
      const maxEndLine = entries.reduce((max, e) => Math.max(max, e.endLine), 0);
      const final = transform ? transform(overlay, maxEndLine) : overlay;
      const payload = enrichedAt
        ? { ...(final as Record<string, unknown>), enrichedAt }
        : (final as Record<string, unknown>);
      // ONE operation for the whole file: every chunk of it takes the SAME
      // payload under the SAME key, so a per-chunk operation only multiplies
      // the request body and the number of round-trips it takes to drain.
      const points = entries.map((e) => e.chunkId);
      coalescer.add(payload, points);
      omissions.add(payload, points);
      appliedFiles++;
      this.matchedPaths.add(relPath);
    }

    // Track every relPath in the chunkMap as a processed file for this provider.
    let finalizeFileSet = this.filesByProvider.get(providerKey);
    if (finalizeFileSet === undefined) {
      finalizeFileSet = new Set<string>();
      this.filesByProvider.set(providerKey, finalizeFileSet);
    }
    for (const relPath of chunkMap.keys()) {
      finalizeFileSet.add(relPath);
    }

    // Consecutive batches address DISJOINT point sets — a chunk id belongs to
    // exactly one file, and every operation over it carries the same payload —
    // so they may overlap. Bounded, because this runs against the same Qdrant
    // the rest of the tail is using and an unbounded fan-out just moves the
    // queue.
    const ops = coalescer.toOps(fileKey);
    const batches: FilePayloadOp[][] = [];
    for (let i = 0; i < ops.length; i += BATCH_SIZE) {
      batches.push(ops.slice(i, i + BATCH_SIZE));
    }
    let cursor = 0;
    const unlanded = new Set<string | number>();
    await Promise.all(
      Array.from({ length: Math.min(FINALIZE_WRITE_CONCURRENCY, batches.length) }, async () => {
        for (let i = cursor++; i < batches.length; i = cursor++) {
          if (!(await batchSetPayloadWithRetry(this.qdrant, collectionName, batches[i], this.retryOptions))) {
            for (const op of batches[i]) for (const point of op.points) unlanded.add(point);
          }
        }
      }),
    );
    await this.deleteOmittedOverlayKeys(collectionName, omissions, unlanded);

    if (chunkMap.size > 0) this.onApply?.({ providerKey, level: "file", applied: finalizeFileSet.size });
    return appliedFiles;
  }

  /**
   * Apply chunk-level signal overlays.
   * Payload written as { [providerKey]: { chunk: overlay } }.
   */
  async applyChunkSignals(
    collectionName: string,
    providerKey: string,
    chunkMetadata: Map<string, Map<string, ChunkSignalOverlay>>,
    enrichedAt?: string,
    /** All chunk IDs that were requested for enrichment. Used to stamp enrichedAt
     *  on chunks that buildChunkSignals found no commits for — so they don't
     *  remain "unenriched" forever and trigger infinite recovery loops. */
    allRequestedChunkIds?: Set<string>,
    /**
     * Chunk IDs the policy already settled with a `skippedAs` stamp.
     *
     * `enrichedAt` and `skippedAs` are the two terminal states of one decision
     * and a point must carry exactly one of them — a point carrying both is a
     * contradiction the health mapper cannot resolve. Every other write path
     * here takes a policy predicate for that reason; this one did not, so its
     * bare-stamp loop would happily put `enrichedAt` on an already-declined
     * point if a caller ever stopped filtering upstream.
     *
     * Today both callers do filter (recovery splits `declined` out of its scan,
     * ChunkPhase runs `filterChunkEnrichMap`), so passing nothing preserves
     * current behavior exactly. The parameter exists so the invariant is
     * enforced at the chokepoint every enrichment write flows through, rather
     * than by an implicit contract that five separate fix commits have already
     * shown callers do not reliably keep.
     */
    declinedChunkIds?: ReadonlySet<string>,
  ): Promise<number> {
    const enrichedChunkIds = new Set<string>();
    // Chunk overlays repeat heavily — every symbol the graph found no edge for
    // is the same zero triple, and the no-signal stamp below is ONE payload for
    // however many points it settles. Group first, write second: the operation
    // count is what the terminal chunk marker's barrier drains.
    const coalescer = new PayloadOpCoalescer();
    const omissions = this.omissionCollector(providerKey, "chunk");
    let applied = 0;

    for (const [, overlayMap] of chunkMetadata) {
      for (const [chunkId, overlay] of overlayMap) {
        // An overlay CAN arrive for a declined point: a deferred provider reads
        // a persisted graph, so a run made after the policy tightened is still
        // handed rows for paths indexed under the old config. Writing it would
        // land the second terminal marker.
        if (declinedChunkIds?.has(chunkId)) continue;
        enrichedChunkIds.add(chunkId);
        const payload = enrichedAt
          ? { ...(overlay as Record<string, unknown>), enrichedAt }
          : (overlay as Record<string, unknown>);
        coalescer.add(payload, [chunkId]);
        omissions.add(payload, [chunkId]);
      }
    }

    // Stamp enrichedAt on chunks that had no commits (not in chunkMetadata).
    // Without this, these chunks stay "unenriched" and recovery retries forever.
    if (enrichedAt && allRequestedChunkIds) {
      const missed: string[] = [];
      for (const id of allRequestedChunkIds) {
        // Declined points are already settled by their `skippedAs` stamp — they
        // are not "missed", and stamping them here is the double-terminal-state
        // contradiction described on `declinedChunkIds`.
        if (declinedChunkIds?.has(id)) continue;
        if (!enrichedChunkIds.has(id)) missed.push(id);
      }
      coalescer.add({ enrichedAt }, missed);
    }

    const ops = coalescer.toOps(`${providerKey}.chunk`);
    const unlanded = new Set<string | number>();
    for (let i = 0; i < ops.length; i += BATCH_SIZE) {
      const batch = ops.slice(i, i + BATCH_SIZE);
      if (await batchSetPayloadWithRetry(this.qdrant, collectionName, batch, this.retryOptions)) {
        // POINTS, not operations — one op now settles many chunks, and the
        // cumulative figure this feeds is a chunk count.
        for (const op of batch) applied += op.points.length;
      } else {
        for (const op of batch) for (const point of op.points) unlanded.add(point);
      }
    }
    await this.deleteOmittedOverlayKeys(collectionName, omissions, unlanded);

    if (applied > 0) {
      const cumulative = (this.chunksByProvider.get(providerKey) ?? 0) + applied;
      this.chunksByProvider.set(providerKey, cumulative);
      this.onApply?.({ providerKey, level: "chunk", applied: cumulative });
    }
    return applied;
  }

  /** Read-only snapshot of files whose chunks landed without matching file metadata. */
  getMissedFileChunks(): ReadonlyMap<string, readonly MissedFileChunk[]> {
    return this.missedTracker.chunkMap;
  }

  /** Adjust matched/missed counters after a successful backfill. */
  markBackfilled(paths: readonly string[]): void {
    for (const p of paths) {
      this.matchedPaths.add(p);
    }
    this.missedTracker.decrementMissed(paths.length);
  }

  /**
   * Route the matched files of a write batch that exhausted its retry budget
   * into the missed-file tracker, so the backfill pass re-fetches and re-applies
   * their signals. Without this, a dropped file-apply batch would leave those
   * chunks with git.chunk signals but no git.file.enrichedAt — a permanent
   * degraded that no in-run pass corrects.
   */
  private trackResidualBatch(metas: FileOpResidual[]): void {
    const byPath = new Map<string, MissedFileChunk[]>();
    for (const m of metas) {
      if (!m) continue;
      const arr = byPath.get(m.relativePath) ?? [];
      arr.push(m.chunk);
      byPath.set(m.relativePath, arr);
    }
    for (const [rp, chunks] of byPath) this.missedTracker.track(rp, chunks);
  }
}
