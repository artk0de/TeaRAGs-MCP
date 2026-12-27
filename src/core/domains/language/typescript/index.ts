/**
 * `TypeScriptLanguage` — the native per-language facade for TypeScript, the
 * second vertical migrated off the composition-root legacy adapter into
 * `domains/language/` (spec §2, §4; bd tea-rags-mcp-cen6, following the ruby
 * pilot). Thin: it composes the four capability sub-modules, all of which are
 * pure module-level logic + config that any instance merely references.
 *
 *   kernel        ← ./kernel.ts            (parser load, scopeSeparator ".", detection)
 *   chunkerHooks  ← ./chunking/            (test-dsl filter/scope, comment-capture, class-body)
 *   walker        ← ./walker/              (extractFromTypescriptFile + tsNameOf)
 *   resolver      ← ./resolver/            (TSCallResolver — tsconfig path mapping)
 *
 * Created per-context by `LanguageFactoryDescriptor` (each owns its own tree-sitter
 * `Parser`, spec §5). The capability logic here is stateless, so the only
 * per-instance cost is the Parser the chunker/codegraph engines build, plus the
 * resolver's one-time `loadTsConfig` — deferred to the first resolve, because
 * only then is the root of the project being indexed known.
 *
 * Two grammars, one provider: `.ts` and `.tsx` both map to language "typescript"
 * (`LANGUAGE_MAP`). The chunker and the codegraph engine both load the `.tsx`
 * grammar for `.tsx` files through the same kernel (`extractLanguage(mod,
 * ".tsx")`, `kernel.ts` note) — both grammars reach the SAME `walker.walk`
 * (`extractFromTypescriptFile`, grammar-agnostic for the node types it reads).
 */

import { isDeepStrictEqual } from "node:util";

import {
  DEFAULT_AMBIGUOUS_RESOLVE_MODE,
  emptyDispatchFanout,
  type AmbiguousResolveMode,
  type CallContext,
  type CallRef,
  type DispatchFanoutOutcome,
  type FileExtraction,
  type SymbolResolutionPassPlan,
  type SymbolResolutionTarget,
} from "../../../contracts/types/codegraph.js";
import type {
  LanguageChunkerHooks,
  LanguageProvider,
  LanguageSymbolResolver,
  LanguageWalker,
  StructuralConformanceDeriver,
  TestDependencyManifestSource,
} from "../../../contracts/types/language.js";
import { composeExtractionWalker, deriveStructuralConformance, isEcmascriptSourcePath } from "../kernel/index.js";
import {
  inSourceBlockNameExtractor,
  readEcmascriptImportSpecifiers,
  typescriptChunkClassifier,
  typescriptHooks,
} from "./chunking/index.js";
import { isInlineTestNode } from "./inline-tests.js";
import { typescriptKernel } from "./kernel.js";
import { PACKAGE_JSON_TEST_DEPENDENCY_MANIFEST } from "./package-manifest.js";
import { loadTsConfig, TSCallResolver, type TSSourceFileStore } from "./resolver/index.js";
import {
  extractFromTypescriptFile,
  tsNameOf,
  TYPESCRIPT_EXTRACTION_PASSES,
  type ExtractInput,
} from "./walker/index.js";

/**
 * Chunk-boundary config for TypeScript — mirrors the chunker slice of the legacy
 * `LANGUAGE_DEFINITIONS.typescript` entry 1:1 (chunkableTypes, childChunkTypes,
 * alwaysExtractChildren, and the ordered hook chain). No `macroSymbols` —
 * TypeScript has no `def`-less method idiom, unlike Ruby's class-body DSL
 * macros. `nameExtractor` / `keepShortChildChunkTypes` serve the Vitest
 * in-source block alone (bd tea-rags-mcp-52wk3.9).
 */
