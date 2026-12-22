/**
 * Ingest domain errors — indexing, collections, snapshots.
 */

import type { DeletionOutcome } from "../../../contracts/types/deletion.js";
import { TeaRagsError } from "../../../primitives/errors/index.js";

/**
 * Ingest domain error codes. Local strict union.
 */
export type IngestErrorCode =
  | "INGEST_NOT_INDEXED"
  | "INGEST_COLLECTION_EXISTS"
  | "INGEST_VERSION_CLAIM_FAILED"
  | "INGEST_INDEXING_IN_PROGRESS"
  | "INGEST_INDEXING_LOCK_UNAVAILABLE"
  | "INGEST_PROCESS_BUILD_STALE"
  | "INGEST_SNAPSHOT_MISSING"
  | "INGEST_SNAPSHOT_CORRUPTED"
  | "INGEST_MIGRATION_FAILED"
  | "INGEST_REINDEX_FAILED"
  | "INGEST_INDEXING_FAILED"
  | "INGEST_PARTIAL_DELETION"
  | "INGEST_PIPELINE_NOT_STARTED"
  | "INGEST_INVARIANT_VIOLATED"
  | "INGEST_CHUNK_OVERSIZED"
  | "INGEST_EMBEDDING_REJECTED"
  | "INGEST_PAYLOAD_TOO_LARGE"
  | "INGEST_FILE_PARSE_FAILED"
  | "INGEST_FILE_READ_FAILED"
  | "INGEST_RECIPE_FORMAT_INVALID"
  | "INGEST_WORKER_TIMEOUT"
  | "INGEST_SEED_MARKER_UNREADABLE"
  | "INGEST_SEED_MARKER_UNCONFIRMED";

/**
 * Phase of the indexing pipeline in which a file failed. Carried by
 * QuarantinableIngestError so the on-disk quarantine entry records where the
 * breakage occurred.
 */
export type QuarantinePhase = "parse" | "embed" | "upsert" | "enrich" | "fs";

/**
 * Abstract base for all ingest domain errors.
 * Default httpStatus: 400.
 */
export abstract class IngestError extends TeaRagsError {
  constructor(opts: { code: IngestErrorCode; message: string; hint: string; httpStatus?: number; cause?: Error }) {
    super({ ...opts, httpStatus: opts.httpStatus ?? 400 });
  }
}

/** Codebase at the given path has not been indexed yet. */
export class NotIndexedError extends IngestError {
  constructor(path: string) {
    super({
      code: "INGEST_NOT_INDEXED",
      message: `Codebase at "${path}" is not indexed`,
      hint: `Run index_codebase first to index the codebase at ${path}`,
      httpStatus: 404,
    });
  }
}

/** A collection with this name already exists. */
export class CollectionExistsError extends IngestError {
  constructor(collectionName: string) {
    super({
      code: "INGEST_COLLECTION_EXISTS",
      message: `Collection "${collectionName}" already exists`,
      hint: "Use a different collection name or delete the existing collection first",
      httpStatus: 409,
    });
  }
}

/**
 * Every version number in the attempt window is held by a live indexing run, so
 * this run has nowhere to build. Contention, not corruption: the versions are
 * legitimately owned and nothing was deleted.
 */
export class VersionedCollectionClaimError extends IngestError {
  constructor(baseCollectionName: string, firstVersion: number, attempts: number) {
    super({
      code: "INGEST_VERSION_CLAIM_FAILED",
      message: `Versions v${firstVersion}..v${firstVersion + attempts - 1} of "${baseCollectionName}" are all held by live indexing runs`,
      hint: "Wait for the runs in flight to finish, then retry. If nothing is actually indexing, the markers are stale and will age out within 10 minutes.",
      httpStatus: 409,
    });
  }
}

/**
 * An index operation reached a collection that is already being indexed — by an
 * earlier operation in this process whose background enrichment has not settled,
 * or by a run in another process whose markers are still fresh
 * (bd tea-rags-mcp-62pgi). Rejected, never queued: two runs on one collection
 * overwrite each other's run pointer and terminal markers.
 */
