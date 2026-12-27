/**
 * The per-file PASS-1 AGGREGATE record — the slice of a `FileExtraction` that
 * pass-2 reads run-globally rather than per file, persisted so a run that does
 * NOT re-walk the file can still absorb it (bd tea-rags-mcp-znxg8).
 *
 * ── Why this exists ──
 * Codegraph resolution reads two kinds of state, and until this record they had
 * different lifetimes:
 *
 *   - the `GlobalSymbolTable`, hydrated from `cg_symbols` when the collection
 *     opens (`codegraph/factory.ts` `initHook`), so DEFINITION lookups see the
 *     whole corpus on every run;
 *   - `CodegraphRunState`'s run-global maps — ancestry, the hierarchy view, the
 *     self-dispatch template registry — assembled ONLY from the files walked in
 *     the current batch (`extraction-sink.ts` `write` → `RunState#absorb`).
 *
 * An incremental run walks the changed files and nothing else, so the second
 * set covers the batch while the first covers the project. The resolver then
 * answers a call site with a complete symbol table and a registry that has a
 * hole exactly where the unchanged files were — and the hole is not silent, it
 * is WRONG: with `KindOfService#call` missing from `selfDispatchTemplates`, the
 * Ruby entry strategy CONTINUEs and the constant strategy's ancestor walk lands
 * every concrete `SomeService.call(...)` on the shared mixin's own method. The
 * field report measured 200 of 200 sampled caller edges of one such hub node
 * degraded that way, from 134 distinct files, while `inProjectEdgeRecall`
 * reported 1.0 — every degraded edge resolved to *a* symbol, just not the right
 * one. Where ancestry was missing too, the edge vanished instead.
 *
 * ── What it holds, and what it deliberately does not ──
 * The ANCESTRY family (`classAncestors` / `classPrependedAncestors` /
 * `classExtends` / `compactDeclaredClasses` / `inheritanceEdges`) and the
 * SELF-DISPATCH family (`selfDispatchMethods`). Those are what the reported
 * defect depends on, they are per-CLASS or per-METHOD-signature rather than per
 * call site, and they are small: a Ruby file declares one or two classes.
 *
 * The type-inference family that `RunState#absorb` also merges run-globally —
 * `ivarTypes`, `dispatchTables`, `callbackParams` — has the SAME batch-scoped
 * lifetime and therefore the same class of incremental divergence, but every
 * one of them measures at exactly ZERO recovered edges (bd tea-rags-mcp-8qyax
 * on a Ruby corpus, bd tea-rags-mcp-4yvms on three Python ones, re-measured by
 * bd tea-rags-mcp-39xca.15 on huginn / octokit.rb / sinatra / graphql-ruby /
 * mastodon / taxdome / flask once the harness absorbed like the sink). They are
 * left unpersisted on the strength of those numbers, not on the per-method size
 * argument that first deferred them — see `structuredReturnTypes` below for how
 * that argument fared. The Ruby parameter family and `instantiatedTypes` were in
 * that list until a re-measurement refuted their zero; see
 * `knownTargetCallArgs` and `instantiatedTypes` below.
 *
 * ── Why the fields are stored verbatim rather than derived back ──
 * `cg_symbols_inheritance` already persists every ancestry fact, so inverting
 * it into the three legacy Records looks like a free fix. It is not: the write
 * direction is lossy in the direction that matters. Ruby's walker flattens
 * superclass AND mixins into `classAncestors`, which `normalizeInheritanceEdges`
 * re-tags per channel (`classExtends` → `super`, `classAncestors` → `include`),
 * so inverting by kind hands back a `classAncestors` with the superclass
 * missing — and the MRO walk that resolves `Create.call` through
 * `Create < KindOfService` is exactly what needs it. Folding `super` back into
 * `classAncestors` would fix Ruby by changing what every TypeScript file's
 * ancestry looks like. Storing what pass-1 actually produced keeps hydration
 * exact and language-neutral.
 *
 * Re-exported verbatim by the `codegraph.ts` barrel.
 */

