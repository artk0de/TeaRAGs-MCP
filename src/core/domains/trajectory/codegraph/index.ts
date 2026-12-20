/**
 * Codegraph L1 family factory.
 *
 * The shared `Trajectory` contract is unchanged. `TrajectoryRegistry`
 * sees only L2 trajectories (slice 1: SymbolsTrajectory; slice 5+:
 * TemporalTrajectory etc.). The factory exists so a single config flag
 * (`CODEGRAPH_DISABLED`) toggles the whole family on or off without
 * leaking a `family` marker into the shared contract.
 */

import type { GraphDbClientPoolPort } from "../../../contracts/types/codegraph-pool.js";
import type { AmbiguousResolveMode, TemporalSymbolCommitBuffer } from "../../../contracts/types/codegraph.js";
import type {
  CollectSymbolsFn,
  LanguageFactoryDescriptor,
  RustCallSiteSourceConfig,
  SymbolIdComposer,
} from "../../../contracts/types/language.js";
import type { PipelinePhaseLog } from "../../../contracts/types/pipeline-phase-log.js";
import type { WorkerEnrichmentDescriptor } from "../../../contracts/types/provider.js";
import type { Trajectory } from "../../../contracts/types/trajectory.js";
import { createDocReferenceHooks, type DocReferenceBuilderDeps } from "./doc-references/index.js";
import type { CodegraphExclusionOptions } from "./exclusion/index.js";
import { createSymbolsTrajectory } from "./symbols/index.js";
import {
  createTemporalCochangeHooks,
  createTemporalTrajectory,
  type TemporalCochangeConfig,
} from "./temporal/index.js";

/**
 * Codegraph wiring deps — the trajectory family relies on a
 * **per-collection** pool of DuckDB clients rather than a single shared
 * graph DB. The pool lazily opens / migrates / hydrates
 * `<dataDir>/codegraph/<collectionName>.duckdb` on first use for each
 * indexed project, eliminating PK collisions between projects and
 * localising DuckDB's single-writer file lock to within one project's
 * scope.
 *
 * Call resolvers (TS, Python, Go, …) are process-scoped and carried by each
 * native `domains/language/<lang>` provider, reached via the injected
 * `LanguageFactoryDescriptor` — not threaded as a separate map here.
 */
export interface CodegraphDeps {
  pool: GraphDbClientPoolPort;
  /**
   * Cross-language symbolId mapper injected into the provider's `joinSymbol`
   * (replacing the local `#`/`.`/scopeSeparator convention logic). Typed as
   * the contracts `SymbolIdComposer` interface — the concrete is wired by
   * `bootstrap/factory.ts`, never imported here (leaf-domain guard).
   */
  composer: SymbolIdComposer;
  /**
   * Symbol-range collector (yl9tv) — the pure `domains/language/kernel`
   * function, injected for the same leaf-domain reason as `composer`. Wired by
   * `bootstrap/factory.ts` (the chunker worker dynamic-imports the SAME fn).
   */
  collectSymbols: CollectSymbolsFn;
  /**
   * Codegraph-layer exclusion config — applied AFTER FileScanner's
   * ignoreFilter inside `discoverSupportedFiles`. Wired from
   * `codegraphSchema.customExcludePatterns` by the bootstrap factory.
   * Generated and test files are excluded unconditionally by the filter
   * itself, so the default (production wiring) is `{ customPatterns: [] }` —
   * tests are kept out of the dependency graph but main Qdrant ingest still
   * indexes them.
   */
  exclusion: CodegraphExclusionOptions;
  /**
   * Ambiguous-call resolution mode threaded from `codegraph.ambiguousResolveMode`
   * (bootstrap factory). Used by composition roots to construct NATIVE
   * `domains/language/<lang>` providers whose resolver carries the configured
   * mode (e.g. `new RubyLanguage(mode)`). Optional: defaults to
   * `DEFAULT_AMBIGUOUS_RESOLVE_MODE` ("strict") when omitted (tests).
   */
  ambiguousResolveMode?: AmbiguousResolveMode;
  /** `CODEGRAPH_RESIDUAL_MENU_LIMIT`, spread into the symbols provider deps. */
  residualMenuLimit?: number;
  /**
   * `codegraph.rustDriver` (bd s3i8m T8): the composition root builds the
   * main-thread `LanguageFactory`'s rustc call-site source from it, as the
   * enrichment worker does from `CodegraphWorkerConfig.rustDriver`. Absent or
   * disabled ⇒ no source.
   */
  rustDriver?: RustCallSiteSourceConfig;
  /**
   * Worker-pool descriptor built by the bootstrap composition root (which
   * alone knows the absolute compiled-JS worker module path + daemon socket).
   * When present, the CodegraphEnrichmentProvider surfaces it so
   * `WorkerPoolEnrichmentExecutor` dispatches extraction off-thread with
   * collection-affinity routing. Omitted in tests ⇒ inline-only (graceful
   * fallback). bd tea-rags-mcp-dz7f.
   */
  workerDescriptor?: WorkerEnrichmentDescriptor;
  /**
   * Co-change build config for the temporal sub-graph (bd tea-rags-mcp-x4rpp),
   * derived by bootstrap from the git trajectory's own settings. Absent (git
   * history off, tests) ⇒ the temporal trajectory registers but builds nothing.
   */
  temporal?: TemporalCochangeConfig;
  /**
   * Run-scoped main-thread buffer the git provider absorbs per-symbol commit
   * sets into (bd tea-rags-mcp-3gz4f); the temporal completion hook drains it.
   * The SAME instance must reach both legs — injected by the composition root.
   */
  temporalSymbolCommits?: TemporalSymbolCommitBuffer;
  /**
   * The doc-reference hook's ports (bd tea-rags-mcp-kv08a) — a markdown
   * section splitter and a project-file reader, both built by bootstrap so this
   * domain imports neither the chunker nor the filesystem. Absent (tests,
   * mocked configs) ⇒ no doc-reference hook registers.
   */
  docReferences?: DocReferenceBuilderDeps;
  /**
   * Where the main-thread provider and its completion hooks record their DEBUG
   * `PHASE:` lines (bd tea-rags-mcp-msbg7) — the pipeline log, wired by
   * bootstrap. Absent (tests) ⇒ the records go to stderr as before.
   */
  phaseLog?: PipelinePhaseLog;
}

