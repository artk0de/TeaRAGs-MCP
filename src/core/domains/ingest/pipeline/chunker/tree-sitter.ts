/**
 * TreeSitterChunker - AST-aware code chunking using tree-sitter
 * Primary chunking strategy for supported languages
 *
 * OPTIMIZATION: Lazy-loads parsers on first use to reduce startup time.
 * Before: All 9 parsers loaded at construction (~3-5 seconds)
 * After: Parsers loaded on demand (~0ms startup, ~100-200ms first use per language)
 */

import { extname } from "node:path";

import Parser from "tree-sitter";

import { materializeTree } from "../../../../adapters/tree-sitter/index.js";
import type { AstNode, MaterializedTree } from "../../../../contracts/types/ast.js";
import type { BodyChunkResult, ChunkDecision, TestChunkLinkMetadataKey } from "../../../../contracts/types/chunker.js";
import type {
  LanguageChunkerHooks,
  LanguageFactoryDescriptor,
  LanguageKernel,
  SymbolIdComposer,
} from "../../../../contracts/types/language.js";
import { isDebug } from "../../../../primitives/diagnostics/index.js";
import {
  classifyMethod,
  constObjectNamespaceContainerName,
  constObjectNamespaceOwner,
  enclosingClassScopeNames,
  enclosingFactoryScopeNames,
  type MethodClassification,
} from "../../../../primitives/ids/index.js";
import type { ChunkerConfig, CodeChunk } from "../../../../types.js";
import { AST_NOT_PROCESSED_REASON, FileParseError } from "../../errors/index.js";
import { AstSymbolSplitter } from "./ast-symbol-splitter.js";
import type { CodeChunker } from "./base.js";
import { CharacterChunker } from "./character.js";
import {
  planContainerRemainder,
  type ContainerRemainderInput,
  type ContainerRemainderPart,
} from "./container-remainder.js";
import {
  absorbRemainderIntoNeighbourChunk,
  wholeFileChunk,
  type WholeFileChunkIdentity,
} from "./file-text-coverage.js";
import { createHookContext, type ChunkingHook, type HookContext } from "./hooks/types.js";
import type { LanguageConfig } from "./language-config/index.js";
import { MarkdownChunker } from "./markdown-chunker.js";
import { RecipeChunker } from "./recipe/recipe-chunker.js";
import { SymbolIdDisambiguator } from "./symbol-id-disambiguator.js";

/**
 * A test chunk's links a hook body chunk carries into the chunk metadata (bd
 * tea-rags-mcp-5xpq4): a setup chunk's member scope spans and row counts,
 * which explore hydrates examples from, and the member ids of a packed chunk,
 * which find_symbol answers from. On a packed chunk `lineRanges` is aligned
 * with `memberSymbolIds` (one own range per member) and persists as
 * `memberLineRanges` (bd tea-rags-mcp-g5i0a): it is what lets find_symbol
 * answer one member of an example pack with that member's own lines. All
 * persist; absent keys stay absent.
 */
function testChunkLinks(result: BodyChunkResult): Pick<CodeChunk["metadata"], TestChunkLinkMetadataKey> {
  const packed = result.memberSymbolIds !== undefined && result.lineRanges?.length === result.memberSymbolIds.length;
  return {
    ...(result.scopeLineRanges === undefined ? {} : { scopeLineRanges: result.scopeLineRanges }),
    ...(result.memberRowCounts === undefined ? {} : { memberRowCounts: result.memberRowCounts }),
    ...(result.memberSymbolIds === undefined ? {} : { memberSymbolIds: result.memberSymbolIds }),
    ...(packed ? { memberLineRanges: result.lineRanges } : {}),
  };
}

/** Character offset at which 0-based `row` of `code` starts. */
function rowStartIndex(code: string, row: number): number {
  let index = 0;
  for (let r = 0; r < row; r++) index = code.indexOf("\n", index) + 1;
  return index;
}

/**
 * Everything one `processChildren` pass holds constant while it routes each
 * child to an emitter. Bundled so the three emitters take (node, pass) instead
 * of re-threading ten positional arguments each.
 */
interface ChildChunkEmissionPass {
  ctx: HookContext;
  langConfig: LanguageConfig;
  code: string;
  filePath: string;
  language: string;
  parentName: string | undefined;
  parentType: string;
  /**
   * The container node `parentName` names. A child found BELOW a class the
   * container does not name (a class declared inside a function) composes that
   * class in between — see `enclosingClassScopeNames`.
   */
  container: AstNode;
  /** Output accumulator — emitters push in emission order. */
  chunks: CodeChunk[];
  hierarchyHeaders: string[];
  /** Per-pass overload counter shared by the oversized and leaf emitters. */
  overloads: SymbolIdDisambiguator;
}

/** A run of content lines cut by the `enforceMaxChunkSize` post-pass. */
interface ContentSegment {
  text: string;
  firstLine: number;
  lastLine: number;
}

/**
 * Who the parts of one split symbol belong to. Every part is emitted as
 * `${symbolId}#partN` with `parentSymbolId = symbolId`, so the symbol id itself
 * names the whole and find_symbol can fold the parts back under it.
 */
interface SplitSymbolIdentity {
  symbolId: string | undefined;
  name: string | undefined;
  chunkType: NonNullable<CodeChunk["metadata"]["chunkType"]>;
  /** The parts' parentType; defaults to the symbol's own (unwrapped) node type. */
  parentType?: string;
  /** Transient classifier flag, preserved on every part. */
  claimed?: boolean;
  /**
   * 0-based first row of the comment block a comment-capture hook attached to
   * the symbol (bd tea-rags-mcp-u7tjf). The block opens `#part1`, whose
   * `startLine` then starts there — the leaf path's `methodStartLines` rule.
   */
  leadingStartRow?: number;
  /**
   * The enclosing containers' headers, rendered (`buildHierarchyPrefix`), for
   * a MEMBER split into parts (bd tea-rags-mcp-jgb5a). Every part opens with
   * it, exactly as the unsplit member chunk does, and its length comes out of
   * every part's budget. Absent for a top-level symbol.
   */
  hierarchyPrefix?: string;
}

/**
 * Who a container's remainder chunk belongs to (bd tea-rags-mcp-deoki). The
 * symbolId is the CONTAINER's own id — the remainder is the container's chunk,
 * not a sibling of it — so an oversized remainder splits into
 * `${symbolId}#partN` like any other symbol.
 */
interface ContainerRemainderIdentity {
  symbolId: string | undefined;
  name: string | undefined;
  parentSymbolId: string | undefined;
  /** The enclosing container's node type; absent for the module remainder, a top-level chunk. */
  parentType?: string;
  chunkType: NonNullable<CodeChunk["metadata"]["chunkType"]>;
}

export class TreeSitterChunker implements CodeChunker {
  /**
   * Cache of initialized parsers (lazy-loaded), one per (language, grammar).
   * The language's default grammar — the one `extractLanguage` returns with no
   * extension — is keyed by the bare language name; a grammar only an
   * extension selects (TypeScript's `tsx` for `.tsx`) by
   * {@link grammarCacheKey}.
   */
  private readonly parserCache: Map<string, LanguageConfig> = new Map();
  /** `language\0extension` → its {@link parserCache} key, memoized per pair. */
  private readonly grammarKeys = new Map<string, string>();
  private readonly fallbackChunker: CharacterChunker;
  /** Splits an oversized symbol on statement boundaries (bd tea-rags-mcp-y5vx4). */
  private readonly symbolSplitter: AstSymbolSplitter;
  private readonly markdownChunker: MarkdownChunker;
  /** Present for a collection of type `recipes` only, where it takes markdown from `markdownChunker`. */
  private readonly recipeChunker?: RecipeChunker;
  /** Track loading promises to avoid duplicate loads */
  private readonly loadingPromises: Map<string, Promise<LanguageConfig | null>> = new Map();

  /** Maximum lines for a chunk to be considered a merge candidate */
  private static readonly MERGE_THRESHOLD = 5;
  /** Maximum gap (in source lines) between mergeable chunks */
  private static readonly MERGE_GAP = 2;
  /** Chunk types eligible for merging */
  private static readonly MERGEABLE_TYPES = new Set(["block", "interface"]);
  /**
   * Node types that declare a type and nothing executable — interfaces,
   * traits, protocols, type aliases. Their oversized parts keep the
   * declaration's own chunkType instead of `"function"` (bd tea-rags-mcp-xdt5u).
   */
  private static readonly TYPE_ONLY_DECLARATION = /interface|trait|protocol_declaration|type_alias/;

  /**
   * Build symbolId from name and optional parentName.
   * Instance methods use "#" separator: "Parent#method"
   * Static methods use "." separator: "Parent.method"
   * Everything else joins with the language's scope separator: "Parent.nested"
   * Top-level symbols have no separator: "name"
   *
   * `methodKind` is the TRI-state `classifyMethod` returns, not a boolean.
   * bd tea-rags-mcp-pdv8m — the parameter used to be `isStatic: boolean`, which
   * collapsed `classifyMethod`'s third state (null = binds no instance, join as
   * a namespace) into `"instance"`. A `method_definition` inside an object
   * literal passed as a CALL ARGUMENT — `install({ handle() {} })` — is exactly
   * that state: cg_symbols holds `register.handle` while the chunker wrote
   * `register#handle`, an id no graph row carries. bd tea-rags-mcp-62hzr fixed
   * the sibling declarator shape (`const X = { m() {} }`) upstream in
   * `constObjectNamespaceOwner` instead of widening this composer, so the
   * non-declarator shape stayed broken. The `#`/`.` rule for real class methods
   * is unchanged: `classifyMethod` still decides, this just stops discarding
   * what it decided.
   */
  /**
   * A container body chunk's declared members as ids (bd tea-rags-mcp-1x85g):
   * each `BodyChunkResult.declaredMemberNames` entry composed under the
   * container's symbolId with the language's scope separator — the composer,
   * never a hand-written join — into `memberSymbolIds`, followed by each
   * `declaredMethodMembers` entry composed with its method kind (bd
   * tea-rags-mcp-30qdc). Nothing when the hook declared no member or the
   * container has no id to compose under.
   */
  private declaredMemberLinks(
    result: BodyChunkResult,
    containerSymbolId: string | undefined,
    langConfig: LanguageConfig,
  ): Pick<CodeChunk["metadata"], "memberSymbolIds"> {
    if (containerSymbolId === undefined) return {};
    const memberSymbolIds = [
      ...(result.declaredMemberNames ?? []).map((name) =>
        this.symbolIds.compose(containerSymbolId, name, { scopeSeparator: langConfig.scopeSeparator }),
      ),
      ...(result.declaredMethodMembers ?? []).map(({ name, methodKind }) =>
        this.symbolIds.compose(containerSymbolId, name, { methodKind, scopeSeparator: langConfig.scopeSeparator }),
      ),
    ];
    return memberSymbolIds.length === 0 ? {} : { memberSymbolIds };
  }

  private buildSymbolId(
    name?: string,
    parentName?: string,
    methodKind?: MethodClassification | null,
    scopeSeparator?: string,
  ): string | undefined {
    if (!name) return undefined;
    if (!parentName) return name;
    return this.symbolIds.compose(parentName, name, { methodKind: methodKind ?? undefined, scopeSeparator });
  }

  /**
   * Check if a tree-sitter node has a specific modifier (e.g., "static").
   */
  private hasModifier(node: AstNode, modifier: string): boolean {
    for (const child of node.children) {
      if (child.type === modifier || child.text === modifier) return true;
    }
    return false;
  }

  /**
   * 1-based, INCLUSIVE endLine of a tree-sitter node: a single-line node ends
   * on its own row. `startLine..endLine` is the set of rows the chunk owns, so
   * reporting one row past a one-liner made it own the next statement's row
   * too (bd tea-rags-mcp-5ndal).
   */
  private computeEndLine(node: AstNode): number {
    return node.endPosition.row + 1;
  }

  /**
   * The `methodLines` payload value: rows after the first, floored at 1 — the
   * value the chunker has always stored, kept apart from the ownership range
   * so the size signals it feeds do not move.
   */
  private methodLinesOf(node: AstNode): number {
    return Math.max(1, node.endPosition.row - node.startPosition.row);
  }

  /**
   * For Python's `decorated_definition` wrapper, return the inner
   * `function_definition` / `class_definition` for semantic operations
   * (name extraction, static-method classification, chunkType). The
   * outer wrapper is kept for chunk content and line range so the
   * decorator stays visible in the emitted chunk. Every other node
   * passes through unchanged.
   *
   * Required for bd tea-rags-mcp-t6sr — `@classmethod` / `@staticmethod`
   * methods would otherwise emit `chunkType: "block"` and `name: undefined`
   * because the wrapper carries no `name` field and `classifyMethod`
   * only branches on the inner `function_definition` type.
   */
  private unwrapDecoratedDefinition(node: AstNode): AstNode {
    if (node.type !== "decorated_definition") return node;
    const inner = node.childForFieldName("definition");
    if (inner) return inner;
    // Fall back to scanning children when the grammar omits the
    // `definition` field name (older tree-sitter-python versions).
    /* v8 ignore next 4 -- defensive: current grammar always emits field name */
    for (const child of node.children) {
      if (child.type === "function_definition" || child.type === "class_definition") return child;
    }
    /* v8 ignore next */
    return node;
  }

