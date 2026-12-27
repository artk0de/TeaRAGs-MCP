/**
 * Codegraph resolution contracts — the pass-2 half of the pipeline, where an
 * extracted `CallRef` becomes a graph edge. `CallContext` is everything a
 * resolver may read at a call site (the run-global symbol table, the caller's
 * imports and scope, and the merged per-language type / ancestor / dispatch
 * maps the pass-1→pass-2 barrier assembled); `CallResolver` is the one
 * interface each language implements against it.
 *
 * `AmbiguousResolveMode` and `pickSingleCandidate` live here because the
 * cardinality guard — drop rather than guess when a short name has N
 * definitions — is the same in every resolver and must change in one place.
 * Re-exported verbatim by the `codegraph.ts` barrel.
 */

import type { CallableArgSource, DispatchFanoutOutcome, DispatchTableDef } from "./codegraph-dispatch.js";
import type {
  CallRef,
  ChunkExtraction,
  FileExtraction,
  ImportRef,
  ModuleReexport,
  PackageDeclarationFact,
  RubyExtendedHookMixin,
  RustMacroUseCrate,
  TypeDeclarationFact,
} from "./codegraph-extraction.js";
import type { GraphEdges } from "./codegraph-graph.js";
import type { HierarchyView } from "./codegraph-hierarchy.js";
import type { CallResultBinding, ConstructedLocalLines, LocalBinding } from "./codegraph-local-binding.js";
import type { SelfDispatchArgTemplate } from "./codegraph-pass1.js";
import type { ResidualExclusionRule } from "./codegraph-residual.js";
import type { GlobalSymbolTable, RelPath, SymbolId, SymbolKindRoles } from "./codegraph-symbols.js";
import type { RubyTypeRef, TypeRef } from "./language.js";

/**
 * What a pass-2 run tells one language's resolver BEFORE its first call site —
 * the shape of the work about to arrive, not any one call (bd tea-rags-mcp-6aytq).
 *
 * Pass-1 has already walked every file the run will resolve, so the volume is a
 * FACT at the pass-2 barrier rather than something a resolver must infer from
 * the calls it has seen so far. A resolver whose caches are worth priming in
 * one go — TypeScript's `ts.Program` above all, where per-entry construction is
 * 16x the cost of building the project once — reads this instead of waiting for
 * a warm-up heuristic to conclude the same thing 66 builds later.
 */
export interface SymbolResolutionPassPlan {
  /**
   * Files of THIS resolver's language the pass will resolve. Per language, not
   * per run: a run of 10,000 Ruby files and 40 TypeScript ones is not a bulk
   * pass for TypeScript, and priming a whole-project Program for it would pay
   * the build the volume does not justify.
   */
  expectedFileCount: number;
  /**
   * The very files {@link expectedFileCount} counts, repo-relative — this
   * pass's own corpus (bd tea-rags-mcp-6aytq).
   *
   * The count and the list answer different questions and a resolver may need
   * both. The count says whether a cache only a bulk pass repays is worth
   * building at all; the list says what that cache must be built OVER, which
   * nothing else can supply: a project's declared file set is not the set a run
   * resolves. Measured on taxdome — the tsconfig expansion names 12,335 files,
   * the run resolves 10,912, and 936 of those are outside the expansion, each
   * one costing TypeScript a `ts.createProgram` its whole-project Program was
   * supposed to have removed.
   *
   * Optional because it is an OPTIMISATION channel, not a contract a resolver
   * may require: a caller with only a count still primes correctly, just
   * against the project's own idea of itself.
   */
  expectedRelPaths?: readonly RelPath[];
  /**
   * Call sites pass-1 counted per file of {@link expectedRelPaths}, for files
   * that have any (bd tea-rags-mcp-vtuu4) — a file the map does not name counts
   * zero. TypeScript's closure-batch planner caps each batch's call sites with
   * it, because the checker's heap grows with the calls resolved against it.
   * Optional on the same terms as the list.
   */
  expectedCallSites?: ReadonlyMap<RelPath, number>;
  /**
   * Project root the pass resolves against — the same value every
   * `CallContext` of the pass carries. Present here because a resolver bound
   * lazily to a root (TypeScript: `tsconfig.json`, the file probe, the
   * Program) has no call site to read it off yet.
   */
  projectRoot?: string;
}

/**
 * Language-specific call resolver. One implementation per language. Slice 1
 * ships `TSCallResolver`; slice 3 adds Ruby/Python/Elixir.
 */
