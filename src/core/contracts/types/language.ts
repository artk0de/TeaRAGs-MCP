/**
 * Per-language code-consolidation contracts — the interfaces the
 * `domains/language/` leaf domain implements and the `ingest` chunker /
 * `codegraph` provider consume via an injected `LanguageFactoryDescriptor`.
 *
 * Lives in `contracts/` per `.claude/rules/domain-boundaries.md`: interfaces
 * belong to the foundation layer, no runtime, no Zod. Concrete implementations
 * (the resolver components, walker passes, the dispatch fan-out, the symbolId
 * mapper) live outside `contracts/`.
 *
 * Spec: `docs/superpowers/specs/2026-05-25-domains-language-consolidation-design.md`
 */

import type { AstNode, MaterializedTree } from "./ast.js";
import type { ChunkingHook, ChunkType, DocumentSectionSplitter, LanguageChunkClassifier } from "./chunker.js";
import type {
  CallContext,
  CallRef,
  DispatchEdge,
  DispatchFanoutOutcome,
  FileExtraction,
  GlobalSymbolTable,
  GraphEdges,
  InheritanceEdgeRow,
  KnownTargetCalleeLocator,
  ModuleReexport,
  NamedSymbol,
  RelPath,
  ResidualExclusionRule,
  RubyInstantiationSite,
  StructuralContractDecl,
  SymbolDefinition,
  SymbolDefinitionKind,
  SymbolKindRoles,
  SymbolResolutionPassPlan,
  SymbolResolutionTarget,
} from "./codegraph.js";
import type { TestFileConvention } from "./file-classification.js";
import type { IngestIgnoreContribution } from "./ingest-config.js";
import type { ChunkSetBumpScopes } from "./rechunk.js";
import type { SignalFloors } from "./trajectory.js";

/** A loaded tree-sitter language module. Some packages expose the grammar
 *  under a nested key (`{ typescript, tsx }`); `LanguageKernel.extractLanguage`
 *  picks the right one. */
interface TreeSitterLanguageModule {
  default?: unknown;
  typescript?: unknown;
  [key: string]: unknown;
}

/**
 * The four-state result of a single resolution pass. Replaces the old two-state
 * `SymbolResolutionTarget | null` return so a pass can express the load-bearing
 * **drop** — "this is my case, but it resolves to NO edge, and the chain must
 * stop here" — distinctly from **continue** — "not my case, try the next pass".
 * Conflating the two as `null` hid bugs where a guard pass (e.g. `super`
 * without `classExtends`) silently fell through to a later pass and emitted a
 * wrong edge (bd tea-rags-mcp-4rgg).
 *
 *   - `resolved` — pass owns the call and produced a target (edge to emit).
 *   - `deferred` — pass has a WEAK target (typically module-level, member not
 *                  pinned) and OFFERS it: the chain keeps running, and the
 *                  offer is emitted only if nothing stronger turns up.
 *   - `drop`     — pass owns the call but emits NO edge; STOP the chain.
 *   - `continue` — not this pass's case; try the next pass.
 *
 * `deferred` exists because `resolved` and `continue` are both wrong for a pass
 * that located the target FILE but not the member (bd tea-rags-mcp-5onmn).
 * Committing costs precision — the four `typeChecker` passes at the tail of the
 * TS chain can often pin that member, and never run once an earlier pass
 * commits. Continuing costs recall — flipping TS pass 5 to `continue` was
 * measured to lose 156 edges (2.0% of all TS edges) on tea-rags' own `src`,
 * because 178 file-only module edges have no replacement anywhere downstream
 * (bd tea-rags-mcp-pmxuv). Deferring keeps both: the member gets pinned when
 * someone can, and the module edge survives when nobody can.
 *
 * Runtime constructors `resolved()`, `deferred()`, `DROP`, `CONTINUE` live in
 * `contracts/resolution.ts` (this types file stays runtime-free).
 */
export type SymbolResolutionOutcome =
  | { kind: "resolved"; target: SymbolResolutionTarget }
  | { kind: "deferred"; target: SymbolResolutionTarget }
  | { kind: "drop" }
  | { kind: "continue" };

/**
 * One resolution **approach** inside a language resolver's chain (e.g.
 * `super`, `this`-intra-class, `bare-import`). Each strategy answers a single
 * question — "can I resolve this call my way?" — and returns a
 * `SymbolResolutionOutcome`. The language resolver runs an ordered
 * `SymbolResolutionStrategy[]` first-decisive-wins via `resolveViaChain`; the
 * order encodes precedence (it mirrors the original `<lang>-resolver.ts`
 * if-ladder).
 *
 * `name` is a stable debug id (`"super"`, `"namedImport"`, …) for tracing which
 * pass decided a call. `deps` (tsconfig options, ambiguous-resolve mode, path
 * mapper) are injected through each concrete strategy's constructor — NOT part
 * of this interface. See spec §1b.
 */
export interface SymbolResolutionStrategy {
  readonly name: string;
  attempt: (call: CallRef, ctx: CallContext) => SymbolResolutionOutcome;
}

/**
 * Language-neutral lookup-table dispatch fan-out (bd tea-rags-mcp-n0zj). A
 * single dispatching call-site expands to N `(caller, callee)` edges, so the
 * return shape is fan-out — distinct from `SymbolResolutionStrategy`'s single-target
 * `resolve`. One implementation is shared by every language resolver rather
 * than duplicated per language.
 */
export interface DispatchResolverComponent {
  resolveDispatch: (call: CallRef, ctx: CallContext) => DispatchFanoutOutcome;
}

/**
 * A language's ACCESS rule, asked by `VisibilityNarrower` (bd
 * tea-rags-mcp-jwjyr.1): can THIS call site reach a candidate that declares
 * THIS `visibility`? `visibility` is the declared access level every walker maps
 * onto one three-value union, but what `private` MEANS differs per language —
 * unreachable through any explicit receiver (Ruby), reachable only from inside
 * the declaring class (TypeScript, Java, Python name mangling), from the same
 * file (Swift), package (Go) or module tree (Rust) — so the kernel cannot
 * answer it and each language injects its own rule.
 *
 * Contract: return `false` ONLY on PROVEN inaccessibility. Missing evidence (no
 * caller scope, no declaring class) ⇒ `true`. The narrower never asks about a
 * candidate that records no `visibility`.
 */
export interface VisibilityAccessPolicy {
  canReach: (call: CallRef, candidate: SymbolDefinition, ctx: CallContext) => boolean;
}

/**
 * The language-DATA injections the neutral untyped-dispatch narrowing cascade
 * (`buildDispatchCascade`, `domains/language/kernel/dispatch-cascade.ts`)
 * accepts (bd tea-rags-mcp-w205u). The cascade owns the ORDER — the neutral part
 * — and a language contributes only the facts no engine can know: which members
 * are pure duck/runtime vocabulary, how a literal receiver's source text maps to
 * a core type, what evidence marks a receiver as a value of a core class, and
 * what its declared `visibility` lets a call site reach. A language that
 * supplies none gets the signature half of the cascade, which is inert rather
 * than wrong when its walker records no `visibility` / `acceptsBlock`.
 */
export interface DispatchCascadeOptions {
  /** Members that are never short-name resolvable to an in-project target. */
  readonly duckVocabulary?: ReadonlySet<string>;
  /** Literal receiver source text → its core type name, or `null`. */
  readonly classifyLiteralReceiver?: (receiver: string | null) => string | null;
  /**
   * Evidence that the call's receiver is a value of a CORE class — one the
   * project does not declare but may reopen (bd tea-rags-mcp-m99j1.2.3). A
   * literal names the class; this answers the cases that name only its kind:
   * the callee is the language's own member (`x.keys`), or the receiver chain
   * ends in a member the framework supplies. Both ports are needed for
   * `CoreTypedReceiverNarrower` to join the cascade.
   */
  readonly isReceiverCoreTyped?: (call: CallRef, ctx: CallContext) => boolean;
  /**
   * The core classes a project may reopen. Under {@link isReceiverCoreTyped}
   * a candidate survives only when its enclosing class is one of them — a
   * same-named def on an ordinary project class is a namesake.
   */
  readonly coreClasses?: ReadonlySet<string>;
  /**
   * The language's access rule for a candidate's declared `visibility`. Absent
   * ⇒ `VisibilityNarrower`'s default, the EXPLICIT-RECEIVER rule (a `private`
   * candidate is never reachable), which is right only for a language whose
   * dispatch cascade sees explicit receivers exclusively and whose `private`
   * forbids them — Ruby. A language that records `visibility` with any other
   * meaning MUST inject its own rule, or its in-class `this.priv()` edges drop.
   */
  readonly visibilityAccess?: VisibilityAccessPolicy;
}

/**
 * The per-language knobs on the narrowing terminal (`resolveNarrowedFanout`).
 * Both are optional and both only ever TIGHTEN the neutral default: `cap` is
 * intersected with the corpus-adaptive `DispatchFanoutPolicy` cap (a language may
 * ask for a smaller fan, never a larger one) and `edgeKind` labels the emitted
 * edges for the component that produced them.
 */
export interface NarrowedFanoutOptions {
  /** Cap override; the EFFECTIVE cap is `min(this, policy cap)`. */
  readonly cap?: number;
  /** Edge kind carried by every emitted edge. Default `"dynamic"`. */
  readonly edgeKind?: DispatchEdge["edgeKind"];
  /**
   * The definitions this language's candidates are drawn from, so the policy
   * cap derives from THIS language's p99 rather than the polyglot corpus's
   * (bd tea-rags-mcp-nbf8q). Absent ⇒ the corpus policy.
   */
  readonly population?: DispatchFanoutPopulation;
}

/**
 * The definition population a dispatch fan-out policy is computed over (bd
 * tea-rags-mcp-nbf8q). `ownsPath` MUST be the predicate the caller filters its
 * candidate lookup with — the p99 then describes exactly the population the
 * survivors come from. `family` is the memo key and names the population, so
 * one family id must always travel with one predicate; a family, not a single
 * language, because a family that resolves across its members (TypeScript and
 * JavaScript) draws candidates from all of them.
 *
 * `calleeKinds` is the other half of that predicate (bd tea-rags-mcp-jqvbn):
 * the kinds the caller's candidate lookup admits — its language's
 * `symbolKindRoles.callee` — so a same-named declaration the language cannot
 * call is no member of the population either. It travels with the family the
 * way `ownsPath` does, and the corpus fallback a small population reads is
 * counted under it too.
 */
export interface DispatchFanoutPopulation {
  readonly family: string;
  readonly ownsPath: (relPath: RelPath) => boolean;
  readonly calleeKinds: ReadonlySet<SymbolDefinitionKind>;
}

/**
 * The two language-specific primitives the generic CHA cone-dispatch engine
 * (`ConeDispatchResolver`, `domains/language/kernel/cone-dispatch.ts`) needs from each
 * language (bd tea-rags-mcp-f10y). The CHA fan-out algorithm itself —
 * descendants ∩ override, K-threshold, cone / poly-base policy, confidence —
 * is language-neutral; the ONLY language-specific operations are (a) resolve a
 * type name → declaring file, and (b) find a method declared DIRECTLY on a type
 * (the override pin). One implementation per language (`RubyConeTypeLocator`,
 * `PythonConeTypeLocator`).
 *
 * The engine OWNS the poly-base composition (`findDirectMethod(T,m) ??
 * { resolveTypeFile(T), null }`) — `resolveBaseDecl` is deliberately NOT on the
 * locator so no language's base-decl assumption leaks into the shared core.
 */