  /**
   * Cross-language symbolId mapper, injected via DI from the composition
   * layer (`api/internal/`). The chunker engine never imports the concrete
   * composer — `domains/ingest` may not import `domains/language` (eslint
   * leaf-domain guard). The worker composition root constructs the concrete
   * `DefaultSymbolIdComposer` and passes it here; tests inject it directly.
   * See `.claude/rules/symbolid-convention.md` + spec §5.
   */
  private readonly symbolIds: SymbolIdComposer;

  /**
   * Per-language capability source, injected via DI from the composition layer
   * (the chunker worker root in `api/internal/chunker-worker.ts`). The chunker
   * engine never imports the concrete factory or the legacy `LANGUAGE_DEFINITIONS`
   * map — `domains/ingest` may not import `domains/language` (eslint leaf-domain
   * guard) and the consolidation routes all per-language config through the
   * `contracts/` `LanguageFactoryDescriptor` interface. `create(lang)` is cached per
   * language by `getLanguageConfig`. See spec §5 + `.claude/rules/domain-boundaries.md`.
   */
  private readonly languages: LanguageFactoryDescriptor;

  /**
   * Rust attributes are sibling nodes rather than part of an item's range.
   * Carry a contiguous attribute prefix with the item so metadata and indexed
   * content preserve the source declaration as written. The node shape is
   * shared by grammars that expose `attribute_item`; languages without it keep
   * their existing range unchanged.
   */
  private leadingAttributeStart(node: AstNode): { startIndex: number; startLine: number } {
    let first = node;
    let previous = node.previousNamedSibling;
    while (previous?.type === "attribute_item") {
      first = previous;
      previous = previous.previousNamedSibling;
    }
    return { startIndex: first.startIndex, startLine: first.startPosition.row + 1 };
  }

  constructor(
    private readonly config: ChunkerConfig,
    symbolIds: SymbolIdComposer,
    languages: LanguageFactoryDescriptor,
  ) {
    this.symbolIds = symbolIds;
    this.languages = languages;
    this.fallbackChunker = new CharacterChunker(config);
    this.symbolSplitter = new AstSymbolSplitter(config.maxChunkSize);
    this.markdownChunker = new MarkdownChunker({ maxChunkSize: this.config.chunkSize }, this.fallbackChunker);
    if (config.collectionContentType === "recipes") this.recipeChunker = new RecipeChunker(config.projectRoot);
    // NO parser initialization here - lazy load on demand!
  }

  /**
   * Get or lazily initialize the parser for a language under the grammar
   * `extension` selects (`LanguageKernel.extractLanguage`). A `.tsx` file is
   * language "typescript" but must parse under the `tsx` grammar — under the
   * plain one its JSX became ERROR nodes and the component it declares was
   * never chunked. Omitting `extension` asks for the language's default
   * grammar. Returns null if language is not supported.
   */
  private async getLanguageConfig(language: string, extension?: string): Promise<LanguageConfig | null> {
    // Check if language is registered with the factory
    const provider = this.tryGetProvider(language);
    if (!provider?.chunkerHooks) {
      return null;
    }
    const key = await this.grammarCacheKey(language, provider.kernel, extension);

    // Check cache first
    const cached = this.parserCache.get(key);
    if (cached) {
      return cached;
    }

    // Check if already loading (avoid duplicate loads)
    const loading = this.loadingPromises.get(key);
    if (loading) {
      return loading;
    }

    // Start loading
    const loadPromise = this.initializeParser(
      language,
      provider.kernel,
      provider.chunkerHooks,
      key === language ? undefined : extension,
    );
    this.loadingPromises.set(key, loadPromise);

    try {
      const config = await loadPromise;
      if (config) {
        this.parserCache.set(key, config);
      }
      return config;
    } finally {
      this.loadingPromises.delete(key);
    }
  }

  /**
   * The {@link parserCache} key for `language` files with `extension`: the
   * bare language name when the extension selects the language's default
   * grammar (every extension of every single-grammar language), else
   * `language\0extension`. Answering needs the grammar module, which the
   * module system caches after the first load.
   */
  private async grammarCacheKey(language: string, kernel: LanguageKernel, extension?: string): Promise<string> {
    if (extension === undefined || kernel.extractLanguage === undefined) return language;
    const memoKey = `${language}\u0000${extension}`;
    const memoized = this.grammarKeys.get(memoKey);
    if (memoized !== undefined) return memoized;
    let key = language;
    try {
      const mod = await kernel.loadModule();
      if (mod !== null && kernel.extractLanguage(mod, extension) !== kernel.extractLanguage(mod)) key = memoKey;
    } catch {
      // The load failure is reported (and the language degraded) by
      // `initializeParser`, which runs next under the default key.
    }
    this.grammarKeys.set(memoKey, key);
    return key;
  }

  /**
   * Resolve the `LanguageProvider` for a language via the injected factory,
   * returning `null` for unregistered languages (mirrors the old
   * `LANGUAGE_DEFINITIONS[lang]` undefined check — `factory.create` throws
   * `UnsupportedLanguageError`, so gate on `supported()` first).
   */
  private tryGetProvider(language: string): ReturnType<LanguageFactoryDescriptor["create"]> | null {
    return this.languages.supported().includes(language) ? this.languages.create(language) : null;
  }

  /**
   * Initialize a parser for a specific language from its `LanguageProvider`
   * capabilities — `kernel` carries parser load + namespace config, `chunkerHooks`
   * carries the chunk-boundary fields. Field-for-field equivalent to the old
   * `LANGUAGE_DEFINITIONS` read (the legacy adapter wraps the same source).
   * `extension` selects the grammar for a multi-grammar module (`.tsx`).
   */
  private async initializeParser(
    language: string,
    kernel: LanguageKernel,
    hooks: LanguageChunkerHooks,
    extension?: string,
  ): Promise<LanguageConfig | null> {
    try {
      const startTime = Date.now();

      // Dynamic import of language module
      const mod = (await kernel.loadModule()) as Record<string, unknown>;
      const langModule = (
        kernel.extractLanguage ? kernel.extractLanguage(mod, extension) : mod.default || mod
      ) as Parser.Language;

      // Create and configure parser
      const parser = new Parser();
      parser.setLanguage(langModule);

      if (isDebug()) {
        console.error(`[TreeSitter] Lazy-loaded ${language} parser in ${Date.now() - startTime}ms`);
      }

      return {
        parser,
        chunkableTypes: hooks.chunkableTypes,
        childChunkTypes: hooks.childChunkTypes,
        alwaysExtractChildren: hooks.alwaysExtractChildren,
        isDocumentation: hooks.isDocumentation,
        hooks: hooks.hooks,
        nameExtractor: hooks.nameExtractor,
        scopeContainerTypes: kernel.scopeContainerTypes,
        scopeSeparator: kernel.scopeSeparator,
        keepShortChildChunkTypes: hooks.keepShortChildChunkTypes,
        disambiguateOverloads: kernel.disambiguateOverloads,
        classifier: hooks.classifier,
        readImportSpecifiers: hooks.readImportSpecifiers,
        isModuleImport: hooks.isModuleImport,
        moduleRemainderChunkType: hooks.moduleRemainderChunkType,
        containerHeader: hooks.containerHeader,
        leadingCommentRows: hooks.leadingCommentRows,
      };
    } catch (error) {
      console.error(`[TreeSitter] Failed to load parser for ${language}:`, error);
      return null;
    }
  }

  async chunk(code: string, filePath: string, language: string): Promise<CodeChunk[]> {
    return (await this.chunkWithTree(code, filePath, language)).chunks;
  }

  /**
   * yl9tv — the single parse site, surfacing the parsed `tree` alongside the
   * chunks so a codegraph-enabled worker can run the walker on the SAME parse
   * (no main-thread re-parse). `chunk()` delegates here and discards the tree;
   * behaviour for the chunk array is unchanged. `tree` is the successfully
   * parsed tree (even when the chunk array fell back to character chunking, so
   * the walker can still extract symbols — parity with the codegraph provider's
   * direct-mode `extractOneFile`); it is `null` only for documentation
   * languages, unsupported languages, and hard parse failures.
   *
   * `imports` is the language's `readImportSpecifiers` answer over that same
   * tree (bd tea-rags-mcp-s9b0d) — absent when there is no tree or the
   * language declares no reader, which is ingest's cue to keep the regex
   * harvest.
   */
  /**
   * The tree a codegraph walker reads for `filePath`: the chunk tree itself.
   *
   * The codegraph walk parses under the grammar the file's extension selects
   * (`LanguageKernel.extractLanguage`), and so does the chunker
   * ({@link getLanguageConfig}), so the chunk parse IS the walk parse for every
   * file — `.tsx` included. Before the chunker followed the extension it parsed
   * `.tsx` under the plain `typescript` grammar, and this method re-parsed such
   * files under `tsx` for the walker (bd tea-rags-mcp-vqdi6: the chunk tree had
   * lost ~72% of taxdome's `.tsx` call sites to JSX parse errors). The seam
   * stays so the single-parse economy is stated in one place.
   */
  async walkTreeFor(
    _code: string,
    _filePath: string,
    _language: string,
    chunkTree: MaterializedTree,
  ): Promise<MaterializedTree> {
    return chunkTree;
  }

  async chunkWithTree(
    code: string,
    filePath: string,
    language: string,
  ): Promise<{ chunks: CodeChunk[]; tree: MaterializedTree | null; imports?: string[] }> {
    // Documentation languages skip tree-sitter entirely. One that cuts its own
    // sections (YAML, bd tea-rags-mcp-q1g6s.7) declares a `sectionSplitter`;
    // the engine only maps its sections onto documentation block chunks. Any
    // other (markdown) routes to the remark-based MarkdownChunker.
    const provider = this.tryGetProvider(language);
    const sectionSplitter = provider?.chunkerHooks?.sectionSplitter;
    if (provider?.chunkerHooks?.isDocumentation && sectionSplitter) {
      const sections = sectionSplitter.split(code, { maxChunkSize: this.config.maxChunkSize });
      return {
        chunks: this.documentationCoveringFile(
          this.enforceMaxChunkSize(
            sections.map((s, chunkIndex) => ({
              content: s.content,
              startLine: s.startLine,
              endLine: s.endLine,
              metadata: {
                filePath,
                language,
                chunkIndex,
                chunkType: "block" as const,
                isDocumentation: true,
                headingPath: s.headingPath,
                ...(s.name !== undefined ? { name: s.name } : {}),
              },
            })),
          ),
          code,
          filePath,
          language,
        ),
        tree: null,
      };
    }
    if (provider?.chunkerHooks?.isDocumentation) {
      // One chunk per recipe, whatever its size: neither the size cap nor the
      // file coverage pass may cut it or add to it (bd tea-rags-mcp-hyp8y).
      if (this.recipeChunker) return { chunks: this.recipeChunker.chunk(code, filePath, language), tree: null };
      return {
        chunks: this.documentationCoveringFile(
          this.enforceMaxChunkSize(await this.markdownChunker.chunk(code, filePath, language)),
          code,
          filePath,
          language,
        ),
        tree: null,
      };
    }

    const langConfig = await this.getLanguageConfig(language, extname(filePath));
    if (!langConfig) {
      return {
        chunks: this.chunksCoveringFile(
          this.enforceMaxChunkSize(await this.fallbackChunker.chunk(code, filePath, language)),
          code,
          filePath,
          language,
        ),
        tree: null,
      };
    }

    // Captured at the single parse site so the shared character-fallback below
    // can tell a genuinely-broken AST (parse threw OR rootNode.hasError) — which
    // earns the distinct "AST not processed" quarantine reason when the fallback
    // ALSO fails — from a clean parse of a valid structureless file.
    let astBroken: boolean;
    let materializedTree: MaterializedTree | null;
    // The original parse-stage failure ("what prevented parsing") when parse()
    // threw — set on the catch path, undefined on the rootNode.hasError path
    // (no exception there; the syntax-error cause is derived from the tree).
    let parseError: unknown = undefined;
    // Read off the tree as soon as it exists, so the character fallback below
    // (a clean parse that yielded no chunks) still reports them.
    let imports: string[] | undefined;

    try {
      // Materialize the native tree immediately after parse — ONE eager pass
      // captures all fragile native accessors (childForFieldName, parent,
      // namedChildren) into a plain-JS AstNode tree. Every downstream consumer
      // (findChunkableNodes, walker, collectSymbols) sees the deterministic
      // plain-JS tree; the native Parser.Tree is dropped here. Fixes rdv7d.
      const nativeTree = langConfig.parser.parse(code);
      astBroken = nativeTree.rootNode.hasError;
      const root = materializeTree(nativeTree.rootNode, code);
      materializedTree = { rootNode: root };
      imports = langConfig.readImportSpecifiers?.(root);

      const chunks: CodeChunk[] = [];
      // Nodes the min-length gate kept from becoming chunks of their own — the
      // identity source of a small file's whole-file chunk (bd tea-rags-mcp-6xdwe).
      const gated: { node: AstNode; index: number }[] = [];
      const nodes = this.findChunkableNodes(root, langConfig.chunkableTypes, langConfig.hooks, code, filePath);

      for (const [index, node] of nodes.entries()) {
        const content = code.substring(node.startIndex, node.endIndex);
        const decision = langConfig.classifier?.classifyNode(node, filePath) ?? ({ kind: "passthrough" } as const);
        // Explicit drop.
        if (decision.kind === "skip") continue;
        // Min-length noise gate for statements without a stable symbolId. A
        // classifier `emit` decision bypasses it — these are top-level NAMED
        // symbols `find_symbol` must resolve (e.g. Go type aliases; replaces the
        // former `isGoNamedType` carve-out). bd tea-rags-mcp-iiq6.
        if (content.length < 50 && decision.kind !== "emit") {
          gated.push({ node, index });
          continue;
        }

        const hasChildTypes = langConfig.childChunkTypes && langConfig.childChunkTypes.length > 0;
        const isTooLarge = content.length > this.config.maxChunkSize;
        const shouldExtractChildren = hasChildTypes && (isTooLarge || langConfig.alwaysExtractChildren);

        if (shouldExtractChildren) {
          const handled = await this.chunkWithChildExtraction(node, langConfig, code, filePath, language, chunks);
          if (handled) continue;
        }

        this.chunkSingleNode(node, langConfig, index, code, filePath, language, chunks, decision);
      }

      // Parse produced usable chunks (or the file is too short to bother with a
      // character fallback): done. A degraded AST (rootNode.hasError) that still
      // yields chunks is indexed exactly as today — no quarantine, no marker.
      if (chunks.length > 0 || code.length <= 100) {
        const merged = this.mergeSmallChunks(chunks);
        const withRemainder =
          merged.length > 0
            ? this.withModuleRemainder(merged, root, new Set(nodes), langConfig, code, filePath, language)
            : merged;
        return {
          chunks: this.chunksCoveringFile(
            this.enforceMaxChunkSize(withRemainder),
            code,
            filePath,
            language,
            gated.length === 1 ? this.gatedNodeIdentity(gated[0], langConfig, code, filePath, language) : undefined,
          ),
          tree: materializedTree,
          ...(imports ? { imports } : {}),
        };
      }
      // Parse succeeded but yielded zero chunks on a non-trivial file — fall
      // through to the shared character-fallback site below (keeping the
      // materialized tree so the codegraph walker still sees symbols).
    } catch (error) {
      console.error(`Tree-sitter parsing failed for ${filePath}:`, error);
      // parse / materialize / node walk threw — the AST genuinely failed. Keep
      // the exception: it is "what prevented parsing", the prominent root cause
      // for the quarantine record (more useful than the downstream fallback error).
      astBroken = true;
      materializedTree = null;
      parseError = error;
    }

    // Single character-fallback site for BOTH "clean parse, zero chunks" and
    // "AST threw". On success the file stays indexed (no marker). On failure a
    // genuinely-broken AST (astBroken) is quarantined with the distinct
    // "AST not processed" reason so `doctor --quarantine` explains it; a clean
    // parse of a structureless file lets the raw fallback error propagate
    // (classified as a generic FileParseError downstream).
    try {
      return {
        chunks: this.chunksCoveringFile(
          this.enforceMaxChunkSize(await this.fallbackChunker.chunk(code, filePath, language)),
          code,
          filePath,
          language,
        ),
        tree: materializedTree,
        ...(imports ? { imports } : {}),
      };
    } catch (fallbackError) {
      if (!astBroken) throw fallbackError;
      const fallbackDetail = fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
      // Prominent root cause: the parse exception when parse() threw, else a
      // syntax-error descriptor walked from the degraded materialized tree
      // (the rootNode.hasError path produced no exception to carry).
      const parseCause =
        parseError instanceof Error
          ? parseError.message
          : typeof parseError === "string"
            ? parseError
            : parseError !== undefined
              ? `non-Error value thrown during parse (${typeof parseError})`
              : this.describeSyntaxErrors(materializedTree);
      // The parse exception is the more useful root cause than the fallback
      // error; fall back to the fallback error only on the hasError path.
      const cause =
        parseError instanceof Error ? parseError : fallbackError instanceof Error ? fallbackError : undefined;
      throw new FileParseError(
        filePath,
        `${AST_NOT_PROCESSED_REASON}: ${parseCause} (character fallback also failed: ${fallbackDetail})`,
        cause,
      );
    }
  }