export interface CallResolver {
  readonly language: string;
  resolve: (call: CallRef, ctx: CallContext) => SymbolResolutionTarget | null;
  /**
   * Optional: the pass is about to start, and this is what it will ask for
   * (bd tea-rags-mcp-6aytq). Called at most once per language per pass-2,
   * before the first `resolve`.
   *
   * Advisory by construction — the plan says how much work is coming, never
   * what to do about it. A resolver with nothing to prime omits the method and
   * behaves identically; one that primes must still degrade to its per-call
   * path when the priming fails, because nothing downstream is told either way.
   * Mirrors `LanguageSymbolResolver.prepareResolvePass`.
   */
  prepareResolvePass?: (plan: SymbolResolutionPassPlan) => void;
  /**
   * Optional: acquire an external analysis the pass reads before it starts
   * (bd s3i8m.6 R2b) — minutes, unlike the sizing `prepareResolvePass` does.
   * Awaited at most once per language per pass-2, before `prepareResolvePass`.
   * Never rejects: a resolver whose acquisition fails resolves without it.
   * Mirrors `LanguageSymbolResolver.warmResolvePass`.
   */
  warmResolvePass?: (plan: SymbolResolutionPassPlan) => Promise<void>;
  /**
   * Optional: the order pass-2 should visit this language's files in, as
   * groups (bd tea-rags-mcp-vtuu4). Read once, after `prepareResolvePass`.
   * Pass-2 visits every group in order and calls
   * {@link endResolveVisitGroup} after each; files no group names are visited
   * first, in spill order. `undefined` keeps the spill order — the answer of a
   * resolver that primed nothing order-dependent.
   *
   * TypeScript answers with its closure batches: each group is served off one
   * `ts.Program`, so visiting a group together builds each Program once.
   * Mirrors `LanguageSymbolResolver.planResolveVisits`.
   */
  planResolveVisits?: () => readonly (readonly RelPath[])[] | undefined;
  /**
   * Optional: pass-2 finished one group of {@link planResolveVisits}, so the
   * state serving it may be released. Mirrors
   * `LanguageSymbolResolver.endResolveVisitGroup`.
   */
  endResolveVisitGroup?: () => void;
  /**
   * Optional: what this resolver's run-scoped caches did, as a JSON-able record
   * for the pass's progress log (bd tea-rags-mcp-6aytq).
   *
   * Deliberately opaque — the seam is language-agnostic and the field names are
   * the resolver's own, so a TypeScript `ts.Program` observable never becomes
   * part of the contract every other language implements against. Read at most
   * once per progress line, never on the resolve path; a resolver with nothing
   * to report omits the method and its language is simply absent from the line.
   * Mirrors `LanguageSymbolResolver.diagnostics`.
   */
  diagnostics?: () => Record<string, unknown> | undefined;
  /**
   * Optional fan-out resolution for lookup-table dispatch
   * (bd tea-rags-mcp-n0zj). Given a `CallRef` carrying `dispatch` and/or
   * `dispatchArgs`, returns every fan-out edge the call implies:
   *   - `dispatch` → one edge per resolved candidate, `sourceSymbolId:
   *     null` (the provider fills the caller's symbolId).
   *   - `dispatchArgs` → the bounded inter-procedural join: edges from the
   *     resolved CALLEE to each candidate (non-null `sourceSymbolId`).
   * Resolvers that don't support dispatch tables omit this method; the
   * provider guards with `?.` so other-language resolvers are unaffected.
   */
  resolveDispatch?: (call: CallRef, ctx: CallContext) => DispatchFanoutOutcome;
  /**
   * Optional per-file edge resolution (tea-rags-mcp Ruby Zeitwerk +
   * inheritance). Returns file→file edges for `extraction`, owning the
   * language's full set of file-coupling channels: explicit imports, any
   * convention-based references (Ruby `zeitwerk:` constant refs), AND
   * inheritance/mixin coupling (`classAncestors` / `classPrependedAncestors`)
   * — all folded into one `fileEdges[]` so they share fanIn/fanOut.
   *
   * When a resolver omits this method the provider falls back to the generic
   * synthesised-call import loop (`defaultImportFileEdges`). That fallback is
   * correct only for a language whose file graph is purely its explicit imports
   * and whose import names one file; it CANNOT see the `zeitwerk:` channel
   * (the prefix is the walker↔resolver contract, opaque to the provider) nor
   * inheritance edges, which is exactly why Ruby implements this method.
   */
  resolveFileEdges?: (extraction: FileExtraction, ctx: CallContext) => GraphEdges["fileEdges"];
  /**
   * Optional: does this UNRESOLVED call target an external library / runtime
   * import rather than an in-project resolver miss? (tea-rags-mcp-ykj7). The
   * codegraph provider consults it ONLY for calls `resolve`/`resolveDispatch`
   * could not pin to a target, so it never reclassifies a resolved call.
   * Returning `true` excludes the call from the `resolveSuccessRate` denominator
   * (counted separately as `callsExternalSkipped`), so the metric reflects the
   * resolver's capability on PROJECT-INTERNAL calls rather than the unresolvable
   * external-library noise (`Math.max`, `fs.readFile`, `Net::HTTP.get`, …).
   *
   * Mirrors `LanguageSymbolResolver.targetsExternalImport`. Resolvers that omit
   * it keep every unresolved call in the denominator (conservative — never
   * over-shrinks).
   */
  targetsExternalImport?: (call: CallRef, ctx: CallContext) => boolean;
  /**
   * Optional: is this UNRESOLVED, non-external call a CORE HOMONYM
   * (tea-rags-mcp-83cl7)? True when the member belongs to the language's core /
   * runtime vocabulary (`each`, `to_s`, `first`) AND the receiver is UNTYPED —
   * the real callee is the runtime, but a project class defining the same short
   * name defeats the `lookupByShortName === 0` gate and manufactures a phantom
   * recall hole. Counted as `callsCoreAmbiguous` and excluded from the
   * `inProjectEdgeRecall` / `resolveSuccessRate` denominators, exactly like
   * `callsExternalSkipped`.
   *
   * Consulted ONLY after `targetsExternalImport` and the no-in-project-def gate,
   * and never for a resolved call. A TYPED receiver whose class genuinely
   * defines the member must answer `false` — precision runs in reverse here, a
   * wrong `true` HIDES a real miss. Mirrors
   * `LanguageSymbolResolver.targetsCoreAmbiguousMember`; resolvers that omit it
   * keep every such call in the denominator.
   */
  targetsCoreAmbiguousMember?: (call: CallRef, ctx: CallContext) => boolean;
  /**
   * Optional: is this UNRESOLVED call's target STATICALLY UNDECIDABLE? (K11, bd
   * tea-rags-mcp-m99j1.1.24). True when the receiver is typed, the member is
   * absent from that type's fully in-project ancestor walk, and the language's
   * run-time attribute lookup (Python `__getattr__`) is what answers it — no
   * static analysis can name the callee. Counted as `callsUnresolvable`, like a
   * `dynamicSend`, and excluded from the `resolveSuccessRate` denominator.
   *
   * Consulted LAST, only for the residual miss every earlier gate left as
   * `missWithInProjectDef`, and never for a resolved call — so it moves rows
   * between miss buckets and never emits an edge. A wrong `true` hides a real
   * miss: answer it only on proof. Mirrors
   * `LanguageSymbolResolver.targetsUndecidable`.
   */
  targetsUndecidable?: (call: CallRef, ctx: CallContext) => boolean;
  /**
   * Optional: does the project declare ANY definition of `call.member` this
   * resolver could target? (bd tea-rags-mcp-t5cji). Asked by the miss
   * classifier's `noInProjectDef` gate for an UNRESOLVED call, in place of the
   * language-blind `lookupByShortName(member).length > 0` — a foreign-language
   * namesake is a definition no edge of this resolver can reach. Mirrors
   * `LanguageSymbolResolver.hasInProjectDefinition`; resolvers that omit it keep
   * the unfiltered gate.
   */
  hasInProjectDefinition?: (call: CallRef, ctx: CallContext) => boolean;
  /**
   * Optional: should this residual site stay out of the residual rows, and by
   * which rule? Asked only for a site the static resolve left residual with a
   * non-empty menu. Mirrors `LanguageSymbolResolver.residualExclusion`;
   * resolvers that omit it keep every residual site.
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
   * reach (bd tea-rags-mcp-2m83f.48) — symbolIds, or `null` when the site is no
   * such call. Asked only for a site that stays residual; a non-empty answer
   * narrows its menu and marks it `frameworkOverride`. Mirrors
   * `LanguageSymbolResolver.residualOverrideMenu`.
   */
  residualOverrideMenu?: (call: CallRef, ctx: CallContext) => readonly string[] | null;
  /**
   * Optional: the class `owner#member` returns on an `owner` instance (bd
   * tea-rags-mcp-2m83f.51) — `"Firm"` for `Client#firm` under `belongs_to
   * :firm`; `undefined` when no fact says. Stored on each class target of a
   * grouped residual row. Mirrors `LanguageSymbolResolver.residualReturnType`.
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
   * Optional: a chunk's local bindings as this resolver reads them (bd
   * tea-rags-mcp-m99j1.1.30 regression). A binding the resolver cannot read at
   * all — a fact standing on nothing it can place — is ABSENCE of evidence, and
   * must change nothing a binding's mere PRESENCE decides: the receiver-kind
   * classifier, binding gates, guesses that decline on a typed receiver. The
   * runner asks once per chunk, BEFORE barrier-derived parameter seeding, and
   * hands every call site the answer; `ctx` is that chunk's context. Return the
   * input by identity when nothing is hidden. Mirrors
   * `LanguageSymbolResolver.visibleLocalBindings`; resolvers that omit it see
   * every binding.
   */
  visibleLocalBindings?: (
    localBindings: Record<string, LocalBinding[]> | undefined,
    ctx: CallContext,
  ) => Record<string, LocalBinding[]> | undefined;
  /**
   * Optional: of the VISIBLE bindings, the ones the call-site classifiers read
   * (bd tea-rags-mcp-m99j1.1.65). A binding can be EVIDENCE without being a
   * TYPE — a union every arm of which is a library or builtin class says the
   * receiver is no project class, which resolution must keep reading (no guess,
   * no fan onto a project namesake), yet it names no class a call could reach.
   * The receiver-kind classifier and the miss-bucket gates read presence and
   * typedness, so for them such a binding must be as absent as before it was
   * published. The runner asks once per chunk with the visible map, before
   * barrier-derived parameter seeding; `ctx` is that chunk's context. Return the
   * input by identity when nothing is hidden. Mirrors
   * `LanguageSymbolResolver.classifierLocalBindings`; resolvers that omit it
   * classify against the visible bindings.
   */
  classifierLocalBindings?: (
    localBindings: Record<string, LocalBinding[]> | undefined,
    ctx: CallContext,
  ) => Record<string, LocalBinding[]> | undefined;
}

