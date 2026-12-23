/**
 * `RubyLanguage` — the native per-language facade for Ruby, the first vertical
 * migrated off the composition-root legacy adapter into `domains/language/`
 * (spec §2, §4; bd tea-rags-mcp-cen6). Thin: it composes the four capability
 * sub-modules, all of which are pure module-level logic + config that any
 * instance merely references.
 *
 *   kernel        ← ./kernel.ts            (parser load, scopeSeparator "::", detection)
 *   chunkerHooks  ← ./chunking/            (rspec filter/scope, comment-capture, class-body)
 *   walker        ← ./walker/              (extractFromRubyFile + rbNameOf)
 *   resolver      ← ./resolver/            (RubyCallResolver — require/zeitwerk chain)
 *
 * Created per-context by `LanguageFactoryDescriptor` (each owns its own tree-sitter
 * `Parser`, spec §5). The capability logic here is stateless, so the only
 * per-instance cost is the Parser the chunker/codegraph engines build.
 *
 * Class-body DSL macros: the chunker represents them through category grouping
 * (`class-body-chunker.ts`), while the codegraph synthesises the methods they
 * declare into `cg_symbols` via `walker.nameOf` (`rbNameOf` → `macro-expansion`).
 * The chunker wires no `macroSymbols` hook — synthesised accessors are a
 * codegraph-only resolution concern.
 */

import type { AstNode } from "../../../contracts/types/ast.js";
import {
  DEFAULT_AMBIGUOUS_RESOLVE_MODE,
  emptyDispatchFanout,
  type AmbiguousResolveMode,
  type CallContext,
  type CallRef,
  type CallResolver,
  type DispatchFanoutOutcome,
  type FileExtraction,
  type ResidualExclusionRule,
  type SymbolResolutionTarget,
} from "../../../contracts/types/codegraph.js";
import type {
  DependencyManifestSource,
  InstantiationSiteResolver,
  LanguageChunkerHooks,
  LanguageProvider,
  LanguageSymbolResolver,
  LanguageWalker,
  TestDependencyManifestSource,
  TypeRef,
} from "../../../contracts/types/language.js";
import { composeExtractionWalker } from "../kernel/index.js";
import {
  collectMethodCommentRows,
  isRubyModuleImport,
  RubyChunkClassifier,
  rubyHooks,
  valueClassContainerHeader,
  valueClassContainerName,
} from "./chunking/index.js";
import { RUBY_CODEGRAPH_EXCLUSION_GLOBS } from "./codegraph-exclusions.js";
import { catalogueFor } from "./dsl/index.js";
import { RUBY_DEPENDENCY_MANIFEST, RUBY_TEST_DEPENDENCY_MANIFEST } from "./gemfile.js";
import { RUBY_IDENTIFIER_FINDER_METHODS } from "./identifier-finder-methods.js";
import { resolveRubyInstantiationSite } from "./instantiation-site-lookup.js";
import { rubyKernel } from "./kernel.js";
import { RubyCallResolver } from "./resolver/index.js";
import { RAILS_SCHEMA_COLUMN_ACCESSORS } from "./schema/index.js";
import {
  extractFromRubyFile,
  isRackEnvironmentAccess,
  rbNameOf,
  RUBY_EXTRACTION_PASSES,
  type RubyExtractInput,
} from "./walker/index.js";

/**
 * Chunk-boundary config for Ruby — mirrors the chunker slice of the legacy
 * `LANGUAGE_DEFINITIONS.ruby` entry 1:1 (chunkableTypes, childChunkTypes,
 * alwaysExtractChildren, the RSpec `nameExtractor`, and the ordered hook chain).
 */