export interface ConeTypeLocator {
  /** Resolve a (possibly qualified) type name to its declaring file, or null. */
  resolveTypeFile: (typeName: string, ctx: CallContext) => RelPath | null;
  /** Method declared DIRECTLY on `typeName` (the override pin), or null. */
  findDirectMethod: (typeName: string, member: string, ctx: CallContext) => SymbolResolutionTarget | null;
  /**
   * Whether `typeName`'s own declarations are RUNTIME dispatch targets — false
   * for a structural contract that is never instantiated (a Python
   * `typing.Protocol`). Implementing it opts the language into keeping the
   * receiver's own declaration in the cone (bd tea-rags-mcp-m99j1.1.84);
   * absent ⇒ the cone stays subtypes-only.
   */
  isRuntimeDispatchClass?: (typeName: string, ctx: CallContext) => boolean;
  /**
   * Whether the project declares a type `typeName` may name — false only when
   * no project type could be meant (a library class: TypeScript `Map`, Ruby
   * `Rack::Response`). Implementing it lets the cone DECLINE a receiver whose
   * out-of-project class a project class extends, where the library's own
   * member is the runtime target the cone cannot emit (bd
   * tea-rags-mcp-0qaht.64); absent ⇒ the cone never declines on it.
   */
  isProjectType?: (typeName: string, ctx: CallContext) => boolean;
  /**
   * Whether a STRUCTURAL descendant of the receiver's type — a `structural`
   * hierarchy row, derived from member names and arity alone — can actually be
   * the receiver's runtime value (bd tea-rags-mcp-iw702). A language with a
   * type checker answers false when the descendant is provably not assignable
   * to the receiver's type at `call`, and true whenever it lacks the evidence.
   * Declared rows (`extends`, `implements`, …) are never asked. Absent ⇒ every
   * structural descendant stays in the cone.
   */
  admitsStructuralDescendant?: (descendant: string, baseType: string, call: CallRef, ctx: CallContext) => boolean;
}

/**
 * The language-specific predicates the generic `ExternalCallClassifier`
 * (`domains/language/kernel/external-classifier.ts`) needs to decide whether an
 * UNRESOLVED call targets an external library / framework runtime rather than an
 * in-project resolver miss (bd tea-rags-mcp-cai0). The engine owns the
 * language-neutral receiver-shape branch (bare call vs qualified receiver);
 * these two predicates own the language-specific decisions — which bare member
 * names are framework vocabulary, and whether a qualified receiver resolves
 * in-project. One implementation per language (`RubyExternalVocabulary`, …).
 * Mirrors `ConeTypeLocator`.
 */
export interface ExternalVocabulary {
  /**
   * Is this no-receiver member a framework/runtime/builtin name (zero project
   * defs)? `ctx` (optional) carries the caller's `declaredDependencies` so a
   * gem-gated vocabulary's bare-call names are recognised as external ONLY when
   * the gem is declared (`catalogueFor(ctx.declaredDependencies)`); an implementation that
   * does not gate its vocabulary, or a caller that threads no `ctx`, is unaffected
   * (bd tea-rags-mcp-adx5p.1).
   */
  isBareCallExternal: (member: string, ctx?: CallContext) => boolean;
  /**
   * Does this qualified receiver name a gem/stdlib symbol (no in-project target)?
   *
   * `atLine` (optional, 1-based) enables position-aware local-binding type lookup:
   * when a lowercase receiver resolves to a LOCAL VARIABLE whose inferred type is a
   * KNOWN non-in-project class (Ruby core `Hash`/`String`/`Integer`, or a gem type
   * like `Sawyer::Resource`), the call is correctly classified as external rather
   * than counted as an in-project miss (bd tea-rags-mcp-dnd9s). When `atLine` is
   * absent the implementation falls back to the pre-dnd9s behaviour so callers that
   * don't thread the call's `startLine` are unaffected.
   *
   * `member` (optional) is the call's member name — for a `super` CallRef it is
   * the ENCLOSING method's name. It lets a `super` to a Ruby runtime hook
   * (`method_missing`, `respond_to_missing?`, …) be classified external even
   * when the enclosing class has in-project ancestors: such a hook's `super`
   * always targets BasicObject / Module in the runtime when no ancestor DEFINES
   * the hook (the super pass suppresses the file-only fallback and drops it).
   * Absent `member` preserves the pre-existing behaviour (bd 08tss follow-up).
   */
  isQualifiedReceiverExternal: (receiver: string, ctx: CallContext, atLine?: number, member?: string) => boolean;
  /**
   * Is this MEMBER, on an untyped qualified receiver, an external base-class
   * instance method (e.g. `agent.update` → ActiveRecord::Base#update)? Optional:
   * a vocabulary that does not distinguish the member axis omits it and the
   * classifier treats it as `false` (no behavior change). bd tea-rags-mcp-i9id8.
   */
  isQualifiedMemberExternal?: (member: string) => boolean;
  /**
   * bd tea-rags-mcp-83cl7 — is this MEMBER part of the language's CORE
   * vocabulary (`each`, `to_s`, `first`, `join`)? The VOCABULARY half of the
   * core-homonym classification; the classifier pairs it with
   * {@link isReceiverTyped}. Optional: a vocabulary that omits it contributes
   * nothing to the `coreAmbiguous` bucket (every miss stays in the denominator).
   */
  isCoreAmbiguousMember?: (member: string) => boolean;
  /**
   * bd tea-rags-mcp-83cl7 — does this receiver have a KNOWN static type
   * (localBinding / ivar / chain / declared param), or is it a structurally
   * self-identifying receiver (`self`, `super`, a constant)? The TYPEDNESS half
   * of the core-homonym classification, and its precision guard: a TYPED
   * receiver whose class genuinely defines the core-named member must stay a
   * REAL miss, so returning `true` here forbids the `coreAmbiguous` bucket.
   *
   * `atLine` (1-based) is the call's `startLine`, needed for position-aware
   * local-binding lookup. Optional: a vocabulary that omits the predicate is
   * treated as "always typed", which disables the bucket entirely — the
   * conservative direction (never hides a miss).
   */
  isReceiverTyped?: (receiver: string, ctx: CallContext, atLine?: number) => boolean;
  /**
   * bd tea-rags-mcp-1v12o.3 — does this call need a definition that lives
   * OUTSIDE the project, judged from the receiver's TYPE and that type's
   * hierarchy rather than from the receiver's text?
   *
   * The text arms above only see calls a library is NAMED in. A receiver typed
   * to a class no project file declares, or to a project class whose ancestor
   * closure is `external`, names no library anywhere and is still a call the
   * project can never own. Optional: a vocabulary that omits it contributes
   * nothing (every such miss stays in the denominator, as before).
   */
  isReceiverDefinitionExternal?: (call: CallRef, ctx: CallContext) => boolean;
}

/**
 * Inputs shared across a file's extraction passes. Mirrors the walker's
 * `ExtractInput` minus the parsed `Tree` (passes receive the root node
 * directly). `dispatchTableNames` is threaded from the table pass into the
 * call pass — the one data dependency between otherwise-independent passes
 * (the call pass must know which subscript receivers are real dispatch tables
 * before tagging `CallRef.dispatch`).
 */
export interface WalkContext {
  code: string;
  relPath: string;
  language: string;
  chunks: { symbolId: string; startLine: number; endLine: number; scope: string[] }[];
  /** Mirrors {@link WalkInput.declaredDependencies}, copied by `toWalkContext`. */
  declaredDependencies?: ReadonlySet<string>;
  dispatchTableNames?: ReadonlySet<string>;
}

/**
 * One **projection** of the AST onto a single facet of `FileExtraction`
 * (imports, calls, class-extends, field-types, param-bindings,
 * dispatch-tables, callback-params). Pure: same `(root, ctx)` → same `T`.
 *
 * A shared **form**, not a shared return type — each pass yields its own facet
 * shape. The walker facade orchestrates: it runs every pass and drops each
 * result into the matching `FileExtraction` slot (a **union** of facets, NOT a
 * first-hit chain like `SymbolResolutionStrategy`). An extension point is a new facet
 * = one new `ExtractionPass` + one `FileExtraction` slot. See spec §1b.
 */
export interface ExtractionPass<T> {
  run: (root: AstNode, ctx: WalkContext) => T;
}

/** Options controlling how `SymbolIdComposer.compose` joins prefix + name. */
export interface ComposeSymbolIdOptions {
  /**
   * `"instance"` → `#` separator (instance method); `"static"` → `.`
   * (class/static method). Omitted → use `scopeSeparator` (namespace / nested
   * scope). Per `.claude/rules/symbolid-convention.md`.
   */
  methodKind?: "instance" | "static";
  /** Namespace separator for nested scopes (`"::"` Ruby/Rust, `"."` TS/Py/Go/Java). Default `"."`. */
  scopeSeparator?: string;
  /** When true, emit `localName` verbatim regardless of prefix (already-absolute id). */
  absolute?: boolean;
}

/**
 * The single source of truth for `.claude/rules/symbolid-convention.md`. Every
 * part of the project that BUILDS a symbolId — the chunker engine, language
 * chunker hooks, the codegraph walker/provider, the resolvers — composes it
 * through ONE injected `SymbolIdComposer` rather than re-implementing the
 * `#`/`.`/`::` rules locally (today the convention is duplicated in 5+ sites:
 * `tree-sitter.ts:buildSymbolId` + `composeParentSymbol`, the go/js chunker
 * hooks, `provider.ts:joinSymbol`, the go resolver). Consumers receive it via
 * DI from `api/internal/`; they never import the concrete composer directly.
 */
export interface SymbolIdComposer {
  compose: (prefix: string, localName: string, opts?: ComposeSymbolIdOptions) => string;
}

/**
 * One collected symbol-range row: a fully-qualified `symbolId` plus its
 * 1-indexed line span and lexical scope chain. The shape the codegraph walker
 * consumes (`FileExtraction.chunks` symbol-range input) and the
 * `CollectSymbolsFn` result (yl9tv).
 */
export interface CollectedSymbolRange {
  symbolId: string;
  startLine: number;
  endLine: number;
  scope: string[];
  /**
   * The caller scope of this declaration's OWN calls, present only when its
   * `nameOf` result set `opensSelfScope`. See `ChunkExtraction.bodyScope`.
   */
  bodyScope?: string[];
}

/**
 * Walks a materialized AST and collects every named symbol's fully-qualified id
 * + line range. The kernel implementation (`domains/language/kernel`) is pure —
 * the cross-language `composer` is passed in so the function carries no state.
 * Injected via DI into the codegraph provider (trajectory may not import
 * `domains/language`) and dynamically imported by the chunker worker (yl9tv).
 *
 * Accepts `MaterializedTree` (not the native `Parser.Tree`) so callers that
 * already materialized the tree (chunker worker, extractOneFile) can pass it
 * directly without re-touching native accessors (rdv7d fix).
 */
export type CollectSymbolsFn = (
  tree: MaterializedTree,
  nameOf: (node: AstNode) => NamedSymbol | NamedSymbol[] | null,
  separator: string,
  disambiguateOverloads: boolean,
  composer: SymbolIdComposer,
) => CollectedSymbolRange[];