export class IndexingAlreadyInProgressError extends IngestError {
  constructor(path: string) {
    super({
      code: "INGEST_INDEXING_IN_PROGRESS",
      message:
        `Indexing of "${path}" is already running — in the background or in another session. ` +
        "Retry after it finishes; get_index_status shows its progress.",
      hint: "Wait until get_index_status no longer reports indexing or enrichment in progress, then retry.",
      httpStatus: 409,
    });
  }
}

/**
 * The collection's indexing lock file could not be read or written — the data
 * directory is missing permissions, or the path is not a directory. Not
 * contention: a lock held by another run is `IndexingAlreadyInProgressError`.
 */
export class IndexingLockUnavailableError extends IngestError {
  constructor(lockPath: string, cause?: Error) {
    super({
      code: "INGEST_INDEXING_LOCK_UNAVAILABLE",
      message: `Indexing lock "${lockPath}" could not be used${cause ? `: ${cause.message}` : ""}`,
      hint: "Check that the tea-rags data directory ($TEA_RAGS_DATA_DIR, default ~/.tea-rags) is a writable directory.",
      httpStatus: 500,
      cause,
    });
  }
}

/**
 * This process runs a build that is no longer the one on disk
 * (bd tea-rags-mcp-r4z09). A long-lived server keeps executing the build it
 * loaded, while its worker pools — rebuilt from a module path — load the build
 * on disk NOW. One run then speaks two builds: on taxdome every codegraph
 * prefetch failed against a daemon keyed by the other build, the run completed
 * anyway and ~1900 files kept no codegraph payload. Refused before any work,
 * because the only remedy is a fresh process.
 */
export class IndexingProcessBuildStaleError extends IngestError {
  constructor(build: { loaded: string; onDisk: string }) {
    super({
      code: "INGEST_PROCESS_BUILD_STALE",
      message:
        `The tea-rags build on disk changed since this process started (loaded ${build.loaded}, ` +
        `on disk ${build.onDisk}) — indexing was refused before any work, because this process's ` +
        "worker threads would load the new build and disagree with it mid-run",
      hint:
        "A rebuild (npm run build / npm install) replaced the build this process loaded at startup; reads (search, " +
        "find_symbol, graph) keep working. To index now, run the CLI in a fresh process — `tea-rags index-codebase " +
        "<path>` (or `--project <alias>`) loads the current build — or reconnect/restart the MCP server (`/mcp " +
        "reconnect`; a user action) and retry index_codebase. Retrying on this same process keeps refusing.",
      httpStatus: 503,
    });
  }
}

/** Required snapshot file is missing at the expected path. */
export class SnapshotMissingError extends IngestError {
  constructor(path: string) {
    super({
      code: "INGEST_SNAPSHOT_MISSING",
      message: `Snapshot not found at "${path}"`,
      hint: "Ensure the snapshot file exists and the path is correct",
      httpStatus: 404,
    });
  }
}

/** Snapshot data is corrupted (checksum mismatch, unparseable meta). */
export class SnapshotCorruptedError extends IngestError {
  constructor(detail: string, cause?: Error) {
    super({
      code: "INGEST_SNAPSHOT_CORRUPTED",
      message: `Snapshot corrupted: ${detail}`,
      hint: "Delete the snapshot and re-index the codebase with forceReindex=true",
      cause,
    });
  }
}

/** Pipeline method called before start(). */
export class PipelineNotStartedError extends IngestError {
  constructor(component: string) {
    super({
      code: "INGEST_PIPELINE_NOT_STARTED",
      message: `${component} not started`,
      hint: "Call start() before using the pipeline",
      httpStatus: 500,
    });
  }
}

/** Programming invariant violated in ingest domain. */
export class IngestInvariantError extends IngestError {
  constructor(detail: string) {
    super({
      code: "INGEST_INVARIANT_VIOLATED",
      message: `Invariant violated: ${detail}`,
      hint: "This is a programming error — report it as a bug",
      httpStatus: 500,
    });
  }
}

/** Incremental re-indexing failed unexpectedly. */
export class ReindexFailedError extends IngestError {
  constructor(detail: string, cause?: Error) {
    super({
      code: "INGEST_REINDEX_FAILED",
      message: `Incremental re-indexing failed: ${detail}`,
      hint: "Check server logs for details, or re-index with forceReindex=true",
      httpStatus: 500,
      cause,
    });
  }
}