import type { CallableArgSource } from "./codegraph-dispatch.js";
import type {
  ClassFieldParamLink,
  KnownTargetCallArgs,
  ModuleReexport,
  PackageDeclarationFact,
  RubyExtendedHookMixin,
  RubyInstantiationSite,
  RustMacroUseCrate,
  TypeDeclarationFact,
} from "./codegraph-extraction.js";
import type { InheritanceEdgeDecl, StructuralContractDecl } from "./codegraph-hierarchy.js";
import type { RelPath, SymbolId } from "./codegraph-symbols.js";
import type { RubyTypeRef } from "./language.js";

/**
 * One method's self-reach: the members it invokes on `self`, normalized to bare
 * names. Declared here rather than in the discovery module because it is now
 * PERSISTED — the pass-1→pass-2 barrier folds it into the self-dispatch template
 * registry, and an incremental run reads it back for files it did not walk.
 *
 * Same vocabulary position as {@link InheritanceEdgeDecl}: what the walker
 * DECLARED, before any structural verdict is folded over it.
 */
export interface SelfDispatchMethodDecl {
  /** Ruby body delegation fact, retained across incremental pass-1 hydration. */
  readonly delegatedSelfMember?: string | null;
  /** symbolId of the method, e.g. `KindOfService#call` or `BaseProcessor.process_result`. */
  readonly symbolId: SymbolId;
  /** the enclosing type FQ, e.g. `KindOfService`. */
  readonly enclosingType: string;
  /** members this method invokes on `self` (bare / `self.X` / `self.new.X`), bare-normalized. */
  readonly selfHookCandidates: readonly string[];
  /**
   * The body calls `super` into its OWN member — the override re-enters the
   * ancestor's method on the same `self`, so it reaches whatever hook that
   * ancestor template reaches. Absent (never `false`) otherwise; a row persisted
   * before the field existed reads as absent, i.e. no propagation — under-coverage,
   * never a wrong target.
   */
  readonly superDelegates?: true;
  /**
   * The method dispatches on `self` to a hook whose NAME is composed from one of
   * its own positional parameters (bd tea-rags-mcp-emazx) — directly
   * (`send("can_#{ability}?")`) or by forwarding that parameter, unchanged,
   * through same-file self-shaped hops. Absent when the method composes nothing,
   * or anything about the composition is computed. Persisted with the rest of the
   * record, so an incremental run that did not walk the template's file still
   * narrows entry calls through it.
   */
  readonly argTemplate?: SelfDispatchArgTemplate;
}

/**
 * `prefix + <argument at positional parameter `param`> + suffix` names the hook
 * a {@link SelfDispatchMethodDecl} dispatches to (bd tea-rags-mcp-emazx).
 */
export interface SelfDispatchArgTemplate {
  readonly prefix: string;
  readonly suffix: string;
  /** Index into the carrying method's leading required positional parameters. */
  readonly param: number;
  /**
   * The hop chain below the carrying method, outermost first, ending at the
   * method that performs the `send` — empty when the carrier sends itself. An
   * entry call narrows only while every hop still resolves, on the concrete
   * receiver, to the symbol recorded here: a subclass overriding a hop breaks
   * the chain.
   */
  readonly via: readonly SymbolId[];
}

/**
 * One file's persisted pass-1 aggregate slice. Every field is optional and
 * absent-when-empty, so a file that declares no class and no self-dispatching
 * method round-trips as an (almost) empty record rather than a bag of `{}`s.
 *
 * `language` rides along because hydration must not disturb the per-language
 * run statistics: a hydrated file was NOT extracted by this run, and nothing
 * that counts extractions may see it. It is carried for diagnosis and for a
 * future language-scoped hydration, not to be counted.
 */
