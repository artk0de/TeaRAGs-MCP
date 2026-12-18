/**
 * Chunker hook contracts — the interfaces a language's chunking hooks
 * implement and the chunker engine (`tree-sitter.ts`) consumes.
 *
 * Lives in `contracts/` per `.claude/rules/domain-boundaries.md`: foundation
 * layer, no runtime, no Zod. Relocated from
 * `domains/ingest/pipeline/chunker/hooks/types.ts` so the per-language
 * `LanguageChunkerHooks` interface in `types/language.ts` can reference
 * `ChunkingHook` without a domain→domain import. The runtime helper
 * `createHookContext` stays in the ingest domain (contracts has no runtime).
 */

import type { AstNode } from "./ast.js";

/**
 * Maps a chunk to its point ID for Phase 2 git enrichment. Relocated from
 * `core/types.ts` so contracts files (provider.ts, enrichment-executor.ts)
 * reach it without crossing the contracts→core/types soft edge.
 */
export interface ChunkLookupEntry {
  chunkId: string;
  startLine: number;
  endLine: number;
  /** Non-contiguous line ranges for precise overlap detection (e.g. Ruby body groups). */
  lineRanges?: { start: number; end: number }[];
  /**
   * The chunker's payload symbolId, as stored — `#partN` suffix included; absent
   * for block chunks. The codegraph chunk-owner rule anchors on it (bd
   * tea-rags-mcp-9i2ow), so every producer of an entry carries it when the
   * chunk has one.
   */
  symbolId?: string;
  /**
   * Physical line count of the chunk's FILE (the chunker's `moduleLines`, flat
   * on every code chunk). Carried so the enrichment policy can decide a
   * size-driven chunk decline per FILE even when a batch holds only some of
   * the file's chunks (bd tea-rags-mcp-2brzq). Absent on documentation chunks
   * and on indices predating the symbol-mass pass.
   */
  moduleLines?: number;
  /**
   * The chunker's payload `chunkType`, as stored. Carried so the enrichment
   * policy can decline a test chunk ({@link TEST_CHUNK_TYPES}) inside a file
   * it otherwise enriches — a Rust `#[cfg(test)]` module or a Vitest in-source
   * block, which the codegraph walker prunes (bd tea-rags-mcp-52wk3.7).
   */
  chunkType?: string;
}

/**
 * The chunk-metadata keys that link a packed test chunk to its members (bd
 * tea-rags-mcp-5xpq4, g5i0a): the chunker emits them from a
 * {@link BodyChunkResult}, ingest copies them onto the point payload. ONE list
 * for both sides — a key missing from either was dropped silently, twice
 * (bd tea-rags-mcp-f3gq0).
 */
export const TEST_CHUNK_LINK_METADATA_KEYS = [
  "scopeLineRanges",
  "memberRowCounts",
  "memberSymbolIds",
  "memberLineRanges",
] as const;

export type TestChunkLinkMetadataKey = (typeof TEST_CHUNK_LINK_METADATA_KEYS)[number];

