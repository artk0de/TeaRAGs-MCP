/**
 * Collection-completion hook — the seam through which a codegraph sub-graph
 * other than symbols rebuilds its tables at the end of an enrichment run
 * (bd tea-rags-mcp-x4rpp).
 *
 * The symbols provider owns the codegraph family's one run lifecycle and runs
 * the hooks through ONE seam, `CodegraphEnrichmentProvider#completeCollection`,
 * on its main-thread instance: after an enrichment run settled and the worker
 * released its run state (`EnrichmentCoordinator#completeRun`), or from a
 * reindex that opened no enrichment run — deletion-only, nothing to chunk (bd
 * tea-rags-mcp-l1ot.2) — so a hook must be cheap when its inputs did not move.
 * Never from the worker's finalize (bd tea-rags-mcp-vtuu4): a hook allocating
 * beside the whole-project `ts.Program` ran a large repository's enrichment
 * worker out of heap. A sub-graph that derives its tables from the collection
 * as a whole — not per file, and without a payload of its own yet — plugs in
 * here instead of registering a second enrichment provider, which would stamp a
 * marker onto every point of every index for no payload.
 *
 * Hooks run best-effort, after the symbol graph's own metrics: a hook that
 * throws is logged and never fails the run.
 *
 * A hook may READ the symbol graph (`listAllSymbols`, `listFileContentHashes`);
 * it writes only its own tables.
 */

import type { CodegraphDocReferenceStore } from "./codegraph-storage.js";
import type { GraphDbClient } from "./codegraph.js";

/** What a hook gets at collection completion. */
export interface CodegraphCollectionCompletionContext {
  /** Absolute root of the indexed project (the codegraph provider's `resolveRoot`). */
  projectRoot: string;
  /**
   * The collection's graph DB, write-capable (daemon-proxied in production):
   * the write methods of the sub-graphs that rebuild here (temporal co-change,
   * doc references) and two reads of the symbol graph.
   */
  graphDb: Pick<
    GraphDbClient,
    | "readTemporalCochangeMeta"
    | "replaceTemporalCochange"
    | "replaceTemporalSymbolCommits"
    | "storedTemporalSymbolCommitFilePaths"
    | "deleteTemporalSymbolCommitFiles"
    | "listAllSymbols"
    | "listEnvVariableReads"
    | "getEnvVariableReadCoverage"
    | "replaceEnvSampleNames"
    | "listFileContentHashes"
  > &
    CodegraphDocReferenceStore;
  /**
   * The run's per-file SHA256 over the project (relPath → hash), the same map
   * the run stamps onto its provider rows (`EnrichmentCoordinator`'s run
   * hashes). Absent when the run had none — a hook that diffs files against it
   * then processes nothing and keeps what it stored. A `""` value is a file the
   * run knows of without a hash.
   */
  fileContentHashes?: ReadonlyMap<string, string>;
  /**
   * True only when the run covered the whole corpus over every language, so a
   * file missing from `fileContentHashes` is really gone. Absent or false — an
   * incremental reindex, a language-restricted run, an early return — and a
   * hook must not delete what it stored for files it was not told about.
   */
  runCoversCorpus?: boolean;
  /**
   * True when `fileContentHashes` lists every file of the project tree — the
   * working-tree scan, whatever subset the run enriched — so a file missing
   * from it is gone (bd tea-rags-mcp-onfsj). Distinct from `runCoversCorpus`:
   * an incremental reindex's map is the whole scan although its run is a
   * subset, while a recompute with no sync leg carries a synthetic map of the
   * stored files it selected. Absent or false — and a hook must not delete
   * what it stored for files the map does not name.
   */
  fileContentHashesComplete?: boolean;
  /**
   * Project-relative POSIX paths of every file the project's docs-type
   * sub-collections own right now (bd tea-rags-mcp-u7z8h) — the whole set,
   * whatever the run touched. Such a child usually runs with codegraph off, so
   * no hook of its own builds its markdown; the parent's doc-reference hook
   * takes it into its doc set. Disjoint from `fileContentHashes` (routing sends
   * a file to one side), never part of the link-target set. Absent → the
   * project has no docs sub-collection, or the caller does not know them.
   */
  subCollectionDocFiles?: readonly string[];
}

export interface CodegraphCollectionCompletionHook {
  /** Names the hook in the failure log line. */
  readonly name: string;
  onCollectionComplete: (context: CodegraphCollectionCompletionContext) => Promise<unknown>;
}