const typescriptChunkerHooks: LanguageChunkerHooks = {
  chunkableTypes: [
    "function_declaration",
    "method_definition",
    "class_declaration",
    // tree-sitter-typescript emits `abstract_class_declaration` (NOT
    // `class_declaration`) for `abstract class X {}` — bd tea-rags-mcp-olc2.
    // Without it the abstract container is never recognized, so its methods
    // never become standalone chunks and `find_symbol("Base#foo")` misses
    // the body even though the codegraph layer has the symbol. The codegraph
    // provider already treats both node types alike (symbols/provider.ts).
    "abstract_class_declaration",
    "interface_declaration",
    "type_alias_declaration",
    "enum_declaration",
    "call_expression", // Filtered by testDslFilterHook to DSL calls in test files
    "if_statement", // Filtered by testDslFilterHook to Vitest in-source test blocks
    // bd tea-rags-mcp-grz07 — kept ONLY when the declaration binds a
    // MODULE-LEVEL function expression (`export const fn = () => {}`), the
    // dominant declaration shape in React code, which produced no chunk at all
    // before. The symbolId is composed by `typescriptChunkClassifier`, since a
    // `lexical_declaration` carries no `name` field of its own. The filter
    // also keeps a const-object namespace (`export const X = { m() {} }`) as a
    // container (bd tea-rags-mcp-kn0vj) and rejects every other declaration,
    // so `findChunkableNodes` keeps DESCENDING through it — which is how a
    // namespace the container gate declines still reaches its
    // `method_definition` (bd tea-rags-mcp-62hzr).
    //
    // Mirrors JavaScript, which has listed both since bd tea-rags-mcp-kfzx.
    "lexical_declaration",
    "variable_declaration",
  ],
  // `if_statement` is a child only as a Vitest in-source block inside a
  // function or method body (`testDslFilterHook` rejects every other `if`, so
  // discovery descends through it as before). Its `it(...)` calls make it a
  // nested container, which `testScopeChunkerHook` claims exactly as a
  // top-level block, while the enclosing function keeps its other rows.
  childChunkTypes: ["method_definition", "call_expression", "if_statement"],
  alwaysExtractChildren: true,
  // An in-source block is test code however short it is; the filter admits an
  // `if` only as one, so an ordinary short `if` stays inside its function (bd
  // tea-rags-mcp-52wk3.9).
  keepShortChildChunkTypes: ["if_statement"],
  nameExtractor: inSourceBlockNameExtractor,
  hooks: typescriptHooks,
  classifier: typescriptChunkClassifier,
  readImportSpecifiers: readEcmascriptImportSpecifiers,
};

/**
 * Native TypeScript `LanguageProvider`. Construction is cheap and reads nothing
 * from disk: the resolver — and with it `loadTsConfig`, the project file probe
 * and the `ts.Program` — is built on FIRST RESOLVE, against the root that
 * resolve names. The chunker worker never invokes the resolver, so there it is
 * never built at all. `mode` controls ambiguous-resolution behaviour, matching
 * the legacy adapter's `TSCallResolver` default.
 */
export class TypeScriptLanguage implements LanguageProvider {
  readonly kernel = typescriptKernel;
  readonly chunkerHooks: LanguageChunkerHooks = typescriptChunkerHooks;
  readonly walker: LanguageWalker = composeExtractionWalker({
    walk: (input) => extractFromTypescriptFile(input),
    nameOf: (node) => tsNameOf(node),
    // Empty today — see ./walker/passes.ts for why that is the design, not a gap.
    passes: TYPESCRIPT_EXTRACTION_PASSES,
    // Vitest in-source `if (import.meta.vitest)` blocks stay out of the graph.
    inlineTests: { isInlineTestNode },
  });
  readonly resolver: LanguageSymbolResolver;
  /** Every `package.json`, split by section (bd tea-rags-mcp-89k7k.35.3). */
  readonly testDependencyManifest: TestDependencyManifestSource = PACKAGE_JSON_TEST_DEPENDENCY_MANIFEST;
  /**
   * Interfaces are structural (bd tea-rags-mcp-39xca.14): a class or factory
   * carrying an interface's members satisfies it without `implements`. The
   * ECMAScript family's owners only — a `.js` implementer counts, a Ruby
   * namesake does not.
   */
  readonly structuralConformance: StructuralConformanceDeriver = (input) =>
    deriveStructuralConformance(input, isEcmascriptSourcePath);

  /**
   * The resolver currently bound, with the root it was built for. Single-entry
   * rather than a map: one provider instance serves one indexed project at a
   * time (the same assumption `CodegraphRunState` documents for its own
   * run-global maps), and a `ts.Program` is far too heavy to keep one per root
   * that has ever been seen.
   */
  private bound: { root: string; tsConfig: ReturnType<typeof loadTsConfig>; resolver: TSCallResolver } | undefined;