/**
 * Behavior for short-name lookups that return more than one candidate
 * (e.g. `serializer.is_valid()` where `is_valid` is defined on N classes).
 *
 *   - `strict` (default): exactly one candidate is required, else the edge
 *     is dropped. Eliminates false positives like the DRF `is_valid()` call
 *     being attributed to an unrelated model class.
 *   - `first`: legacy behavior — pick the first candidate when multiple
 *     match. Higher recall, more false positives. Use only when downstream
 *     consumers depend on arbitrary-but-non-null edges.
 *
 * Wired through `CODEGRAPH_AMBIGUOUS_RESOLVE_MODE`; resolvers consume the
 * mode via constructor injection so the choice is fixed at composition
 * time, not per-call.
 */
export type AmbiguousResolveMode = "strict" | "first";

export const DEFAULT_AMBIGUOUS_RESOLVE_MODE: AmbiguousResolveMode = "strict";

/**
 * Picks a single resolution from a candidate list. The cardinality guard
 * is the same in every resolver — extracted so a global behavior change
 * (e.g. flipping default mode, adding `unique-by-file`) lands in one spot.
 *
 * - `strict`: returns the sole element when `candidates.length === 1`,
 *   else `null`. Drops both empty AND ambiguous results.
 * - `first`: returns `candidates[0]` if any. Drops only empty results.
 */