  /**
   * Concise syntax-error descriptor for the `rootNode.hasError` quarantine path
   * (no exception was thrown). Walks the already-degraded materialized tree for
   * the first ERROR node and reports its 1-based line; falls back to a generic
   * marker when the tree is gone or carries no ERROR node (e.g. only MISSING
   * nodes). Cheap: only ever runs on the about-to-be-quarantined broken path.
   */
  private describeSyntaxErrors(tree: MaterializedTree | null): string {
    const line = tree ? this.findFirstErrorLine(tree.rootNode) : null;
    return line !== null
      ? `tree-sitter reported a syntax error at line ${line}`
      : "tree-sitter reported syntax errors (rootNode.hasError)";
  }

  /** DFS for the first `type === "ERROR"` node, returning its 1-based start line. */
  private findFirstErrorLine(node: AstNode): number | null {
    if (node.type === "ERROR") return node.startPosition.row + 1;
    for (const child of node.children) {
      const line = this.findFirstErrorLine(child);
      if (line !== null) return line;
    }
    return null;
  }

  /**
   * Oversized node without valid children — split on its statement boundaries.
   * The parts keep the node's identity: its chunkType and its own symbolId as
   * the base of `#partN`, so the codegraph owner rule and find_symbol both fold
   * them back into the one symbol.
   *
   * The chunkType is `"function"` — the executable body this path mostly
   * sees — except for a type-only declaration, whose parts carry the chunkType
   * the unsplit declaration gets (bd tea-rags-mcp-xdt5u). Stamping an
   * interface's parts `"function"` passed them through `coreLogic`, and
   * `decomposition` then ranked a 400-line interface as a god-method by its
   * `methodLines`: splitting is a size decision, never a kind decision.
   */
  private chunkOversizedNode(
    node: AstNode,
    parentName: string | undefined,
    langConfig: LanguageConfig,
    code: string,
    filePath: string,
    language: string,
    chunks: CodeChunk[],
  ): void {
    const chunkType = TreeSitterChunker.TYPE_ONLY_DECLARATION.test(node.type)
      ? this.getChunkType(node.type)
      : "function";
    this.emitSplitSymbol(
      node,
      {
        symbolId: this.buildSymbolId(parentName),
        name: parentName,
        chunkType,
        leadingStartRow: this.leafLeadingCommentRow(node, code, langConfig),
      },
      code,
      filePath,
      language,
      chunks,
    );
  }

  /**
   * 0-based first row of the comment block a top-level LEAF chunk opens with:
   * the rows `LanguageChunkerHooks.leadingCommentRows` names (the language's
   * member comment rule), undefined when the language declares none or the
   * node has no comment. The module remainder skips a comment above a chunked
   * symbol, so the leaf is those rows' one owner.
   */
  private leafLeadingCommentRow(node: AstNode, code: string, langConfig: LanguageConfig): number | undefined {
    const rows = langConfig.leadingCommentRows?.(node, code.split("\n"));
    if (rows === undefined || rows.size === 0) return undefined;
    return Math.min(...rows);
  }

  /**
   * Emit an oversized symbol as `#part1..#partN` — one sequence per symbol,
   * numbered once, cut by `AstSymbolSplitter` on statement boundaries with the
   * enclosing context as each part's prefix (bd tea-rags-mcp-y5vx4).
   *
   * `parentSymbolId` is the symbol itself on every part and `parentType` the
   * symbol's own node type: a part's parent IS the symbol it was cut from. The
   * container lineage stays readable from the base id (`Foo#bar` → `Foo`),
   * which is what the codegraph owner rule and the symbol-mass pass already
   * fold on.
   *
   * A MEMBER's parts open with the container hierarchy prefix, exactly as the
   * unsplit member chunk does (bd tea-rags-mcp-jgb5a), so a part's layout is:
   * hierarchy prefix → leading comment (`#part1` only) → the splitter's
   * signature/context prefix → the part's own rows. The prefix is cut out of
   * the splitter's budget, so every part still fits `maxChunkSize`; a prefix
   * taking half the budget or more (pathologically long header rows) is
   * dropped instead, since it would leave the parts no room for code.
   */
  private emitSplitSymbol(
    node: AstNode,
    identity: SplitSymbolIdentity,
    code: string,
    filePath: string,
    language: string,
    chunks: CodeChunk[],
  ): void {
    const rawPrefix = identity.hierarchyPrefix ?? "";
    const hierarchyPrefix = rawPrefix.length * 2 < this.config.maxChunkSize ? rawPrefix : "";
    const splitter =
      hierarchyPrefix === ""
        ? this.symbolSplitter
        : new AstSymbolSplitter(this.config.maxChunkSize - hierarchyPrefix.length);
    const parts = splitter.split(node, code, identity.leadingStartRow);
    const methodLines = node.endPosition.row - node.startPosition.row + 1;
    const parentType = identity.parentType ?? this.unwrapDecoratedDefinition(node).type;
    parts.forEach((part, i) => {
      chunks.push({
        content: `${hierarchyPrefix}${part.content}`,
        startLine: part.startLine,
        endLine: part.endLine,
        metadata: {
          filePath,
          language,
          chunkIndex: chunks.length,
          chunkType: identity.chunkType,
          name: identity.name === undefined ? undefined : `${identity.name} (part ${i + 1}/${parts.length})`,
          symbolId: identity.symbolId === undefined ? undefined : `${identity.symbolId}#part${i + 1}`,
          parentSymbolId: identity.symbolId,
          parentType,
          methodLines,
          ...(identity.claimed ? { claimed: true } : {}),
        },
      });
    });
  }

  /**
   * Handle nodes where children should be extracted (classes, modules, large containers).
   * Returns true if the node was handled, false if it should fall through to single-node chunking.
   */
  private async chunkWithChildExtraction(
    node: AstNode,
    langConfig: LanguageConfig,
    code: string,
    filePath: string,
    language: string,
    chunks: CodeChunk[],
  ): Promise<boolean> {
    // bd tea-rags-mcp-kn0vj — a const-object namespace declaration a filter kept
    // as a container carries no `name` field; its name is the namespace's, so
    // its members compose `X.m` exactly as on the 62hzr descent path.
    const parentName =
      this.extractName(node, code, langConfig.nameExtractor) ?? constObjectNamespaceContainerName(node) ?? undefined;
    const parentType = node.type;

    const childNodes = this.findChildChunkableNodes(
      node,
      langConfig.childChunkTypes ?? [],
      langConfig.hooks,
      code,
      filePath,
    );

    // bd tea-rags-mcp-52e8 — `keepShortChildChunkTypes` opts a node type
    // out of the 50-char minimum (Java abstract / interface methods are
    // signature-only and routinely under the floor; without the opt-out
    // their chunks were dropped silently and `find_symbol("Pair#getLeft")`
    // returned []). For all other types the historical floor stands.
    const keepShortSet = new Set<string>(langConfig.keepShortChildChunkTypes ?? []);
    const validChildren = childNodes.filter(
      (c) => keepShortSet.has(c.type) || code.substring(c.startIndex, c.endIndex).length >= 50,
    );

    if (validChildren.length > 0) {
      const containerHeader = this.extractContainerHeader(node, code, langConfig);
      // Every body chunk is emitted as `${containerHeader}\n${content}` below,
      // so the hook's budget is told about that prefix (bd tea-rags-mcp-pi1cl).
      const ctx = createHookContext(
        node,
        validChildren,
        code,
        { maxChunkSize: this.config.maxChunkSize, bodyChunkPrefixLength: containerHeader.length + 1 },
        filePath,
      );
      for (const hook of langConfig.hooks ?? []) {
        // Hook chain stops as soon as a writer claims this container by
        // populating ctx.bodyChunks. See .claude/rules/chunker-hooks.md.
        if (ctx.bodyChunks.length > 0) break;
        hook.process(ctx);
      }

      await this.processChildren(validChildren, ctx, langConfig, code, filePath, language, parentName, node, chunks, [
        containerHeader,
      ]);

      if (langConfig.alwaysExtractChildren) {
        const hasHookChain = langConfig.hooks && langConfig.hooks.length > 0;
        if (hasHookChain) {
          for (const result of ctx.bodyChunks) {
            const body = this.composeBodyChunkContent([], containerHeader, result.content);
            const containerSymbolId = result.symbolId ?? this.buildSymbolId(parentName);
            chunks.push({
              content: body.content,
              startLine: result.startLine,
              endLine: result.endLine,
              metadata: {
                filePath,
                language,
                chunkIndex: chunks.length,
                chunkType: (result.chunkType as CodeChunk["metadata"]["chunkType"]) ?? "block",
                name: result.name ?? parentName,
                parentSymbolId: result.parentSymbolId ?? parentName,
                parentType: result.parentType ?? parentType,
                symbolId: containerSymbolId,
                lineRanges: result.lineRanges,
                contextPrefix: body.contextPrefix,
                ...(result.partHeader === undefined ? {} : { partHeader: result.partHeader }),
                ...(result.rowSourceLines === undefined ? {} : { rowSourceLines: result.rowSourceLines }),
                ...testChunkLinks(result),
                ...this.declaredMemberLinks(result, containerSymbolId, langConfig),
              },
            });
          }
        }
        // bd tea-rags-mcp-deoki — the container's own rows no child and no
        // body chunk carries. On the no-hook path this IS the narrow parent
        // chunk of bd tea-rags-mcp-b7k3 (never the full range — children's rows
        // are excluded), now also carrying the rows AFTER the first child.
        this.emitContainerRemainder(
          node,
          validChildren,
          ctx,
          {
            symbolId: this.buildSymbolId(parentName),
            name: parentName,
            parentSymbolId: parentName,
            parentType,
            chunkType: this.getChunkType(node.type),
          },
          containerHeader,
          [],
          filePath,
          language,
          chunks,
        );
      }
      return true;
    }

    // No valid children found
    const content = code.substring(node.startIndex, node.endIndex);
    const isTooLarge = content.length > this.config.maxChunkSize;
    if (isTooLarge) {
      this.chunkOversizedNode(node, parentName, langConfig, code, filePath, language, chunks);
      return true;
    }

    return false;
  }