// ─────────────────────────────────────────────────────────────────────────
// Per-language CAPABILITY interfaces (spec §1, §4). A `LanguageProvider` is a
// thin facade composing four OPTIONAL capabilities; `LanguageFactoryDescriptor.create`
// spawns one per language (with its own tree-sitter Parser). The fields below
// are split between `kernel` and `chunkerHooks` from today's duplicated
// `LanguageDefinition` (chunker/language-config/config.ts) + `LanguageConfig`
// (provider.ts).
// ─────────────────────────────────────────────────────────────────────────

/**
 * Parser loading + per-language detection/config shared by a language's
 * capabilities. Owns the per-language **detection** (`isInstanceMethod`) that
 * `symbolid-convention.md` mandates power BOTH the chunker and the walker, plus
 * the namespace `scopeSeparator` and overload-disambiguation flag previously
 * declared twice (once per concern). symbolId **formatting** is a separate
 * cross-language concern — see `SymbolIdComposer`.
 */
export interface LanguageKernel {
  /** Lazily load the tree-sitter language module for this language. */
  loadModule: () => Promise<TreeSitterLanguageModule | null>;
  /**
   * npm package `loadModule` imports the grammar from (`tree-sitter-ruby`, …).
   * `LanguageFactory.create` checks it resolves before handing the provider
   * out, so a missing grammar is a typed error naming the package rather than
   * a raw resolver trace (bd tea-rags-mcp-e2pu7). Absent for a language that
   * loads no grammar.
   */
  grammarPackage?: string;
  /**
   * Extract the grammar from a loaded module when nested (e.g. `{ typescript, tsx }`).
   * `extension` (with the dot) selects a per-extension grammar where one module
   * ships several — the codegraph walk passes it (`.tsx` → the tsx grammar); the
   * chunker omits it and gets the language's default grammar.
   */
  extractLanguage?: (mod: TreeSitterLanguageModule, extension?: string) => unknown;
  /**
   * Namespace separator joining nested scope names: `"::"` (Ruby/Rust), `"."`
   * (TS/JS/Python/Go/Java). Default `"."`. Applies to namespaces / nested
   * classes / top-level chains — NOT to the class↔method boundary (that is the
   * `#`/`.` rule owned by `SymbolIdComposer`).
   */
  scopeSeparator?: string;
  /**
   * AST node types that act as **intermediate scope containers** between an
   * outer chunkable container and a leaf child chunk. When set, the chunker
   * accumulates names of these node types while traversing into the child so
   * the leaf's `parentSymbolId` matches the fully-qualified scope. Required for
   * nested-namespace languages (Ruby `module A; module B; class C; def foo`).
   * bd tea-rags-mcp-bdvm.
   */
  scopeContainerTypes?: string[];
  /**
   * When true, duplicate composed symbolIds inside one file are disambiguated
   * with `~N` (1-based; first unchanged, second → `~2`, …) instead of being
   * deduped. Mirrors the chunker convention so cg_symbols + Qdrant payload
   * agree on a per-physical-AST-node identifier. Enable for languages where
   * overloads carry distinct bodies (Java — bd tea-rags-mcp-a466). bd a466/d4ab.
   */
  disambiguateOverloads?: boolean;
  /**
   * The single per-language **detection** powering both the chunker and the
   * walker (`symbolid-convention.md`). Returns `true` when the node is an
   * instance method declaration (binds to `this`/`self`), `false` for
   * class/static/abstract methods and non-method nodes. The `#`-vs-`.`
   * separator decision derives from this flag.
   */
  isInstanceMethod: (node: AstNode) => boolean;
}

/**
 * Chunking config for one language (the chunk-boundary slice of today's
 * `LanguageDefinition`). All fields are how the chunker engine splits this
 * language's source into searchable chunks. Optional on `LanguageProvider`:
 * doc languages still need this, code-only kernels may omit fields.
 */
export interface LanguageChunkerHooks {
  /** AST node types that should be chunked. */
  chunkableTypes: string[];
  /**
   * Child types to look for when a chunkable node exceeds `maxChunkSize`; the
   * chunker recurses to find these smaller units.
   */
  childChunkTypes?: string[];
  /**
   * Always extract child chunks from container types regardless of size. In
   * Ruby, methods always live inside classes/modules, so they must always be
   * extracted to stay searchable.
   */
  alwaysExtractChildren?: boolean;
  /** Flags documentation languages (markdown, etc.) for content-type filtering. */
  isDocumentation?: boolean;
  /**
   * Section cutter of a documentation language that is not markdown. With
   * `isDocumentation` set, the engine emits its sections as documentation
   * chunks; absent, documentation source goes to the markdown chunker.
   */
  sectionSplitter?: DocumentSectionSplitter;
  /** Language-specific chunking hooks (ordered chain). */
  hooks?: ChunkingHook[];
  /** Custom name extraction for language-specific node types (e.g. RSpec call nodes). */
  nameExtractor?: (node: AstNode, code: string) => string | undefined;
  /**
   * Child chunk types that bypass the minimum-length floor in `processChildren`.
   * For declaration-only AST shapes (Java abstract / interface methods) the
   * signature IS the symbol and must be emitted regardless of length so
   * `find_symbol("Pair#getLeft")` resolves. bd tea-rags-mcp-52e8.
   */
  keepShortChildChunkTypes?: string[];
  /**
   * Per-language node→chunk classifier. When present, the engine consults it for
   * each chunkable node before its generic shaping. A `ChunkDecision.emit` carries
   * one or more `EmittedChunk`s whose symbolIds are ALREADY composed by the
   * provider — the engine emits each verbatim (no scope join) at the node's own
   * source range, in array order at consecutive indices (`index + i`), flagged
   * `claimed`. Used by Go (method/type shaping) and JavaScript (CommonJS /
   * pre-class assignment shapes, `methods.forEach` dispatch, nested
   * defineProperty getters — the former `chunkSymbols` fan-out). Absent for
   * languages whose default shaping is always right (TypeScript, Python, Java,
   * Rust, Bash, Ruby, Markdown). Reached via the provider (no direct
   * `domains/language/` import — the reverse-guard forbids it).
   */
  classifier?: LanguageChunkClassifier;
  /**
   * Module specifiers the file references, read off the chunk parse, in source
   * order — what `payload.imports` carries (bd tea-rags-mcp-s9b0d). The AST
   * sees a statement across line breaks and never reads a comment or a string
   * literal as code, which a line-bound regex over the text cannot promise.
   * Absent → ingest keeps the regex harvest (`extractImportsExports`), as it
   * does for any file whose parse produced no tree.
   */
  readImportSpecifiers?: (root: AstNode) => string[];
  /**
   * Whether a TOP-LEVEL statement only brings another module in, for a language
   * whose import is not a dedicated node type — Ruby's `require` is an ordinary
   * `call`. The engine keeps such statements out of the module remainder (the
   * top-level code no chunk carries). Import node types every grammar names
   * as such (`import_statement`, `use_declaration`, a re-export `from`) are
   * recognized by the engine without it.
   */
  isModuleImport?: (node: AstNode) => boolean;
  /**
   * The chunk type of the module remainder (the top-level code no chunk
   * carries) for this file, read off the file's root. `undefined` keeps the
   * engine's `"block"`. Exists for a file the language declares test-only as a
   * whole — Rust's inner `#![cfg(test)]` — whose remainder (a fixture under the
   * chunk floor, `use super::*;`) would otherwise be typed production code and
   * miss `payload.isTest`.
   */
  moduleRemainderChunkType?: (root: AstNode, code: string) => ChunkType | undefined;
  /**
   * The header row naming a container, for a container whose node does not
   * start where its declaration does — Ruby's `Row = Struct.new(…) do` is a
   * `call` bound by an enclosing assignment, so the node's own first row reads
   * `Struct.new(…) do`. Undefined → the engine's header: the node's text on the
   * row its `name` starts on.
   */
  containerHeader?: (node: AstNode, code: string) => string | undefined;
  /**
   * The 0-based rows of the comment block a TOP-LEVEL symbol emitted as one
   * leaf chunk owns — the rows the language's own member comment-capture gives
   * a method, so a leaf and a member read their comment by one rule. The engine
   * opens the leaf chunk (or an oversized leaf's `#part1`) with them and moves
   * its `startLine` there; the module remainder never takes a comment above a
   * chunked symbol, so the rows have that one owner. Undefined → a leaf chunk
   * starts at its node, as before: a language opts in only where its member
   * rule already attaches comments.
   */
  leadingCommentRows?: (node: AstNode, codeLines: string[]) => ReadonlySet<number>;
}

/**
 * Input passed to `LanguageWalker.walk` — mirrors today's
 * `LanguageConfig.walker` argument (a parsed tree plus the chunk boundaries
 * already produced for the file). The walker emits a `FileExtraction` for graph
 * construction.
 *
 * `tree` is `MaterializedTree` (not the native `Parser.Tree`) so callers that
 * already materialized the tree (chunker worker, extractOneFile) can pass it
 * directly without re-touching native accessors (rdv7d fix).
 */
export interface WalkInput {
  tree: MaterializedTree;
  code: string;
  relPath: string;
  language: string;
  chunks: { symbolId: string; startLine: number; endLine: number; scope: string[] }[];
  /**
   * Every dependency the project DECLARES in THIS file's language's manifests
   * (`DependencyManifestSource`), normalized per language, read once per run
   * and selected per file from the run's {@link DeclaredDependenciesByLanguage}
   * (bd tea-rags-mcp-m99j1.1.8). A language
   * gates a framework vocabulary on membership here, so grammar that only means
   * something under a framework never loads for a project without it.
   *
   * `undefined` carries a different fact from an empty set and the two must not
   * be conflated: undefined is "no manifest exists anywhere", where absence of
   * evidence leaves every vocabulary ACTIVE (byte-identical to pre-gating, which
   * is what keeps fixtures and un-packaged sources typed); an empty set is a
   * manifest that declares nothing, which gates every conditional vocabulary off.
   * Python gates its framework vocabularies on it (bd tea-rags-mcp-w205u.1),
   * Ruby its gem-gated DSL catalogue (the root `Gemfile`'s gems).
   */
  declaredDependencies?: ReadonlySet<string>;
}

/**
 * The codegraph-extraction capability for one language. `walk` produces the
 * per-file `FileExtraction`; `nameOf` maps an AST node to its symbol
 * descriptor(s) — an array for Ruby DSL macros (`attr_accessor :a, :b`) that
 * emit multiple symbols from one node, `null` for non-symbol nodes.
 */
