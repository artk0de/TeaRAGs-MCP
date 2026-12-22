/**
 * Worker thread message protocol for the chunker pool.
 *
 * Pure structurally-cloneable types — no runtime, no `domains/language`
 * import — shared by the ingest-side `ChunkerPool` (which dispatches requests)
 * and the sibling worker ENTRY (`infra/worker.ts`, which constructs the engine
 * in-thread).
 *
 * The worker ENTRY lives next to this protocol in `domains/ingest`. It stays
 * free of any static `domains/language` import (eslint leaf-domain guard): the
 * concrete `LanguageFactory` / `DefaultSymbolIdComposer` and the native
 * language providers are loaded at runtime via a dynamic `import(path)` where
 * the path arrives as an injected string through `workerData`
 * (`ChunkerConfig.languageModulePath`). A runtime variable path is invisible to
 * the import guard, so no exemption is needed.
 */

import type { FileExtraction } from "../../../../../contracts/types/codegraph.js";
import type { CodeChunk, RecipeFormatViolation } from "../../../../../types.js";

export interface WorkerRequest {
  filePath: string;
  code: string;
  language: string;
  /** yl9tv — when true, the worker also runs the codegraph walker on the same
   *  parse and returns `extraction`. Off by default (chunk-only requests). */
  emitExtraction?: boolean;
}

export interface WorkerResponse {
  filePath: string;
  chunks: CodeChunk[];
  /** yl9tv — codegraph FileExtraction from the SAME parse, present iff the
   *  request set emitExtraction and the language has a walker. */
  extraction?: FileExtraction;
  /** bd tea-rags-mcp-s9b0d — module specifiers read off the SAME parse,
   *  present iff the language declares an import reader and the parse
   *  produced a tree. Absent → the ingest side runs its regex harvest. */
  imports?: string[];
  /**
   * bd tea-rags-mcp-hyp8y — the file breaks the recipe format. Sent as data and
   * not as `error`: crossing to the parent keeps only an error's message, and
   * the pool rebuilds a `RecipeFormatError` from this instead.
   */
  recipeFormatViolation?: RecipeFormatViolation;
  error?: string;
}