  /**
   * Handle regular single-node chunking (no child extraction).
   */
  private chunkSingleNode(
    node: AstNode,
    langConfig: LanguageConfig,
    index: number,
    code: string,
    filePath: string,
    language: string,
    chunks: CodeChunk[],
    decision: ChunkDecision,
  ): void {
    // A classifier may open its chunks at an earlier sibling (Rake `desc`).
    const leadingNode = decision.kind === "emit" ? decision.leadingNode : undefined;
    const attributePrefix =
      leadingNode === undefined
        ? this.leadingAttributeStart(node)
        : { startIndex: leadingNode.startIndex, startLine: leadingNode.startPosition.row + 1 };
    const content = code.substring(attributePrefix.startIndex, node.endIndex);

    if (decision.kind === "skip") return;

    // Classifier `emit`: the language provider has ALREADY composed each
    // symbolId — the engine emits one chunk per `EmittedChunk` at the node's
    // own source range, in array order at consecutive indices (`index + i`),
    // flagged `claimed` so the merge pass leaves them intact. Collapses the
    // former JS `chunkSymbols` fan-out (chunkType "function") and the Go
    // method/type branches (refined chunkType) into one capability call.
    // bd tea-rags-mcp-kfzx / z95o / d1f8 / n7x5 / j2b7.
    // An oversized node is split on its statement boundaries here, while the
    // AST is at hand, instead of being line-cut by the `enforceMaxChunkSize`
    // post-pass (bd tea-rags-mcp-y5vx4).
    const oversized = content.trim().length > this.config.maxChunkSize;

    if (decision.kind === "emit") {
      if (oversized) {
        for (const c of decision.chunks) {
          this.emitSplitSymbol(
            node,
            { symbolId: c.symbolId, name: c.name, chunkType: c.chunkType, claimed: true },
            code,
            filePath,
            language,
            chunks,
          );
        }
        return;
      }
      decision.chunks.forEach((c, i) => {
        chunks.push({
          content: content.trim(),
          startLine: attributePrefix.startLine,
          endLine: this.computeEndLine(node),
          metadata: {
            filePath,
            language,
            chunkIndex: index + i,
            chunkType: c.chunkType,
            name: c.name,
            ...(c.parentSymbolId === undefined ? {} : { parentSymbolId: c.parentSymbolId }),
            ...(c.parentType === undefined ? {} : { parentType: c.parentType }),
            symbolId: c.symbolId,
            claimed: true,
            methodLines: this.methodLinesOf(node),
          },
        });
      });
      return;
    }

    // passthrough — generic shaping (the floor was already applied in the chunk() loop).
    // A kept const-object namespace whose members all fell under the size floor
    // reaches here whole, named by its namespace (bd tea-rags-mcp-kn0vj).
    const nodeName = this.extractName(node, code) ?? constObjectNamespaceContainerName(node) ?? undefined;
    // bd tea-rags-mcp-62hzr — a member of a const-object NAMESPACE
    // (`export const X = { m() {} }`) whose declaration the language filter did
    // not keep as a container (bd tea-rags-mcp-kn0vj) reaches this path as a
    // TOP-LEVEL chunkable `method_definition`: `findChunkableNodes` descends
    // through the declaration and the member never acquires a parent. Emitting
    // the bare `m` broke lockstep with `cg_symbols`, which
    // holds `X.m` since bd tea-rags-mcp-2jhwk — `get_callers` on an id copied
    // out of a search hit returned []. The separator is the namespace one, not
    // the instance `#`: an object-literal method binds no instance.
    const namespaceOwner = constObjectNamespaceOwner(node);
    // bd tea-rags-mcp-lyo4p — a member of a class EXPRESSION or of a class
    // nested in an anonymous scope reaches this path too, with no container to
    // name its class. The walker names that class, so the id carries it.
    // bd tea-rags-mcp-39xca.19 — so does a member of the literal a
    // declarator-bound factory returns (`const make = () => ({ m() {} })`):
    // the walker names the declarator, `classifyMethod` supplies the `#`.
    const classOwner = this.composeParentSymbol(
      undefined,
      [...enclosingClassScopeNames(node, null), ...enclosingFactoryScopeNames(node, null)],
      langConfig.scopeSeparator,
    );
    // A `statement` decision (bd tea-rags-mcp-lyo4p): the extracted name is
    // something the statement USES, so it labels the chunk and owns no id.
    let symbolId: string | undefined;
    if (decision.kind === "statement") {
      symbolId = undefined;
    } else if (namespaceOwner && nodeName) {
      symbolId = this.symbolIds.compose(namespaceOwner, nodeName, { scopeSeparator: langConfig.scopeSeparator });
    } else {
      symbolId = this.buildSymbolId(nodeName, classOwner, classifyMethod(node), langConfig.scopeSeparator);
    }
    const parentSymbolId = namespaceOwner ?? classOwner;
    const commentRow = this.leafLeadingCommentRow(node, code, langConfig);
    // From the comment's first row, the node's own first row comes whole — a
    // value-class container's `Const =` included.
    const leafContent =
      commentRow === undefined
        ? this.withDeclaredHeaderRow(node, content.trim(), code, langConfig)
        : code.substring(rowStartIndex(code, commentRow), node.endIndex).trim();
    if (oversized || leafContent.length > this.config.maxChunkSize) {
      this.emitSplitSymbol(
        node,
        { symbolId, name: nodeName, chunkType: this.getChunkType(node.type), leadingStartRow: commentRow },
        code,
        filePath,
        language,
        chunks,
      );
      return;
    }
    chunks.push({
      content: leafContent,
      startLine: commentRow === undefined ? attributePrefix.startLine : commentRow + 1,
      endLine: this.computeEndLine(node),
      metadata: {
        filePath,
        language,
        chunkIndex: index,
        chunkType: this.getChunkType(node.type),
        name: nodeName,
        parentSymbolId,
        symbolId,
        methodLines: this.methodLinesOf(node),
      },
    });
  }

  /**
   * Merge adjacent small top-level chunks into combined block chunks.
   * Language-agnostic post-processing step that reduces search noise from
   * many tiny declarations (type aliases, small interfaces) per file.
   */
  private mergeSmallChunks(chunks: CodeChunk[]): CodeChunk[] {
    if (chunks.length < 2) return chunks;

    const result: CodeChunk[] = [];
    let mergeGroup: CodeChunk[] = [];

    const isMergeable = (chunk: CodeChunk): boolean => {
      const lines = chunk.endLine - chunk.startLine;
      // Chunks emitted by a language classifier carry an explicit symbolId that
      // merging would destroy (e.g. Go named type aliases) — never merge them.
      // Passthrough chunks merge per the rule below (TS small type aliases DO
      // merge even though they have a symbolId).
      if (chunk.metadata.claimed) {
        return false;
      }
      return (
        lines <= TreeSitterChunker.MERGE_THRESHOLD &&
        !chunk.metadata.parentSymbolId &&
        TreeSitterChunker.MERGEABLE_TYPES.has(chunk.metadata.chunkType ?? "")
      );
    };

    const flushGroup = (): void => {
      if (mergeGroup.length >= 2) {
        const content = mergeGroup.map((c) => c.content).join("\n\n");
        if (content.length <= this.config.maxChunkSize) {
          result.push({
            content,
            startLine: mergeGroup[0].startLine,
            endLine: mergeGroup[mergeGroup.length - 1].endLine,
            metadata: {
              filePath: mergeGroup[0].metadata.filePath,
              language: mergeGroup[0].metadata.language,
              chunkIndex: mergeGroup[0].metadata.chunkIndex,
              chunkType: "block",
              name: `${mergeGroup[0].metadata.name ?? "declarations"}...`,
            },
          });
          mergeGroup = [];
          return;
        }
      }
      // Single chunk or oversized merge -> emit individually
      result.push(...mergeGroup);
      mergeGroup = [];
    };

    for (const chunk of chunks) {
      if (isMergeable(chunk)) {
        if (mergeGroup.length > 0) {
          const lastEnd = mergeGroup[mergeGroup.length - 1].endLine;
          const gap = chunk.startLine - lastEnd;
          if (gap > TreeSitterChunker.MERGE_GAP) {
            flushGroup();
          }
        }
        mergeGroup.push(chunk);
      } else {
        flushGroup();
        result.push(chunk);
      }
    }
    flushGroup();

    // Re-index chunkIndex
    for (let i = 0; i < result.length; i++) {
      result[i].metadata.chunkIndex = i;
    }

    return result;
  }

  /**
   * Hard cap post-process: split any chunk whose content exceeds maxChunkSize
   * into N parts that each fit. Splits on line boundaries when possible to
   * keep code readable; falls back to character-level splits for single-line
   * monsters (minified bundles, generated code).
   *
   * Naming convention for the parts:
   *  - symbolId  -> `${original}#part${i+1}` so navigation and find_symbol stay
   *    deterministic; original symbolId becomes parentSymbolId.
   *  - name      -> `${original} (part i/N)` for human-readable labels.
   *
   * Doc chunks (doc:hash symbolId) are split too — `assignNavigationAndDocSymbolId`
   * later re-derives doc symbolIds from chunkIndex, which we re-number here
   * so each part gets its own unique hash.
   */
  private enforceMaxChunkSize(chunks: CodeChunk[]): CodeChunk[] {
    const max = this.config.maxChunkSize;
    // Pass 1 — cut every oversized chunk and count the parts each symbolId will
    // carry, so numbering runs ONCE per symbol across all its oversized chunks
    // (bd tea-rags-mcp-y5vx4: numbering restarted per chunk, and two oversized
    // windows of one symbol both produced `#part1`).
    const segmentsOf = new Map<CodeChunk, ContentSegment[]>();
    const partTotals = new Map<string, number>();
    for (const chunk of chunks) {
      if (chunk.content.length <= max) continue;
      const segments = this.segmentUnderContextPrefix(chunk, max);
      segmentsOf.set(chunk, segments);
      const key = chunk.metadata.symbolId ?? "";
      partTotals.set(key, (partTotals.get(key) ?? 0) + segments.length);
    }

    const partCursor = new Map<string, number>();
    const result: CodeChunk[] = [];
    for (const chunk of chunks) {
      const segments = segmentsOf.get(chunk);
      if (!segments) {
        result.push(chunk);
        continue;
      }
      const key = chunk.metadata.symbolId ?? "";
      const firstPart = (partCursor.get(key) ?? 0) + 1;
      partCursor.set(key, firstPart + segments.length - 1);
      result.push(...this.splitOversizedChunk(chunk, segments, firstPart, partTotals.get(key) ?? segments.length));
    }
    for (let i = 0; i < result.length; i++) {
      result[i].metadata.chunkIndex = i;
      delete result[i].metadata.contextPrefix;
      delete result[i].metadata.partHeader;
      delete result[i].metadata.rowSourceLines;
    }
    return result;
  }

  /**
   * Cut an oversized chunk into line segments. A chunk that names its container
   * through a `contextPrefix` (a hook body chunk: hierarchy + container header)
   * gets that prefix on EVERY segment, cut out of each segment's budget — a bare
   * line cut left `#part2+` naming nothing (bd tea-rags-mcp-j4jrn: an RSpec
   * setup chunk, a Ruby body group with a row wider than its budget). Segment
   * line indices stay indices into the chunk's content, so the line mapping of
   * `splitOversizedChunk` reads them unchanged. A prefix taking half the budget
   * or more is not repeated, as in `emitSplitSymbol`.
   *
   * A `partHeader` (a test example's `it` row, bd tea-rags-mcp-l24yk) is the
   * chunk's own first row after that prefix: `#part1` holds it as its own row,
   * and every later segment repeats it after the prefix, so a tail names the
   * example and not just the `describe`. It is text only — segment line
   * indices ignore it, so line ranges stay each part's own rows. Used only when
   * the chunk opens with it and it fits beside the prefix in half the budget.
   */
  private segmentUnderContextPrefix(chunk: CodeChunk, max: number): ContentSegment[] {
    const rawPrefix = chunk.metadata.contextPrefix ?? "";
    const prefix = rawPrefix.length * 2 < max && chunk.content.startsWith(rawPrefix) ? rawPrefix : "";
    const body = chunk.content.slice(prefix.length);
    const { partHeader } = chunk.metadata;
    const header =
      partHeader !== undefined &&
      body.split("\n", 1)[0].trim() === partHeader &&
      (prefix.length + partHeader.length + 1) * 2 < max
        ? `${partHeader}\n`
        : "";
    if (prefix === "" && header === "") return this.splitContentIntoSegments(chunk.content, max);
    const prefixLines = prefix === "" ? 0 : prefix.split("\n").length - 1;
    return this.splitContentIntoSegments(body, max - prefix.length - header.length).map((segment, i) => ({
      text: `${prefix}${i === 0 ? "" : header}${segment.text}`,
      firstLine: segment.firstLine + prefixLines,
      lastLine: segment.lastLine + prefixLines,
    }));
  }