export interface LanguageWalker {
  walk: (input: WalkInput) => FileExtraction;
  /**
   * Map an AST node to its symbol descriptor(s). `declaredDependencies`
   * (optional) is the file's language's declared set, threaded so a language can
   * gate framework-conditional class-body DSL grammar to what the project
   * declares — Ruby reads it (`catalogueFor`); a language without such grammar
   * ignores the arg. Undefined → the FULL catalogue (gating off). The kernel
   * `collectSymbols` calls this per node with a call-site-bound set
   * (bd tea-rags-mcp-o5kwh, m99j1.1.8).
   */
  nameOf: (node: AstNode, declaredDependencies?: ReadonlySet<string>) => NamedSymbol | NamedSymbol[] | null;
  /**
   * Native node types of which a file must contain at least one for `walk` to
   * yield anything beyond the empty extraction. Absent → every file is walked.
   *
   * Owned by the language module, because only it knows what its walker reads.
   * A consumer holding the NATIVE tree can ask `fileIsInertForExtraction`
   * (`domains/language/kernel/extraction-fast-path.ts`) before materializing,
   * and skip a file that cannot produce output — netbox's
   * `extras/data/un_locode.py` is 111,557 lines of a data table with no def, no
   * class, no call and no import, and materializing it cost 5.33 s of that
   * corpus's 11.6 s pass 1 plus ~800 MB of live heap for an empty answer
   * (bd tea-rags-mcp-1v12o.2.4).
   */
  readonly extractionBearingNodeTypes?: readonly string[];
  /**
   * What `walk` would publish BEYOND the empty extraction for a file the
   * {@link extractionBearingNodeTypes} gate calls inert, read off its NATIVE root
   * without materializing it — the inert fast path merges it into the empty
   * extraction. A file bearing no extraction node still carries facts a walk
   * would publish: its module-scope type and constant declarations
   * (bd tea-rags-mcp-vi0wx, spec §1b), and a census that ran and counted 0/0,
   * which the store keeps apart from NULL (bd tea-rags-mcp-r8hme.8). MUST equal
   * what `walk` adds for the same file. Absent → the inert extraction stays
   * empty.
   */
  readonly inertFileExtraction?: (nativeRoot: AstNode) => InertFileExtractionFacets;
}

/**
 * The channels an inert file's extraction carries beyond the empty shape
 * ({@link LanguageWalker.inertFileExtraction}); the empty shape's own keys stay
 * the fast path's to set.
 */
export type InertFileExtractionFacets = Omit<
  Partial<FileExtraction>,
  "relPath" | "language" | "imports" | "chunks" | "fileScope"
>;

/**
 * What file, if any, an import statement names (bd tea-rags-mcp-9fgdi).
 *
 * Three states, not two. `external` is a POSITIVE verdict — the module belongs
 * to the stdlib or an installed distribution, so a resolver should stop rather
 * than keep guessing, and the external gate counts the call out of the recall
 * denominator. `unknown` means the mapper could not decide (an empty symbol
 * table on a cold pass, a PEP 420 namespace package with no `__init__.py`), and
 * every consumer must keep its pre-mapper conservative behaviour there.
 * Collapsing the two into `RelPath | null` is what makes a resolver either
 * fabricate an edge into numpy or drop a real one.
 */
export type ImportFileTarget = { kind: "project"; relPath: RelPath } | { kind: "external" } | { kind: "unknown" };

/**
 * Translate an import statement's module text into the project file it names.
 *
 * The ONE place a language answers "which file is `foo.bar`". Every consumer
 * that used to synthesise a path itself — the file-edge builder, the
 * import-match strategy, local-binding type resolution, the external
 * vocabulary — asks this instead, so the answer cannot disagree with itself
 * between the file graph and the call graph.
 *
 * `fromFile` is the file CONTAINING the import (relative imports and
 * ancestor-root inference both need it), which is not always `ctx.callerFile`:
 * the file-edge pass maps a whole `FileExtraction`'s imports at once.
 *
 * Implementations answer from `ctx.symbolTable` membership, never from disk —
 * pass 2 runs against a hydrated table whose working tree may have moved on.
 */
export interface ImportFileMapper {
  mapImportToFile: (importText: string, fromFile: RelPath, ctx: CallContext) => ImportFileTarget;
}

/**
 * The per-language call-resolution facade. Mirrors `CallResolver`
 * (`contracts/codegraph.ts`) but is the LANGUAGE-domain surface: it composes an
 * ordered `SymbolResolutionStrategy[]` chain internally (first-decisive-wins via
 * `resolveViaChain`) and a shared `DispatchResolverComponent` for lookup-table
 * fan-out — both implementation details the interface does not expose.
 */
export interface LanguageSymbolResolver {
  /** Resolve a single call site to its target, or `null` to drop the edge. */
  resolve: (call: CallRef, ctx: CallContext) => SymbolResolutionTarget | null;
  /**
   * Optional: the pass is about to start, and this is how many files of this
   * language it will resolve (bd tea-rags-mcp-6aytq). Issued once per language
   * per pass-2, before the first `resolve`, by `CallEdgeResolutionRunner`.
   *
   * Advisory: the plan describes the workload, it does not instruct. A language
   * with nothing to prime omits the method. Mirrors
   * `CallResolver.prepareResolvePass`.
   */
  prepareResolvePass?: (plan: SymbolResolutionPassPlan) => void;
  /**
   * Optional: acquire what the pass needs from OUTSIDE the process before it
   * starts — an external analysis that can take minutes (bd s3i8m.6 R2b).
   * Awaited once per language per pass-2, before `prepareResolvePass`; never
   * rejects, a failed acquisition is the resolver's own absence. Mirrors
   * `CallResolver.warmResolvePass`.
   */
  warmResolvePass?: (plan: SymbolResolutionPassPlan) => Promise<void>;
  /**
   * Optional: pass-2's visit order for this language, as groups (bd
   * tea-rags-mcp-vtuu4); `undefined` keeps the spill order. Mirrors
   * `CallResolver.planResolveVisits`.
   */
  planResolveVisits?: () => readonly (readonly RelPath[])[] | undefined;
  /** Optional: pass-2 finished one visit group. Mirrors `CallResolver.endResolveVisitGroup`. */
  endResolveVisitGroup?: () => void;
  /**
   * Optional: this resolver's run-scoped cache observables, as an opaque
   * JSON-able record for the pass-2 progress log (bd tea-rags-mcp-6aytq). Read
   * once per progress line, never per call. Mirrors `CallResolver.diagnostics`.
   */
  diagnostics?: () => Record<string, unknown> | undefined;
  /**
   * Fan-out resolution for lookup-table dispatch (bd tea-rags-mcp-n0zj): one
   * dispatching call site expands to N `(caller, callee)` edges. Returns empty
   * edges when the call does not dispatch through a table; returns an
   * `ambiguous` outcome when the fan-out exceeded the corpus-adaptive
   * DispatchFanoutPolicy cap (bd tea-rags-mcp-f2jsb) — the provider records it
   * as an ambiguousFanout aggregate instead of materializing edges.
   */
  resolveDispatch: (call: CallRef, ctx: CallContext) => DispatchFanoutOutcome;
  /**
   * Optional per-file edge resolution (tea-rags-mcp Ruby Zeitwerk +
   * inheritance). When present, the codegraph provider delegates ALL file→file
   * edge construction for this language to it — covering channels the generic
   * import loop can't see (Ruby `zeitwerk:` constant refs, inheritance/mixins).
   * Languages whose file graph is purely explicit imports omit it and the
   * provider falls back to the generic synthesised-call loop. Mirrors
   * `CallResolver.resolveFileEdges`.
   *
   * `resolvedMethodEdges` is this file's own method edges, already resolved —
   * the runner resolves call sites BEFORE file edges so a language whose
   * imports name no file (Swift imports a MODULE) can derive its file graph
   * from where its calls actually land (bd tea-rags-mcp-y99pg.38). Import-based
   * languages ignore it.
   */
  resolveFileEdges?: (
    extraction: FileExtraction,
    ctx: CallContext,
    resolvedMethodEdges: GraphEdges["methodEdges"],
  ) => GraphEdges["fileEdges"];
  /**
   * Optional: does this UNRESOLVED call target an external library / runtime
   * import rather than an in-project resolver miss? (tea-rags-mcp-ykj7). The
   * provider consults it ONLY for calls `resolve`/`resolveDispatch` could not
   * pin to a target, so it never reclassifies a resolved call. Returning `true`
   * excludes the call from the `resolveSuccessRate` denominator (it is counted
   * separately as `callsExternalSkipped`), so the metric reflects the resolver's
   * capability on PROJECT-INTERNAL calls instead of the un-resolvable
   * external-library noise (`Math.max`, `fs.readFile`, `Net::HTTP.get`, …).
   *
   * Mirrors `CallResolver.targetsExternalImport`. Languages that omit it keep
   * every unresolved call in the denominator (conservative — never over-shrinks).
   */
  targetsExternalImport?: (call: CallRef, ctx: CallContext) => boolean;
  /**
   * Optional: is this UNRESOLVED, non-external call a CORE HOMONYM
   * (tea-rags-mcp-83cl7)? A core-vocabulary member (`each`, `to_s`, `first`) on
   * an UNTYPED receiver, where some project class defines the same short name —
   * the real callee is the runtime, so counting it as a recall hole is a phantom.
   * Returning `true` moves the call into `callsCoreAmbiguous`, out of the
   * `inProjectEdgeRecall` denominator. A TYPED receiver whose class defines the
   * member must answer `false` (precision runs in reverse — a wrong `true` hides
   * a real miss). Mirrors `CallResolver.targetsCoreAmbiguousMember`.
   */
  targetsCoreAmbiguousMember?: (call: CallRef, ctx: CallContext) => boolean;
  /**
   * Optional: is this UNRESOLVED call's target statically undecidable? (K11, bd
   * tea-rags-mcp-m99j1.1.24). A typed receiver whose member is absent from a
   * fully in-project ancestor walk and is answered by run-time attribute lookup.
   * Returning `true` moves the residual miss into `callsUnresolvable`, out of
   * the `resolveSuccessRate` denominator; it never reclassifies a resolved call
   * and never emits an edge. Mirrors `CallResolver.targetsUndecidable`.
   */
  targetsUndecidable?: (call: CallRef, ctx: CallContext) => boolean;
  /**
   * Optional: does the project declare ANY definition of `call.member` this
   * language could resolve the call to? (bd tea-rags-mcp-t5cji). The miss
   * classifier's `noInProjectDef` gate asks it of an UNRESOLVED call; `false`
   * moves the call out of the `resolveSuccessRate` denominator. The symbol
   * table is one polyglot index with no `language` field, so a language whose
   * resolver never targets another language's files answers through its own
   * filtered lookup — otherwise a TypeScript `perform()` whose only namesake is
   * Ruby's `Worker#perform` is charged as a miss the resolver can never fix.
   * Mirrors `CallResolver.hasInProjectDefinition`; languages that omit it keep
   * the unfiltered `lookupByShortName(member).length > 0`.
   */
  hasInProjectDefinition?: (call: CallRef, ctx: CallContext) => boolean;
  /**
   * Optional: should this residual site (bd tea-rags-mcp-2m83f.34) stay out of
   * `cg_residual_call_sites`? The runner asks it lazily, only for a site the
   * static resolve left residual with a non-empty menu, and counts the dropped
   * site under the returned rule. `null` keeps the site. Mirrors
   * `CallResolver.residualExclusion`.
   */
  residualExclusion?: (call: CallRef, ctx: CallContext) => ResidualExclusionRule | null;
  /**
   * Optional: the static type of one ARGUMENT expression at `call` (bd
   * tea-rags-mcp-2m83f.44), read against the caller's bindings — the evidence a
   * callee's parameter is typed from. `undefined` when the expression is not
   * statically typed. Resolvers that omit it type no parameter from callers.
   */
  typeOfCallArgument?: (expr: string, call: CallRef, ctx: CallContext) => TypeRef | undefined;
  /**
   * Optional: the project overrides a residual site's framework callee can
   * reach (bd tea-rags-mcp-2m83f.48); `null` = no such call. Mirrors
   * `CallResolver.residualOverrideMenu`.
   */
  residualOverrideMenu?: (call: CallRef, ctx: CallContext) => readonly string[] | null;
  /**
   * Optional: the class `owner#member` returns on an `owner` instance (bd
   * tea-rags-mcp-2m83f.51), so an accepted residual class types the next chain
   * hop; `undefined` when no fact says. Mirrors `CallResolver.residualReturnType`.
   */
  residualReturnType?: (owner: string, member: string, ctx: CallContext) => string | undefined;
  /**
   * Optional: the receiver of this residual call carries a static type the
   * resolver knows (bd tea-rags-mcp-k6shc). The residual closure narrows only a
   * receiver it cannot type: a typed receiver whose member the type does not
   * declare is never another class's member, and constrains nothing.
   */
  receiverTyped?: (call: CallRef, ctx: CallContext) => boolean;
  /**
   * Optional: a chunk's local bindings as this language reads them — a binding
   * it cannot read at all is hidden from every call-site reader, as if never
   * emitted (bd tea-rags-mcp-m99j1.1.30 regression). Asked once per chunk by
   * `CallEdgeResolutionRunner`, before barrier-derived parameter seeding.
   * Mirrors `CallResolver.visibleLocalBindings`; languages that omit it see
   * every binding.
   */
  visibleLocalBindings?: (
    localBindings: CallContext["localBindings"],
    ctx: CallContext,
  ) => CallContext["localBindings"];
  /**
   * Optional: of the VISIBLE bindings, the ones the call-site classifiers — the
   * receiver kind and the miss bucket — may read (bd tea-rags-mcp-m99j1.1.65).
   * A binding that is evidence but types no class the language can name keeps
   * steering resolution and is hidden from classification. Asked once per chunk
   * by `CallEdgeResolutionRunner`. Mirrors `CallResolver.classifierLocalBindings`;
   * languages that omit it classify against the visible bindings.
   */
  classifierLocalBindings?: (
    localBindings: CallContext["localBindings"],
    ctx: CallContext,
  ) => CallContext["localBindings"];
}

