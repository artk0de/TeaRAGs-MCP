/**
 * `JavaScriptLanguage` — the native per-language facade for JavaScript, the
 * third vertical migrated off the composition-root legacy adapter into
 * `domains/language/` (spec §2, §4; bd tea-rags-mcp-cen6, following ruby +
 * typescript). Thin: it composes the four capability sub-modules, all of which
 * are pure module-level logic + config that any instance merely references.
 *
 *   kernel        ← ./kernel.ts            (parser load, scopeSeparator default ".", detection)
 *   chunkerHooks  ← ./chunking/            (assignment filter + the node-level
 *                                           `chunkSymbols` capability — CommonJS /
 *                                           prototype / dispatch / defineProperty shapes)
 *   walker        ← ./walker/              (extractFromJavascriptFile + jsNameOf)
 *   resolver      ← ./resolver/            (JavascriptCallResolver — relative-import chain,
 *                                           JavascriptImportFileMapper for file edges)
 *
 * Created per-context by `LanguageFactoryDescriptor` (each owns its own tree-sitter
 * `Parser`, spec §5). The capability logic here is stateless, so the only
 * per-instance cost is the Parser the chunker/codegraph engines build.
 *
 * One grammar: the codegraph walks `.js` / `.jsx` / `.mjs` / `.cjs` as language
 * "javascript" (`CODEGRAPH_LANGUAGES`, every entry `loadParser: () => JsLang`),
 * and ingest's `LANGUAGE_MAP` routes `.js` / `.jsx` to the same
 * `tree-sitter-javascript` grammar — `.mjs` / `.cjs` are not in the ingest
 * tables. Unlike TypeScript there is no per-extension grammar split.
 *
 * symbolId coverage convergence: the chunker emits the CommonJS / pre-class
 * assignment shapes via the `chunkSymbols` capability (engine
 * `tree-sitter.ts:chunkSingleNode`), while the codegraph emits them via
 * `walker.nameOf` (`jsNameOf`). Both MUST stay in lockstep per
 * `.claude/rules/symbolid-convention.md` (bd tea-rags-mcp-kfzx / z95o / d1f8).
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
  type GraphEdges,
  type SymbolResolutionPassPlan,
  type SymbolResolutionTarget,
} from "../../../contracts/types/codegraph.js";
import type {
  LanguageChunkerHooks,
  LanguageProvider,
  LanguageSymbolResolver,
  LanguageWalker,
  ManifestFilesReader,
  TestDependencyManifestSource,
} from "../../../contracts/types/language.js";
import { composeExtractionWalker, readEcmascriptImportSpecifiers } from "../kernel/index.js";
import { PACKAGE_JSON_TEST_DEPENDENCY_MANIFEST } from "../typescript/package-manifest.js";
import {
  inSourceBlockNameExtractor,
  javascriptHooks,
  JsChunkClassifier,
  jsExportNameExtractor,
} from "./chunking/index.js";
import { isInlineTestNode } from "./inline-tests.js";
import { javascriptKernel } from "./kernel.js";
import { JavascriptCallResolver } from "./resolver/index.js";
import {
  extractFromJavascriptFile,
  JAVASCRIPT_EXTRACTION_PASSES,
  jsNameOf,
  type JsExtractInput,
} from "./walker/index.js";

/**
 * Chunk-boundary config for JavaScript — mirrors the chunker slice of the legacy
 * `LANGUAGE_DEFINITIONS.javascript` entry 1:1 (chunkableTypes + the ordered hook
 * chain), PLUS the node-level `chunkSymbols` capability (the analog of Ruby's
 * `macroSymbols`) the engine reads in `chunkSingleNode`, and the child-descent
 * pair TypeScript has always declared (`childChunkTypes` /
 * `alwaysExtractChildren`) with the `nameExtractor` that descent needs to name
 * an `export_statement` container.
 */