export interface BodyChunkResult {
  content: string;
  startLine: number;
  endLine: number;
  lineRanges?: { start: number; end: number }[];
  /** Hook-provided chunk type. When present, chunker uses instead of "block". */
  chunkType?: string;
  /** Hook-provided symbolId. When present, chunker uses instead of buildSymbolId(). */
  symbolId?: string;
  /** Hook-provided chunk name. When present, chunker uses instead of parentSymbolId. */
  name?: string;
  /** Whether this chunk represents a static/class method. Default: false (instance). */
  isStatic?: boolean;
  /** Hook-provided parent name. */
  parentSymbolId?: string;
  /**
   * Hook-provided parent type. When present, the chunker uses it instead of the
   * container node's AST type — for a chunk whose parent is not an AST node,
   * like a test example under its {@link TEST_SCOPE_PARENT_TYPE} scope.
   */
  parentType?: string;
  /**
   * The chunk's own first row when that row says what the chunk IS — a test
   * example's `it(...)` / `it "..." do` line (bd tea-rags-mcp-l24yk). When the
   * engine's hard cap splits the chunk, every `#part2+` repeats it after the
   * container prefix, as a split method repeats its signature. Absent means
   * the parts carry the container prefix alone.
   */
  partHeader?: string;
  /**
   * The source line of each row of `content`, in order — set when the content
   * is NOT a contiguous slice of the file, as a test setup chunk's is: its rows
   * skip blank lines and child scopes (bd tea-rags-mcp-adt4d). When the
   * engine's hard cap splits the chunk, each part's line span comes from the
   * rows it carries; absent means `content` maps 1:1 onto
   * `startLine..endLine`.
   */
  rowSourceLines?: number[];
  /**
   * A test setup chunk only (bd tea-rags-mcp-5xpq4): per MEMBER scope, in the
   * order the members appear in `content`, the lines of that whole scope. Setup
   * is stored once per scope, and the setup of consecutive scopes is PACKED into
   * one chunk up to the content budget; a chunk of one scope is a pack of one,
   * same shape. An example inherits every member whose scope span contains its
   * start line, outermost first — lexical setup inheritance, no id parsed. Read
   * by explore's hydration, never filtered on.
   */
  scopeLineRanges?: { start: number; end: number }[];
  /**
   * A test setup chunk only, aligned with {@link scopeLineRanges}: how many rows
   * of the chunk's own `content` (after any container header the engine
   * prepends) each member takes. The members' own lines are not contiguous in
   * the source — a scope's `let` above and below a child context — so their
   * source line ranges cannot say where one member's rows end; this does, and
   * is what lets hydration render ONE member and never its pack siblings.
   */
  memberRowCounts?: number[];
  /**
   * The ids a PACKED chunk answers `find_symbol` for, in source order (bd
   * tea-rags-mcp-5xpq4): the tiny sibling examples grouped into one chunk, or
   * the scopes whose setup shares one. The chunk's `symbolId` is the first
   * member's. Absent on a chunk of one member.
   */
  memberSymbolIds?: string[];
  /**
   * The names of the members a container body chunk DECLARES without a chunk
   * of their own — Ruby class-level constants (bd tea-rags-mcp-1x85g), in
   * source order. The engine composes each under the container's symbolId
   * with the language's scope separator (`Owner::CONST`) into the chunk's
   * `memberSymbolIds`, so `find_symbol` answers the member through the chunk
   * and the container outline lists it. The chunk keeps the container's own
   * symbolId.
   */
  declaredMemberNames?: string[];
  /**
   * The METHODS a container body chunk declares without a chunk of their own —
   * a Ruby `def` under the engine's 50-char child floor, whose rows ride the
   * body chunk (bd tea-rags-mcp-30qdc), in source order. Composed like
   * {@link declaredMemberNames}, but with the method's kind deciding the
   * separator (`Owner#m` / `Owner.m`), and appended after them in
   * `memberSymbolIds`.
   */
  declaredMethodMembers?: { name: string; methodKind: "instance" | "static" }[];
}

/**
 * `parentType` of a test EXAMPLE chunk: its `parentSymbolId` names a test scope
 * (`User.context 'when admin'`), which has no chunk of its own. Read by explore
 * to draw scopes in an outline and to answer a scope id with its examples; a
 * test chunk under any other parentType is a scope or a pre-example-era chunk.
 */
export const TEST_SCOPE_PARENT_TYPE = "test_scope";

/**
 * The size budget the engine hands a hook for its `bodyChunks`.
 *
 * `bodyChunkPrefixLength` is how many characters the engine prepends to every
 * body chunk it emits for this container — the container's header row plus,
 * for a nested container, its ancestors' header rows, each with its line break.
 * A hook that sizes its chunks to `maxChunkSize` must subtract it: otherwise a
 * chunk that fits the hook's budget is pushed over the cap by the header and
 * the hard cap cuts it into `#partN` windows with only prefix rows in the first
 * (bd tea-rags-mcp-pi1cl). Absent means nothing is prepended.
 */
