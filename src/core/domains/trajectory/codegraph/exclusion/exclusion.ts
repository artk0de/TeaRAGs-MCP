/**
 * Codegraph-specific exclusion filter — applied AFTER the FileScanner
 * `ignoreFilter` (BUILTIN_IGNORE_PATTERNS + user .gitignore / .contextignore)
 * inside `CodegraphEnrichmentProvider.discoverSupportedFiles`.
 *
 * Why a second layer instead of merging into FileScanner. Test files are
 * legitimate search targets for Qdrant ingest — answering "show me tests for
 * AuthService" relies on `*_spec.rb` / `*.test.ts` chunks being indexed. But
 * they pollute the codegraph fan-graph: a test calls many services and is
 * called by none, so its `fanOut` is high and `fanIn=0` skews preset
 * rankings (`isHub`, instability, PageRank) without representing actual
 * dependency structure. Excluding tests at codegraph layer keeps Qdrant
 * ingest unaffected while cleaning the graph signal.
 *
 * Patterns follow `.gitignore` syntax (the `ignore` npm package). Defaults
 * cover the conventional test file shapes for every language with a
 * codegraph walker. Test exclusion is unconditional (bd tea-rags-mcp-6xxh5) —
 * a graph over tests answers no architectural question, so there is no
 * configuration that turns it off. `CODEGRAPH_CUSTOM_EXCLUDE` adds
 * project-specific patterns on top.
 */

import ignore from "ignore";

import type {
  InstantiationSiteResolver,
  KnownTargetCalleeLocatorFactory,
  LanguageFactoryDescriptor,
  SchemaColumnAccessorSource,
  StructuralConformanceDeriver,
} from "../../../../contracts/types/language.js";
import {
  buildTestPathFilter,
  GENERATED_PATTERNS,
  isDeclaredTestFile,
  type PathFilter,
} from "../../../../primitives/paths/index.js";

/**
 * Generated / machine-authored files that look like source but never participate
 * in the runtime call or import graph. Excluded unconditionally — there is no
 * env-var opt-out because including them is never the right behaviour for a
 * code-graph (no human edits, no real callers, no real callees).
 *
 * Sourced from the single source of truth in `primitives/paths/file-classification`
 * (consolidated 2026-06-05, tea-rags-mcp-sjxz). Re-exported under the codegraph
 * name for backward compatibility with existing importers.
 */
export const CODEGRAPH_GENERATED_PATTERNS: readonly string[] = GENERATED_PATTERNS;

export interface CodegraphExclusionOptions {
  /**
   * Project-specific `.gitignore`-shaped patterns layered on top of the
   * unconditional generated + test exclusions. Empty when the user has not set
   * `CODEGRAPH_CUSTOM_EXCLUDE`.
   */
  customPatterns: readonly string[];
}

/**
 * The codegraph exclusion. `projectRoot` — the root `relPath` is relative to —
 * admits that project's declared test files (bd tea-rags-mcp-52wk3.10); a call
 * without it answers from the patterns alone.
 */
export interface CodegraphExclusionFilter extends PathFilter {
  ignores: (relPath: string, projectRoot?: string) => boolean;
}

/**
 * Build a fully-loaded `Ignore` instance for the codegraph-specific layer.
 * Caller invokes `.ignores(relPath)` per file; the underlying `ignore`
 * package supports `.gitignore` glob semantics so directory-trailing-slash
 * patterns (`tests/`) and file globs (`*.test.ts`) coexist.
 *
 * The returned instance is safe to share across `discoverSupportedFiles`
 * invocations (immutable after construction). An empty `customPatterns` is a
 * valid configuration — the generated + test layers still apply, and the
 * `ignore` package tolerates an empty add gracefully.
 *
 * `languageFactory` (optional) contributes each registered language's OWN
 * non-application-code globs (`LanguageProvider.codegraphExclusionGlobs` — e.g.
 * Ruby's `db/migrate/**`). The aggregation is language-agnostic: the engine
 * iterates `factory.supported()` and adds whatever each provider declares, with
 * no per-language knowledge baked in here. Omitting the factory (tests /
 * fixtures) yields the pre-existing behaviour — no language globs. bd
 * tea-rags-mcp-biwbq.
 *
 * Test paths go through the classifier's own `buildTestPathFilter` rather than
 * this instance: PascalCase suffixes (`*Test.java`) must match case-sensitively
 * and `ignore` sets case sensitivity per instance (bd tea-rags-mcp-ezm9o). A
 * separate filter also keeps the test exclusion out of reach of a negated
 * custom pattern, which is what "unconditional" means. Its per-language test
 * shapes are the test-file conventions installed in this isolate (bd
 * tea-rags-mcp-vjz6s) — `createComposition()` on the main thread,
 * `createCodegraphProvider` in an enrichment worker — so this throws when
 * called in an isolate nothing installed them in.
 */
