/**
 * SourceFileIngestor — one source file's trip through the ingest pipeline:
 * read → pre-parse skip policy → chunk → submit to ChunkPipeline → telemetry.
 *
 * `processFiles` owns the fan-out (parallelLimit) and the shared accumulator;
 * this owns what happens to a single file. Splitting there keeps the batch
 * orchestration readable and gives the per-file decision sequence — three skip
 * gates, a chunk-limit early exit, a quarantine path — its own named steps
 * instead of one 240-line closure.
 *
 * Every exit emits exactly ONE `FILE_INGESTED` record (the invariant the skip
 * reasons exist to preserve), so a post-mortem sees every touched file.
 */

import { promises as fs } from "node:fs";

import { fileContentHash } from "../../../primitives/ids/index.js";
import type { CodeChunk, DeterministicSkipReason } from "../../../types.js";
import { RecipeFormatError } from "../errors/index.js";
import { classifyQuarantinable } from "../sync/index.js";
import type { ChunkPipeline } from "./chunk-pipeline.js";
import { toChunkPointInput } from "./chunk-point-payload.js";
import { assignNavigationAndDocSymbolId } from "./chunker/chunk-navigation.js";
import type { ChunkerPoolPort } from "./chunker/infra/pool.js";
import { detectLanguage } from "./chunker/language-config/index.js";
import { assignSymbolMass } from "./chunker/symbol-mass.js";
import { generateChunkId } from "./chunker/utils/chunk-id.js";
import { extractImportsExports } from "./chunker/utils/import-extractor.js";
import { sourceContentSkipReason } from "./file-chunk-points.js";
import type { FileProcessCallbacks, FileProcessorOptions, FileProcessResult } from "./file-process-types.js";
import { pipelineLog, type FileIngestRecord } from "./infra/debug-log/index.js";

/** Reasons a file is dropped BEFORE it is parsed — cheapest gates first. */
type PreParseSkipReason = Extract<FileIngestRecord["skipReason"], "delete-failed" | "secrets" | "compiled">;

/** Deterministic skips that carry no detail; a rejected recipe records its own (`#recordRejectedRecipe`). */
type RecordedSkipReason = Exclude<DeterministicSkipReason, "recipeFormat">;

/**
 * Pre-parse skips that are a function of content alone, under their persisted
 * name. `delete-failed` is absent: it is a run-state barrier, not a verdict.
 */
const DETERMINISTIC_SKIP_REASONS: Partial<Record<PreParseSkipReason, RecordedSkipReason>> = {
  secrets: "secretsGate",
  compiled: "compiled",
};

/** One backpressure wait slice; a refused chunk is retried after each. */
const BACKPRESSURE_WAIT_MS = 30_000;

/** What submitting one file's chunks to the pipeline produced. */
interface FileChunkSubmissionOutcome {
  chunksAdded: number;
  /** The run-wide `maxTotalChunks` ceiling cut this file short (partial file). */
  hitChunkLimit: boolean;
}

export interface SourceFileIngestorDeps {
  basePath: string;
  chunkerPool: ChunkerPoolPort;
  chunkPipeline: ChunkPipeline;
  options: FileProcessorOptions;
  callbacks?: FileProcessCallbacks;
  /** Shared accumulator — mutated in place across the concurrent fan-out. */
  result: FileProcessResult;
}

export class SourceFileIngestor {
  constructor(private readonly deps: SourceFileIngestorDeps) {}