export interface HookChunkingConfig {
  maxChunkSize: number;
  bodyChunkPrefixLength?: number;
}

/**
 * The characters a hook may spend on a body chunk's OWN rows: the cap less the
 * prefix the engine reserves for the container header(s). A hook that writes the
 * container header row itself (a class-body hook) spends from this budget only
 * on the rows below it — the reservation already counts that row (bd
 * tea-rags-mcp-j4jrn: the Ruby grouper sized groups to the whole cap, so the
 * header pushed them over and the post-pass line-cut them).
 */
export function bodyChunkContentBudget(config: HookChunkingConfig): number {
  return config.maxChunkSize - (config.bodyChunkPrefixLength ?? 0);
}

/** Shared mutable context passed through the hook chain */
export interface HookContext {
  // Read-only inputs
  readonly containerNode: AstNode;
  readonly validChildren: AstNode[];
  readonly code: string;
  readonly codeLines: string[];
  readonly config: HookChunkingConfig;
  readonly filePath: string;

  // Mutable state — hooks modify these
  excludedRows: Set<number>;
  methodPrefixes: Map<number, string>;
  methodStartLines: Map<number, number>;
  /**
   * Per-child chunkType override, keyed by the child's index in
   * `validChildren` — the same addressing `methodPrefixes` uses. The engine
   * falls back to its node-type mapping when a child has no entry.
   *
   * The lever a language needs when a member's chunk SHAPE is already right and
   * only its LABEL is wrong: Swift's XCTest cases and swift-testing `@Test`
   * functions are ordinary methods whose symbolId the engine composes
   * correctly, so labelling them `test` / `test_setup` must not cost the
   * container-claiming re-emission a scope chunker does — that would move
   * symbolId composition into the hook, against
   * `.claude/rules/symbolid-convention.md`, and forfeit overload
   * disambiguation, intermediate-scope collection and the oversized-child split.
   */
  methodChunkTypes: Map<number, ChunkType>;
  /**
   * Label for the container's REMAINDER chunk — the chunk the engine emits for
   * the container's own rows that no child and no body chunk carries (bd
   * tea-rags-mcp-deoki). The container-level counterpart of `methodChunkTypes`:
   * a metadata hook relabels without taking over the emission, so the engine
   * keeps owning the rows, the ranges and the id. Swift sets `test_setup` on a
   * recognized test suite, whose stored properties are fixtures, not source.
   * The engine falls back to its node-type mapping when unset.
   */
  containerChunkType?: ChunkType;
  bodyChunks: BodyChunkResult[];
  /** When true, processChildren() skips child chunk emission. */
  skipChildren?: boolean;
}

/**
 * A synthetic CHUNK symbol the chunker emits for a single node, with its
 * symbolId ALREADY composed by the language provider (no further scope join by
 * the engine). The engine wraps each into a `CodeChunk` with
 * `chunkType="function"` at the node's own source range, emitting them in array
 * order at consecutive chunk indices (`index + i`).
 *
 * The `symbolId` is pre-composed by the provider — node-level
 * CommonJS/prototype assignment shapes (`obj.method = fn`, `Foo.prototype.bar`,
 * `exports.foo`, `const Bar = fn`), the `methods.forEach` HTTP-verb dispatch
 * fan-out, and the nested `Object.defineProperty(this, …)` getter installs —
 * where the receiver/this resolution has already produced the full id. Internal
 * to the JavaScript provider (`jsChunkSymbols`), wrapped by `JsChunkClassifier`
 * into `ChunkDecision.emit` chunks the engine emits verbatim — reached via the
 * provider's `LanguageChunkerHooks.classifier` capability (no direct
 * `domains/language/<lang>` import — the reverse-guard forbids it). See
 * `.claude/rules/symbolid-convention.md`.
 */