const rubyChunkerHooks: LanguageChunkerHooks = {
  chunkableTypes: [
    "method", // def method_name ... end
    "singleton_method", // def self.method_name ... end
    "class", // class Foo ... end (small classes kept whole)
    "module", // module Bar ... end (small modules kept whole)
    "singleton_class", // class << self ... end
    "call", // RSpec describe/context/it (filtered by rspec-filter hook)
  ],
  // When class/module is too large, recursively look for these smaller units.
  // NOTE: "singleton_class" removed from childChunkTypes — we traverse THROUGH
  // it to find the methods inside (class << self ... end contains methods).
  // `class` / `module` stop the descent so a nested container is chunked as
  // its own container under its full id (`module A; class B` → `A::B`), not
  // folded into the outermost one's body (bd tea-rags-mcp-1x85g).
  childChunkTypes: ["method", "singleton_method", "call", "class", "module"],
  // In Ruby, virtually all code lives inside class/module. Without this flag,
  // small classes become a single chunk and individual methods are not searchable.
  alwaysExtractChildren: true,
  nameExtractor: (node: AstNode, code: string): string | undefined => {
    if (node.type !== "call") return undefined;
    // `Billing::Entry = Data.define(…) do` is named by its constant, like a class (bd tea-rags-mcp-0td4h).
    const valueClassName = valueClassContainerName(node);
    if (valueClassName !== undefined) return valueClassName;
    const id = node.children.find((c) => c.type === "identifier");
    const methodName = id ? code.substring(id.startIndex, id.endIndex) : "";
    const args = node.childForFieldName("arguments");
    if (args && args.namedChildren.length > 0) {
      const firstArg = args.namedChildren[0];
      const argText = code.substring(firstArg.startIndex, firstArg.endIndex);
      return `${methodName} ${argText}`;
    }
    return methodName || undefined;
  },
  hooks: rubyHooks,
  isModuleImport: isRubyModuleImport,
  // `Row = Struct.new(…) do` is headed by its whole assignment row (bd tea-rags-mcp-mfnvp).
  containerHeader: valueClassContainerHeader,
  // A top-level leaf chunk reads its comment by the method rule (comment-capture.ts).
  leadingCommentRows: collectMethodCommentRows,
  // Names a top-level Rake task by its Rake name (bd tea-rags-mcp-k0602).
  classifier: new RubyChunkClassifier(),
  // Class-body DSL macros are represented in chunks by category grouping
  // (`class-body-chunker.ts` via `CATEGORY_TO_GROUP`), NOT as per-method chunks.
  // The synthesised methods they declare are a codegraph concern only — emitted
  // into `cg_symbols` by `walker/name-of.ts` for call resolution — so the chunker
  // wires no `macroSymbols` hook.
};

/**
 * Native Ruby `LanguageProvider`. Construction is cheap — the resolver is a
 * pure object (no codegraph deps); the chunker worker simply never invokes it.
 * `mode` controls ambiguous-resolution behaviour, matching the legacy adapter's
 * `RubyCallResolver` default.
 */
export class RubyLanguage implements LanguageProvider {
  readonly kernel = rubyKernel;
  readonly chunkerHooks: LanguageChunkerHooks = rubyChunkerHooks;
  readonly walker: LanguageWalker = composeExtractionWalker({
    walk: (input) => extractFromRubyFile(input),
    // Gem-gated declares/nameOf path (bd tea-rags-mcp-o5kwh): compose this
    // project's catalogue from the run's Gemfile gems so class-body macro DECLARES
    // are gated to the gems THIS project declares. undefined -> FULL catalogue.
    nameOf: (node, declaredDependencies) => rbNameOf(node, catalogueFor(declaredDependencies)),
    passes: RUBY_EXTRACTION_PASSES,
    envVariableAccessVeto: isRackEnvironmentAccess,
  });
  readonly resolver: LanguageSymbolResolver;
  /**
   * The root `Gemfile` — the run-start read puts its gems in Ruby's
   * `declaredDependencies`, which gates the gem-conditional DSL catalogue
   * (bd tea-rags-mcp-m99j1.1.8).
   */
  readonly dependencyManifest: DependencyManifestSource = RUBY_DEPENDENCY_MANIFEST;
  /** Every `Gemfile`, split by Bundler group (bd tea-rags-mcp-89k7k.35.3). */
  readonly testDependencyManifest: TestDependencyManifestSource = RUBY_TEST_DEPENDENCY_MANIFEST;
  /**
   * Rails non-application-code path globs the codegraph exclusion engine
   * aggregates for Ruby (`db/migrate/**`, `db/data/**`, generated schema
   * snapshots). Single source lives in `./codegraph-exclusions.ts`; referenced
   * verbatim so no per-instance copy is made. bd tea-rags-mcp-biwbq.
   */
  readonly codegraphExclusionGlobs = RUBY_CODEGRAPH_EXCLUSION_GLOBS;
  /**
   * ActiveRecord's persisted-column vocabulary — `db/schema.rb` is where a Rails
   * column accessor is actually declared, since ActiveRecord generates the
   * method at boot and no `def` exists in source. The codegraph provider reads
   * the snapshot once per run and hands it to the language-agnostic
   * schema-column pre-pass. bd tea-rags-mcp-8l5fo.
   *
   * Note this is the same `db/schema.rb` that `codegraphExclusionGlobs` keeps
   * OUT of the call graph, and deliberately so: as a walked file it fabricates a
   * bucket of dynamic-receiver misses on the block builder `t`, while as a
   * DECLARATION SOURCE it is exactly the missing information.
   */
  readonly schemaColumnAccessors = RAILS_SCHEMA_COLUMN_ACCESSORS;
  /** ActiveRecord finders for the naming lexicon's `finder` stage (bd tea-rags-mcp-4p3sb.9). */
  readonly identifierFinderMethods = RUBY_IDENTIFIER_FINDER_METHODS;
  /** Ruby constant lookup for the walker's instantiation sites, run at the barrier (bd tea-rags-mcp-0qaht.65). */
  readonly instantiationSiteResolver: InstantiationSiteResolver = resolveRubyInstantiationSite;