/** Full indexing failed unexpectedly. */
export class IndexingFailedError extends IngestError {
  constructor(detail: string, cause?: Error) {
    super({
      code: "INGEST_INDEXING_FAILED",
      message: `Full indexing failed: ${detail}`,
      hint: "Check server logs for details, or retry with forceReindex=true",
      httpStatus: 500,
      cause,
    });
  }
}

/**
 * Marker base for errors that should quarantine the offending file instead of
 * aborting the pipeline or being silently dropped. Subclasses pin the pipeline
 * `phase` so the on-disk quarantine entry records where the breakage occurred.
 */
export abstract class QuarantinableIngestError extends IngestError {
  abstract readonly phase: QuarantinePhase;
}

/** Chunk exceeds the embedding model context after enforceMaxChunkSize split. */
export class ChunkOversizedError extends QuarantinableIngestError {
  readonly phase = "embed";

  constructor(relativePath: string, detail: string, cause?: Error) {
    super({
      code: "INGEST_CHUNK_OVERSIZED",
      message: `Chunk in "${relativePath}" oversized: ${detail}`,
      hint: "File quarantined; it will be retried automatically on the next index pass.",
      cause,
    });
  }
}

/** Embedding adapter rejected the input (4xx: malformed input, content policy). */
export class EmbeddingRejectedError extends QuarantinableIngestError {
  readonly phase = "embed";

  constructor(relativePath: string, detail: string, cause?: Error) {
    super({
      code: "INGEST_EMBEDDING_REJECTED",
      message: `Embedding rejected for "${relativePath}": ${detail}`,
      hint: "File quarantined; it will be retried automatically on the next index pass.",
      cause,
    });
  }
}

/** Qdrant returned 413 — the upsert payload for this file was too large. */
export class QdrantPayloadTooLargeError extends QuarantinableIngestError {
  readonly phase = "upsert";

  constructor(relativePath: string, detail: string, cause?: Error) {
    super({
      code: "INGEST_PAYLOAD_TOO_LARGE",
      message: `Qdrant payload too large for "${relativePath}": ${detail}`,
      hint: "File quarantined; it will be retried automatically on the next index pass.",
      cause,
    });
  }
}

/**
 * Stable, recognizable prefix for the graceful-degradation ladder's distinct
 * quarantine reason: a supported-language file whose AST parse genuinely failed
 * (parse threw OR `rootNode.hasError`) AND whose character fallback ALSO threw.
 * The composed `FileParseError` detail reads
 * `AST not processed: <parse cause> (character fallback also failed: <detail>)`,
 * surfacing BOTH what prevented parsing (the prominent root cause) and the
 * fallback failure. Carried in `QuarantineEntry.errorMessage` so the
 * `tea-rags doctor --quarantine` output distinguishes it from a generic parse
 * throw. A clean parse of a valid structureless file that merely yields zero
 * chunks is NOT this case (the AST was fine) and stays a generic FileParseError.
 */
export const AST_NOT_PROCESSED_REASON = "AST not processed";

/** tree-sitter or chunker threw while parsing the file. */
export class FileParseError extends QuarantinableIngestError {
  readonly phase = "parse";

  constructor(relativePath: string, detail: string, cause?: Error) {
    super({
      code: "INGEST_FILE_PARSE_FAILED",
      message: `Failed to parse "${relativePath}": ${detail}`,
      hint: "File quarantined; it will be retried automatically on the next index pass. A parse failure on valid source is usually a chunker bug — your agent can file a GitHub issue via the tea-rags:report-issue skill.",
      cause,
    });
  }
}

/** fs.readFile threw (permissions, broken symlink, etc.). */
export class FileReadError extends QuarantinableIngestError {
  readonly phase = "fs";

  constructor(relativePath: string, detail: string, cause?: Error) {
    super({
      code: "INGEST_FILE_READ_FAILED",
      message: `Failed to read "${relativePath}": ${detail}`,
      hint: "File quarantined; it will be retried automatically on the next index pass.",
      cause,
    });
  }
}