export interface ChunkSymbol {
  /** Fully-composed symbolId emitted verbatim to chunk metadata. */
  symbolId: string;
  /** Display name — same string as `symbolId` for these shapes. */
  name: string;
}

/** The chunkType vocabulary the chunker emits (mirrors the engine's getChunkType return). */
export type ChunkType = "function" | "class" | "interface" | "block" | "test" | "test_setup";

/**
 * The chunk types that hold a callable BODY — the population a chunk-scoped
 * history signal is meaningfully compared within.
 *
 * Both entries are needed together because scope detection splits them: a
 * `function` chunk lands in the source bucket and a `test` chunk in the test
 * one, so a filter naming only one leaves the other scope with no distribution
 * at all. `test_setup` is excluded by `detectScope` before sampling either way.
 *
 * The excluded types are declaration surfaces rather than units of work —
 * `block` covers barrel re-exports, import lists and top-level constants, and
 * outnumbers `function` on a typical index. Ranking a method's churn against
 * theirs compares different things.
 */
export const CALLABLE_CHUNK_TYPES: readonly ChunkType[] = ["function", "test"];

/**
 * One chunk a language classifier asks the engine to emit verbatim for a node.
 *
 * The engine flags each emitted chunk `claimed` so it is exempt from the
 * min-length floor AND adjacent-merge — these carry an explicit symbolId that
 * merging would destroy.
 */
export interface EmittedChunk {
  /** Display name — same string as `symbolId` for these shapes. */
  name: string;
  /** Fully-composed symbolId, emitted verbatim (no further scope join). */
  symbolId: string;
  /** The chunk's type label. */
  chunkType: ChunkType;
  /**
   * The chunk's parent, for a classifier emitting an item a hook would
   * otherwise claim (an inline test leaf, bd tea-rags-mcp-52wk3.9), so it
   * carries the parent fields the kernel gives that item. Absent → no parent.
   */
  parentSymbolId?: string;
  /** The parent's type (`"test_scope"`, or the item's AST type). Absent → none. */
  parentType?: string;
}

/**
 * Per-node classification result.
 *   - `passthrough` — the engine applies its generic shaping (extractName +
 *     buildSymbolId + getChunkType) and the min-length floor. The common case.
 *   - `statement` — the same generic shaping, except the node DECLARES nothing:
 *     the name the engine extracts only labels the chunk and never becomes its
 *     symbolId. It exists for a chunkable statement whose `name` field names
 *     something it USES — a Bash `command` carries its callee there — so the
 *     chunk cannot claim the id of the function it calls (bd
 *     tea-rags-mcp-lyo4p). The result matches a merged block of small
 *     statements: a name, no symbolId.
 *   - `skip` — drop this node entirely.
 *   - `emit` — emit these explicit chunks at the node's source range (Go = 1,
 *     JS = N); the engine flags them `claimed`.
 */
export type ChunkDecision =
  | { kind: "passthrough" }
  | { kind: "statement" }
  | { kind: "skip" }
  | {
      kind: "emit";
      chunks: EmittedChunk[];
      /**
       * An earlier sibling the emitted chunks open at, its rows carried with
       * the node (Rake `desc` above a top-level task, bd tea-rags-mcp-k0602).
       * Absent → the node's own start (after any leading attribute).
       */
      leadingNode?: AstNode;
    };

/**
 * Per-language node→chunk classification. The engine consults it for each
 * chunkable AST node before its generic shaping. Optional capability on
 * `LanguageChunkerHooks` — absent ⇒ the engine uses the generic path for every
 * node. Only languages whose default shaping is wrong for some node types ship
 * one (Go, JavaScript).
 */
export interface LanguageChunkClassifier {
  /** `filePath` lets a classifier answer for one file family only (Ruby: `.rake` tasks, bd tea-rags-mcp-k0602). */
  classifyNode: (node: AstNode, filePath?: string) => ChunkDecision;
}

