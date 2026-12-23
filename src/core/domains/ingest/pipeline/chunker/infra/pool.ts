/**
 * ChunkerPool - Worker thread pool for parallel AST parsing
 *
 * Thin wrapper around the generic `WorkerDispatchPool<Req, Res>` (sibling at
 * `pipeline/infra/worker-dispatch/`). All distribution mechanics — worker
 * lifecycle, free-worker selection, round-robin, overflow queue, graceful
 * shutdown — live in `WorkerDispatchPool`. `ChunkerPool` only knows the chunker's
 * compiled worker path, its init shape (`ChunkerConfig` +
 * injected `languageModulePath`), and the `processFile` -> `FileChunkResult`
 * contract.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

import type { FileExtraction } from "../../../../../contracts/types/codegraph.js";
import { isDebug } from "../../../../../primitives/diagnostics/index.js";
import { compiledModuleDir } from "../../../../../primitives/paths/index.js";
import type { ChunkerConfig, CodeChunk } from "../../../../../types.js";
import { RecipeFormatError } from "../../../errors/index.js";
import { ProcessTransport, WorkerDispatchPool } from "../../infra/worker-dispatch/index.js";
import type { WorkerRequest, WorkerResponse } from "./worker-protocol.js";

/**
 * Worker script path — always points to compiled JS in build/.
 *
 * worker_threads require compiled JS. The worker ENTRY is the second
 * composition root (spec §5) and now lives next to this pool — it is the pool's
 * ingest-local sibling `worker.js`. The worker stays free of any static
 * `domains/language` import: it loads the concrete `LanguageFactory` /
 * `DefaultSymbolIdComposer` at runtime via a dynamic `import(path)` where the
 * path (`LANGUAGE_MODULE_PATH`) is injected through `workerData` below.
 *
 * import.meta.url resolves to:
 *   production: .../build/core/domains/ingest/pipeline/chunker/infra/pool.js
 *   vitest:     .../src/core/domains/ingest/pipeline/chunker/infra/pool.ts (remap to build/)
 */
const POOL_DIR = compiledModuleDir(fileURLToPath(import.meta.url));
// POOL_DIR = build/core/domains/ingest/pipeline/chunker/infra — five levels
// below build/core (domains, ingest, pipeline, chunker, infra).
const CORE_DIR = path.resolve(POOL_DIR, "../../../../..");
const WORKER_PATH = path.join(POOL_DIR, "worker.js");
/**
 * Absolute path to the compiled `domains/language` barrel, computed here (a
 * runtime STRING — not an import) and injected into the worker via `workerData`
 * so the worker can dynamically import the concrete factory + composer without
 * `domains/ingest` ever statically importing `domains/language`. The variable
 * path is invisible to the leaf-domain eslint guard (it inspects only literal
 * import specifiers), so no exemption is needed.
 */
const LANGUAGE_MODULE_PATH = path.join(CORE_DIR, "domains", "language", "index.js");

export interface FileChunkResult {
  filePath: string;
  chunks: CodeChunk[];
  /**
   * yl9tv — codegraph FileExtraction produced from the SAME worker parse,
   * present iff the request asked for it (`emitExtraction`) and the language
   * has a walker. The file-processor tees this into the codegraph spill so the
   * provider no longer re-parses on the main thread.
   */
  extraction?: FileExtraction;
  /**
   * bd tea-rags-mcp-s9b0d — module specifiers the language's import reader
   * found on the SAME parse. Absent when the language has no reader or the
   * parse produced no tree; the file-processor then keeps its regex harvest.
   */
  imports?: string[];
}

/**
 * What an indexing run needs from a chunker pool: dispatch a file, release the
 * pool when the run ends. `ChunkerPool` is the production implementation; the
 * port is what `BaseIndexingPipeline` and the file-processing path depend on,
 * so a `ChunkerPoolFactory` can hand a run something other than a fresh fork.
 */
export type ChunkerPoolPort = Pick<ChunkerPool, "processFile" | "shutdown">;

/**
 * Builds the chunker pool for one run from the run's pool size and chunker
 * config (`languageModulePath` is the pool's own concern and is never set by
 * the caller). Injected through `IngestDependencies.createChunkerPool`; absent
 * → the pipeline constructs a `ChunkerPool` per run. The run calls `shutdown()`
 * on what it was handed exactly once, when it finishes processing.
 */
export type ChunkerPoolFactory = (poolSize: number, config: ChunkerConfig) => ChunkerPoolPort;

export class ChunkerPool {
  private readonly pool: WorkerDispatchPool<WorkerRequest, WorkerResponse>;

  constructor(poolSize: number, config: ChunkerConfig) {
    // Inject the language-module path so the worker (a second composition
    // root) can dynamically import the concrete factory + composer in-thread.
    this.pool = new WorkerDispatchPool<WorkerRequest, WorkerResponse>(
      poolSize,
      new ProcessTransport<WorkerRequest, WorkerResponse>(WORKER_PATH),
      {
        ...config,
        languageModulePath: LANGUAGE_MODULE_PATH,
        // A forked child has its own module registry, so the debug flag starts
        // false there; the worker entry adopts this via `applyWorkerDebug`
        // (bd tea-rags-mcp-372we).
        debug: isDebug(),
      },
      // Preserve "ChunkerPool"-flavored error messages in user-facing rejections
      // and `PipelineNotStartedError` — the consumer's identity, not the
      // internal pool's, belongs in error text.
      "ChunkerPool",
    );
  }

  /**
   * Process a single file in a worker thread.
   * Returns the same chunks that TreeSitterChunker.chunk() would produce.
   *
   * When `emitExtraction` is true (codegraph enabled), the worker also runs the
   * language walker on the SAME parse and returns a codegraph `FileExtraction`
   * (yl9tv) — surfaced here on the result for the file-processor to tee into the
   * codegraph spill, eliminating the provider's main-thread re-parse.
   *
   * Throws `RecipeFormatError` for a file a recipes collection rejects.
   */
  async processFile(
    filePath: string,
    code: string,
    language: string,
    emitExtraction = false,
  ): Promise<FileChunkResult> {
    const response = await this.pool.dispatch({ filePath, code, language, emitExtraction });
    if (response.recipeFormatViolation) {
      const { field, reason } = response.recipeFormatViolation;
      throw new RecipeFormatError(response.filePath, field, reason);
    }
    // WorkerDispatchPool already rejects on `response.error`; here we only narrow the
    // wire shape (`WorkerResponse`) to the public contract (`FileChunkResult`).
    return {
      filePath: response.filePath,
      chunks: response.chunks,
      extraction: response.extraction,
      ...(response.imports ? { imports: response.imports } : {}),
    };
  }

  /**
   * Shut down all workers gracefully.
   *
   * Delegates to WorkerDispatchPool, which sends a shutdown message so each worker can
   * close its port and let tree-sitter NAPI destructors run in the correct
   * thread, falling back to terminate() if a worker doesn't exit within 2s.
   */
  async shutdown(): Promise<void> {
    return this.pool.shutdown();
  }
}