  async ingest(filePath: string): Promise<void> {
    const { options, callbacks, result, basePath, chunkerPool } = this.deps;
    // Declared outside try/catch so the error-path emission can reference them
    // even when failure happens before assignment.
    let relativePath = filePath;
    let language = "unknown";
    let code: string | undefined;
    try {
      // Computed before readFile so the error/quarantine path keys the file
      // by its relative path even when the read itself fails.
      relativePath = filePath.startsWith(basePath) ? filePath.slice(basePath.length + 1) : filePath;
      code = await fs.readFile(filePath, "utf-8");
      const bytes = Buffer.byteLength(code, "utf8");
      language = detectLanguage(filePath);

      const skipReason = this.preParseSkipReason(filePath, relativePath, code, language);
      if (skipReason) {
        if (skipReason === "secrets") {
          result.errors.push(`Skipped ${filePath}: potential secrets detected`);
        }
        const recordedReason = DETERMINISTIC_SKIP_REASONS[skipReason];
        if (recordedReason) await this.recordDeterministicSkip(relativePath, recordedReason, code);
        this.report({ path: relativePath, language, bytes, chunks: 0, parseMs: 0, skipped: true, skipReason });
        return;
      }

      const parseStart = Date.now();
      const {
        chunks,
        extraction,
        imports: astImports,
      } = await chunkerPool.processFile(filePath, code, language, options.onFileExtraction !== undefined);
      const parseMs = Date.now() - parseStart;
      pipelineLog.addStageTime("parse", parseMs);
      // The chunk parse's own read wins (bd tea-rags-mcp-s9b0d): it sees a
      // statement across line breaks. The regex harvest covers a language with
      // no reader and a file whose parse produced no tree.
      const imports = astImports ?? extractImportsExports(code, language).imports;

      // yl9tv cross-pass — tee the codegraph extraction (from the chunker's
      // single parse) to the enrichment coordinator with a root-relative
      // relPath, so the codegraph provider's spill is fed from here instead of
      // re-parsing on the main thread.
      if (extraction && options.onFileExtraction) {
        extraction.relPath = relativePath;
        options.onFileExtraction(extraction);
      }

      // Post-process: doc symbolIds + navigation links
      assignNavigationAndDocSymbolId(chunks, basePath);
      // Post-process: symbol mass over the file's full chunk array. Runs
      // after doc symbolIds so documentation chunks are already identifiable.
      assignSymbolMass(chunks, code);

      // Apply chunk limits if configured
      const chunksToAdd = options.maxChunksPerFile ? chunks.slice(0, options.maxChunksPerFile) : chunks;
      const submission = await this.submitChunks(filePath, chunksToAdd, imports);

      if (submission.hitChunkLimit) {
        // Partial file — counter never advances; emit explicit skip so the
        // file still appears in post-mortem telemetry with skipReason.
        this.report({
          path: relativePath,
          language,
          bytes,
          chunks: submission.chunksAdded,
          parseMs,
          skipped: true,
          skipReason: "chunk-limit",
        });
        return;
      }

      result.filesProcessed++;
      await this.leaveQuarantine(relativePath);
      // Blank content is the one deterministic skip the chunker decides: no
      // chunk, nothing to store. Any chunk at all clears a stale skip record.
      if (chunksToAdd.length === 0 && code.trim() === "") {
        await this.recordDeterministicSkip(relativePath, "emptyFile", code);
      } else if (chunksToAdd.length > 0) {
        await options.skippedFileStore?.clear(relativePath);
      }
      callbacks?.onFileProcessed?.(filePath, chunksToAdd.length);
      this.report({ path: relativePath, language, bytes, chunks: chunksToAdd.length, parseMs });
    } catch (error) {
      if (error instanceof RecipeFormatError && code !== undefined) {
        await this.recordRejectedRecipe(relativePath, language, code, error);
        return;
      }
      await this.recordFailure(filePath, relativePath, language, error);
    }
  }

  /**
   * Gates that run BEFORE parse/chunk, cheapest first — each one saves the full
   * parse cost on a file that must not reach the index.
   *
   * 1. Phase 3.2 reindex barrier: a file whose delete silently failed must not
   *    be re-upserted (orphan duplicates).
   * 2. Secrets: never embed credential-looking content from non-test files.
   * 3. 9oq5e Layer 2 — CONTENT net for a compiled JS bundle that slipped past
   *    the scanner's path-based ignore (e.g. committed under src/). Such a
   *    bundle is readable-but-compiled: it blows the tree-sitter parse budget
   *    (~51s for a 268KB d3.js) and pollutes a code RAG. JS-family only — gated
   *    on extension so .mjs/.cjs (which detectLanguage reports as "unknown")
   *    are still covered.
   *
   * 2 and 3 are `sourceContentSkipReason`, shared with every reader that must
   * see a file the way ingest stores it.
   */
  private preParseSkipReason(
    filePath: string,
    relativePath: string,
    code: string,
    language: string,
  ): PreParseSkipReason | undefined {
    const { coordinator } = this.deps.options;
    if (coordinator && !coordinator.canUpsertForFile(relativePath)) return "delete-failed";
    return sourceContentSkipReason(filePath, relativePath, code, language, this.deps.basePath);
  }