/** Single hook in the chain */
export interface ChunkingHook {
  name: string;
  process: (ctx: HookContext) => void;
  /** Filter nodes during chunkable/child node discovery.
   *  Return true to include, false to exclude, undefined for no opinion.
   *  Called for EACH candidate node by findChunkableNodes/findChildChunkableNodes. */
  filterNode?: (node: AstNode, code: string, filePath: string) => boolean | undefined;
}

/**
 * One source statement of a test scope body, 1-based `sourceLine` (its first
 * row). `delegatesExamples` marks a setup statement that RUNS examples defined
 * elsewhere (RSpec `it_behaves_like` / `include_examples`), so a scope holding
 * nothing but setup still counts as a test.
 */
export interface TestScopeLine {
  text: string;
  sourceLine: number;
  delegatesExamples?: boolean;
}

/**
 * One example of a test scope (`it` / `test` / `specify` …). `name` is the
 * language's display form of the call (`it 'returns nil'`, `it.skip "pending"`)
 * and becomes the last segment of the example's symbolId.
 */
export interface TestExample {
  name: string;
  text: string;
  startLine: number;
  endLine: number;
  /**
   * The segment this example contributes to its symbolId and its chunk `name`
   * when that is not the display form — a Rake task's name (`seed` for
   * `task seed: :environment`). Absent → `name`.
   */
  idName?: string;
  /**
   * The id is `idName` alone, outside every enclosing scope: Rake never scopes
   * a `file` task or a `rule` by its namespace.
   */
  idUnscoped?: boolean;
}

/**
 * The language-neutral test scope tree. A language's test-scope chunker builds
 * it from its own AST and hands it to the kernel (`produceTestScopeChunks` in
 * `domains/language/kernel/test-scope-chunks.ts`), which owns chunk emission,
 * symbolIds and line ranges for every language. A scope is a leaf when
 * `children` is empty. `setupLines` are the scope's OWN setup (`let`,
 * `beforeEach` …) — the kernel inherits ancestors' setup, a language never
 * copies it in. `otherLines` are the body's non-DSL statements. Canonical
 * structure: `.claude/rules/test-spec-chunking.md`.
 */
export interface TestScope {
  /** Display form of the container call — `describe 'User'`, `context "when admin"`. */
  name: string;
  startLine: number;
  endLine: number;
  setupLines: TestScopeLine[];
  otherLines: TestScopeLine[];
  examples: TestExample[];
  children: TestScope[];
  /** The segment this scope contributes to ids when not its display form (`billing` for `namespace :billing`). Absent → `name`. */
  idName?: string;
}

/**
 * One section of a documentation file that is not markdown (YAML config, bd
 * tea-rags-mcp-q1g6s.7), as its language's {@link DocumentSectionSplitter}
 * cut it. The chunker turns each into a documentation block chunk;
 * `headingPath` is the section's key path, so the doc-id pass hashes
 * `relPath#production > redis` — the windows of one oversized section repeat
 * the same path and therefore share one `doc:<hash>` id. `name` is absent on
 * sections that have no key (whole file, unstructured windows).
 */
export interface DocumentSection {
  content: string;
  /** 1-based, inclusive. */
  startLine: number;
  /** 1-based, inclusive. */
  endLine: number;
  headingPath: { depth: number; text: string }[];
  name?: string;
}

/**
 * Cuts a documentation source into sections no larger than `maxChunkSize`
 * (one line longer than the limit is the only exception — the engine's size
 * guard splits it). Never throws on malformed input: an unparseable file is
 * still cut, into key-less windows.
 */
export interface DocumentSectionSplitter {
  split: (code: string, options: { maxChunkSize: number }) => DocumentSection[];
}

/** Chunk types the test chunker emits; a chunk of either type is test code wherever its file lives. */
export const TEST_CHUNK_TYPES: ReadonlySet<string> = new Set(["test", "test_setup"]);