/**
 * Thin per-language facade composing the OPTIONAL capabilities. A code language
 * has all four; a doc language (markdown) has only `chunkerHooks` (no
 * walker/resolver — its chunks use `doc:<hash>` ids with no codegraph symbols,
 * spec §1a). Created per-context by `LanguageFactoryDescriptor.create` so each owns its
 * own stateful tree-sitter `Parser`.
 */
export interface LanguageProvider {
  kernel: LanguageKernel;
  chunkerHooks?: LanguageChunkerHooks;
  walker?: LanguageWalker;
  resolver?: LanguageSymbolResolver;
  /**
   * Optional codegraph-ONLY exclusion globs — path patterns for files that parse
   * as this language but are NOT part of the application call graph (Rails
   * `db/migrate/**` procedural schema ops, generated schema snapshots). The
   * generic `buildCodegraphExclusionFilter` aggregates these across EVERY
   * registered language so the codegraph engine carries no language-specific
   * knowledge of its own. `.gitignore` glob syntax. Absent → the language
   * contributes nothing (conservative). codegraph-only: semantic ingest still
   * indexes the files; only the fan-graph drops them. bd tea-rags-mcp-biwbq.
   */
  codegraphExclusionGlobs?: readonly string[];
  /**
   * Optional persisted-schema column vocabulary — how this language's ORM turns
   * a schema snapshot into instance accessors that exist at runtime but have no
   * `def` anywhere in source (Rails `db/schema.rb` → `name` / `name=` / `name?`
   * on the owning model). The codegraph provider reads the snapshot ONCE per
   * run at the project root and hands it to the language-agnostic pre-pass; the
   * engine carries no Rails knowledge of its own, exactly as
   * `codegraphExclusionGlobs` keeps `db/migrate/**` in the Ruby domain.
   * Absent → no pre-pass for this language. bd tea-rags-mcp-8l5fo.
   */
  schemaColumnAccessors?: SchemaColumnAccessorSource;
  /**
   * Optional dependency-manifest reader — which files declare this language's
   * dependencies and how to read the names out of one. The run-start walk
   * (`adapters/filesystem/dependency-manifests.ts`) finds the files and unions the answers into
   * the run's `declaredDependencies`; the language never touches the filesystem,
   * exactly as `schemaColumnAccessors` parses a snapshot the provider read.
   * Absent → this language contributes nothing to the declared set.
   * bd tea-rags-mcp-w205u.1.
   */
  dependencyManifest?: DependencyManifestSource;
  /**
   * Optional development-dependency reader (bd tea-rags-mcp-89k7k.35.3) — which
   * manifests declare packages for development and tests only, and how to split
   * one's packages into those and the rest. The composition root reads the
   * files (`readDeclaredDependencyScopes` in `adapters/filesystem/dependency-manifests.ts`); a
   * package tests import that the manifests declare for development only is
   * evidence of test support, one they declare for runtime never is. Absent →
   * this language declares none.
   */
  testDependencyManifest?: TestDependencyManifestSource;
  /**
   * Optional cross-file test declaration (bd tea-rags-mcp-52wk3.10) — which of
   * the run's files are test code because ANOTHER file declares them so (Rust's
   * `#[cfg(test)] mod x;`). Read once per indexing run on the main thread
   * (`adapters/filesystem/declared-test-files.ts`) and installed into test
   * classification beside the path conventions. Absent → this language declares
   * none.
   */
  declaredTestFiles?: DeclaredTestFileSource;
  /**
   * Optional finder vocabulary for the naming lexicon (bd tea-rags-mcp-4p3sb.9) —
   * member names that, called on a CONSTANT receiver, return an instance of that
   * constant (Rails `Doc.find(id)`, `Doc.find_by!(…)`). The codegraph row builder
   * types an untyped local or field bound to such a call as the receiver, with
   * `typeSource: "finder"`. Absent → the language contributes no finder stage.
   */
  identifierFinderMethods?: readonly string[];
  /**
   * Optional structural-conformance deriver (bd tea-rags-mcp-39xca.14) — present
   * on a language whose type system is structural (TypeScript interfaces, Python
   * `Protocol`). The barrier hands it the family's contracts, the family's
   * symbol-table definitions named like a contract member and the family's
   * nominal rows, and adds the `structural` rows it returns to the family's
   * hierarchy view. The algorithm is the kernel's; the language opting in is
   * what gates it. Absent → the family derives nothing.
   */
  structuralConformance?: StructuralConformanceDeriver;
  /**
   * Optional known-target callee locator (bd tea-rags-mcp-m99j1.1.42) — present
   * on a language whose walker can name a constructor call's class only from
   * one file's syntax (Python: a package that re-exports the class, a class
   * that inherits its `__init__`). The parameter-typing barrier builds one per
   * run from the run-global maps and asks it about each candidate no indexed
   * definition answers. Absent → candidates are folded as the walker spelled
   * them.
   */
  knownTargetCalleeLocator?: KnownTargetCalleeLocatorFactory;
  /**
   * Optional instantiation-site resolver (bd tea-rags-mcp-0qaht.65) — present on
   * a language whose walker records `FileExtraction.rubyInstantiationSites`
   * instead of resolved names, because the class a constant names depends on
   * what the whole run declares. The barrier asks it about every site at every
   * seal and adds the answer to the RTA instantiation set. Absent → a site
   * enters the set as written.
   */
  instantiationSiteResolver?: InstantiationSiteResolver;
}

/**
 * Resolve one instantiation site to the type it instantiates, given the run's
 * existence oracle (`isDeclared(fq)`: some file of the run declares `fq`). Pure;
 * a site nothing declares answers its name as written.
 */
export type InstantiationSiteResolver = (
  site: RubyInstantiationSite,
  isDeclared: (typeName: string) => boolean,
) => string;

/** The run-global facts a {@link KnownTargetCalleeLocatorFactory} reads, complete at the barrier. */
export interface KnownTargetCalleeLocatorInput {
  readonly symbolTable: GlobalSymbolTable;
  /** `relPath` → the names its import statements bind (`CodegraphRunState#moduleReexports`). */
  readonly moduleReexports: Readonly<Record<RelPath, readonly ModuleReexport[]>>;
  /** The language family's `classAncestors`, keyed as the walker keys a class. */
  readonly classAncestors: Readonly<Record<string, readonly string[]>>;
}

/** Build one run's {@link KnownTargetCalleeLocator}. */
export type KnownTargetCalleeLocatorFactory = (input: KnownTargetCalleeLocatorInput) => KnownTargetCalleeLocator;

/** Everything {@link StructuralConformanceDeriver} reads, all within ONE language family. */
export interface StructuralConformanceInput {
  readonly contracts: readonly StructuralContractDecl[];
  /**
   * Every symbol-table definition whose short name is some contract member's
   * name — ACROSS languages, because `SymbolDefinition` carries no language and
   * only the language knows its own files. The deriver keeps its family's, reads
   * each one's OWNER off its innermost scope segment — the class `O` of `O#m`,
   * the factory `createX` of `createX#m` — and extends an owner's members down
   * the nominal rows to its descendants.
   */
  readonly memberDefinitions: readonly SymbolDefinition[];
  /**
   * The definitions that NAME those owners (bd tea-rags-mcp-39xca.19): every
   * symbol-table definition whose short name is some member's innermost scope
   * segment. Read for the owner's walker-recorded `symbolKind` only — a
   * `module` owner (an object-literal declarator, `const X = { m() {} }`) is
   * itself the value that satisfies a contract, so its `.` members count.
   * Absent = no owner kinds known, and only `#` members count.
   */
  readonly ownerDefinitions?: readonly SymbolDefinition[];
  /** The family's declared hierarchy — never a `structural` row. */
  readonly nominalRows: readonly InheritanceEdgeRow[];
}

/**
 * Derive the `structural` hierarchy rows of one family. Pure and deterministic:
 * the same input yields the same rows in the same order.
 */
export type StructuralConformanceDeriver = (input: StructuralConformanceInput) => InheritanceEdgeRow[];

/**
 * How one language declares its dependencies. `matchesManifestFile` is asked per
 * file BASENAME during the walk, so a language whose manifests are a suffixed
 * family (`requirements*.txt`) answers for all of them; `parseDeclaredDependencies`
 * turns one such file into the distribution names it declares, in the language's
 * own canonical form (Python: PEP 503 normalized).
 *
 * Both halves must be total and silent: an unreadable or malformed manifest
 * declares nothing rather than failing a run.
 */
/**
 * How one language's manifests separate development and test packages from
 * the rest (bd tea-rags-mcp-89k7k.35.3). `matchesManifestFile` is asked per file
 * BASENAME during the walk; `parseDependencyScopes` splits one file's declared
 * packages. Both halves must be total and silent: a malformed manifest declares
 * nothing.
 */
export interface TestDependencyManifestSource {
  readonly matchesManifestFile: (fileName: string) => boolean;
  readonly parseDependencyScopes: (fileName: string, content: string) => DeclaredDependencyScopes;
}

/** One manifest's, or a whole tree's, packages split by whether they serve development and tests only. */
export interface DeclaredDependencyScopes {
  readonly developmentOnly: readonly string[];
  readonly runtime: readonly string[];
}

/**
 * What a language reads to name the files that are test code by DECLARATION
 * (bd tea-rags-mcp-52wk3.10): the run's current file list, repo-relative, and a
 * reader for any of them. The reader is the caller's — a language never walks
 * the disk itself. It resolves `undefined` for a file it cannot read.
 */