/**
 * A recipe file breaks the recipe format (bd tea-rags-mcp-hyp8y): `field` is
 * the frontmatter key at fault, or `file` / `frontmatter` for the whole, and
 * `reason` says what is wrong with it. A verdict on the content, so it is
 * deliberately NOT a {@link QuarantinableIngestError}: the same bytes fail the
 * same way on every pass, and only an edit of the file can change the answer.
 */
export class RecipeFormatError extends IngestError {
  readonly field: string;
  readonly reason: string;

  constructor(relativePath: string, field: string, reason: string, cause?: Error) {
    super({
      code: "INGEST_RECIPE_FORMAT_INVALID",
      message: `Invalid recipe "${relativePath}": ${field} ${reason}`,
      hint: "Fix the recipe file. It is skipped, not retried, until its content changes.",
      cause,
    });
    this.field = field;
    this.reason = reason;
  }
}

/**
 * A dispatched worker task exceeded the pool's per-dispatch liveness timeout —
 * the worker accepted the task and never responded (silent hang, e.g. a
 * tree-sitter NAPI native crash/deadlock under load, yl9tv). `WorkerDispatchPool`
 * recycles the hung worker so the pool recovers capacity, then rejects the
 * originating dispatch with this error so the caller fails the file fast instead
 * of hanging the whole pool forever.
 */
export class WorkerTimeoutError extends IngestError {
  constructor(poolName: string, requestLabel: string, timeoutMs: number) {
    super({
      code: "INGEST_WORKER_TIMEOUT",
      message: `${poolName} worker did not respond for "${requestLabel}" within ${timeoutMs}ms`,
      hint: "The hung worker was recycled and the pool recovered capacity. A genuinely large file may need a higher CHUNKER_WORKER_TIMEOUT_MS; otherwise this is a worker crash/deadlock worth reporting.",
      httpStatus: 504,
    });
  }
}

/**
 * The indexing marker could not be read, so whether a worktree seed is still
 * pending is unknown (bd tea-rags-mcp-k8gac). Thrown only where "unknown" and
 * "none" lead to different writes: a `--force-enrichments` recompute about to
 * stamp newer edge axes. Read as "none", the seed's full-axis stamp stays on
 * the marker and the next incremental settles it on top of the recompute's,
 * rolling those axes back. Nothing has been stamped when it is thrown.
 */
export class WorktreeSeedMarkerUnreadableError extends IngestError {
  constructor(collectionName: string, cause?: Error) {
    super({
      code: "INGEST_SEED_MARKER_UNREADABLE",
      message: `Could not read the indexing marker of "${collectionName}" to check for a pending worktree seed`,
      hint: "Nothing was stamped or rebuilt. Retry the run once Qdrant answers; the recompute re-reads the marker before it rebuilds anything.",
      httpStatus: 503,
      cause,
    });
  }
}

/**
 * The pending-worktree-seed rewrite on the indexing marker was answered with
 * Qdrant's `wait_timeout` and the write barrier never confirmed it within its
 * budget: the rewritten debt may not be persisted, and a debt that cannot be
 * confirmed must not be treated as settled (bd tea-rags-mcp-wjyaf).
 */
export class WorktreeSeedMarkerUnconfirmedError extends IngestError {
  constructor(collectionName: string) {
    super({
      code: "INGEST_SEED_MARKER_UNCONFIRMED",
      message: `Qdrant did not confirm the pending worktree seed rewrite on the indexing marker of "${collectionName}" within the write-barrier budget`,
      hint: "The seed is treated as still owed. Retry once Qdrant has drained its update queue, or raise QDRANT_TUNE_WRITE_BARRIER_BUDGET_MS.",
      httpStatus: 503,
    });
  }
}

/**
 * One or more files failed to delete during a reindex pass.
 * Carries the DeletionOutcome so callers can inspect which paths failed.
 */
export class PartialDeletionError extends IngestError {
  public readonly outcome: DeletionOutcome;

  constructor(outcome: DeletionOutcome) {
    const totalAttempted = outcome.succeeded.size + outcome.failed.size;
    super({
      code: "INGEST_PARTIAL_DELETION",
      message: `Failed to delete ${outcome.failed.size} of ${totalAttempted} files`,
      hint: "Rerun reindex to retry, or /tea-rags:force-reindex for full rebuild.",
      httpStatus: 500,
    });
    this.outcome = outcome;
  }
}