export function pickSingleCandidate<T>(candidates: readonly T[], mode: AmbiguousResolveMode): T | null {
  if (candidates.length === 0) return null;
  if (mode === "first") return candidates[0];
  return candidates.length === 1 ? candidates[0] : null;
}

/**
 * The `callerScope` a chunk's own calls resolve in: its `bodyScope` when the
 * walker stamped one (a TYPE chunk, whose body runs inside the type), else its
 * declaration `scope` (bd tea-rags-mcp-3ievc). The ONE read of that choice —
 * the resolution runner and every offline harness that rebuilds a call-site
 * `CallContext` go through it, so a harness cannot measure a caller scope
 * production does not use.
 */
export function chunkCallerScope(chunk: Pick<ChunkExtraction, "scope" | "bodyScope">): string[] {
  return chunk.bodyScope ?? chunk.scope;
}

/**
 * The identity of ONE codegraph resolve run (bd tea-rags-mcp-39xca.6).
 *
 * Minted by `CodegraphRunState` at the pass-1→pass-2 barrier and at every
 * run-reset seam, and handed to every `CallContext` built in between. Resolver
 * memos key on it rather than on the `GlobalSymbolTable` or on a run-global
 * channel's object identity: the table lives as long as the pool, and the
 * channels are mutated in place by `absorb` and `seal`, so neither identity is
 * the run (bd tea-rags-mcp-11qqk, bd tea-rags-mcp-z99hp).
 */
export interface ResolveRunScope {
  /** Monotonic per process, for diagnosis only — the identity is the OBJECT, never the number. */
  readonly runSeq: number;
}