export interface DeclaredTestFileQuery {
  readonly relativePaths: readonly string[];
  readonly readFile: (relativePath: string) => Promise<string | undefined>;
}

/**
 * Names the project files that are test code because ANOTHER file says so —
 * Rust's `#[cfg(test)] mod testutil;` makes `testutil.rs` compile only in the
 * test build while nothing inside it carries the fact. The answer is an
 * additive input to test classification: a path is a test path when the
 * installed conventions match it OR a source declared it. Total and silent: an
 * unreadable or unparsable file declares nothing.
 */
export interface DeclaredTestFileSource {
  readonly findDeclaredTestFiles: (query: DeclaredTestFileQuery) => Promise<ReadonlySet<string>>;
}

/**
 * Every language's declared test files of one project, given its root and the
 * run's repo-relative file list — what the composition root hands the ingest
 * pipeline, built over the factory's `DeclaredTestFileSource`s.
 */
export type DeclaredTestFileFinder = (
  projectRoot: string,
  relativePaths: readonly string[],
) => Promise<ReadonlySet<string>>;

export interface DependencyManifestSource {
  readonly matchesManifestFile: (fileName: string) => boolean;
  readonly parseDeclaredDependencies: (fileName: string, content: string) => readonly string[];
  /**
   * The manifest lives at the project ROOT only (Ruby's `Gemfile`): the walk
   * does not descend for it, and a matching file it cannot read counts as no
   * manifest. Absent → the recursive walk (Python's nested `pyproject.toml`).
   */
  readonly rootOnly?: boolean;
  /**
   * Files that may name the distribution the project ITSELF publishes
   * (Python's `setup.py`, `setup.cfg`, `pyproject.toml`) — bd
   * tea-rags-mcp-m99j1.1.21. Django's own tree depends on `pytz` and declares
   * `name='Django'`; a vocabulary gated on `django` must load there.
   */
  readonly matchesSelfPackageFile?: (fileName: string) => boolean;
  /**
   * The normalized self-package name one such file declares, or `undefined`.
   * The name JOINS a declared set the walk found and never creates one on its
   * own: a package declaration says nothing about dependencies, so a project
   * with no manifest keeps the "every vocabulary active" answer.
   */
  readonly parseSelfPackageName?: (fileName: string, content: string) => string | undefined;
}

/** One manifest file the walk found: where it sits, and what it says. */
export interface ManifestFile {
  /** Repo-relative directory holding the file, `/`-separated; `""` is the root. */
  readonly relDir: string;
  readonly fileName: string;
  readonly content: string;
}

/**
 * Read every manifest file under `root` that `matchesManifestFile` accepts
 * (asked per file BASENAME), with its location — for a manifest whose meaning
 * depends on WHERE it sits, like Go's `go.mod` (bd tea-rags-mcp-e6xx).
 * `extraIgnoredDirs` are directory names the caller also skips on top of the
 * walk's shared ignore set. Total: an unreadable directory or file is skipped,
 * never thrown.
 *
 * A port, not a walk: `domains/language` is a leaf and never touches the disk
 * walk itself (bd tea-rags-mcp-2wu2h). The composition layer injects the
 * concrete reader through `LanguageFactory`'s `manifestFilesReader` option.
 */
export type ManifestFilesReader = (
  root: string,
  matchesManifestFile: (fileName: string) => boolean,
  extraIgnoredDirs?: ReadonlySet<string>,
) => ManifestFile[];

/**
 * Each language's declared dependencies, keyed by language id. A language with
 * no manifest under the root has NO key — the "every vocabulary active" answer —
 * which an empty set (a manifest declaring nothing) must never be confused with.
 * Run-level: a per-file context carries only its own language's set.
 */
export type DeclaredDependenciesByLanguage = ReadonlyMap<string, ReadonlySet<string>>;

/** The closed std-trait associated types a Rust external signature table answers (bd s3i8m.7). */
export type RustClosedAssoc = "Deref::Target" | "Iterator::Item" | "IntoIterator::IntoIter" | "Future::Output";

/**
 * A type expression read from external (std / dependency) Rust source. `type`
 * names are canonical paths (`std::sync::MutexGuard`), generic parameters stay
 * bare (`T`), `Self` stays `Self`, a primitive stays its keyword and `()` is the
 * empty tuple. `genericParameters` are POSITIONAL over the owner's type
 * arguments — the impl's self type for a member or associated type, the
 * declaration for a field or alias — so a substitution reads the receiver's
 * args by index; a position the impl fixes to a concrete type is `"_"`.
 */
export interface RustExternalTypeExpr {
  readonly type: TypeRef;
  readonly genericParameters: readonly string[];
}

/** An inherent `pub fn` of an external type. */
export interface RustExternalMember {
  /** Absent when the declared return is not a nominal shape (`impl Trait`, slice, pointer, fn). */
  readonly returns?: RustExternalTypeExpr;
  /** The method's own type parameters — a receiver never binds them. */
  readonly methodGenericParameters: readonly string[];
  readonly selfKind: "none" | "value" | "ref" | "mut";
  /** `#[stable]` in a std crate; always true for a dependency crate (no stability attributes). */
  readonly stable: boolean;
}

/** A module-level `pub fn` of an external crate (bd s3i8m.7 T-A1). */
export interface RustExternalFunction {
  /** Absent when the declared return is not a nominal or tuple shape. `genericParameters` is always empty: no receiver binds them. */
  readonly returns?: RustExternalTypeExpr;
  /** The function's own type parameters — the call site never spells them in a way the table reads. */
  readonly functionGenericParameters: readonly string[];
  /** `#[stable]` in a std crate; always true for a dependency crate. */
  readonly stable: boolean;
}

/** Every fact the table holds about one canonical external type. */
export interface RustExternalTypeSignatures {
  /** `"ambiguous"`: cfg arms / impls declare the member with different returns. */
  readonly inherent: Readonly<Record<string, RustExternalMember | "ambiguous">>;
  readonly fields: Readonly<Record<string, RustExternalTypeExpr>>;
  readonly associated: Readonly<Partial<Record<RustClosedAssoc, RustExternalTypeExpr | "ambiguous">>>;
  /** Trait (canonical path, or the spelled path when the trait lies outside the extraction) → member names. */
  readonly traitMembers: Readonly<Record<string, readonly string[]>>;
}

/**
 * The serializable (JSON-safe) external signature table one extraction yields —
 * what a disk cache stores and `RustExternalSignatureTable` answers from.
 * `paths` maps every PUBLIC spelling of a type-like item to its canonical path
 * (the shortest public path, `std` before `alloc` before `core` on a tie); an
 * item no public path reaches (`std::sys::*`) has no key anywhere.
 */
export interface RustExternalSignatureTableData {
  readonly crates: readonly string[];
  readonly paths: Readonly<Record<string, string>>;
  readonly types: Readonly<Record<string, RustExternalTypeSignatures>>;
  readonly aliases: Readonly<Record<string, RustExternalTypeExpr>>;
  /**
   * The value namespace's `paths`: every public spelling of a free function →
   * its canonical path. Absent on a table built without the function namespace.
   */
  readonly functionPaths?: Readonly<Record<string, string>>;
  /** Canonical path → the function; `"ambiguous"` when cfg arms declare different returns. */
  readonly functions?: Readonly<Record<string, RustExternalFunction | "ambiguous">>;
}

/**
 * Signatures of Rust code outside the project (std/core/alloc, registry and git
 * dependencies), read from their source (bd s3i8m.7). Every answer is
 * `undefined` when the table does not know — never a guess.
 */
export interface RustExternalSignatureTable {
  /** Canonical path a spelling names from the caller's file (`Mutex` + `use std::sync::Mutex;` → `std::sync::Mutex`). */
  canonicalType: (spelling: string, importText: readonly string[]) => string | undefined;
  inherentMember: (typePath: string, member: string) => RustExternalMember | "ambiguous" | undefined;
  associatedType: (typePath: string, assoc: RustClosedAssoc) => RustExternalTypeExpr | undefined;
  field: (typePath: string, field: string) => RustExternalTypeExpr | undefined;
  /** Whether a trait impl written for the type declares `member` (`MutexGuard` → `fmt`, `deref`, `drop`). */
  traitImplDeclares: (typePath: string, member: string) => boolean;
  /** Public type alias expansion (`std::sync::LockResult` → `Result<T, PoisonError<T>>`). */
  alias: (typePath: string) => RustExternalTypeExpr | undefined;
  /**
   * Canonical path of a free function a spelling names from the caller's file
   * (`channel` + `use std::sync::mpsc::channel;`, `mpsc::channel` + `use std::sync::mpsc;`).
   * No prelude arm: the prelude exports no free function a receiver is typed from.
   */
  canonicalFunction: (spelling: string, importText: readonly string[]) => string | undefined;
  freeFunction: (path: string) => RustExternalFunction | "ambiguous" | undefined;
  readonly identity: string;
}

/** One `.rs` file of a crate outside the project, as the extractor reads it. */
export interface RustExternalSourceFile {
  readonly crate: string;
  /** Path relative to the crate's `src/` directory (`sync/poison/mutex.rs`). */
  readonly relPath: string;
  readonly source: string;
}

/**
 * The sources of ONE cacheable extraction unit — the std/core/alloc trio of a
 * toolchain, or one dependency crate at one exact version.
 */
export interface RustExternalSourceSet {
  /**
   * Toolchain- or version-exact cache key, without the extractor version:
   * `std/<rustc commit hash>`, `crates/<name>-<version>`, `crates/<name>-git-<rev7>`.
   */
  readonly cacheKey: string;
  /** Read the sources now; `undefined` when the set is over the size cap or unreadable. */
  readSources: () => readonly RustExternalSourceFile[] | undefined;
}

/** What the disk holds for one project: the toolchain's library and the dependencies its code names. */
export interface RustExternalSourcesOfProject {
  /** Absent when no `rust-src` is found (no `rustc`, no component, no `RUST_SRC_PATH`). */
  readonly std: RustExternalSourceSet | undefined;
  /** Dependencies a project `use` head names, resolved through `Cargo.lock`, sorted by cache key. */
  readonly dependencies: readonly RustExternalSourceSet[];
  /** sha256 of the project's `Cargo.lock`; absent without one. */
  readonly lockDigest: string | undefined;
  /** Named dependencies whose source is not under `CARGO_HOME` (never fetched). */
  readonly missingCrates: readonly string[];
}

/**
 * The disk side of the Rust external signature table (bd s3i8m.7): locating
 * sources and the extracted-table cache. A port, so `domains/language` stays a
 * leaf — the composition layer injects the concrete adapter through
 * `LanguageFactory`. Total: every failure is an absence, never a throw.
 */
export interface RustExternalSignatureSources {
  locate: (projectRoot: string) => RustExternalSourcesOfProject;
  /** A cached extraction under `key` (cache key + extractor version); a corrupt file is dropped and reads as a miss. */
  readCached: (key: string) => RustExternalSignatureTableData | undefined;
  /** Atomic write (tmp + rename); a failed write is silent — the next run extracts again. */
  writeCached: (key: string, data: RustExternalSignatureTableData) => void;
  /** Dependency crates with more `.rs` bytes than this are skipped; part of the table identity. */
  readonly sizeCapBytes: number;
}

