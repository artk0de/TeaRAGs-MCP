/**
 * Chunker worker thread entry point — the SECOND composition root (spec §5),
 * relocated next to the `ChunkerPool` inside `domains/ingest` (it spawns the
 * thread, so the entry is its ingest-local sibling).
 *
 * A worker thread cannot receive the main process's DI graph (functions /
 * native handles are not structured-cloneable across `postMessage`), so the
 * chunker engine is wired HERE, symmetric to the main composition root. The
 * engine needs three things the leaf `domains/language` domain owns — the
 * concrete `LanguageFactory`, the `DefaultSymbolIdComposer`, and the native
 * `RubyLanguage` provider (built by the factory). `domains/ingest` MUST NOT
 * import `domains/language` (eslint leaf-domain guard), so they are loaded at
 * RUNTIME via a dynamic `import(path)` where `path` is an injected string
 * (`ChunkerConfig.languageModulePath`, threaded through `workerData` by the
 * composition root). A runtime variable path is invisible to the import guard —
 * NO static import, NO exemption. ALL languages are native `domains/language/<lang>`
 * providers built by the factory itself. See `.claude/rules/domain-boundaries.md`
 * + spec §5.
 *
 * Each worker thread creates its own `TreeSitterChunker` with independent
 * Parser instances. node-tree-sitter's native parse is process-globally
 * thread-unsafe (concurrent parses across threads corrupt the tree), so the
 * single-flight discipline is enforced UPSTREAM by the pool (one parse worker)
 * — not by per-thread isolation (yl9tv).
 *
 * Protocol (`./worker-protocol.ts`):
 *   Receives: WorkerRequest { filePath, code, language, emitExtraction? }
 *   Returns:  WorkerResponse { filePath, chunks, extraction?, error? }
 *
 * When `emitExtraction` is set (codegraph enabled), the worker runs the
 * language walker on the SAME parse it chunked with and returns a codegraph
 * `FileExtraction` alongside the chunks — eliminating the main-thread re-parse.
 */

import { isMainThread } from "node:worker_threads";

import {
  collectDependencyManifestSources,
  readDeclaredDependenciesByLanguage,
} from "../../../../../adapters/filesystem/dependency-manifests.js";
import type { FileExtraction } from "../../../../../contracts/types/codegraph.js";
import type {
  CollectSymbolsFn,
  LanguageFactoryDescriptor,
  SymbolIdComposer,
} from "../../../../../contracts/types/language.js";
import type { ChunkerConfig } from "../../../../../types.js";
import { RecipeFormatError } from "../../../errors/index.js";
import { applyWorkerDebug, createWorkerRuntime } from "../../infra/worker-dispatch/index.js";
import { TreeSitterChunker } from "../tree-sitter.js";
import { extractFromChunkerParse, type ChunkerEngine } from "./cross-pass-extraction.js";
import type { WorkerRequest, WorkerResponse } from "./worker-protocol.js";

/**
 * Runtime shape of the dynamically-imported `domains/language` barrel. Typed
 * against the `contracts/` interfaces only — never the concrete classes — so
 * this file carries no static `domains/language` dependency. The composition
 * layer guarantees these exports exist (`domains/language/index.ts`).
 */
interface LanguageModule {
  LanguageFactory: new () => LanguageFactoryDescriptor;
  DefaultSymbolIdComposer: new () => SymbolIdComposer;
  /** yl9tv — pure kernel symbol-range collector, run on the chunk parse when
   *  a request asks for a codegraph extraction. */
  collectSymbols: CollectSymbolsFn;
}

/**
 * Build the chunker engine in-thread. Loads the concrete language module from
 * the injected path, constructs the factory (which builds every native language
 * provider itself), and wires the engine. The `ambiguousResolveMode` is
 * irrelevant here — the worker only chunks, never invokes a codegraph resolver —
 * so the factory is constructed with no options.
 */
async function buildChunker(config: ChunkerConfig): Promise<ChunkerEngine> {
  if (!config.languageModulePath) {
    // Programming error: the pool composition root must inject the path. The
    // worker cannot import the module statically, so there is no fallback.
    throw new Error("ChunkerConfig.languageModulePath is required in the worker thread");
  }
  const lang = (await import(config.languageModulePath)) as LanguageModule;
  const languageFactory = new lang.LanguageFactory();
  // bd tea-rags-mcp-zkd96 — the factory's provider modules are lazy; the worker
  // chunks arbitrary languages, so load the full set once at engine build.
  await languageFactory.preload?.();
  const composer = new lang.DefaultSymbolIdComposer();
  const chunker = new TreeSitterChunker(config, composer, languageFactory);
  return {
    chunker,
    languageFactory,
    composer,
    collectSymbols: lang.collectSymbols,
    // Walked ONCE per worker, here rather than per request: the manifests do not
    // move during a run, and this is the first point that has both the project
    // root and a factory able to say which files are manifests. No root (tests,
    // the main-thread chunker) ⇒ undefined ⇒ every vocabulary active.
    declaredDependencies:
      config.projectRoot === undefined
        ? undefined
        : readDeclaredDependenciesByLanguage(config.projectRoot, collectDependencyManifestSources(languageFactory)),
  };
}

const runtime = createWorkerRuntime<ChunkerConfig, WorkerRequest>();
// Build the engine once per thread/process. The async load is awaited before
// the first request is serviced: requests that arrive during load queue behind
// the promise, preserving order.
const chunkerPromise = runtime.init().then(async (config) => {
  // Adopt the parent's debug flag first: this process has a fresh module
  // registry, so chunker-side debug output is silent without it (372we).
  applyWorkerDebug(config);
  return buildChunker(config);
});
// ThreadWorkerRuntime.onShutdown closes parentPort (clean NAPI-destructor exit),
// after which the thread drains and ends on its own. process.exit(0) belongs to
// the forked-process path ONLY: from a worker thread it would terminate the
// HOST process (bd tea-rags-mcp-m9g7k), so it is gated on owning the process.
runtime.onShutdown(() => {
  if (isMainThread) process.exit(0);
});
runtime.onRequest((request) => {
  void (async () => {
    try {
      const engine = await chunkerPromise;
      const { chunks, tree, imports } = await engine.chunker.chunkWithTree(
        request.code,
        request.filePath,
        request.language,
      );
      // yl9tv — when codegraph is enabled the request sets `emitExtraction`;
      // run the walker on the SAME parse instead of re-parsing on the main
      // thread. `tree` is non-null iff the parse succeeded for a code
      // language; a missing walker (doc/unsupported) yields no extraction.
      let extraction: FileExtraction | undefined;
      if (request.emitExtraction && tree) {
        extraction = await extractFromChunkerParse(engine, request, tree);
      }
      runtime.respond({
        filePath: request.filePath,
        chunks,
        ...(extraction ? { extraction } : {}),
        ...(imports ? { imports } : {}),
      } satisfies WorkerResponse);
    } catch (error) {
      if (error instanceof RecipeFormatError) {
        runtime.respond({
          filePath: request.filePath,
          chunks: [],
          recipeFormatViolation: { field: error.field, reason: error.reason },
        } satisfies WorkerResponse);
        return;
      }
      runtime.respond({
        filePath: request.filePath,
        chunks: [],
        error: error instanceof Error ? error.message : String(error),
      } satisfies WorkerResponse);
    }
  })();
});