export interface CallContext {
  callerFile: RelPath;
  /**
   * The resolve run this context belongs to — see {@link ResolveRunScope}.
   * Absent on a context built outside a codegraph run (unit tests, offline
   * harnesses); every such context shares one detached scope, so its memos
   * keep the object-keyed lifetime they had before the token existed.
   */
  runScope?: ResolveRunScope;
  callerScope: string[];
  /**
   * The caller chunk's own symbolId. For a CLASS/MODULE-body chunk this is the
   * class FQ (`Ns::Klass` — `::` namespace only, no `#`/`.`), which `callerScope`
   * OMITS by convention (a class chunk's scope excludes its own name, and is
   * empty for a top-level class). bareCall MRO narrowing anchors on this for
   * class-body edges (callbacks/associations) that `callerScope` cannot pin. A
   * method chunk's symbolId carries `#`/`.` and is ignored — `callerScope` (the
   * full class path) wins there. Set by the provider per-call from `chunk.symbolId`.
   */
  callerSymbolId?: string;
  /** May be empty for autoload-based languages (Ruby/Rails). */
  imports: ImportRef[];
  symbolTable: GlobalSymbolTable;
  /** Optional language-specific config (tsconfig paths, Zeitwerk root, etc.). */
  languageConfig?: unknown;
  /**
   * The CALLER's language kind roles — the `codegraph.symbolKindRoles` row of
   * the vertical whose resolver is resolving (bd tea-rags-mcp-jqvbn). The
   * ECMAScript family's shared lookup reads it to answer a role (`callee` /
   * `receiver`) with the calling language's kind set; each vertical injects its
   * own row at its resolver entry (0qaht.13), so the family's `shared/` module
   * reaches into no vertical. Absent on a context no vertical built — a harness
   * driving one strategy directly — where a role narrows nothing, exactly as an
   * untagged pre-035 row answers every restriction.
   */
  symbolKindRoles?: SymbolKindRoles;
  /**
   * Optional per-class field-type map propagated from `FileExtraction`.
   * Resolvers use it to handle `this.<field>.<method>()` cross-class calls
   * (TypeScript / Java): look up `<field>` in `classFieldTypes[callerScope]`
   * to obtain the receiver type, then resolve the method against that type
   * in the global symbol table.
   */
  classFieldTypes?: Record<string, Record<string, string>>;
  /** Ruby caller-derived field unions, recomputed each pass; never persisted or string-encoded. */
  classFieldUnionTypes?: Record<string, Record<string, RubyTypeRef>>;
  /**
   * `FileExtraction.classFieldTypesByClassKey` unioned RUN-GLOBAL: the same
   * field types keyed `<relPath>::<dotted class FQ>` (bd tea-rags-mcp-f0xaa).
   *
   * Unlike {@link CallContext.classFieldTypes} — a single file's map under
   * ambiguous short names — this is addressed exactly as `classAncestors` is, so
   * the MRO fold can read a base class's fields without caring which file
   * declared it. Absent on a run whose walker never wrote it; every reader falls
   * back to the short-name channel, which is what the pre-seam behaviour was.
   */
  classFieldTypesByClassKey?: Record<string, Record<string, string>>;
  /**
   * `FileExtraction.classFieldCallResults` unioned RUN-GLOBAL: a field's callee
   * SPELLING under `<relPath>::<dotted class FQ>` (bd tea-rags-mcp-w205u,
   * E4.6c).
   *
   * The read is `pythonInheritedMemberType`'s LAST, after both type channels
   * miss on the class and on every ancestor. It folds the spelling ONE level
   * against {@link CallContext.structuredReturnTypes} — never transitively, and
   * never through this channel again, so a field assigned from a call whose
   * callee is itself a field call is silence.
   *
   * Absent on a run whose walker never wrote it, and the read is skipped
   * outright then: the pre-channel behaviour is byte-identical.
   */
  classFieldCallResults?: Record<string, Record<string, string>>;
  /**
   * `FileExtraction.moduleReexports` collected RUN-GLOBAL, keyed by the relPath
   * of the file that wrote each list (bd tea-rags-mcp-xpl83.3).
   *
   * Read by the import mapper, and only on a miss: the file an import maps to is
   * in the symbol table but declares nothing under the name asked for, so the
   * name came through a re-export and the declaring file is one hop further on.
   * Absent on a run whose walker never wrote it, which reads exactly as the
   * pre-seam behaviour — the mapper stops where it used to.
   */
  moduleReexports?: Record<string, readonly ModuleReexport[]>;
  /**
   * `FileExtraction.moduleValueTypes` unioned RUN-GLOBAL — `<relPath>::<name>`
   * → what a module-scope value holds (P4, bd tea-rags-mcp-m99j1.1.15). Read by
   * the Python resolver for an imported singleton and a same-module global.
   * Absent on an index whose walker never wrote it: the receiver stays untyped.
   */
  moduleValueTypes?: Record<string, RubyTypeRef>;
  /**
   * `FileExtraction.buildConstraint` collected RUN-GLOBAL, keyed by relPath (bd
   * tea-rags-mcp-e6xx). Go's resolver reads it only to break a tie between
   * same-package declarations of one name that ALL carry a build constraint,
   * preferring the one file the default build compiles. A file the run did not
   * walk answers from its persisted pass-1 slice; one with no entry (a row
   * written before the channel was persisted) reads as "unknown" and keeps its
   * twins ambiguous — the pre-channel answer.
   */
  buildConstraintsByFile?: Readonly<Record<string, string>>;
  /**
   * `FileExtraction.typeDeclarations` collected RUN-GLOBAL, keyed by the relPath
   * that declares each list (bd tea-rags-mcp-y99pg.1). Replaced on a re-walk, and
   * hydrated from the pass-1 slice for every file a run did not walk. Absent on
   * a run whose walker never wrote it, which reads exactly as before the channel
   * existed: every declaration of a type counts as the type.
   */
  typeDeclarations?: Readonly<Record<string, readonly TypeDeclarationFact[]>>;
  /**
   * `FileExtraction.rustMacroUseCrates` collected RUN-GLOBAL, keyed by the
   * crate-root relPath that declares each list (bd tea-rags-mcp-s3i8m.4 B2): a
   * bare `m!` in any file of the crate reads its root's list. Replaced on a
   * re-walk, hydrated for unwalked files. Absent ⇒ a bare macro the crate does
   * not declare stays unresolved, as before the channel existed.
   */
  rustMacroUseCratesByFile?: Readonly<Record<string, readonly RustMacroUseCrate[]>>;
  /**
   * `FileExtraction.rustUseImports` collected RUN-GLOBAL, keyed by the Rust
   * file's relPath (bd tea-rags-mcp-s3i8m letCall S4a). Replaced on a re-walk,
   * hydrated for unwalked files. Read to place a type another file's
   * declaration spells (a callee's return, a struct's field) through THAT
   * file's imports (S4b). Absent ⇒ such a type declines, as before.
   */
  rustUseImportsByFile?: Readonly<Record<string, readonly string[]>>;
  /**
   * `FileExtraction.packageDeclaration` collected RUN-GLOBAL, keyed by relPath
   * (bd tea-rags-mcp-d9z2r.2). Read to find the files an import names by package
   * and name. Absent, or without the target file: only the directory answers.
   */
  packageDeclarationsByFile?: Readonly<Record<string, PackageDeclarationFact>>;
  /**
   * Optional per-class Rails association map (`className → accessor →
   * modelType`) propagated from `FileExtraction.associationTypes`. The walker
   * consumes it directly to type compound-receiver chains into `localBindings`;
   * it is also carried on the context for resolvers that want association-aware
   * receiver typing without re-deriving the map.
   */
  associationTypes?: Record<string, Record<string, string>>;
  /**
   * Per-chunk local variable bindings (`varName → typeName`) inferred by
   * the walker from assignments / type annotations within the enclosing
   * function or method body. Set by the provider per-call from the
   * caller chunk's `ChunkExtraction.localBindings`.
   *
   * Resolvers consult this BEFORE the receiver-matches-import path so a
   * locally-typed variable wins over ambiguous short-name resolution.
   * Position-aware (`Record<string, LocalBinding[]>`): read via
   * {@link resolveLocalBindingType} at the call's `startLine`.
   */
  localBindings?: Record<string, LocalBinding[]>;
  /** Parameter bindings introduced by inference for this call context; never persisted. */
  inferredParamBindings?: Readonly<Record<string, LocalBinding>>;
  /**
   * Per-chunk `varName → calledFunctionName` map propagated from
   * `ChunkExtraction.localCallBindings`. Resolvers combine this with
   * `functionReturnTypes` to bind `x := New(); x.method()` to
   * `<New's return type>#method`. Set by the provider per-call from the
   * caller chunk's `localCallBindings`. bd tea-rags-mcp-6g9c. Chunk-wide: Go
   * records its call bindings positionally in `callResultBindings` instead.
   */
  localCallBindings?: Record<string, string>;
  /**
   * Per-chunk `varName → CallResultBinding[]` propagated from
   * `ChunkExtraction.callResultBindings` (bd tea-rags-mcp-z68v9). A resolver
   * folds the recorded callee SPELLING at resolve time — the only layer where a
   * cross-file return type and the callee's MRO are both in scope — and types
   * the local from what that fold yields. Read via
   * {@link nearestCallResultBinding} at the call's `startLine`, so a
   * reassignment shadows an earlier binding for every call below it.
   *
   * Set by the provider per-call from the caller chunk's own extraction; there
   * is no run-global merge, because a local's binding is meaningless outside
   * the body that established it.
   */
  callResultBindings?: Record<string, CallResultBinding[]>;
  /** All per-chunk writes, including untyped writes that invalidate a call result. */
  localAssignmentLines?: Record<string, number[]>;
  /**
   * Per-chunk names the caller's function binds as locals, typed or not,
   * propagated from `ChunkExtraction.assignedLocals` (bd
   * tea-rags-mcp-m99j1.1.57). Membership says the receiver IS a local of the
   * caller's body; whether anything typed it is the other channels' question.
   * Per-chunk like `callResultBindings`, never merged run-global.
   */
  assignedLocals?: readonly string[];
  /**
   * Per-chunk exact-construction lines of `localBindings`, propagated from
   * `ChunkExtraction.constructedLocals` (bd tea-rags-mcp-0qaht.66). The CHA
   * cone reads it: a receiver whose resolved binding is listed has its bound
   * type as its runtime class and is never fanned to overriding subtypes.
   */
  constructedLocals?: ConstructedLocalLines;
  /**
   * Run-global `functionName → declaredReturnTypeName` map propagated from
   * `FileExtraction.functionReturnTypes` (merged across all pass-1 files so
   * a call's return type is available even when the function is declared in
   * another file). Resolvers use it together with `localCallBindings` to
   * resolve `x := New(); x.method()`. The resolver MUST still verify the
   * return type exists as a concrete type symbol before binding — the walker
   * records the declared name verbatim and does no symbol-table check.
   * bd tea-rags-mcp-6g9c.
   */
  functionReturnTypes?: Record<string, string>;
  /**
   * Optional `className → ancestor[]` map propagated from
   * `FileExtraction.classAncestors`. Resolvers walk this list when a
   * receiver-typed method lookup misses on the bound class so inherited
   * methods (`User.find(id).save` where `save` lives on
   * `ApplicationRecord`) still produce edges. First entry = direct
   * superclass; subsequent entries = mixins in declaration order.
   * Plain Record (NOT Map) for NDJSON-spill round-trip.
   */
  classAncestors?: Record<string, readonly string[]>;
  /**
   * FQs declared in COMPACT form (`class A::B::C`) — the intermediate namespaces
   * are not open lexical scopes. Read by `canonicalizeAncestorFq` to skip the
   * nesting prefix-walk for these classes (bd lawlq.3.7). Set (fast membership),
   * built by the provider from `FileExtraction.compactDeclaredClasses`.
   */
  compactDeclaredClasses?: ReadonlySet<string>;
  /**
   * Ruby classes carrying a mixin the walker cannot read (bd
   * tea-rags-mcp-2m83f.48), run-global from `FileExtraction.unresolvedMixinClasses`.
   * Such a class and its descendants may reach any module.
   */
  unresolvedMixinClasses?: ReadonlySet<string>;
  /**
   * Every dependency the project DECLARES in the CALLER file's language's
   * manifests, read once per run and normalized per language — the value a
   * framework vocabulary activates against (Ruby: the root `Gemfile`'s gems;
   * Python: every `pyproject.toml` / `requirements*.txt` under the root). `undefined` means no manifest exists anywhere,
   * which leaves every vocabulary active; an empty set is a manifest declaring
   * nothing, which gates every conditional one off.
   *
   * Threaded to the resolver beside the walk input so a resolver-side vocabulary
   * can gate on the same fact the extraction did (bd tea-rags-mcp-w205u.1,
   * m99j1.1.8).
   */
  declaredDependencies?: ReadonlySet<string>;
  /**
   * Absolute root of the project THIS run is indexing, threaded per run by the
   * codegraph provider exactly like {@link declaredDependencies}. A resolver whose
   * answers depend on project-rooted state reads it here rather than capturing
   * a root when it was constructed: the provider is built once, before any
   * collection is bound, so construction time is strictly too early to know
   * which repository the calls belong to.
   *
   * The TypeScript resolver is the consumer today — `tsconfig.json` (path
   * aliases + `baseUrl`), the on-disk file probe, and the `ts.Program` the
   * typeChecker passes build all hang off this root. Undefined ⇒ the resolver
   * falls back to whatever root it was constructed with, which is what direct
   * construction (scripts, tests running inside the target repo) relies on.
   */
  projectRoot?: string;
  /**
   * Whether a project-relative path is a file, for a reader that resolves
   * against another file set than the one a resolver would probe on disk: a
   * review reads both sides of a change and the tree moves between two reviews,
   * while a resolver keeps its probe for the life of the process. Absent in an
   * index run, where the resolver's own memoized probe answers.
   */
  projectFileExists?: (relPath: RelPath) => boolean;
  /**
   * Optional `className → parentClass` map propagated from
   * `FileExtraction.classExtends`. Resolvers walk this on `super()` /
   * `super.foo()` calls so the edge lands on the PARENT class's method
   * instead of self-looping back to the enclosing class. Single value
   * per class (TS / JS / Java single inheritance); `null` parent means
   * an external library / unresolved class — resolver should return null
   * or a file-only edge rather than fabricating a wrong target.
   * Plain Record (NOT Map) for NDJSON-spill round-trip.
   */
  classExtends?: Record<string, string>;
  /**
   * Optional `className → prepended[]` map propagated from
   * `FileExtraction.classPrependedAncestors`. Ruby `prepend M` overrides
   * the class's own methods: resolvers MUST check prepended ancestors
   * BEFORE the class itself in instance-method dispatch, then fall
   * through to the class, then to regular ancestors. Last prepend wins
   * in MRO so the resolver walks the array in REVERSE order.
   */
  classPrependedAncestors?: Record<string, readonly string[]>;
  /**
   * Run-global Ruby extended-hook mixins (bd tea-rags-mcp-89k7k.35.31), merged
   * from every file's `FileExtraction.extendedHookMixins`. An instance-side
   * ancestry walk that drops a singleton-only `extend M` substitutes what M's
   * `self.extended` hook includes / prepends into the class.
   */
  extendedHookMixins?: Record<string, readonly RubyExtendedHookMixin[]>;
  /**
   * Optional reverse include-by index (bd cai0/2oky5): `fqName → classes that
   * have it as a direct ancestor` (superclass/include/prepend). Derived by the
   * provider from the run-global ancestor maps and injected for pass-2. The Ruby
   * `super` strategy reads `includedBy[M]` to resolve a `super` inside module
   * M's method against each including class's MRO-after-M (consensus). Plain
   * Record for NDJSON-spill parity with the other ancestor maps.
   */
  includedBy?: Record<string, readonly string[]>;
  /**
   * Run-global `templateMethodSymbolId → abstractHookMember` map (bd
   * tea-rags-mcp — DEFECT 2, self-receiver abstract-hook dispatch). Built at the
   * pass-1→pass-2 barrier by `discoverSelfDispatchTemplates`: a method `M` is a
   * self-dispatch template when its body reaches a hook `H` on `self` that `M`'s
   * enclosing type does NOT concretely define but a related concrete type
   * (subclass / includer / prepender / extender) does. The Ruby self-dispatch
   * entry strategy reads it at an entry call `Const.member`: when `member`
   * resolves to a template `M` here, the concrete constant receiver narrows the
   * abstract hook to exactly `Const#H` (entry-anchored, no fan-out). Plain Record
   * for NDJSON-spill parity with the other run-global ancestor maps.
   */
  selfDispatchTemplates?: Record<string, string>;
  /**
   * Run-global list of CLASS-form method symbolIds that self-INSTANTIATE (bd
   * tea-rags-mcp — DEFECT 2 v2, self-instance delegation). Built at the
   * pass-1→pass-2 barrier by `collectSelfInstantiatingClassMethods` from the same
   * `SelfDispatchMethod[]` the template discovery folds over: a class method whose
   * body does `instance = new(*args); instance.member` (the `self.call → new.call`
   * service idiom) has `new` as its only self-hook, so it is NOT itself a
   * template — but it BRIDGES an entry constant to the SAME-named instance
   * template. The entry strategy's v2 branch reads it: at `Const.member` resolving
   * to such a class method, it re-resolves `Const#member` (instance form) and, when
   * THAT is a `selfDispatchTemplates` key, narrows the abstract hook to `Const#H`.
   * Plain array for NDJSON-spill parity with the other run-global maps.
   */
  selfInstantiatingClassMethods?: readonly string[];
  /**
   * Run-global `methodSymbolId → argument template` registry (bd
   * tea-rags-mcp-emazx), built at the pass-1→pass-2 barrier by
   * `collectSelfDispatchArgTemplates`. A method listed here dispatches on self to
   * a hook named `prefix + <argument at position param> + suffix`; the Ruby entry
   * strategy's step 2d reads the call site's literal at that position to compose
   * the hook and narrow `Const.member` to `Const#<hook>`.
   */
  selfDispatchArgTemplates?: Readonly<Record<string, SelfDispatchArgTemplate>>;
  /**
   * Run-global `tableName → DispatchTableDef[]` map propagated from every
   * file's `FileExtraction.dispatchTables` (bd tea-rags-mcp-n0zj). Keyed
   * by table NAME; the value is a LIST because the same name may be
   * declared in more than one file. The resolver disambiguates by the
   * caller's import map (prefers the imported file, falls back to a sole
   * global, else drops). Consumed by `CallResolver.resolveDispatch`.
   */
  dispatchTables?: Record<string, DispatchTableDef[]>;
  /**
   * Run-global `fnSymbolId → invokedParamIndices` map merged across every
   * file's `FileExtraction.callbackParams` (bd tea-rags-mcp-n0zj). The
   * resolver reads it during the bounded inter-procedural join: when a
   * call resolves to a callee `F` listed here and the call passed a
   * dispatch candidate-set at one of `F`'s invoked param positions, `F`
   * fans out to the candidates.
   */
  callbackParams?: Record<string, number[]>;
  /**
   * `FileExtraction.callableArgSources` unioned RUN-GLOBAL —
   * `<relPath>::<callee member>` → the function references that file passes
   * into the callee (P2, bd tea-rags-mcp-m99j1.1.19). Read by the Python
   * resolver for a call carrying `CallRef.calleeParam`. Absent on an index
   * whose walker never wrote it: the call keeps its pre-channel answer.
   */
  callableArgSources?: Record<string, CallableArgSource[]>;
  /**
   * Optional bidirectional hierarchy snapshot (bd tea-rags-mcp-f10y). Built by
   * the provider at the pass-1→pass-2 barrier and injected for pass-2. CHA /
   * STI fan-out reads `getDescendants`; the phased follow-up migrates the
   * forward Records onto `getAncestors`. Sync — no DB access on the resolve path.
   */
  hierarchy?: HierarchyView;
  // ── Ruby type-source propagation engine (Increment 1, Task 1.1) ────────────
  /**
   * Optional per-class instance-variable type map: `fqClassName → ivarName →
   * typeName`. Merged run-global from `FileExtraction.ivarTypes` by the
   * codegraph provider (pass-1 barrier, mirrors `functionReturnTypes`). The
   * ivar name is recorded with the leading `@` (`"@account"`, `"@user"`). The
   * resolver binds `@ivar.method()` calls to `<typeName>#method` for
   * annotated Ruby code. Undefined for languages without ivar annotations and
   * for Ruby files not covered by a type source.
   *
   * Read it through `ivarTypeName` (`ruby/resolver/strategies/type-propagation.ts`), never
   * inline: that helper is the single authority ordering this map ahead of the
   * inference-based {@link CallContext.classFieldTypes}. See
   * {@link FileExtraction.ivarTypes} for why the map is empty today.
   *
   * Plain Record (NOT Map) for NDJSON-spill round-trip.
   */
  ivarTypes?: Record<string, Record<string, string>>;
  /**
   * Run-global `fqMethodKey → RubyTypeRef` map populated by the Ruby
   * type-source propagation engine. The engine writes the RICHER structured
   * return reference here (`{ form: "union", members: […] }`, container types,
   * class vs instance form) while the EXISTING flat `functionReturnTypes` map
   * (a bare type-name string) remains UNTOUCHED for backward compatibility.
   * Resolvers that support `RubyTypeRef` read this map; resolvers that don't
   * fall through to `functionReturnTypes`. The key format is
   * `"ClassName#method"` for instance methods and `"ClassName.method"` for
   * class methods. Undefined when the engine has not run or no annotations
   * were found for this file.
   */
  structuredReturnTypes?: Record<string, RubyTypeRef>;
  /** Owner-keyed Ruby `attribute` casts; excludes body inference and attr_reader facts. */
  attributeCastReturnTypes?: Record<string, RubyTypeRef>;
  /** Owner-keyed Ruby relation single-record reader chains, typed at the read (bd tea-rags-mcp-m99j1.2.4). */
  relationReaderChains?: Record<string, readonly string[]>;
  /**
   * Run-global instantiation set merged from every file's
   * `FileExtraction.instantiatedTypes` (bd tea-rags-mcp-pffv). Built by the
   * provider at the pass-1→pass-2 barrier, mirroring `functionReturnTypes`.
   * `ConeDispatchResolver` reads it to prune the CHA cone via RTA: a cone
   * member survives only when it is `nearestDefiner(U, m)` for some
   * instantiated `U <: T`. Absent / empty ⇒ the cone engine keeps its full
   * pre-pffv fan-out (the gate). Key form matches `HierarchyView` fq names.
   */
  instantiatedTypes?: ReadonlySet<string>;
}

export interface SymbolResolutionTarget {
  targetRelPath: RelPath;
  /** `null` when the resolver can determine the file but not the specific
   *  method (dynamic dispatch). */
  targetSymbolId: SymbolId | null;
}