  /**
   * One oversized chunk → its parts, numbered from `firstPart` out of `partTotal`
   * for the symbol. Line ranges are exact: content lines past the chunk's own
   * line span are a prefix (hierarchy headers, a comment prefix), so the first
   * `prefixLines` content lines map to no source line and every later line maps
   * 1:1 onto `startLine..endLine`. A chunk whose content is not a contiguous
   * slice (a test setup chunk) carries `rowSourceLines`, the source line of
   * each row after its prefix; a part's span then runs from its first own
   * row's line to the last line any of its rows has (bd tea-rags-mcp-adt4d).
   */
  private splitOversizedChunk(
    chunk: CodeChunk,
    segments: ContentSegment[],
    firstPart: number,
    partTotal: number,
  ): CodeChunk[] {
    const originalSymbolId = chunk.metadata.symbolId;
    const originalName = chunk.metadata.name ?? "chunk";
    const parentSymbolId = originalSymbolId ?? chunk.metadata.parentSymbolId;
    const contentLines = chunk.content.split("\n").length;
    const span = this.partLineSpan(chunk, contentLines);

    return segments.map((segment, i) => {
      const part = firstPart + i;
      const { startLine, endLine } = span(segment);
      return {
        content: segment.text,
        startLine,
        endLine,
        metadata: {
          ...chunk.metadata,
          chunkIndex: chunk.metadata.chunkIndex,
          name: `${originalName} (part ${part}/${partTotal})`,
          symbolId: originalSymbolId ? `${originalSymbolId}#part${part}` : undefined,
          parentSymbolId,
          methodLines: chunk.metadata.methodLines ?? segment.lastLine - segment.firstLine + 1,
        },
      };
    });
  }

  /**
   * The source line span of a part cut from `chunk`, by the part's content-row
   * indices. With `rowSourceLines` (rows not contiguous in the source) the rows
   * before them are the prefix and each own row maps through the list;
   * without, content past the chunk's span is the prefix and rows map 1:1.
   */
  private partLineSpan(
    chunk: CodeChunk,
    contentLines: number,
  ): (segment: ContentSegment) => { startLine: number; endLine: number } {
    const rows = chunk.metadata.rowSourceLines;
    if (rows !== undefined && rows.length > 0 && rows.length <= contentLines) {
      const prefixLines = contentLines - rows.length;
      const own = (contentLine: number): number => Math.min(rows.length - 1, Math.max(0, contentLine - prefixLines));
      return (segment) => {
        const first = own(segment.firstLine);
        return {
          startLine: rows[first],
          endLine: Math.max(...rows.slice(first, own(segment.lastLine) + 1)),
        };
      };
    }
    const prefixLines = Math.max(0, contentLines - (chunk.endLine - chunk.startLine + 1));
    const sourceLine = (contentLine: number): number =>
      Math.min(chunk.endLine, chunk.startLine + Math.max(0, contentLine - prefixLines));
    return (segment) => ({ startLine: sourceLine(segment.firstLine), endLine: sourceLine(segment.lastLine) });
  }

  /**
   * Split text into segments each <= max chars on line boundaries. A single
   * line wider than max is character-sliced — the only mid-line cut.
   * `firstLine` / `lastLine` are 0-based content line indices.
   */
  private splitContentIntoSegments(content: string, max: number): ContentSegment[] {
    const lines = content.split("\n");
    const segments: ContentSegment[] = [];
    let current: ContentSegment | undefined;
    lines.forEach((line, index) => {
      if (line.length > max) {
        if (current) segments.push(current);
        current = undefined;
        for (let i = 0; i < line.length; i += max) {
          segments.push({ text: line.slice(i, i + max), firstLine: index, lastLine: index });
        }
        return;
      }
      if (current && current.text.length + 1 + line.length <= max) {
        current.text = `${current.text}\n${line}`;
        current.lastLine = index;
        return;
      }
      if (current) segments.push(current);
      current = { text: line, firstLine: index, lastLine: index };
    });
    if (current) segments.push(current);
    return segments;
  }

  supportsLanguage(language: string): boolean {
    return this.languages.supported().includes(language);
  }

  getStrategyName(): string {
    return "tree-sitter";
  }

  /**
   * Get list of supported languages
   */
  getSupportedLanguages(): string[] {
    return this.languages.supported();
  }

  /**
   * Preload specific language parsers (optional optimization)
   * Call this if you know which languages will be used
   */
  async preloadLanguages(languages: string[]): Promise<void> {
    await Promise.all(languages.map(async (lang) => this.getLanguageConfig(lang)));
  }

  /**
   * Get stats about loaded parsers
   */
  getLoadedParsers(): { loaded: string[]; available: string[] } {
    return {
      // One entry per language, however many of its grammars are loaded.
      loaded: [...new Set(Array.from(this.parserCache.keys(), (key) => key.split("\u0000")[0]))],
      available: this.languages.supported(),
    };
  }

  /**
   * Find all chunkable nodes in the AST
   */
  /**
   * Extract the opening line of a container node (e.g., "RSpec.describe User do").
   * Used to build hierarchy context for nested chunks.
   */
  /**
   * A container emitted whole as ONE chunk opens with its declared header row
   * when the node's own text starts mid-row: a Ruby value-class container's
   * node is the builder call (`Struct.new(:a) do`), while its header is the
   * whole assignment row (`Row = Struct.new(:a) do`), so the constant would be
   * in no chunk's content (bd tea-rags-mcp-0k8zt). Any other node is unchanged.
   */
  private withDeclaredHeaderRow(node: AstNode, content: string, code: string, langConfig: LanguageConfig): string {
    const declared = langConfig.containerHeader?.(node, code);
    if (declared === undefined) return content;
    const firstRowEnd = content.indexOf("\n");
    const firstRow = (firstRowEnd < 0 ? content : content.slice(0, firstRowEnd)).trim();
    if (firstRow === declared || !declared.endsWith(firstRow)) return content;
    return firstRowEnd < 0 ? declared : `${declared}${content.slice(firstRowEnd)}`;
  }

  private extractContainerHeader(node: AstNode, code: string, langConfig: LanguageConfig): string {
    const declared = langConfig.containerHeader?.(node, code);
    if (declared !== undefined) return declared;
    const lines = code.substring(node.startIndex, node.endIndex).split("\n");
    return lines[this.containerHeaderRow(node) - node.startPosition.row].trim();
  }

  /**
   * 0-based row that NAMES the container: the row its `name` starts on, not
   * its first row. A declaration opening with attribute / decorator /
   * annotation rows (`@NSApplicationMain`, `@dataclass`, `@Component({...})`)
   * took the attribute as its header, so no member chunk named the class (bd
   * tea-rags-mcp-j4jrn). A container with no `name` field (an RSpec
   * `describe` call, a const-object namespace) keeps its first row.
   */
  private containerHeaderRow(node: AstNode): number {
    const nameRow = this.unwrapDecoratedDefinition(node).childForFieldName("name")?.startPosition.row;
    return nameRow !== undefined && nameRow > node.startPosition.row && nameRow <= node.endPosition.row
      ? nameRow
      : node.startPosition.row;
  }

  /**
   * Build hierarchy prefix string from container headers.
   * Each level is indented to show nesting.
   */
  private buildHierarchyPrefix(headers: string[]): string {
    if (headers.length === 0) return "";
    return `${headers.map((h, i) => "  ".repeat(i) + h).join("\n")}\n`;
  }

  /**
   * A hook's body chunk as emitted, under its prefix: the enclosing hierarchy,
   * then the container's own header — unless the chunk already opens with the
   * container's first row. A class-body hook writes that row verbatim
   * (`export class X extends Y {`, `class Foo < Bar`), and prefixing the
   * engine's `class X extends Y {` on top of it named the container twice in
   * every such chunk (bd tea-rags-mcp-4i6ab). The hook's budget reserves the
   * full prefix either way (`bodyChunkPrefixLength`), so dropping the header
   * can only shorten a chunk.
   */
  private composeBodyChunkContent(
    hierarchyHeaders: string[],
    containerHeader: string,
    content: string,
  ): { content: string; contextPrefix: string } {
    const firstRow = content.split("\n", 1)[0];
    const trimmedFirstRow = firstRow.trim();
    const carriesHeader = trimmedFirstRow === containerHeader || trimmedFirstRow.endsWith(` ${containerHeader}`);
    const prefix = `${this.buildHierarchyPrefix(hierarchyHeaders)}${carriesHeader ? "" : `${containerHeader}\n`}`;
    // The rows naming the container — the engine's prefix, plus the hook's own
    // header row when it wrote one. The `enforceMaxChunkSize` post-pass repeats
    // them on every part it cuts from this chunk (bd tea-rags-mcp-j4jrn).
    return {
      content: `${prefix}${content}`,
      contextPrefix: carriesHeader ? `${prefix}${firstRow}\n` : prefix,
    };
  }

  /**
   * Process child nodes of a container, recursing into nested containers.
   * Handles the child extraction loop with support for arbitrary nesting depth.
   *
   * Each child takes exactly one of three exits — oversized (character
   * fallback), nested container (recurse), or leaf (emit) — so the loop stays a
   * routing decision and each exit owns its own emission rules.
   */
  private async processChildren(
    validChildren: AstNode[],
    ctx: HookContext,
    langConfig: LanguageConfig,
    code: string,
    filePath: string,
    language: string,
    parentName: string | undefined,
    container: AstNode,
    chunks: CodeChunk[],
    hierarchyHeaders: string[] = [],
  ): Promise<void> {
    // If hook chain has taken over chunking (e.g., RSpec scope chunker),
    // skip child emission — all chunks are in ctx.bodyChunks
    if (ctx.skipChildren) return;

    const pass: ChildChunkEmissionPass = {
      ctx,
      langConfig,
      code,
      filePath,
      language,
      parentName,
      parentType: container.type,
      container,
      chunks,
      hierarchyHeaders,
      // bd tea-rags-mcp-a466 — occurrence counting is scoped to THIS pass, so
      // sibling overloads collide (and get `~N`) while the same name under a
      // different container does not.
      overloads: new SymbolIdDisambiguator(langConfig.disambiguateOverloads === true),
    };

    for (let ci = 0; ci < validChildren.length; ci++) {
      const childNode = validChildren[ci];
      const childContent = code.substring(childNode.startIndex, childNode.endIndex);

      // Check if child is itself a container (e.g., nested describe/context)
      const grandChildren = this.findChildChunkableNodes(
        childNode,
        langConfig.childChunkTypes ?? [],
        langConfig.hooks,
        code,
        filePath,
      );
      const validGrandChildren = grandChildren.filter((c) => code.substring(c.startIndex, c.endIndex).length >= 50);
      const recursesAsContainer =
        validGrandChildren.length > 0 &&
        langConfig.alwaysExtractChildren === true &&
        this.canRecurseAsContainer(childNode, langConfig);

      // bd tea-rags-mcp-1x85g — a SCOPE container (a Ruby class nested in its
      // module) larger than the budget is still a container: its members are
      // extracted one by one. Splitting it as one oversized symbol would fold
      // every method of the class into `Outer::Class#partN` windows.
      const isScopeContainer = langConfig.scopeContainerTypes?.includes(childNode.type) ?? false;
      if (childContent.length > this.config.maxChunkSize && !(recursesAsContainer && isScopeContainer)) {
        this.emitOversizedChild(childNode, ci, pass);
        continue;
      }

      if (recursesAsContainer) {
        await this.emitNestedContainer(childNode, ci, validGrandChildren, pass);
        continue;
      }

      this.emitLeafChild(childNode, ci, childContent, pass);
    }
  }

  /**
   * bd tea-rags-mcp-07fr — Recurse-as-container is correct only when the child
   * is itself a SCOPE container (class / module). If a class method
   * (`def route`) contains an inner function (`def decorator`), recursing would
   * emit ONLY the inner function and shadow the outer method. The outer method
   * must be emitted as a leaf chunk so `find_symbol("Scaffold#route")`
   * resolves. The grandchildren (inner defs) are intentionally NOT chunked
   * separately — decorator-factories and helper closures rarely need standalone
   * search hits.
   */
  private canRecurseAsContainer(childNode: AstNode, langConfig: LanguageConfig): boolean {
    const isScopeContainerChild = langConfig.scopeContainerTypes?.includes(childNode.type) ?? false;
    const childIsRubyHookContainer = (langConfig.hooks?.length ?? 0) > 0;
    return isScopeContainerChild || childIsRubyHookContainer;
  }