export interface CodegraphPass1FileAggregates {
  relPath: RelPath;
  language: string;
  classAncestors?: Record<string, readonly string[]>;
  classPrependedAncestors?: Record<string, readonly string[]>;
  classExtends?: Record<string, string>;
  compactDeclaredClasses?: readonly string[];
  inheritanceEdges?: readonly InheritanceEdgeDecl[];
  selfDispatchMethods?: readonly SelfDispatchMethodDecl[];
  /**
   * The two RETURN-TYPE channels, added by bd tea-rags-mcp-8qyax after the
   * measurement that this docblock previously used to justify excluding them.
   *
   * `structuredReturnTypes` keys `"<fqClass>#method"`, `functionReturnTypes`
   * keys a bare function name. Both are read by pass-2 to type a chained
   * receiver (`repo.fetch.render`), and without them an incremental run does
   * not merely miss the edge — it fans out over every class declaring the
   * member, so a pinned edge becomes a cone carrying phantom targets.
   *
   * Measured offline on taxdome with
   * `scripts/spikes/incremental-runglobal-delta.ts` (9945 attempted calls,
   * 250 files): an incremental run loses 168 edges, and handing it these two
   * recovers 131 — `structuredReturnTypes` 111, `functionReturnTypes` 20,
   * additive. Every OTHER type-inference family recovers exactly ZERO:
   * `instantiatedTypes`, `dispatchTables` + `callbackParams`, and the whole
   * param family (`paramNames`, `paramTypes`, `classFieldParamLinks`,
   * `derivedClassFieldTypes`). Those stayed batch-scoped, deliberately — the
   * param family only until bd 39xca.15 found that zero to be a harness artefact.
   *
   * The size objection that deferred them did not survive contact either: on
   * the same corpus `structuredReturnTypes` holds 6518 entries and
   * `functionReturnTypes` 2597, against the 11099 per-class ancestry keys this
   * slice ALREADY carries — the per-method map is the smaller one, because most
   * methods carry no return fact.
   *
   * `ivarTypes` is NOT here and is NOT cleared: taxdome's map is empty (no type
   * source emits `kind:"ivar"` there, bd tea-rags-mcp-wr7ku), so the corpus
   * cannot see it either way. Re-run the harness's `--ablate ivar` on a corpus
   * with ivar annotations before concluding anything about it.
   */
  structuredReturnTypes?: Record<string, RubyTypeRef>;
  /** Ruby casts retain their provenance across incremental hydration. */
  attributeCastReturnTypes?: Record<string, RubyTypeRef>;
  /** Ruby relation single-record reader chains, hydrated like the casts. */
  relationReaderChains?: Record<string, readonly string[]>;
  functionReturnTypes?: Record<string, string>;
  /**
   * The two PYTHON run-global channels, added by bd tea-rags-mcp-4yvms.
   *
   * `classFieldTypesByClassKey` keys `"<relPath>::<dotted class FQ>"` and feeds
   * Python's MRO field fold, so a subclass sees a base class's fields from
   * ANOTHER file (bd f0xaa) — cross-file by construction, therefore invisible to
   * a batch that walked only the subclass. `moduleReexports` is the file's `from`
   * statements verbatim, and the import mapper walks it to answer "which file
   * DECLARES this name" past a package `__init__.py` that only re-exports it (bd
   * xpl83.3) — a question asked about a package the CALLER does not own, so the
   * file holding the answer is one an incremental run has no reason to have
   * walked.
   *
   * Measured offline on three Python corpora with
   * `scripts/spikes/incremental-runglobal-delta.ts`, 4 batches x 40 files,
   * comparing CALL-EDGE SETS rather than counts:
   *
   *   netbox  1038 files, 7255 attempted, 1224 edges — 12 lost unablated;
   *           `--ablate cft` 9, `--ablate reexp` 0, both 12
   *   polar   1339 files, 9310 attempted, 2518 edges — 121 lost, 2 phantom,
   *           1 retargeted; `--ablate reexp` 118, `--ablate cft` 0, both 121
   *   ugnest   258 files, 2842 attempted,  435 edges — 0 either way
   *
   * They are persisted TOGETHER because neither alone recovers what the pair
   * does, and the reason is a real dependency rather than a measurement
   * artefact: the field fold addresses a class through
   * `pythonReceiverClassKey`, which resolves the receiver THROUGH the import
   * mapper, so a field lookup can only land once the re-export walk has named
   * the declaring file. Hence netbox 9 + 0 < 12 and polar 0 + 118 < 121 — the
   * remaining 3 on each corpus need both maps in scope at once. Every OTHER
   * family still measures exactly zero on all three corpora, ablated one at a
   * time (`ivar`, `rta`, `dispatch`, `params`, and — now that they are persisted
   * — `sret` / `fret` / `types`).
   *
   * Cost, against the per-class ancestry keys the slice already carries:
   * `classFieldTypesByClassKey` 1263 keys / 3384 fields on netbox (4218
   * ancestry keys), 2867 / 13294 on polar (3034), 35 / 98 on ugnest (258);
   * `moduleReexports` 933 files / 7589 entries on netbox, 1191 / 18400 on
   * polar, 226 / 1281 on ugnest. polar is where this is expensive — its
   * re-export entries outnumber its ancestry keys six to one — and 121 of 2518
   * edges (4.8%) is what buys it.
   *
   * `moduleReexports` merges at a different grain from every other channel here,
   * and deliberately: it is keyed by the DECLARING relPath and REPLACED on a
   * re-walk, because the list is the whole truth about one file's `from`
   * statements and accumulating would resurrect a statement the file has since
   * deleted. So hydration skips walked files (as every channel does) and its
   * batch-wins guard keys on relPath rather than on an exported name.
   */
  classFieldTypesByClassKey?: Record<string, Record<string, string>>;
  moduleReexports?: readonly ModuleReexport[];
  /**
   * Ruby `self.table_name` overrides, `class FQ → table` (bd tea-rags-mcp-39xca.9).
   * The schema-column pre-pass reads them at the barrier to map `db/schema.rb`
   * tables onto models.
   *
   * Measured offline on taxdome with `scripts/spikes/incremental-runglobal-delta.ts`
   * (9372 files, 342 override classes). With every file walked except the 342
   * that declare an override, the incremental run lost 1182 of 3351
   * column-accessor edges across 71 models, and 796 of those calls went to a
   * different target. `--ablate schema` brought the loss to 0. Most of the loss
   * is not on the override models themselves: once `TaxPreparation::Juno::Client`
   * loses its override it joins `Client`'s inflection bucket, the `clients`
   * table becomes ambiguous, and `Client` loses 562 edges.
   *
   * Cost: 342 entries, each riding on a row the model's `classAncestors` already
   * earns. Persisted LAST, so rows without an override keep their bytes.
   */
  classSchemaTables?: Record<string, string>;
  /**
   * The file's own `//go:build` expression, verbatim (`FileExtraction.buildConstraint`,
   * bd tea-rags-mcp-e6xx) — Go's tie-breaker between build-tag twins, read
   * run-global as `CallContext.buildConstraintsByFile`.
   *
   * Persisted because the twins and their callers are different files. Editing
   * gin's `binding/json.go` walks the caller alone; the twins `binding.go` /
   * `binding_nomsgpack.go` are not re-read, so without their row both read as
   * "unknown", `validate(obj)` stays ambiguous and the edge disappears until the
   * next full run — 13 edges on gin (11 bare `validate`, 2 `binding.Default`)
   * that a full run has and an incremental one did not. It is the file's WHOLE
   * truth about one line, so it is a string, not a map: a re-walk replaces it.
   *
   * Cost: one short string on the rows of Go files that carry a constraint; a
   * JSON key on the existing `aggregates_json` column, so no schema change.
   * Persisted LAST, so every other row keeps its bytes.
   */
  buildConstraint?: string;
  /**
   * The file's type declarations (`FileExtraction.typeDeclarations`, bd
   * tea-rags-mcp-y99pg.1) — which files DECLARE a type and which only re-open it.
   *
   * Persisted because the question is asked about files the caller does not
   * own: `World()` in `Example.swift` needs to know `World.swift` holds the
   * declaration and `World+DSL.swift` only an extension, and an incremental run
   * that walked the caller alone has read neither. Like `moduleReexports` it is
   * the file's WHOLE truth about its declarations, so a re-walk replaces it.
   *
   * Cost: one short entry per type declaration on the rows of files that carry
   * one; a JSON key on the existing `aggregates_json` column, so no schema
   * change. Persisted LAST, so every other row keeps its bytes.
   */
  typeDeclarations?: readonly TypeDeclarationFact[];
  /**
   * The Ruby interprocedural PARAMETER family (bd tea-rags-mcp-bvalc), persisted
   * by bd tea-rags-mcp-39xca.15. The barrier folds these four raw channels into
   * `paramTypes` / `derivedClassFieldTypes`, and each lives in a DIFFERENT file
   * from the one it types: the argument types at the CALLER's call site
   * (`knownTargetCallArgs`), the positional parameter names of the CALLEE
   * (`methodParamNames`, fold coordinate → names, from `ChunkExtraction.paramNames`
   * under `paramCoordinate ?? symbolId`),
   * the `@ivar = <param>` links and the `"fqClass|@ivar"` coordinates a walker
   * typed on its own (`classFieldParamLinks` / `typedClassFields`, the class's
   * files — several for a reopened class; the latter derived from
   * `FileExtraction.classFieldTypes`).
   *
   * The 8qyax "zero" that kept them batch-scoped was measured by a harness that
   * absorbed walked files without their inheritance rows. Re-measured with
   * `scripts/spikes/incremental-runglobal-delta.ts` (windows 4x40) after that
   * fix, the family is the WHOLE incremental residue on the Ruby corpora:
   * huginn 1 lost / 1 phantom / 3 retargeted (a caller-typed `@agent` degrading
   * from a pinned edge to dynamic fan-outs) and octokit.rb 2 phantom (a
   * disagreeing call site's veto lost, so the convention tier typed `gist` as
   * `Octokit::Gist`); `--ablate rawparams` brings both to 0. Persisted RAW rather
   * than as the folded result because the fold's veto and its typed-field gate
   * are decided over the whole run's records, which no one file's row can carry.
   *
   * Cost, dominated by `methodParamNames` (one entry per Ruby method with a
   * positional parameter — the only per-METHOD channel here): huginn 151 → 175
   * rows, 72 KB → 110 KB of `aggregates_json`, 521 names against 184 ancestry
   * keys; octokit.rb 76 → 80 rows, 78 KB → 123 KB, 543 names against 46. Kept
   * whole rather than narrowed to the coordinates today's walker names as
   * targets (`#initialize` / class methods), so the slice cannot drift from
   * what `absorb` feeds the fold.
   *
   * Rows of the family's languages only (`paramFamilyFieldChannelOf`, bd
   * tea-rags-mcp-m99j1.1.17); `typedClassFields` stays per-file-channel only.
   * Persisted LAST, so every other row keeps its bytes.
   */
  knownTargetCallArgs?: readonly KnownTargetCallArgs[];
  methodParamNames?: Record<SymbolId, readonly string[]>;
  classFieldParamLinks?: Record<string, Record<string, ClassFieldParamLink>>;
  typedClassFields?: readonly string[];
  /**
   * The file's structural contracts verbatim (bd tea-rags-mcp-39xca.14). The
   * barrier derives `structural` hierarchy rows from EVERY contract of the
   * family against the project-wide symbol table, so an incremental run that
   * did not walk the interface's file still needs its declaration. Keyed by the
   * declaring relPath and replaced on a re-walk, like `typeDeclarations`.
   * Persisted after the Ruby parameter family, so older rows keep their bytes.
   */
  structuralContracts?: readonly StructuralContractDecl[];
  /**
   * Module-scope values, `<relPath>::<name>` → type (P4, bd
   * tea-rags-mcp-m99j1.1.15). Hydrated: an unwalked declaring file must still
   * type `from pkg import singleton` in a walked caller.
   */
  moduleValueTypes?: Record<string, RubyTypeRef>;
  /**
   * Function references passed into parameters, `<relPath>::<callee member>` →
   * sites (P2, bd tea-rags-mcp-m99j1.1.19). Hydrated: an unwalked file that
   * decorates a view with `@csrf_exempt` still feeds `view_func(...)` in a
   * walked `csrf_exempt`.
   */
  callableArgSources?: Record<string, CallableArgSource[]>;
  /**
   * The fq constants this file instantiates — the RTA set (bd tea-rags-mcp-pffv)
   * the cone engine prunes CHA cones against, persisted by bd
   * tea-rags-mcp-39xca.15. Cross-file by construction: the `System.new` that
   * keeps `System#id` in a cone is rarely in the caller's file. Batch-scoped, a
   * prune whose walked files named no cone member came back empty and kept the
   * whole cone — taxdome, random 5% seed 1: a phantom `Guest#id` beside
   * `System#id`, recovered by `--ablate rta` alone. Union-merged at hydration;
   * a re-walked file's row is skipped, so an instantiation it dropped is gone.
   * Persisted LAST, so every other row keeps its bytes.
   */
  instantiatedTypes?: readonly string[];
  /**
   * Ruby extended-hook mixins (bd tea-rags-mcp-89k7k.35.31), as
   * `FileExtraction.extendedHookMixins`. Cross-file by construction: the
   * `extend HasArguments` an instance lookup filters sits in another file than
   * the hook that includes `ArgumentObjectLoader`. Union-merged at hydration;
   * a re-walked file's row is skipped. Persisted LAST, so every other row
   * keeps its bytes.
   */
  extendedHookMixins?: Record<string, readonly RubyExtendedHookMixin[]>;
  /**
   * Ruby instantiation sites (bd tea-rags-mcp-0qaht.65), as
   * `FileExtraction.rubyInstantiationSites`. Persisted UNRESOLVED, because the
   * class a site names depends on what the whole run declares: the barrier
   * resolves walked and hydrated sites alike at every seal, so a declaration
   * another file adds moves the answer on an incremental run too. Union-merged
   * at hydration; a re-walked file's row is skipped. Persisted LAST, so every
   * other row keeps its bytes.
   */
  rubyInstantiationSites?: readonly RubyInstantiationSite[];
  /**
   * Ruby classes carrying a mixin the walker cannot read (bd
   * tea-rags-mcp-2m83f.48), as `FileExtraction.unresolvedMixinClasses`. Union-
   * merged at hydration. Persisted LAST, so every other row keeps its bytes.
   */
  unresolvedMixinClasses?: readonly string[];
  /**
   * A Rust crate root's `#[macro_use] extern crate` list (bd
   * tea-rags-mcp-s3i8m.4 B2), as `FileExtraction.rustMacroUseCrates`. Persisted
   * because the crate root and the file invoking a bare `m!` are different
   * files: an incremental run that walks a submodule alone still needs the
   * root's list. The file's WHOLE truth, so a re-walk replaces it. Persisted
   * LAST, so every other row keeps its bytes.
   */
  rustMacroUseCrates?: readonly RustMacroUseCrate[];
  /**
   * A Rust file's `use` import texts (bd tea-rags-mcp-s3i8m letCall S4a), as
   * `FileExtraction.rustUseImports`. Persisted because a file walked in an
   * earlier run still supplies its use set to a later one. The file's WHOLE
   * truth, so a re-walk replaces it. Persisted LAST, so every other row keeps
   * its bytes.
   */
  rustUseImports?: readonly string[];
  /**
   * The package of a Java or Kotlin file and its package-level names (bd
   * tea-rags-mcp-d9z2r.2), as `FileExtraction.packageDeclaration`. Persisted
   * because an import is written in another file than the declaration it names.
   * The file's WHOLE truth, so a re-walk replaces it. Persisted LAST, so every
   * other row keeps its bytes.
   */
  packageDeclaration?: PackageDeclarationFact;
}