  /**
   * @param mode Ambiguous-resolution behaviour, matching the legacy adapter's
   *   `TSCallResolver` default.
   * @param repoRoot FALLBACK root, used only when a resolve arrives with no
   *   `ctx.projectRoot` — direct construction from inside the target repo
   *   (scripts, tests). It is not the codegraph path's root: that one arrives
   *   per run on the call context.
   *
   *   bd tea-rags-mcp-f4wcm made this a constructor parameter and had the
   *   codegraph provider factory fill it with `config.rootDir` — the DuckDB
   *   storage root under `paths.appData`, decided at bootstrap before any
   *   project is bound, and never a repository. Construction is simply too
   *   early to know which project the calls belong to, so the root now comes
   *   from the run.
   * @param sourceFileStore Parses a long-lived process carries from one run to
   *   the next (`TSSourceFileStore`); every resolver this provider binds parses
   *   through it. Absent: each resolver parses cold.
   */
  constructor(
    private readonly mode: AmbiguousResolveMode = DEFAULT_AMBIGUOUS_RESOLVE_MODE,
    private readonly repoRoot: string = process.cwd(),
    private readonly sourceFileStore?: TSSourceFileStore,
  ) {
    this.resolver = {
      resolve: (call: CallRef, ctx: CallContext): SymbolResolutionTarget | null =>
        this.resolverFor(ctx).resolve(call, ctx),
      resolveDispatch: (call: CallRef, ctx: CallContext): DispatchFanoutOutcome =>
        this.resolverFor(ctx).resolveDispatch?.(call, ctx) ?? emptyDispatchFanout(),
      // Forwarded so imports map through `mapImportToFile` rather than through
      // the provider's synthesised-call loop, whose fake `member` a member-keyed
      // pass can answer (bd tea-rags-mcp-5onmn). Mirrors the Ruby adapter.
      resolveFileEdges: (extraction, ctx) => this.resolverFor(ctx).resolveFileEdges?.(extraction, ctx) ?? [],
      targetsExternalImport: (call: CallRef, ctx: CallContext): boolean =>
        this.resolverFor(ctx).targetsExternalImport?.(call, ctx) ?? false,
      // Forwarded so the miss classifier asks the question in the ECMAScript
      // family the chain resolves in, not across the polyglot table (bd
      // tea-rags-mcp-t5cji).
      hasInProjectDefinition: (call: CallRef, ctx: CallContext): boolean =>
        this.resolverFor(ctx).hasInProjectDefinition(call, ctx),
      // The one entry point that arrives BEFORE any call site, so it carries
      // the run's root itself (bd tea-rags-mcp-6aytq). Binding on it is the
      // point: the whole-project Program it primes must be built against the
      // project pass-2 is about to resolve, not against the fallback root.
      prepareResolvePass: (plan: SymbolResolutionPassPlan): void => {
        const root = plan.projectRoot ?? this.repoRoot;
        this.dropResolverOfEditedConfig(root);
        this.resolverForRoot(root).prepareResolvePass?.(plan);
      },
      // Off the BOUND resolver, like `diagnostics`: the order is the batch plan
      // the prepare call above just built (bd tea-rags-mcp-vtuu4).
      planResolveVisits: () => this.bound?.resolver.planResolveVisits?.(),
      endResolveVisitGroup: (): void => {
        this.bound?.resolver.endResolveVisitGroup?.();
      },
      // Reported off the BOUND resolver, never a freshly built one: the numbers
      // belong to the cache the run has been resolving through, and binding a
      // new root here would answer with a cache that has done nothing.
      diagnostics: (): Record<string, unknown> | undefined => this.bound?.resolver.diagnostics?.(),
    };
  }

  /**
   * The `TSCallResolver` for the root this call belongs to, built once and
   * reused while the root holds. One root serves both concerns the resolver
   * has: the tsconfig the path mapper reads and the project the typeChecker
   * fallback resolves files against must be the same directory, or a Program
   * gets built from paths the mapper never produces (bd tea-rags-mcp-uclbn).
   */
  private resolverFor(ctx: CallContext): TSCallResolver {
    return this.resolverForRoot(ctx.projectRoot ?? this.repoRoot);
  }

  /** {@link resolverFor} keyed by the root directly, for callers with no call site. */
  private resolverForRoot(root: string): TSCallResolver {
    if (this.bound?.root !== root) {
      const tsConfig = loadTsConfig(root);
      this.bound = {
        root,
        tsConfig,
        resolver: new TSCallResolver(
          tsConfig,
          this.mode,
          root,
          this.sourceFileStore ? { sourceFileStore: this.sourceFileStore } : {},
        ),
      };
    }
    return this.bound.resolver;
  }

  /**
   * A pass that finds another `tsconfig.json` than the bound resolver was built
   * from starts with a new one (bd tea-rags-mcp-d9z2r). An unchanged file keeps
   * the resolver and the Programs it holds.
   */
  private dropResolverOfEditedConfig(root: string): void {
    if (this.bound?.root === root && !isDeepStrictEqual(loadTsConfig(root), this.bound.tsConfig)) {
      this.bound = undefined;
    }
  }
}

export { typescriptKernel } from "./kernel.js";
export { typescriptHooks } from "./chunking/index.js";
export { extractFromTypescriptFile, tsNameOf } from "./walker/index.js";
export {
  createProjectFileProbe,
  loadTsConfig,
  mapImportToFile,
  TSCallResolver,
  type ProjectFileProbe,
  type TsCompilerOptions,
} from "./resolver/index.js";
export type { FileExtraction, ExtractInput };