  constructor(mode: AmbiguousResolveMode = DEFAULT_AMBIGUOUS_RESOLVE_MODE) {
    const callResolver: CallResolver = new RubyCallResolver(mode);
    this.resolver = {
      resolve: (call: CallRef, ctx: CallContext): SymbolResolutionTarget | null => callResolver.resolve(call, ctx),
      resolveDispatch: (call: CallRef, ctx: CallContext): DispatchFanoutOutcome =>
        callResolver.resolveDispatch?.(call, ctx) ?? emptyDispatchFanout(),
      resolveFileEdges: (extraction, ctx) => callResolver.resolveFileEdges?.(extraction, ctx) ?? [],
      targetsExternalImport: (call: CallRef, ctx: CallContext): boolean =>
        callResolver.targetsExternalImport?.(call, ctx) ?? false,
      targetsCoreAmbiguousMember: (call: CallRef, ctx: CallContext): boolean =>
        callResolver.targetsCoreAmbiguousMember?.(call, ctx) ?? false,
      // The miss classifier's `noInProjectDef` gate, asked of Ruby files only
      // (bd tea-rags-mcp-nbf8q). Forwarded explicitly: the runner reads this
      // facade, never the resolver behind it (bd tea-rags-mcp-x9qsh).
      hasInProjectDefinition: (call: CallRef, ctx: CallContext): boolean =>
        callResolver.hasInProjectDefinition?.(call, ctx) ?? false,
      residualExclusion: (call: CallRef, ctx: CallContext): ResidualExclusionRule | null =>
        callResolver.residualExclusion?.(call, ctx) ?? null,
      typeOfCallArgument: (expr: string, call: CallRef, ctx: CallContext): TypeRef | undefined =>
        callResolver.typeOfCallArgument?.(expr, call, ctx),
      residualOverrideMenu: (call: CallRef, ctx: CallContext): readonly string[] | null =>
        callResolver.residualOverrideMenu?.(call, ctx) ?? null,
      residualReturnType: (owner: string, member: string, ctx: CallContext): string | undefined =>
        callResolver.residualReturnType?.(owner, member, ctx),
      receiverTyped: (call: CallRef, ctx: CallContext): boolean => callResolver.receiverTyped?.(call, ctx) ?? false,
    };
  }
}

export { rubyKernel } from "./kernel.js";
export { rubyHooks } from "./chunking/index.js";
export { extractFromRubyFile, rbNameOf } from "./walker/index.js";
export { RubyCallResolver } from "./resolver/index.js";
export type { FileExtraction, RubyExtractInput };