const javascriptChunkerHooks: LanguageChunkerHooks = {
  // `expression_statement` / `lexical_declaration` / `variable_declaration` are
  // kept ONLY when they carry a function value — `jsAssignmentFilterHook` drops
  // the others so we don't chunk `const x = 1` / bare statements with no
  // symbolId. The symbolId is then composed by the classifier (jsChunkSymbols).
  //
  // `export_statement` is deliberately ABSENT (bd tea-rags-mcp-hlgak). `export`
  // is a modifier on a declaration, not a declaration: it has no `name` field
  // and no direct `identifier` child, so listing it made `findChunkableNodes`
  // claim the whole `export …` subtree — and stop descending — leaving every
  // exported declaration as one anonymous `block` chunk with no symbolId, while
  // `jsNameOf` named the same nodes correctly in cg_symbols. Left out, the walk
  // descends to the `function_declaration` / `class_declaration` /
  // `lexical_declaration` underneath and chunks it exactly as its unexported
  // twin. TypeScript — same export syntax — has always omitted it for this
  // reason.
  //
  // `call_expression` mirrors TypeScript (bd tea-rags-mcp-ll0u9 recorded the
  // earlier absence, when JavaScript had neither the hook nor the chunkable
  // type): it is listed only so test-DSL calls reach `jsTestDslFilterHook`,
  // which rejects every non-DSL call and every DSL call outside a test file.
  chunkableTypes: [
    "function_declaration",
    "method_definition",
    "class_declaration",
    "expression_statement",
    "lexical_declaration",
    "variable_declaration",
    "call_expression", // Filtered by jsTestDslFilterHook to DSL calls in test files
    "if_statement", // Filtered by jsTestDslFilterHook to Vitest in-source test blocks
  ],
  // `method_definition` is a chunkable type above, but `findChunkableNodes`
  // stops descending the moment it claims a node — so a method nested in a
  // container it already claimed (a `class_declaration`, or an object literal
  // inside a `function_declaration` body) was never reached, and the chunker
  // emitted NO chunk for it. cg_symbols still carried the id, leaving
  // `find_symbol("register.handle")` empty while `get_callers` resolved it.
  // TypeScript never had the gap because it declares this pair; JavaScript
  // shares the `method_definition` shape, so it needs the same descent.
  // `call_expression` reaches DSL containers nested inside an already-claimed
  // container (mirrors TypeScript). bd tea-rags-mcp-ll0u9.
  // `if_statement` is a child only as a Vitest in-source block inside a
  // function or method body (`jsTestDslFilterHook` rejects every other `if`, so
  // discovery descends through it as before). Its `it(...)` calls make it a
  // nested container, which `jsTestScopeChunkerHook` claims exactly as a
  // top-level block, while the enclosing function keeps its other rows.
  childChunkTypes: ["method_definition", "call_expression", "if_statement"],
  alwaysExtractChildren: true,
  // An in-source block is test code however short it is; the filter admits an
  // `if` only as one, so an ordinary short `if` stays inside its function (bd
  // tea-rags-mcp-52wk3.9).
  keepShortChildChunkTypes: ["if_statement"],
  // `export_statement` is chunkable above, so the engine claims the export
  // rather than the `class_declaration` it wraps — and an export carries no
  // `name` field for the default extraction to find. Without this the descent
  // would scope `Registry`'s method at file level as a bare `register`, an id
  // no cg_symbols row carries. An in-source block a leaf emission names is
  // `vitest`, as in TypeScript; every other node falls through to the engine's
  // default extraction.
  nameExtractor: (node: AstNode, code: string): string | undefined =>
    inSourceBlockNameExtractor(node, code) ?? jsExportNameExtractor(node, code),
  hooks: javascriptHooks,
  // Node→chunk classifier capability — the LanguageChunkClassifier wrapper over
  // jsChunkSymbols (CommonJS `obj.method = fn` / `exports.foo` / `module.exports`,
  // `Foo.prototype.bar`, `const Bar = fn`, the `methods.forEach` HTTP-verb
  // dispatch fan-out, and nested `Object.defineProperty(this, …)` getter installs).
  // symbolIds are ALREADY composed — the engine emits each verbatim at `index + i`,
  // flagged `claimed`.
  classifier: new JsChunkClassifier(),
  // The JavaScript grammar emits the same module-reference nodes as the
  // TypeScript one, so both facades share one reader (bd tea-rags-mcp-s9b0d).
  readImportSpecifiers: readEcmascriptImportSpecifiers,
};