/**
 * Where the rustc call-site driver says one call site's callee is defined
 * (bd s3i8m T6; row mapping: research/rustc-driver/SPEC.md §3).
 */
export interface RustCallSiteDefinition {
  /** `rustc <crate> <resolved impl path, else callee path>`; an indirect local is `rustc local <kind> <name>`. */
  readonly symbol: string;
  /** The crate the callee is defined in: `std`, `core`, `alloc`, a dependency or a workspace crate. */
  readonly package: string;
  /** True when the definition lies under the project root — the project's own code. */
  readonly inProject: boolean;
  /** Project-relative file of the definition; present iff `inProject`. */
  readonly relPath?: string;
  /** 1-based line of the definition; present iff `inProject`. */
  readonly line?: number;
  /** The callee's own name; `""` for a local. */
  readonly name: string;
  /** What the callee is: a fn / method, a type (constructor), a macro, a local binding, else `other`. */
  readonly kind: "callable" | "type" | "macro" | "local" | "other";
  /** The trait of the impl the callee is a member of; absent for an inherent or free callee. */
  readonly implTrait?: string;
  /**
   * The trait of a trait-BODY member — the declaration, which proves the trait
   * and not the impl a call dispatches to (bd s3i8m.6 R3c); absent for an impl
   * member, a free callee and a non-callable.
   */
  readonly declaringTrait?: string;
  /** True when the callee's crate is a workspace crate, not a dependency. */
  readonly packageInProject: boolean;
  /**
   * The dispatched impl is `#[automatically_derived]`: derive output, neither
   * a table symbol nor an external call — its site belongs to no in-project
   * definition.
   */
  readonly implIsDerived?: boolean;
  /**
   * The callee is a local binding, param or field whose type is a closure, a
   * fn pointer or an Fn-bound param / trait object (RESIDUAL.md R4): `kind`
   * is `local`, nothing is defined, and no table symbol is the target.
   */
  readonly indirectCallee?: RustIndirectCalleeKind;
  /**
   * The definition was GENERATED by a macro the project invoked (format 4):
   * no source symbol of `name` sits at its line, so no namesake may stand in.
   */
  readonly defExpansion?: RustDefinitionExpansion;
}

/**
 * The macro whose expansion generated a callee definition (format 4,
 * research/rustc-driver/SPEC.md §3): the outermost expansion the project's
 * source invoked.
 */
export interface RustDefinitionExpansion {
  readonly kind: "bang" | "derive" | "attr";
  /** The invoked macro's name. */
  readonly macro: string;
  /** `def_path_str` of the macro definition. */
  readonly macroDefPath: string;
  /** The macro is defined under the project root (a `macro_rules!` or a workspace proc-macro crate). */
  readonly macroInProject: boolean;
  /** In-project macros only: the definition's file, 1-based line, and the name declared there (a proc macro's fn). */
  readonly macroDefRelPath?: string;
  readonly macroDefLine?: number;
  readonly macroDefName?: string;
}

/** How an indirect callee's type hides its target (RESIDUAL.md R4). */
export type RustIndirectCalleeKind = "closure" | "fnPointer" | "fnParam";

/**
 * Call-site → definition lookup over one rustc driver run of a project
 * (bd s3i8m T6). `null` when the driver emitted no source row at the position
 * (not opted in, a crate that failed under the pin, cfg-disabled code, a
 * macro-produced token, two units disagreeing).
 */
export interface RustCallSiteIndex {
  /** `line` is 1-based; `utf16Col` is 0-based and names the START of the callee name token. */
  definitionAt: (relPath: string, line: number, utf16Col: number) => RustCallSiteDefinition | null;
  /** The runner's envKey + units digest. */
  readonly identity: string;
}

/**
 * How one acquisition of a project's rustc call-site index settled. `latched`
 * is a persisted refusal (build failure, budget, toolchain) that stands until
 * the environment changes; `skipped` means nothing was attempted.
 */
export type RustCallSiteAcquisition =
  | {
      kind: "indexed";
      index: RustCallSiteIndex;
      cacheHit: boolean;
      wallMs?: number;
      /** Unit files the index was decoded from. */
      units?: number;
      /** Crate targets that failed to compile under the pin; their sites answer null. */
      failedCrates?: readonly string[];
    }
  | { kind: "latched"; reason: string; detail: string; hint?: string }
  | {
      kind: "skipped";
      /**
       * `disabled` = switched off (`CODEGRAPH_RUST_DRIVER=off`); `unavailable` =
       * no driver and no pinned toolchain with rustc-dev (`hint` says how to
       * install one); `noBulkNoCache` = admission refused a run and no earlier
       * run exists.
       */
      reason: "disabled" | "unavailable" | "noBulkNoCache";
      hint?: string;
    };

/**
 * Whether an acquisition that misses its cache may run the driver, decided by
 * the domain over the project's `.rs` files the adapter walked (repo-relative).
 */
export type RustCallSiteAdmission = (projectRustRelPaths: readonly string[]) => "spawn" | "reuseOnly";

/**
 * `codegraph.rustDriver` as plain data, plus who may spawn: the working-tree
 * graph build runs under a short wall budget and must never start `cargo
 * check`, so it serves the previous run only (`spawn: "never"`).
 */
export interface RustCallSiteSourceConfig {
  enabled: boolean;
  path?: string;
  /** Parallel rustc processes; absent = the runner's `max(1, cores / 2)`. */
  jobs?: number;
  timeoutSec: number;
  maxRssMb: number;
  spawn: "allowed" | "never";
}

/**
 * The port the Rust resolver acquires its rustc call-site index through
 * (bd s3i8m T6). The composition layer injects the adapter through
 * `LanguageFactory`, as it does `RustExternalSignatureSources`.
 */
export interface RustCallSiteSource {
  /** Never rejects. */
  acquire: (request: { projectRoot: string; admission: RustCallSiteAdmission }) => Promise<RustCallSiteAcquisition>;
}

/**
 * One schema table and the instance-accessor names its columns synthesize on the
 * owning model. The COLUMN→accessor expansion (reader / writer / query
 * predicate, the implicit primary key, timestamps) is the language's own
 * convention and is already applied here — the consumer sees method names only.
 */
export interface SchemaTableColumns {
  readonly table: string;
  readonly accessors: readonly string[];
  /**
   * Accessor name → the type READING it yields, for the subset of accessors
   * whose column declares a type the language can name honestly
   * (bd tea-rags-mcp-2a5oo). A `t.string "name"` column types its reader as
   * `String`, so a chain continuing past the column hop (`firm.name.strip`) has
   * a known receiver instead of dying at an untyped hop.
   *
   * SPARSE by design and never a total map over {@link accessors}: writers and
   * query predicates carry no value type, and a column whose declared type has
   * no single Ruby class (Rails `boolean`, a PG enum) contributes nothing. The
   * consumer keys these onto the owning model as structured return facts, so a
   * wrong entry is a wrong edge — absence is always the safe answer.
   */
  readonly accessorReturnTypes?: Readonly<Record<string, RubyTypeRef>>;
}

/**
 * The per-language half of the project-scope schema-column pre-pass
 * (bd tea-rags-mcp-8l5fo): where the snapshot lives, how to read it, how a table
 * name maps to a model name, and which base classes make a class a model. The
 * trajectory-side pre-pass supplies everything else (the run's class inventory,
 * the explicit table overrides, the symbol synthesis).
 */
export interface SchemaColumnAccessorSource {
  /** Project-root-relative path of the schema snapshot (`db/schema.rb`). */
  readonly schemaRelPath: string;
  /** Parse the snapshot into table → accessor names. Never throws on garbage. */
  readonly parseSchema: (source: string) => SchemaTableColumns[];
  /** Convention model name for a table (`firms` → `Firm`). Inflection fallback
   *  only — an explicit in-source declaration always wins upstream. */
  readonly modelNameForTable: (table: string) => string;
  /** A class owns a schema table only if its ancestry reaches one of these. */
  readonly modelBaseClasses: readonly string[];
}

/** What a {@link LanguageCrossRunParseCache} has done since it was built, and what it holds now. */
export interface LanguageCrossRunParseUsage {
  /** Parses handed back from an earlier run instead of parsing again. */
  reused: number;
  /** Parses made (none stored, stale, or under other options). */
  parsed: number;
  retainedFiles: number;
  retainedTextBytes: number;
}

/**
 * Parse state a long-lived process carries from one codegraph run to the next
 * — only what every read re-validates against the file it came from, so a run
 * over it builds what a cold run builds. Opaque to its holder: built by the
 * language module (`CrossRunParseCache`) and handed back to the module's
 * `LanguageFactory`, which threads it to the providers that parse. Everything
 * else a resolver holds stays scoped to the factory, i.e. to one run.
 */
export interface LanguageCrossRunParseCache {
  usage: () => LanguageCrossRunParseUsage;
}

/**
 * Keyed family resolver for `LanguageProvider`s. `create(lang)` is
 * **expensive** (loads the grammar, builds a Parser) — callers MUST cache the
 * instance per language within their context, never call it per file (spec §5).
 * Injected into `ingest`/`codegraph` as the `contracts/` interface; the chunker
 * worker is a second composition root that imports the concrete factory.
 */
export interface LanguageFactoryDescriptor {
  /**
   * Load the provider modules behind `create` (bd tea-rags-mcp-zkd96): the real
   * factory reaches per-language verticals lazily, so `create(lang)` only
   * serves languages this has loaded. Optional so test doubles need not carry
   * it — consumers call it as `await factory.preload?.()` before the first
   * `create`; the composition root and worker entries always preload.
   */
  preload?: (langs?: readonly string[]) => Promise<void>;
  /** Spawn a fresh `LanguageProvider` (with its own Parser) for `lang`. */
  create: (lang: string) => LanguageProvider;
  /** The languages this factory can `create`. */
  supported: () => string[];
  /**
   * Per-language {@link SignalFloors}, keyed by language. Mirrors `supported()`
   * (same native set) and is LIGHTWEIGHT the same way `capabilities()` is — it
   * imports each language's `signal-floors.ts` const and never constructs a
   * provider, so no grammar or Parser is loaded.
   *
   * Mandatory on the contract so a new language cannot ship without a decision
   * about its floors; a language where the mass signals carry no meaning
   * (markdown) declares `{}` explicitly rather than by omission.
   */
  signalFloors: () => Map<string, SignalFloors>;
  /**
   * The static per-language capability descriptors, keyed by language — as
   * lightweight as {@link signalFloors}. Optional on the contract so a test
   * double need not carry them; a reader treats an absent map as "no language
   * declares the capability" (bd tea-rags-mcp-vi0wx).
   */
  capabilities?: () => Map<string, LanguageCapability>;
}