  /**
   * Child too large for one chunk — split it on its statement boundaries.
   *
   * The parts are numbered under the composed method symbolId
   * (`Foo#__init__#part1..N`) and keep the method's chunkType. Before bd
   * tea-rags-mcp-5xie the raw fallback chunks carried `symbolId: undefined` /
   * `chunkType: "block"`, so `find_symbol("Flask#__init__")` came up empty even
   * though cg_symbols had the entry; the parts still resolve under that id. See
   * `.claude/rules/symbolid-convention.md` and oversized-symbol-split.test.ts.
   */
  private emitOversizedChild(childNode: AstNode, ci: number, pass: ChildChunkEmissionPass): void {
    const { langConfig, code, filePath, language, parentName, chunks } = pass;
    const semanticNode = this.unwrapDecoratedDefinition(childNode);
    const childName = this.extractName(semanticNode, code, langConfig.nameExtractor);
    const methodKind = classifyMethod(semanticNode);
    const scopeSeparator = langConfig.scopeSeparator ?? ".";
    const intermediateScopes = [
      ...this.collectIntermediateScopes(childNode, langConfig, code, pass.container),
      ...enclosingClassScopeNames(semanticNode, pass.container),
      ...enclosingFactoryScopeNames(semanticNode, pass.container),
    ];
    // When a nested container has already extended `parentName` with its own
    // scope segment, the ancestor walk sees that same container again. Do not
    // join it twice (`outer::Worker::Worker#run`). Keep later segments: a
    // deeper `outer::Worker::Inner` chain still needs `Inner`.
    const effectiveIntermediateScopes = [...intermediateScopes];
    if (parentName && effectiveIntermediateScopes.length > 0) {
      const first = effectiveIntermediateScopes[0];
      if (parentName === first || parentName.endsWith(`${scopeSeparator}${first}`)) {
        effectiveIntermediateScopes.shift();
      }
    }
    const effectiveParent = this.composeParentSymbol(
      parentName,
      effectiveIntermediateScopes,
      langConfig.scopeSeparator,
    );
    // bd tea-rags-mcp-a466 — disambiguate overloads BEFORE deciding
    // the chunk's symbolId so oversized-method splits inherit the
    // already-suffixed id (each split shares the composed method id;
    // see bd tea-rags-mcp-5xie invariant). Without this, two oversized
    // overloads would collapse into the same symbolId across parts.
    const methodSymbolId = pass.overloads.disambiguate(
      this.buildSymbolId(childName, effectiveParent, methodKind, langConfig.scopeSeparator),
    );
    // A hook-supplied label survives the split, exactly as the composed
    // symbolId does — otherwise a long XCTest case's parts would carry
    // `chunkType: "function"` while its short siblings carry `"test"`.
    const methodChunkType = pass.ctx.methodChunkTypes.get(ci) ?? this.getChunkType(semanticNode.type);
    // bd tea-rags-mcp-y5vx4 — the parts are `${methodSymbolId}#partN`, one
    // sequence per method, cut on statement boundaries. They no longer share
    // the bare method id (5xie): the codegraph owner rule and find_symbol fold
    // `#partN` back onto the method. The class lineage cpbv protected stays
    // readable from the method id itself, and parentSymbolId (= the method) is
    // no longer a self-loop because no part carries the bare id.
    this.emitSplitSymbol(
      childNode,
      {
        symbolId: methodSymbolId,
        name: childName,
        chunkType: methodChunkType,
        leadingStartRow: this.leadingCommentStartRow(pass.ctx, ci),
        hierarchyPrefix: this.buildHierarchyPrefix(pass.hierarchyHeaders),
      },
      code,
      filePath,
      language,
      chunks,
    );
  }

  /**
   * Child is itself a container (nested describe/context, nested class) —
   * recurse into its grandchildren, then emit whatever the hook chain produced
   * for the container's own body.
   */
  private async emitNestedContainer(
    childNode: AstNode,
    ci: number,
    validGrandChildren: AstNode[],
    pass: ChildChunkEmissionPass,
  ): Promise<void> {
    const { langConfig, code, filePath, language, parentName, parentType, chunks, hierarchyHeaders } = pass;
    const childName = this.extractName(childNode, code, langConfig.nameExtractor);
    const childHeader = this.extractContainerHeader(childNode, code, langConfig);
    // The prefix every body chunk of this container is emitted under (below),
    // reserved in the hook's budget (bd tea-rags-mcp-pi1cl).
    const bodyChunkPrefix =
      hierarchyHeaders.length > 0 ? `${this.buildHierarchyPrefix(hierarchyHeaders)}${childHeader}\n` : "";
    const childCtx = createHookContext(
      childNode,
      validGrandChildren,
      code,
      {
        maxChunkSize: this.config.maxChunkSize,
        bodyChunkPrefixLength: bodyChunkPrefix.length,
      },
      filePath,
    );
    for (const hook of langConfig.hooks ?? []) {
      if (childCtx.bodyChunks.length > 0) break;
      hook.process(childCtx);
    }

    // The recursed container becomes the PARENT of everything below it, so its
    // own segment obeys the same tri-state rule its leaf siblings do — an
    // instance method joins its class with `#`, a static one with `.`, and a
    // non-method scope container with the language's scopeSeparator.
    //
    // bd tea-rags-mcp-cv4k1 — this used to fold the chain through
    // `buildParentPath`, which joined every segment with `scopeSeparator`
    // unconditionally. That discarded exactly what bd tea-rags-mcp-pdv8m had
    // just taught the LEAF composer: `install({ handle() {} })` inside
    // `Registry#register` composed as `Registry.register.handle` while the
    // codegraph walker composed `Registry#register.handle`, so the parent
    // segment named a symbol no cg_symbols row carries. `classifyMethod`
    // returns null for every scope container that is not a method
    // (`class_definition`, `module`, `impl_item`), so namespace folds are
    // unchanged. `bd tea-rags-mcp-ksb8` still applies: the separator comes from
    // the composer, never a hand-written ` > ` join.
    //
    // An anonymous container keeps its parent's id rather than dropping to
    // `undefined` — the chain must not lose the levels already composed.
    const fullParentName = childName
      ? this.buildSymbolId(childName, parentName, classifyMethod(childNode), langConfig.scopeSeparator)
      : parentName;

    await this.processChildren(
      validGrandChildren,
      childCtx,
      langConfig,
      code,
      filePath,
      language,
      fullParentName,
      childNode,
      chunks,
      [...hierarchyHeaders, childHeader],
    );

    // Body chunks from hook chain for this nested container
    for (const result of childCtx.bodyChunks) {
      const body =
        hierarchyHeaders.length > 0
          ? this.composeBodyChunkContent(hierarchyHeaders, childHeader, result.content)
          : { content: result.content, contextPrefix: undefined };
      // bd tea-rags-mcp-1x85g — the container's body is the CONTAINER's: its
      // full id (`A::B::C`), never the bare child name (`C`). An anonymous
      // container has no id of its own to give.
      const containerSymbolId = result.symbolId ?? (childName ? fullParentName : undefined);
      chunks.push({
        content: body.content,
        startLine: result.startLine,
        endLine: result.endLine,
        metadata: {
          filePath,
          language,
          chunkIndex: chunks.length,
          chunkType: (result.chunkType as CodeChunk["metadata"]["chunkType"]) ?? "block",
          name: result.name ?? childName,
          parentSymbolId: result.parentSymbolId ?? fullParentName ?? parentName,
          // Parented to the container itself (above), so typed as it — the
          // top-level body chunk's rule. An anonymous container's body keeps
          // the enclosing parent, and that parent's type.
          parentType: result.parentType ?? (childName ? childNode.type : parentType),
          symbolId: containerSymbolId,
          lineRanges: result.lineRanges,
          ...(body.contextPrefix === undefined ? {} : { contextPrefix: body.contextPrefix }),
          ...(result.partHeader === undefined ? {} : { partHeader: result.partHeader }),
          ...(result.rowSourceLines === undefined ? {} : { rowSourceLines: result.rowSourceLines }),
          ...testChunkLinks(result),
          ...this.declaredMemberLinks(result, containerSymbolId, langConfig),
        },
      });
    }

    // bd tea-rags-mcp-deoki — the recursed container's own rows. An anonymous
    // container has no id of its own (`fullParentName` fell back to the OUTER
    // container's id above), so its remainder stays anonymous rather than
    // borrowing — and duplicating — the enclosing container's id.
    this.emitContainerRemainder(
      childNode,
      validGrandChildren,
      childCtx,
      {
        symbolId: childName ? fullParentName : undefined,
        name: childName,
        parentSymbolId: parentName,
        parentType,
        chunkType: this.getChunkType(childNode.type),
      },
      childHeader,
      hierarchyHeaders,
      filePath,
      language,
      chunks,
      // bd tea-rags-mcp-6wy02 — the comment the OUTER container's capture hook
      // attached to this child is in the outer `excludedRows`, i.e. promised
      // to this child's chunk; the recursed child's own chunk is its remainder.
      this.leadingCommentStartRow(pass.ctx, ci),
    );
  }

  /**
   * First row (0-based) of the comment block a comment-capture hook attached to
   * child `ci`, or `undefined` when it attached none. Those rows are in the
   * container's `excludedRows` — promised to the child's chunk — so every
   * emission path of the child must carry them, not only the leaf path that
   * reads `methodPrefixes` (bd tea-rags-mcp-u7tjf / 6wy02).
   */
  private leadingCommentStartRow(ctx: HookContext, ci: number): number | undefined {
    if (!ctx.methodPrefixes.has(ci)) return undefined;
    const startLine = ctx.methodStartLines.get(ci);
    return startLine === undefined ? undefined : startLine - 1;
  }

  /**
   * Leaf child — emit as a single chunk with hierarchy context.
   *
   * `ci` is the child's index within the pass: the hook chain addresses its
   * per-method prefix / start-line overrides by that index.
   */
  private emitLeafChild(childNode: AstNode, ci: number, childContent: string, pass: ChildChunkEmissionPass): void {
    const { ctx, langConfig, code, filePath, language, parentName, parentType, chunks, hierarchyHeaders } = pass;
    const attributePrefix = this.leadingAttributeStart(childNode);
    let finalContent = this.withDeclaredHeaderRow(
      childNode,
      code.substring(attributePrefix.startIndex, childNode.endIndex).trim(),
      code,
      langConfig,
    );
    let { startLine } = attributePrefix;

    const prefix = ctx.methodPrefixes.get(ci);
    if (prefix) {
      finalContent = `${prefix}\n${finalContent}`;
    }
    const overrideStart = ctx.methodStartLines.get(ci);
    if (overrideStart !== undefined) {
      startLine = overrideStart;
    }

    // Prepend hierarchy headers for context (e.g., describe > context > context)
    if (hierarchyHeaders.length > 0) {
      const hierarchyPrefix = this.buildHierarchyPrefix(hierarchyHeaders);
      finalContent = `${hierarchyPrefix}${finalContent}`;
    }

    // bd tea-rags-mcp-jgb5a — a member that fits the budget on its own but not
    // under its hierarchy prefix and leading comment is split on its statement
    // boundaries like any oversized member, so every part carries the prefix.
    // Left as one chunk, the `enforceMaxChunkSize` post-pass line-cut it, and
    // every part after the first named neither its class nor its signature.
    if (finalContent.length > this.config.maxChunkSize) {
      this.emitOversizedChild(childNode, ci, pass);
      return;
    }

    // Python `decorated_definition` wraps a `function_definition` whose
    // decorators (@classmethod / @staticmethod) drive the instance vs
    // class-method classification. The outer wrapper has no `name` field
    // and `classifyMethod` only branches on the inner type, so name
    // extraction and static detection must read the inner node — but
    // chunk content/range stays on the outer wrapper so the decorator
    // remains visible. See `.claude/rules/symbolid-convention.md`.
    const semanticNode = this.unwrapDecoratedDefinition(childNode);
    const childName = this.extractName(semanticNode, code, langConfig.nameExtractor);
    // Universal `#` (instance) vs `.` (class/static) vs scope separator
    // (namespace member, e.g. a `method_definition` in an object literal) —
    // single source of truth in `primitives/ids/symbolid`. See
    // `.claude/rules/symbolid-convention.md` and bd tea-rags-mcp-pdv8m.
    const methodKind = classifyMethod(semanticNode);
    // Accumulate intermediate scope-container ancestor names between
    // the outer container and the leaf (Ruby: nested `module`/`class`).
    // Without this, the leaf's parentSymbolId stays at the OUTERMOST
    // container's name and diverges from the codegraph form
    // (bd tea-rags-mcp-bdvm). When `scopeContainerTypes` is unset, the
    // returned list is empty and behaviour is unchanged.
    //
    // bd tea-rags-mcp-lyo4p — the same gap for a class member found below a
    // class the container does not name (`function f() { class C { m() {} } }`
    // was `f#m`, the walker's `f.C#m`): `enclosingClassScopeNames` supplies
    // those classes. Disjoint from the Ruby-style chain above by node type.
    // bd tea-rags-mcp-39xca.19 — and the declarator-bound factory whose returned
    // literal declares the member (`Store#build.make#read`), which is never a
    // container of its own; it sits below every such class, so it goes last.
    const scopeSeparator = langConfig.scopeSeparator ?? ".";
    const intermediateScopes = [
      ...this.collectIntermediateScopes(childNode, langConfig, code, pass.container),
      ...enclosingClassScopeNames(semanticNode, pass.container),
      ...enclosingFactoryScopeNames(semanticNode, pass.container),
    ];
    const effectiveIntermediateScopes = [...intermediateScopes];
    if (parentName && effectiveIntermediateScopes.length > 0) {
      const first = effectiveIntermediateScopes[0];
      if (parentName === first || parentName.endsWith(`${scopeSeparator}${first}`)) {
        effectiveIntermediateScopes.shift();
      }
    }
    const effectiveParent = this.composeParentSymbol(
      parentName,
      effectiveIntermediateScopes,
      langConfig.scopeSeparator,
    );
    // bd tea-rags-mcp-a466 — disambiguate per-overload. The first occurrence
    // under a given (parent, name) keeps its symbolId; subsequent occurrences
    // get a `~N` suffix.
    const symbolId = pass.overloads.disambiguate(
      this.buildSymbolId(childName, effectiveParent, methodKind, langConfig.scopeSeparator),
    );
    chunks.push({
      content: finalContent,
      startLine,
      endLine: this.computeEndLine(childNode),
      metadata: {
        filePath,
        language,
        chunkIndex: chunks.length,
        // A hook may relabel a child whose SHAPE the engine already got right —
        // Swift's XCTest cases and swift-testing `@Test` functions are ordinary
        // methods that must land on `test` / `test_setup`. The engine keeps
        // composing the symbolId; only the label is delegated.
        chunkType: ctx.methodChunkTypes.get(ci) ?? this.getChunkType(semanticNode.type),
        name: childName,
        parentSymbolId: effectiveParent,
        parentType,
        symbolId,
        methodLines: this.methodLinesOf(childNode),
      },
    });
  }