/**
 * Native JavaScript `LanguageProvider`. Construction is cheap — the resolver is
 * a pure object that reads project configuration through `manifestFilesReader`
 * when a pass starts; the chunker worker simply never invokes it. `mode` controls ambiguous-resolution
 * behaviour, matching the legacy adapter's `JavascriptCallResolver` default.
 */
export class JavaScriptLanguage implements LanguageProvider {
  readonly kernel = javascriptKernel;
  readonly chunkerHooks: LanguageChunkerHooks = javascriptChunkerHooks;
  readonly walker: LanguageWalker = composeExtractionWalker({
    walk: (input) => extractFromJavascriptFile(input),
    nameOf: (node) => jsNameOf(node),
    // Empty today — see ./walker/passes.ts for why that is the design, not a gap.
    passes: JAVASCRIPT_EXTRACTION_PASSES,
    // Vitest in-source `if (import.meta.vitest)` blocks stay out of the graph.
    inlineTests: { isInlineTestNode },
  });
  readonly resolver: LanguageSymbolResolver;
  /** Every `package.json`, split by section — the object TypeScript reads too (bd tea-rags-mcp-89k7k.35.3). */
  readonly testDependencyManifest: TestDependencyManifestSource = PACKAGE_JSON_TEST_DEPENDENCY_MANIFEST;

  constructor(mode: AmbiguousResolveMode = DEFAULT_AMBIGUOUS_RESOLVE_MODE, manifestFilesReader?: ManifestFilesReader) {
    const javascriptResolver = new JavascriptCallResolver(mode, manifestFilesReader);
    const callResolver: CallResolver = javascriptResolver;
    this.resolver = {
      resolve: (call: CallRef, ctx: CallContext): SymbolResolutionTarget | null => callResolver.resolve(call, ctx),
      resolveDispatch: (call: CallRef, ctx: CallContext): DispatchFanoutOutcome =>
        callResolver.resolveDispatch?.(call, ctx) ?? emptyDispatchFanout(),
      // Forwarded so imports map through `JavascriptImportFileMapper` rather
      // than through the provider's synthesised-call loop, which dropped every
      // explicit-extension import (bd tea-rags-mcp-x9qsh). Omitting it here is
      // what left the resolver's own method dead in production.
      resolveFileEdges: (extraction: FileExtraction, ctx: CallContext): GraphEdges["fileEdges"] =>
        callResolver.resolveFileEdges?.(extraction, ctx) ?? [],
      targetsExternalImport: (call: CallRef, ctx: CallContext): boolean =>
        callResolver.targetsExternalImport?.(call, ctx) ?? false,
      // The miss classifier's `noInProjectDef` gate, asked in the ECMAScript
      // family (bd tea-rags-mcp-t5cji).
      hasInProjectDefinition: (call: CallRef, ctx: CallContext): boolean =>
        javascriptResolver.hasInProjectDefinition(call, ctx),
      // A new run reads package.json and jsconfig.json again (bd tea-rags-mcp-js2s9).
      prepareResolvePass: (plan: SymbolResolutionPassPlan): void => {
        javascriptResolver.prepareResolvePass(plan);
      },
    };
  }
}

export { javascriptKernel } from "./kernel.js";
export { JsChunkClassifier, javascriptHooks, jsChunkSymbols } from "./chunking/index.js";
export { extractFromJavascriptFile, jsNameOf } from "./walker/index.js";
export { JavascriptCallResolver, JavascriptImportFileMapper, mapJavascriptImportToFile } from "./resolver/index.js";
export type { FileExtraction, JsExtractInput };