/**
 * Normalized receiver-type reference emitted by a Ruby type source (YARD /
 * Sorbet / RBS). `class` vs `instance` mirrors {@link LocalBinding.valueKind};
 * `union` fans out to a CHA cone; `container` carries an element type for
 * `Array<Post>` / `Relation<X>` element flow. Lives in contracts because
 * `CallContext.structuredReturnTypes` (Task 1.1) references it.
 *
 * `nil` is an arm, not an absence (bd tea-rags-mcp-27q0z). A method that yields
 * a `Firm` on one path and nothing on another says
 * `union[instance(Firm), nil]`; without the arm the only two options were to
 * drop the fact (silence) or to state `Firm` unconditionally (an overstatement
 * that survives into every downstream hop). It carries no name because there is
 * nothing to name — `nil.foo` reaches no in-project definition, so the RESOLVER
 * drops nil arms before dispatch while the fact keeps stating them. Build and
 * compare these through `domains/language/kernel/type-ref.ts`, never by hand.
 *
 * `args` are a nominal's generic ARGUMENTS, positionally — `Set<Request>` is
 * `{ form: "instance", name: "Set", args: [instance(Request)] }`. Optional and
 * set only by a resolver that substitutes generic parameters (Swift's SDK
 * substrate, bd tea-rags-mcp-y99pg.25); absent means "unknown", never
 * "none", so a consumer that ignores it reads the nominal exactly as before.
 * `upperBound` marks a type known only as a BOUND of the value's type — a
 * generic parameter nothing binds, read as its constraint (`Failure` as
 * `Error`): members found on it are callable, but the value's own type may
 * declare members it does not, so it proves nothing about what the value
 * CANNOT reach.
 *
 * `tuple` is a fixed-length, positional product — `(Firm, User)` — read only by
 * destructuring (`typeRefTupleElement`). It is not a member receiver: every
 * consumer that dispatches on a ref treats it as an undecided form.
 */
export type TypeRef =
  | {
      form: "class" | "instance";
      name: string;
      args?: readonly TypeRef[];
      upperBound?: true;
      rootAnchored?: true;
      associationScope?: string;
    }
  | { form: "union"; members: TypeRef[] }
  | { form: "container"; element: TypeRef }
  | { form: "tuple"; elements: readonly TypeRef[] }
  | { form: "nil" };

/**
 * The name this type carried while it was Ruby-only (E1 seam 2). Kept as an
 * alias so the 36 files that reference it — contracts, four Ruby resolver
 * modules, the codegraph trajectory, and eleven test files that may not be
 * rewritten — compile unchanged. New code says `TypeRef`.
 */
export type RubyTypeRef = TypeRef;

export type CodegraphTier = "maximum" | "high" | "moderate" | "minimal" | "none";

/**
 * Ruby's codegraph capability is not a single tier — it depends on the
 * annotation tier present in the project (untyped vs YARD vs RBS/Sorbet).
 */
export interface TypingTieredCodegraph {
  untyped: CodegraphTier;
  yard: CodegraphTier;
  "rbs/sorbet": CodegraphTier | "tbd";
}

/**
 * Static, per-language capability ceiling for the language-compatibility
 * matrix. The MEASURED `resolveSuccessRate` is NOT part of this — it is
 * per-index state owned by prime. Aggregated by `LanguageFactory.capabilities()`
 * and rendered by `domains/language/capability/{rule,readme}.ts`.
 */
/**
 * One AST chunker-hook entry on a language's capability descriptor. `name` is the
 * implementation hook id (e.g. `bodyChunker`); `short` is a REQUIRED, ≤4-word
 * product phrase describing what the hook DOES (`"method-body splitting"`), never
 * the impl name. The README renderer shows only `short`; `name` is retained for
 * traceability. Decoupled from the runtime `ChunkingHook` — this is hand-written
 * descriptor prose, not the executable chain (spec
 * `docs/superpowers/specs/2026-07-04-capability-table-redesign-design.md` §1).
 */
export interface AstHookDescriptor {
  name: string;
  short: string;
}

/**
 * Pseudo-language whose stamp vouches for every language at once — the key the
 * shared kernel, resolver chain and chunker sources are stamped under in
 * `CollectionEntry.languageVersions`.
 *
 * Vocabulary rather than policy, which is why it sits in contracts: the
 * language domain declares what its numbers ARE
 * (`domains/language/kernel/capability.ts`, which re-exports this) and the
 * maintenance domain compares them, and those two never import each other.
 */
export const SHARED_LANGUAGE = "*";

/**
 * The hand-bumped half of {@link LanguageCodeVersions}: which revision of OUR
 * per-language machinery produced a language's indexed data. Declared on the
 * capability descriptor, bumped by hand — a version, never a measurement
 * (`.claude/rules/language-capability-sync.md`).
 *
 * Split by REMEDY, not by source file. `chunking` moves the chunk set, so a
 * bump there costs a full reindex; `walker` and `codegraphSchema` leave point
 * ids alone and are repaired by an enrichment recompute. One number spanning
 * both halves could not route the hint, which is the whole point of tracking
 * them (bd tea-rags-mcp-frwka).
 */
export interface LanguageSupportVersions {
  /** Chunker hooks for this language — what the stored chunks LOOK like. */
  chunking: number;
  /** Walker + resolver chain for this language — which edges get emitted. */
  walker: number;
  /** The codegraph edge/kind vocabulary this language emits. */
  codegraphSchema: number;
}

/**
 * Every version axis that decides whether a language's indexed data is behind
 * the code: the upstream grammar we parse with, plus our own three.
 * `grammar` is read from the installed package, not declared — a language that
 * parses without a tree-sitter grammar (markdown) simply has none.
 */
export interface LanguageCodeVersions extends LanguageSupportVersions {
  grammar?: string;
}

/**
 * Source-language compatibility, NOT parser package semver or indexed-output
 * revisions. A fixture-validated target names the highest release exercised by
 * the cited evidence; it never certifies compiler/runtime conformance. A
 * grammar-bounded policy makes no release-range claim. Unversioned covers
 * dialect-based documents and syntax-blind fallback chunking.
 */
export type LanguageVersionPolicy = {
  evidence: string;
  limitations: string;
} & ({ policy: "fixture-validated"; target: string } | { policy: "grammar-bounded" | "unversioned"; target?: never });

export interface LanguageCapability {
  language: string;
  /** Authoritative source-language/toolchain policy; not an index drift axis. */
  languageVersion: LanguageVersionPolicy;
  ast: {
    tier: "full" | "partial" | "none";
    engine: string;
    hooks?: AstHookDescriptor[];
    /**
     * npm package supplying the tree-sitter grammar, when there is one. Read at
     * runtime for the `grammar` axis of {@link LanguageCodeVersions}; omitted by
     * languages that chunk without a grammar.
     */
    grammarPackage?: string;
  };
  tests: { tier: "high" | "medium" | "low" | "na"; detection: string; tech: string };
  /**
   * How this language names a test FILE (bd tea-rags-mcp-vjz6s) — the source of
   * the file classifier's per-language test shapes, aggregated by
   * `languageTestFileConventions()` and injected into `infra`. Absent for a
   * language with no test-file convention (bash, markdown).
   */
  testFiles?: TestFileConvention;
  /**
   * What of this language's own build and vendoring output stays out of the
   * index — aggregated by `languageIngestIgnoreContribution()` and injected into
   * the ingest scanner. Absent for a language that leaves nothing behind.
   */
  ingestIgnore?: IngestIgnoreContribution;
  codegraph: {
    tier: CodegraphTier | TypingTieredCodegraph;
    tech: string;
    /**
     * One-line description of `tech` for the README table cell — at most 160
     * characters. Omit when `tech` is already that short: the README falls back
     * to `tech`, while the agent rule's "For humans" section always renders the
     * full `tech`.
     */
    summary?: string;
    /**
     * This language's RESOLVER reads `FileExtraction.typeDeclarations` (bd
     * tea-rags-mcp-vi0wx). Only such a language's facts enter the run-global
     * `typeDeclarations` map and the persisted pass-1 slice; every language's
     * facts still reach `cg_type_declarations` for the naming lexicon. Absent =
     * false: a walker that publishes the facts for naming alone does not widen
     * what resolution reads.
     */
    resolverReadsTypeDeclarations?: true;
    /**
     * Which declaration kinds a call written in this language can land on as
     * its CALLEE, and which a member call can be invoked on as its RECEIVER
     * (bd tea-rags-mcp-jqvbn, spec §1a). The resolver hands the set for the
     * part it resolves to every symbol-table lookup it makes for a call, so the
     * table applies the CALLING file's policy without knowing any language. A
     * lookup of a TYPE name takes neither and sees every kind.
     *
     * Mandatory so no language resolves calls without a decision; one with no
     * calls (markdown) declares two empty sets.
     */
    symbolKindRoles: SymbolKindRoles;
  };
  /** Hand-bumped code versions for this language — see {@link LanguageSupportVersions}. */
  versions: LanguageSupportVersions;
  /**
   * Which files each chunk-set bump of this language touched, declared next to
   * the bump (bd tea-rags-mcp-j4oww). A declared scope lets the drift report
   * route the bump to a scoped `--force` instead of a whole-project rebuild; a
   * revision with no entry is unscoped. Kept apart from `versions` because the
   * registry stamp copies `versions` verbatim, and a scope is not a version.
   */
  chunkSetBumpScopes?: ChunkSetBumpScopes;
  /**
   * This language's static naming facts, read by the naming lexicon: how it
   * cases an identifier in each role (the community style guide's convention;
   * per role the FIRST casing is canonical, the one a name is rendered in, any
   * others are accepted spellings) and which of its type names carry no domain
   * concept (primitives, top types, wrapper / utility types). Absent only for a language without identifiers
   * (markdown); `tests/navigator-enumerations.test.ts` derives that it is
   * declared by exactly the languages whose walker publishes
   * `identifierDeclarations`. Sigils and predicate / bang suffixes are not
   * casing — the lexicon strips them before classifying.
   */
  naming?: IdentifierNamingConvention;
  /** README prose extras (humans only). */
  notes?: string;
}

/** An identifier's letter-case shape: `snake_case`, `camelCase`, `PascalCase`, `SCREAMING_SNAKE`. */
export type IdentifierCasing = "snake" | "camel" | "pascal" | "screamingSnake";

/** The role an identifier plays, as far as a language's casing convention distinguishes it. */
export type IdentifierRole = "type" | "module" | "method" | "param" | "local" | "field" | "constant";

/**
 * A language's static naming facts, read by the naming lexicon — see
 * {@link LanguageCapability.naming}.
 */
export interface IdentifierNamingConvention {
  /** Accepted casings per {@link IdentifierRole}; the FIRST is canonical (the one a name is rendered in). */
  readonly casing: Readonly<Record<IdentifierRole, readonly IdentifierCasing[]>>;
  /**
   * Type names that carry no domain concept in this language — primitives, top
   * types, and wrapper / utility types (`Promise`, `Record`) — spelled exactly as
   * the language writes them; matched exactly, no case folding. The lexicon
   * excludes them from `byType` and judges a draft typed with one as untyped.
   * Single-letter generics (`T`) are a universal rule the lexicon owns, not listed.
   */
  readonly nonConceptTypes: readonly string[];
  /**
   * A bare name inside a method body reaches the enclosing type's members —
   * Ruby's implicit `self`, Swift's implicit `self.` — in the one namespace
   * locals live in, so a local named like a member hides it. The ontology
   * report's `shadowsMethod` collision holds only here. Absent: a member is
   * reached through an explicit receiver (`this.m`, `self.m`) or lives in its
   * own namespace (Java's `m()`), and no local can shadow it.
   */
  readonly implicitSelf?: true;
  /**
   * The type namespace the language declares its types into (bd
   * tea-rags-mcp-icuxg): languages naming the same one import each other's
   * types, so a type name in one is taken in all of them. The naming lexicon
   * judges a type draft — its collisions and its role / term evidence — against
   * the declarations of every language sharing the draft's namespace. Absent:
   * the language's types are its own.
   */
  readonly typeNamespace?: string;
}