  /**
   * Hand this file's chunks to the pipeline one at a time, respecting the
   * run-wide chunk ceiling and the pipeline's backpressure signal, and track
   * each accepted chunk for git enrichment.
   */
  private async submitChunks(
    filePath: string,
    chunksToAdd: CodeChunk[],
    imports: string[],
  ): Promise<FileChunkSubmissionOutcome> {
    const { options, result, chunkPipeline, basePath } = this.deps;
    let chunksAdded = 0;

    for (const chunk of chunksToAdd) {
      // Check total chunk limit
      if (options.maxTotalChunks && result.chunksCreated >= options.maxTotalChunks) {
        return { chunksAdded, hitChunkLimit: true };
      }

      const baseChunk = toChunkPointInput(chunk, imports);

      // A backpressured pipeline refuses the chunk (`addChunk` → false) and
      // keeps no copy, and a wait can time out with the pause still on — so
      // resubmit until accepted. A refused chunk left unsent is missing from
      // the index while the snapshot lists its file (GitHub #10). The pause
      // always lifts: every dequeue re-judges it (`ChunkPipeline#onQueueChange`).
      const chunkId = generateChunkId(chunk);
      while (!chunkPipeline.addChunk(baseChunk, chunkId, basePath)) {
        await chunkPipeline.waitForBackpressure(BACKPRESSURE_WAIT_MS);
      }
      result.chunksCreated++;
      chunksAdded++;

      // Track for git enrichment
      if (options.enableGitMetadata) {
        const entries = result.chunkMap.get(filePath) || [];
        entries.push({
          chunkId,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          lineRanges: chunk.metadata.lineRanges,
          // The enrichment policy's size input (bd tea-rags-mcp-2brzq).
          ...(chunk.metadata.moduleLines !== undefined ? { moduleLines: chunk.metadata.moduleLines } : {}),
        });
        result.chunkMap.set(filePath, entries);
      }
    }

    return { chunksAdded, hitChunkLimit: false };
  }

  /**
   * Poison-pill quarantine: record read/parse failures so the file is retried
   * on the next pass instead of vanishing from the index. Falls through to the
   * plain "error" skip path when no store is wired or the error is
   * non-quarantinable (transient infra / programming invariant).
   */
  private async recordFailure(filePath: string, relativePath: string, language: string, error: unknown): Promise<void> {
    const { options, result } = this.deps;
    const errorMessage = error instanceof Error ? error.message : String(error);
    result.errors.push(`Skipped ${filePath}: ${errorMessage}`);

    const quarantinable = options.quarantineStore ? classifyQuarantinable(error, relativePath) : null;
    if (options.quarantineStore && quarantinable) {
      await options.quarantineStore.markFailed(relativePath, quarantinable);
    } else {
      // Not quarantined, so nothing else would retry it: the record keeps the
      // path out of the saved snapshot until it ingests (bd tea-rags-mcp-muj77).
      const errorClass = error instanceof Error ? error.constructor.name : typeof error;
      await options.skippedFileStore?.recordRuntimeError(relativePath, errorClass);
    }

    this.report({
      path: relativePath,
      language,
      bytes: 0,
      chunks: 0,
      parseMs: 0,
      skipped: true,
      skipReason: quarantinable ? "quarantined" : "error",
    });
  }

  /** Persist a deliberate no-points verdict so a snapshot-vs-points check reads it as a skip, not a loss. */
  private async recordDeterministicSkip(relativePath: string, reason: RecordedSkipReason, code: string): Promise<void> {
    await this.deps.options.skippedFileStore?.record(relativePath, reason, fileContentHash(code));
  }

  /**
   * A file that breaks the recipe format is a verdict on its content (bd
   * tea-rags-mcp-hyp8y): recorded with the field and reason, never retried until
   * it changes — so it leaves the quarantine too. The run reports it from the
   * record (`IndexStats.rejectedRecipeFiles`), not as an error. Its previous
   * point is already gone: a modified file's points are deleted before it is
   * re-ingested.
   */
  private async recordRejectedRecipe(
    relativePath: string,
    language: string,
    code: string,
    { field, reason }: RecipeFormatError,
  ): Promise<void> {
    const { skippedFileStore } = this.deps.options;
    await skippedFileStore?.recordRejectedRecipe(relativePath, { field, reason }, fileContentHash(code));
    await this.leaveQuarantine(relativePath);
    this.report({
      path: relativePath,
      language,
      bytes: Buffer.byteLength(code, "utf8"),
      chunks: 0,
      parseMs: 0,
      skipped: true,
      skipReason: "recipe-format",
    });
  }

  /** A quarantined file this pass retried and got an answer for is un-quarantined. */
  private async leaveQuarantine(relativePath: string): Promise<void> {
    const { quarantineStore, quarantinedRetry } = this.deps.options;
    if (quarantineStore && quarantinedRetry?.has(relativePath)) await quarantineStore.clear(relativePath);
  }

  private report(record: FileIngestRecord): void {
    pipelineLog.fileIngested({ component: "FileProcessor" }, record);
  }
}