  /**
   * Walk up from `leafNode` collecting names of intermediate scope
   * containers (Ruby: `module A; module B; class C; def foo`) until the
   * walk hits a node that is itself a chunkable container (the outer
   * `parentName` already represents that level).
   *
   * Returns the chain ordered outermost-first WITHIN the intermediate
   * range, e.g. for `module A; module B; class C; def foo` invoked on
   * the `def foo` leaf when the outer container is `module A`, returns
   * `["B", "C"]`. The leaf's own name is NOT included.
   *
   * When `scopeContainerTypes` is unset on the language config, the
   * function bails out with `[]` — the existing single-level behaviour.
   *
   * bd tea-rags-mcp-1x85g — when the pass `container` is itself a scope
   * container, the walk stops AT it: only the scopes strictly between the leaf
   * and the container are intermediate. A recursed nested container (`module
   * A; module B; class C`, C recursed with `parentName` `A::B::C`) is not the
   * outermost scope, so dropping the outermost name would re-append `B::C`.
   */
  private collectIntermediateScopes(
    leafNode: AstNode,
    langConfig: LanguageConfig,
    code: string,
    container: AstNode,
  ): string[] {
    const scopeTypes = langConfig.scopeContainerTypes;
    if (!scopeTypes || scopeTypes.length === 0) return [];
    const boundedByContainer = scopeTypes.includes(container.type);
    const chain: string[] = [];
    let p = leafNode.parent;
    while (p) {
      if (boundedByContainer && p === container) break;
      // Stop when we hit any node listed in chunkableTypes — that level
      // is already represented by the outer `parentName`. We must not
      // continue past it or we'd duplicate the outer container's name.
      if (langConfig.chunkableTypes.includes(p.type) && !scopeTypes.includes(p.type)) {
        break;
      }
      if (scopeTypes.includes(p.type)) {
        const name = this.extractName(p, code, langConfig.nameExtractor);
        if (name) chain.push(name);
      }
      p = p.parent;
    }
    // The walk produced names innermost-first; reverse to get
    // outermost-first ordering for the symbolId join.
    chain.reverse();
    // Drop the outermost entry — that's the level already named by
    // `parentName` in the caller. Without this, `module A; def foo`
    // would emit parentName "A" AND chain ["A"], yielding "A::A#foo".
    // A walk bounded by the container never collected that level.
    if (!boundedByContainer && chain.length > 0) chain.shift();
    return chain;
  }

  /**
   * Compose the effective parent symbolId from the outer container name
   * (`parentName`) and the chain of intermediate scope-container names.
   * Joins with `scopeSeparator` (defaults to `"."` when unset to match
   * the codegraph's default for `.` languages).
   */
  private composeParentSymbol(
    parentName: string | undefined,
    intermediateScopes: string[],
    scopeSeparator?: string,
  ): string | undefined {
    const segments = [...(parentName ? [parentName] : []), ...intermediateScopes];
    if (segments.length === 0) return undefined;
    // Fold the scope chain through the injected composer using the namespace
    // separator (`scopeSeparator`), NOT the `#`/`.` method rule. compose("", s)
    // returns `s` (empty-prefix branch), compose(acc, s, {scopeSeparator})
    // joins `acc<sep>s` — reproduces the historical `segments.join(sep ?? ".")`.
    return segments.reduce((acc, segment) => this.symbolIds.compose(acc, segment, { scopeSeparator }), "");
  }

  private findChunkableNodes(
    node: AstNode,
    chunkableTypes: string[],
    hooks?: ChunkingHook[],
    code?: string,
    filePath?: string,
  ): AstNode[] {
    const nodes: AstNode[] = [];

    const traverse = (n: AstNode) => {
      if (chunkableTypes.includes(n.type)) {
        // Consult hooks for filtering (e.g., RSpec filter rejects non-DSL call nodes)
        if (hooks && code && filePath) {
          const verdict = this.consultFilterHooks(hooks, n, code, filePath);
          if (verdict === false) {
            for (const child of n.children) traverse(child);
            return;
          }
        }
        nodes.push(n);
        // Don't traverse children of chunkable nodes to avoid nested chunks
        return;
      }

      for (const child of n.children) {
        traverse(child);
      }
    };

    traverse(node);
    return nodes;
  }

  /**
   * Find chunkable child nodes inside a parent node (e.g., methods inside a class).
   * Unlike findChunkableNodes, this DOES traverse into the parent's children
   * even if the parent is a chunkable type.
   */
  private findChildChunkableNodes(
    parentNode: AstNode,
    childChunkTypes: string[],
    hooks?: ChunkingHook[],
    code?: string,
    filePath?: string,
  ): AstNode[] {
    const nodes: AstNode[] = [];

    const traverse = (n: AstNode) => {
      // Skip the parent node itself
      if (n === parentNode) {
        for (const child of n.children) {
          traverse(child);
        }
        return;
      }

      if (childChunkTypes.includes(n.type)) {
        // Consult hooks for filtering
        if (hooks && code && filePath) {
          const verdict = this.consultFilterHooks(hooks, n, code, filePath);
          if (verdict === false) {
            for (const child of n.children) traverse(child);
            return;
          }
        }
        nodes.push(n);
        // Don't traverse into this node's children
        return;
      }

      for (const child of n.children) {
        traverse(child);
      }
    };

    traverse(parentNode);
    return nodes;
  }

  /**
   * Emit the container's REMAINDER — its own rows that no extracted child, no
   * hook body chunk, and no captured comment carries (bd tea-rags-mcp-deoki).
   *
   * Before this, a container whose children were extracted lost every row the
   * children did not cover: a Python function's statements after a nested
   * `def`, class attributes declared between methods, and — on the hook path —
   * a TS/JS factory's own statements around the object literal it returns
   * (the class-body hook serves class bodies only). One remainder chunk per
   * container carries them: non-contiguous rows via `lineRanges`, split into
   * `${symbolId}#partN` windows when oversized.
   *
   * Invariants it keeps:
   *   - bd tea-rags-mcp-b7k3 — the container chunk stays NARROW. A child's rows
   *     are never in it, so it is never the full container range and never
   *     duplicates a method body. On the no-hook path it REPLACES the old
   *     narrow parent (rows above the first child) under the same id; it adds
   *     no second chunk.
   *   - One chunk per id. A container whose hook already wrote body chunks
   *     carries the container id there, so the remainder stays out.
   *   - The claim invariant (`.claude/rules/chunker-hooks.md`): a hook that sets
   *     `skipChildren` claimed the WHOLE container — test-scope chunkers decide
   *     themselves where setup rows go (inside example content, never in a
   *     range) — so the engine adds nothing to a claimed container.
   *   - bd tea-rags-mcp-07fr — no new recursion: rows of every valid child,
   *     leaf or recursed, count as covered here; a recursed child emits its
   *     own remainder from `emitNestedContainer`.
   *   - No code-free chunk: a remainder that is only the header line (plus
   *     closing punctuation) is dropped — every member chunk already carries
   *     that header as its hierarchy prefix — and the 50-char floor is measured
   *     on the substantive rows (`planContainerRemainder`).
   */
  private emitContainerRemainder(
    containerNode: AstNode,
    validChildren: AstNode[],
    ctx: HookContext,
    identity: ContainerRemainderIdentity,
    containerHeader: string,
    hierarchyHeaders: string[],
    filePath: string,
    language: string,
    chunks: CodeChunk[],
    leadingStartRow?: number,
  ): void {
    if (ctx.skipChildren || ctx.bodyChunks.length > 0) return;

    const coveredRows = new Set<number>(ctx.excludedRows);
    for (const child of validChildren) {
      for (let { row } = child.startPosition; row <= child.endPosition.row; row++) coveredRows.add(row);
    }

    const parts = this.planRemainderKeepingText(
      {
        codeLines: ctx.codeLines,
        containerStartRow: containerNode.startPosition.row,
        leadingStartRow,
        containerEndRow: containerNode.endPosition.row,
        coveredRows,
        containerHeader,
        containerHeaderRow: this.containerHeaderRow(containerNode),
        hierarchyPrefix: this.buildHierarchyPrefix(hierarchyHeaders),
        maxChunkSize: this.config.maxChunkSize,
      },
      chunks,
      identity.symbolId,
    );

    chunks.push(
      ...this.remainderChunks(
        parts,
        { ...identity, chunkType: ctx.containerChunkType ?? identity.chunkType },
        filePath,
        language,
        chunks.length,
      ),
    );
  }

  /**
   * One remainder's planned parts as chunks: the identity on a single part,
   * `${symbolId}#partN` parented by the symbol on each window of a split one.
   * Shared by the container remainder and the module remainder.
   */
  private remainderChunks(
    parts: ContainerRemainderPart[],
    identity: ContainerRemainderIdentity,
    filePath: string,
    language: string,
    firstChunkIndex: number,
  ): CodeChunk[] {
    const split = parts.length > 1;
    return parts.map((part, i) => ({
      content: part.content,
      startLine: part.startLine,
      endLine: part.endLine,
      metadata: {
        filePath,
        language,
        chunkIndex: firstChunkIndex + i,
        chunkType: identity.chunkType,
        name: split && identity.name !== undefined ? `${identity.name} (part ${i + 1}/${parts.length})` : identity.name,
        symbolId: split && identity.symbolId !== undefined ? `${identity.symbolId}#part${i + 1}` : identity.symbolId,
        parentSymbolId: split ? (identity.symbolId ?? identity.parentSymbolId) : identity.parentSymbolId,
        ...(identity.parentType === undefined ? {} : { parentType: identity.parentType }),
        // A single contiguous run needs no ranges — startLine..endLine says it.
        ...(part.lineRanges.length > 1 ? { lineRanges: part.lineRanges } : {}),
      },
    }));
  }

  /**
   * A remainder's parts, with the 50-char noise floor applied WITHOUT losing
   * text (bd tea-rags-mcp-6xdwe): a remainder at or above the floor is planned
   * as before; one below it is folded into the nearest chunk of `chunks`
   * (mutated in place) and only the parts no chunk can host come back, to be
   * emitted as chunks of their own. `containerSymbolId` scopes the hosts to
   * that container's own members (bd tea-rags-mcp-mfnvp).
   */
  private planRemainderKeepingText(
    input: Omit<ContainerRemainderInput, "minContentLength">,
    chunks: CodeChunk[],
    containerSymbolId?: string,
  ): ContainerRemainderPart[] {
    const parts = planContainerRemainder({ ...input, minContentLength: 50 });
    if (parts.length > 0) return parts;
    const belowFloor = planContainerRemainder({ ...input, minContentLength: 1 });
    if (belowFloor.length === 0) return [];
    return absorbRemainderIntoNeighbourChunk(
      belowFloor,
      chunks,
      input.codeLines,
      this.config.maxChunkSize,
      containerSymbolId,
    );
  }

  /**
   * `chunks`, or — when chunking produced none for a non-blank file — the one
   * whole-file chunk that keeps the file's text searchable (bd
   * tea-rags-mcp-6xdwe). A blank file stays chunkless.
   */
  private chunksCoveringFile(
    chunks: CodeChunk[],
    code: string,
    filePath: string,
    language: string,
    identity?: WholeFileChunkIdentity,
  ): CodeChunk[] {
    if (chunks.length > 0) return chunks;
    const whole = wholeFileChunk(code, filePath, language, identity);
    return whole ? this.enforceMaxChunkSize([whole]) : [];
  }

  /**
   * Documentation twin of `chunksCoveringFile`: a non-blank doc that produced
   * no chunk (a headingless note under the section floor, a one-key YAML)
   * becomes one headingless documentation block, shaped like the whole-document
   * fallback of `MarkdownChunker`. Its `doc:<hash>` id is assigned downstream
   * with every other doc chunk's. A blank file stays chunkless.
   */
  private documentationCoveringFile(
    chunks: CodeChunk[],
    code: string,
    filePath: string,
    language: string,
  ): CodeChunk[] {
    return this.chunksCoveringFile(chunks, code, filePath, language).map((chunk) =>
      chunk.metadata.isDocumentation === true
        ? chunk
        : { ...chunk, metadata: { ...chunk.metadata, isDocumentation: true, headingPath: [] } },
    );
  }

