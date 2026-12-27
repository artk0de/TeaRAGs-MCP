/**
 * SymbolsTrajectory L2 — the slice-1 codegraph trajectory.
 *
 * Wraps the codegraph-symbols provider + signals + presets in a single
 * `Trajectory` instance. Created by `createCodegraphTrajectories` (L1
 * factory) when codegraph is enabled.
 */

import { CODEGRAPH_SYMBOLS_PROVIDER_KEY } from "../../../../contracts/codegraph-payload.js";
import type { WorkerEnrichmentDescriptor } from "../../../../contracts/types/provider.js";
import type { Trajectory } from "../../../../contracts/types/trajectory.js";
import { codegraphFilters } from "./filters.js";
import { CODEGRAPH_SYMBOLS_CHUNK_SIGNALS, CODEGRAPH_SYMBOLS_FILE_SIGNALS } from "./payload-signals.js";
import { CodegraphEnrichmentProvider, type CodegraphProviderDeps } from "./provider.js";
import { CODEGRAPH_SYMBOLS_DERIVED_SIGNALS } from "./rerank/derived-signals/index.js";
import { CODEGRAPH_SYMBOLS_PRESETS } from "./rerank/presets/index.js";

/**
 * Symbols trajectory deps = provider deps plus the optional worker-pool
 * descriptor. The descriptor is NOT a provider dep (it's the 2nd ctor arg,
 * data-only), so it rides alongside rather than inside `CodegraphProviderDeps`.
 */
export type SymbolsTrajectoryDeps = CodegraphProviderDeps & {
  workerDescriptor?: WorkerEnrichmentDescriptor;
};

export function createSymbolsTrajectory(deps: SymbolsTrajectoryDeps): Trajectory {
  // Spread preserves both routing modes — pool (production via bootstrap)
  // and direct graphDb/symbolTable (tests). `CodegraphEnrichmentProvider`
  // enforces the "exactly one mode" invariant in its constructor.
  const { workerDescriptor, ...providerDeps } = deps;
  const provider = new CodegraphEnrichmentProvider(
    {
      ...providerDeps,
      derivedSignals: CODEGRAPH_SYMBOLS_DERIVED_SIGNALS,
      presets: CODEGRAPH_SYMBOLS_PRESETS,
    },
    workerDescriptor,
  );
  return {
    key: CODEGRAPH_SYMBOLS_PROVIDER_KEY,
    name: "CodegraphSymbols",
    description: "Symbol-level dependency graph and Tier 1 metrics",
    payloadSignals: [...CODEGRAPH_SYMBOLS_FILE_SIGNALS, ...CODEGRAPH_SYMBOLS_CHUNK_SIGNALS],
    derivedSignals: CODEGRAPH_SYMBOLS_DERIVED_SIGNALS,
    filters: codegraphFilters,
    presets: CODEGRAPH_SYMBOLS_PRESETS,
    enrichment: provider,
  };
}

export { CodegraphEnrichmentProvider } from "./provider.js";
export { CODEGRAPH_LANGUAGES, type CodegraphLanguageConfig } from "./provider.js";
export { CODEGRAPH_LANGUAGE_BY_EXTENSION } from "./file-extractor.js";
export {
  extractFileInMemory,
  type InMemoryExtractionContext,
  type InMemoryExtractionDeps,
} from "./in-memory-extraction.js";
export {
  buildIdentifierRows,
  collectIdentifierFinderVocabulary,
  type IdentifierFinderVocabulary,
  isConstructorSymbol,
} from "./identifier-rows.js";
export { InMemoryGlobalSymbolTable } from "./symbol-table.js";
export { symbolDefinitionsOf } from "./symbol-definitions.js";
export { recomputeGraphMetrics } from "./graph-finalizer.js";
export { buildFileEdgeRunMaps, fileEdgeRowLanguages, type FileEdgeRunMaps } from "./file-edge-run-maps.js";
export { runtimeImportExtraction, typeOnlyImportExtraction } from "./import-channels.js";
export { CODEGRAPH_SYMBOLS_FILE_SIGNALS, CODEGRAPH_SYMBOLS_CHUNK_SIGNALS } from "./payload-signals.js";
export { codegraphFilters } from "./filters.js";
export { CODEGRAPH_SYMBOLS_DERIVED_SIGNALS } from "./rerank/derived-signals/index.js";
export { CODEGRAPH_SYMBOLS_PRESETS } from "./rerank/presets/index.js";
export {
  CodegraphChunkSettlementTally,
  settleCodegraphChunkSignals,
  type CodegraphChunkRangeSource,
  type CodegraphStoredChunk,
} from "./chunk-signal-settlement.js";
export * from "./path-tracing/index.js";
export * from "./call-tree/index.js";
export * from "./boundary-diagnostics/index.js";
export * from "./edge-overlay/index.js";
export * from "./restructure/index.js";
export * from "./dependency-norms/index.js";