export function buildCodegraphExclusionFilter(
  options: CodegraphExclusionOptions,
  languageFactory?: Pick<LanguageFactoryDescriptor, "supported" | "create">,
): CodegraphExclusionFilter {
  const ig = ignore();
  const testFilter = buildTestPathFilter();
  // Generated and test files are always excluded — invariants, not configurable.
  ig.add(CODEGRAPH_GENERATED_PATTERNS);
  // Per-language non-app-code globs, owned by each language provider. Aggregated
  // here so no language-specific pattern leaks into this generic engine.
  if (languageFactory) {
    for (const lang of languageFactory.supported()) {
      const globs = languageFactory.create(lang).codegraphExclusionGlobs;
      if (globs && globs.length > 0) {
        ig.add(globs);
      }
    }
  }
  if (options.customPatterns.length > 0) {
    ig.add(options.customPatterns);
  }
  // Declared test files are read per call: the filter outlives a run, the set
  // does not — and one filter serves every project the process indexes.
  return {
    ignores: (relPath, projectRoot) =>
      testFilter.ignores(relPath) ||
      (projectRoot !== undefined && isDeclaredTestFile(relPath, projectRoot)) ||
      ig.ignores(relPath),
  };
}

/**
 * Every registered language's persisted-schema column vocabulary
 * (`LanguageProvider.schemaColumnAccessors` — Ruby's `db/schema.rb` reader). Same
 * aggregation shape as `buildCodegraphExclusionFilter` above and for the same
 * reason: the codegraph engine must know THAT a language can declare columns
 * outside source, never WHICH file or WHICH convention. Omitting the factory
 * (tests / fixtures) yields no sources, so the schema pre-pass no-ops.
 * bd tea-rags-mcp-8l5fo.
 */
/**
 * Every registered language's structural-conformance deriver
 * (`LanguageProvider.structuralConformance`), keyed by language (bd
 * tea-rags-mcp-39xca.14). The barrier runs one per family that declares a
 * contract; the engine knows THAT a language is structurally typed, never how
 * its files are named. Omitting the factory yields none.
 */
export function collectStructuralConformanceDerivers(
  languageFactory?: LanguageFactoryDescriptor,
): Map<string, StructuralConformanceDeriver> {
  const derivers = new Map<string, StructuralConformanceDeriver>();
  if (!languageFactory) return derivers;
  for (const lang of languageFactory.supported()) {
    const derive = languageFactory.create(lang).structuralConformance;
    if (derive !== undefined) derivers.set(lang, derive);
  }
  return derivers;
}

/**
 * Every registered language's known-target callee locator
 * (`LanguageProvider.knownTargetCalleeLocator`), keyed by language (bd
 * tea-rags-mcp-m99j1.1.42). The parameter-typing barrier asks one about each
 * of its language's call sites no indexed def answers; the engine knows THAT a
 * language can re-address a constructor call, never how it reads imports or
 * ancestry. Omitting the factory yields none.
 */
export function collectKnownTargetCalleeLocators(
  languageFactory?: LanguageFactoryDescriptor,
): Map<string, KnownTargetCalleeLocatorFactory> {
  const locators = new Map<string, KnownTargetCalleeLocatorFactory>();
  if (!languageFactory) return locators;
  for (const lang of languageFactory.supported()) {
    const locator = languageFactory.create(lang).knownTargetCalleeLocator;
    if (locator !== undefined) locators.set(lang, locator);
  }
  return locators;
}

/**
 * Every registered language's instantiation-site resolver
 * (`LanguageProvider.instantiationSiteResolver`), keyed by language (bd
 * tea-rags-mcp-0qaht.65). The barrier resolves each of its language's sites
 * against the run's declared set; the engine knows THAT a language's constants
 * need a lookup, never the lookup rule. Omitting the factory yields none.
 */
export function collectInstantiationSiteResolvers(
  languageFactory?: LanguageFactoryDescriptor,
): Map<string, InstantiationSiteResolver> {
  const resolvers = new Map<string, InstantiationSiteResolver>();
  if (!languageFactory) return resolvers;
  for (const lang of languageFactory.supported()) {
    const resolver = languageFactory.create(lang).instantiationSiteResolver;
    if (resolver !== undefined) resolvers.set(lang, resolver);
  }
  return resolvers;
}

export function collectSchemaColumnSources(
  languageFactory?: LanguageFactoryDescriptor,
): readonly SchemaColumnAccessorSource[] {
  if (!languageFactory) return [];
  const sources: SchemaColumnAccessorSource[] = [];
  for (const lang of languageFactory.supported()) {
    const source = languageFactory.create(lang).schemaColumnAccessors;
    if (source !== undefined) sources.push(source);
  }
  return sources;
}