  /** The chunk identity the min-length gate denied `gated`, as `chunkSingleNode` would have composed it. */
  private gatedNodeIdentity(
    gated: { node: AstNode; index: number },
    langConfig: LanguageConfig,
    code: string,
    filePath: string,
    language: string,
  ): WholeFileChunkIdentity | undefined {
    const chunks: CodeChunk[] = [];
    this.chunkSingleNode(gated.node, langConfig, gated.index, code, filePath, language, chunks, {
      kind: "passthrough",
    });
    if (chunks.length !== 1) return undefined;
    const { chunkType, name, symbolId, parentSymbolId, parentType } = chunks[0].metadata;
    return { chunkType, name, symbolId, parentSymbolId, parentType };
  }

  /**
   * `chunks` plus the MODULE remainder: the top-level statements no chunk
   * carries, each inserted before the first chunk that starts after it.
   *
   * The engine emits chunkable nodes only, so as soon as a file yielded one
   * chunk, every other top-level statement was lost — a 1,100-line
   * `const sidebarLoaders = { … }` beside one small function kept 5 of 1,109
   * lines. The container remainder (bd tea-rags-mcp-deoki) recovers the rows
   * inside a container; this is the same planner run over the file:
   *
   *   - a candidate is a top-level statement NONE of whose rows any chunk
   *     carries, or the rows of a partly covered one that lie outside every
   *     chunk owner (`TreeSitterChunker#unownedRows` — a container owns its
   *     other rows through its own remainder and header prefix; a function
   *     nested in a top-level `if` owns only its own, bd tea-rags-mcp-mpen8);
   *   - import / re-export statements are never candidates, and a comment is
   *     one only when it directly precedes a candidate — a comment above a
   *     chunked symbol is that symbol's, not the module's;
   *   - the candidates form ONE remainder (`lineRanges` when non-contiguous),
   *     cut into windows under `maxChunkSize`, dropped below the 50-char floor
   *     like a container's;
   *   - a remainder that is exactly one named declaration takes its name and
   *     symbolId (parts `#partN`), so `find_symbol` resolves the declaration;
   *     otherwise it is anonymous, as an anonymous container's remainder is.
   */
  private withModuleRemainder(
    chunks: CodeChunk[],
    root: AstNode,
    chunkableNodes: ReadonlySet<AstNode>,
    langConfig: LanguageConfig,
    code: string,
    filePath: string,
    language: string,
  ): CodeChunk[] {
    const coveredRows = new Set<number>();
    for (const chunk of chunks) {
      const ranges = chunk.metadata.lineRanges?.length
        ? chunk.metadata.lineRanges
        : [{ start: chunk.startLine, end: chunk.endLine }];
      for (const { start, end } of ranges) for (let line = start; line <= end; line++) coveredRows.add(line - 1);
    }

    const candidates = this.moduleRemainderCandidates(root, coveredRows, chunkableNodes, langConfig);
    if (candidates.length === 0) return chunks;

    const remainderRows = new Set<number>();
    for (const { rows } of candidates) for (const row of rows) remainderRows.add(row);
    const firstRow = candidates[0].rows[0];
    const lastRow = candidates[candidates.length - 1].rows[candidates[candidates.length - 1].rows.length - 1];
    const outsideRows = new Set<number>();
    for (let row = firstRow; row <= lastRow; row++) if (!remainderRows.has(row)) outsideRows.add(row);

    const parts = this.planRemainderKeepingText(
      {
        codeLines: code.split("\n"),
        containerStartRow: firstRow,
        containerEndRow: lastRow,
        coveredRows: outsideRows,
        containerHeader: "",
        containerHeaderRow: -1,
        hierarchyPrefix: "",
        maxChunkSize: this.config.maxChunkSize,
      },
      chunks,
    );
    if (parts.length === 0) return chunks;

    const statements = candidates.map(({ node }) => node).filter((node) => !this.isCommentNode(node));
    const name = statements.length === 1 ? this.moduleDeclarationName(statements[0]) : undefined;
    const remainder = this.remainderChunks(
      parts,
      {
        symbolId: this.buildSymbolId(name),
        name,
        parentSymbolId: undefined,
        chunkType: langConfig.moduleRemainderChunkType?.(root, code) ?? "block",
      },
      filePath,
      language,
      0,
    );

    const result = [...chunks];
    for (const chunk of remainder) {
      const at = result.findIndex((existing) => existing.startLine > chunk.startLine);
      result.splice(at === -1 ? result.length : at, 0, chunk);
    }
    return result;
  }

  /**
   * The top-level nodes the module remainder is made of, in source order, each
   * with the 0-based rows it contributes: every root child none of whose rows
   * `coveredRows` holds (all its rows), minus imports, minus comments not
   * directly above (no blank row between) a kept statement.
   *
   * A root child a chunk only PARTLY carries contributes its unowned rows
   * (`TreeSitterChunker#unownedRows`): a chunkable node found nested inside a
   * non-chunkable one — the function in a top-level `if`, the method of an
   * `export const X = { … }`, the interface in a `declare module` — left every
   * other row of that statement in no chunk, because nothing owns the
   * remainder of a node that is not itself a chunk (bd tea-rags-mcp-mpen8).
   */
  private moduleRemainderCandidates(
    root: AstNode,
    coveredRows: Set<number>,
    chunkableNodes: ReadonlySet<AstNode>,
    langConfig: LanguageConfig,
  ): { node: AstNode; rows: number[] }[] {
    const spanRows = (node: AstNode): number[] => {
      const rows: number[] = [];
      for (let { row } = node.startPosition; row <= node.endPosition.row; row++) rows.push(row);
      return rows;
    };
    const kept: { node: AstNode; rows: number[] }[] = [];
    let pendingComments: AstNode[] = [];
    for (const node of root.children) {
      const rows = this.isModuleImport(node, langConfig) ? [] : this.unownedRows(node, coveredRows, chunkableNodes);
      if (rows.length === 0) {
        pendingComments = [];
        continue;
      }
      const partial = rows.length !== node.endPosition.row - node.startPosition.row + 1;
      if (this.isCommentNode(node) && !partial) {
        const previous = pendingComments[pendingComments.length - 1];
        if (previous && node.startPosition.row > previous.endPosition.row + 1) pendingComments = [];
        pendingComments.push(node);
        continue;
      }
      const lastComment = pendingComments[pendingComments.length - 1];
      if (lastComment && rows[0] <= lastComment.endPosition.row + 1) {
        kept.push(...pendingComments.map((comment) => ({ node: comment, rows: spanRows(comment) })));
      }
      pendingComments = [];
      kept.push({ node, rows });
    }
    return kept;
  }

  /**
   * The 0-based rows of `node` no chunk owns, ascending: rows `coveredRows`
   * does not hold, outside every chunk OWNER — a node `findChunkableNodes`
   * returned (`chunkableNodes`) at least one of whose rows a chunk carries. An
   * owner's other rows (a class header, carried as the body chunks' prefix by
   * contract) are its own business, so the walk never descends into one; a
   * node a filter hook rejected was descended into, never chunked, and owns
   * nothing — nor does one no chunk carries (the 50-char gate dropped it).
   */
  private unownedRows(node: AstNode, coveredRows: Set<number>, chunkableNodes: ReadonlySet<AstNode>): number[] {
    const first = node.startPosition.row;
    const last = node.endPosition.row;
    let touched = false;
    for (let row = first; row <= last && !touched; row++) touched = coveredRows.has(row);
    const rows: number[] = [];
    if (!touched) {
      for (let row = first; row <= last; row++) rows.push(row);
      return rows;
    }
    const owned = new Set<number>(coveredRows);
    const markOwners = (n: AstNode): void => {
      if (chunkableNodes.has(n)) {
        let carried = false;
        for (let { row } = n.startPosition; row <= n.endPosition.row && !carried; row++) carried = coveredRows.has(row);
        if (carried) {
          for (let { row } = n.startPosition; row <= n.endPosition.row; row++) owned.add(row);
          return;
        }
      }
      for (const child of n.children) markOwners(child);
    };
    markOwners(node);
    for (let row = first; row <= last; row++) if (!owned.has(row)) rows.push(row);
    return rows;
  }

  /**
   * Import node types every grammar names as such — `import_statement`,
   * `import_from_statement`, `import_declaration`, `use_declaration`,
   * `package_clause` … — plus a re-export (`export … from`) and a bare export
   * list (`export { a, b }`).
   * A language whose import is an ordinary call answers through
   * `LanguageChunkerHooks.isModuleImport`.
   */
  private static readonly IMPORT_NODE_TYPE =
    /(^|_)import(_|$)|^use_declaration$|^extern_crate_declaration$|^package_(clause|declaration)$|^using_directive$/;

  private isModuleImport(node: AstNode, langConfig: LanguageConfig): boolean {
    if (TreeSitterChunker.IMPORT_NODE_TYPE.test(node.type)) return true;
    // An export carrying a `source` (`export … from`) re-exports another module;
    // one carrying neither a declaration nor a value is a bare export LIST
    // (`export { a, b }`) naming declarations the file already chunks (bd
    // tea-rags-mcp-hlgak).
    if (
      node.type.includes("export") &&
      (node.childForFieldName("source") !== null ||
        (node.childForFieldName("declaration") === null && node.childForFieldName("value") === null))
    ) {
      return true;
    }
    return langConfig.isModuleImport?.(node) ?? false;
  }

  private isCommentNode(node: AstNode): boolean {
    return node.type.includes("comment");
  }

  /**
   * The name a top-level statement declares, when it declares exactly one:
   * the `name` of the declaration (an `export` unwrapped), of its single
   * declarator / spec (`const x = …`, Go `var x = …`), or the identifier on the
   * left of a single assignment (Python `X = …`, Ruby `X = …`).
   */
  private moduleDeclarationName(node: AstNode): string | undefined {
    const declaration = node.childForFieldName("declaration") ?? node;
    const named = (candidate: AstNode | null | undefined): string | undefined =>
      candidate && /identifier|^constant$/.test(candidate.type) ? candidate.text : undefined;

    const declarators = declaration.namedChildren.filter((child) => /declarator$|_spec$/.test(child.type));
    if (declarators.length > 1) return undefined;
    if (declarators.length === 1) return named(declarators[0].childForFieldName("name"));

    const own = named(declaration.childForFieldName("name"));
    if (own !== undefined) return own;

    const expressions = declaration.namedChildren;
    const assignment = expressions.length === 1 ? expressions[0] : declaration;
    return assignment.type.includes("assignment") ? named(assignment.childForFieldName("left")) : undefined;
  }

  /**
   * Extract the "body" of a container node (class/module), excluding child chunks (methods).
   * Collects class-level code: includes, associations, scopes, validations, constants, etc.
   * Returns the collected lines as a string, or undefined if nothing remains.
   */
  /* v8 ignore next 23 -- only called from no-hooks fallback, unreachable for current language configs */
  private extractContainerBody(containerNode: AstNode, childNodes: AstNode[], code: string): string | undefined {
    const containerStartRow = containerNode.startPosition.row;
    const containerEndRow = containerNode.endPosition.row;
    const lines = code.split("\n");

    const methodLines = new Set<number>();
    for (const child of childNodes) {
      for (let { row } = child.startPosition; row <= child.endPosition.row; row++) {
        methodLines.add(row);
      }
    }

    const bodyLines: string[] = [];
    for (let row = containerStartRow; row <= containerEndRow; row++) {
      if (!methodLines.has(row)) {
        bodyLines.push(lines[row]);
      }
    }

    const body = bodyLines.join("\n").trim();
    return body.length > 0 ? body : undefined;
  }

  /**
   * Consult hook filterNode methods for a verdict on whether to include a node.
   * Returns true (include), false (exclude), or undefined (no opinion).
   */
  private consultFilterHooks(
    hooks: ChunkingHook[],
    node: AstNode,
    code: string,
    filePath: string,
  ): boolean | undefined {
    for (const hook of hooks) {
      if (hook.filterNode) {
        const result = hook.filterNode(node, code, filePath);
        if (result !== undefined) return result;
      }
    }
    return undefined;
  }

  /**
   * Extract function/class name from AST node
   */
  private extractName(
    node: AstNode,
    code: string,
    nameExtractor?: (node: AstNode, code: string) => string | undefined,
  ): string | undefined {
    // Try custom extractor first (e.g., for RSpec call nodes)
    if (nameExtractor) {
      const name = nameExtractor(node, code);
      if (name) return name;
    }

    // Try to find name node
    const nameNode = node.childForFieldName("name");
    if (nameNode) {
      return code.substring(nameNode.startIndex, nameNode.endIndex);
    }

    // For some node types, name might be in a different location
    for (const child of node.children) {
      if (child.type === "identifier" || child.type === "type_identifier") {
        return code.substring(child.startIndex, child.endIndex);
      }
    }

    return undefined;
  }

  /**
   * Map AST node type to chunk type
   */
  private getChunkType(nodeType: string): "function" | "class" | "interface" | "block" | "test" | "test_setup" {
    // bd tea-rags-mcp-c5wt — Java `constructor_declaration` is method-like
    // (instance-bound per .claude/rules/symbolid-convention.md, `Class#Class`).
    // Without this, constructor chunks default to "block" and downstream
    // filters scoping by chunkType === "function" miss them.
    if (nodeType.includes("function") || nodeType.includes("method") || nodeType.includes("constructor")) {
      return "function";
    }
    if (nodeType.includes("class") || nodeType.includes("struct") || nodeType.includes("module")) {
      return "class";
    }
    if (nodeType.includes("interface") || nodeType.includes("trait")) {
      return "interface";
    }
    return "block";
  }
}