/**
 * Returns the array of L2 trajectories that belong to the codegraph
 * family: SymbolsTrajectory, and the temporal co-change sub-graph (Slice 5,
 * bd tea-rags-mcp-x4rpp), whose tables the symbols provider rebuilds through
 * the family's collection-completion hook.
 *
 * `languageFactory` is injected by the composition root (`composition.ts`)
 * rather than carried on `CodegraphDeps` (which `bootstrap/factory.ts`
 * produces before the factory exists). The provider reads its walker +
 * resolver capabilities from this factory. bd tea-rags-mcp-cat4.
 */
export function createCodegraphTrajectories(
  deps: CodegraphDeps & { languageFactory: LanguageFactoryDescriptor },
): Trajectory[] {
  const { temporal, temporalSymbolCommits, docReferences, ...symbolsDeps } = deps;
  return [
    createSymbolsTrajectory({
      ...symbolsDeps,
      collectionCompletionHooks: [
        ...createTemporalCochangeHooks(temporal, temporalSymbolCommits, symbolsDeps.phaseLog),
        ...createDocReferenceHooks(docReferences, symbolsDeps.phaseLog),
      ],
    }),
    createTemporalTrajectory(),
  ];
}

export { createSymbolsTrajectory } from "./symbols/index.js";
export * from "./temporal/index.js";
export type {
  CodegraphCollectionCompletionContext,
  CodegraphCollectionCompletionHook,
} from "../../../contracts/types/codegraph-collection-completion.js";
export {
  CODEGRAPH_LANGUAGE_BY_EXTENSION,
  CODEGRAPH_LANGUAGES,
  type CodegraphLanguageConfig,
  buildIdentifierRows,
  collectIdentifierFinderVocabulary,
  type IdentifierFinderVocabulary,
  isConstructorSymbol,
  extractFileInMemory,
  type InMemoryExtractionContext,
  type InMemoryExtractionDeps,
  symbolDefinitionsOf,
} from "./symbols/index.js";
export { buildCodegraphExclusionFilter } from "./exclusion/index.js";
export type { CodegraphExclusionOptions } from "./exclusion/index.js";
export type {
  CodegraphPoolBuilder,
  CodegraphProviderRuntime,
  CodegraphProviderRuntimeDeps,
  CodegraphWorkerConfig,
} from "./factory.js";
export {
  createCodegraphEnrichmentProvider,
  createCodegraphProviderRuntime,
  createLanguageCrossRunParseCache,
} from "./factory.js";
export * from "./working-tree/index.js";

export { CODEGRAPH_FILTER_PRESETS } from "./symbols/filter-presets/index.js";
export { buildCodegraphFileSignals } from "./symbols/payload-signals.js";
