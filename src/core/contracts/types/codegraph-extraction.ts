/**
 * Codegraph extraction contracts — everything a language walker emits for one
 * source file, and the sink that receives it. `FileExtraction` is the whole
 * per-file payload (imports, chunks, and the optional per-language type /
 * inheritance / dispatch side-maps); `ChunkExtraction` and `CallRef` are its
 * per-symbol and per-call-site grain.
 *
 * Every optional map here is a plain `Record` / array rather than a `Map` or
 * `Set` — the payload round-trips through the codegraph NDJSON spill, where a
 * `Map` serialises to `{}` and loses every entry. Re-exported verbatim by the
 * `codegraph.ts` barrel.
 */

import type { CallableArgSource, DispatchRef, DispatchTable } from "./codegraph-dispatch.js";
import type { InheritanceEdgeDecl, StructuralContractDecl } from "./codegraph-hierarchy.js";
import type { CallResultBinding, ConstructedLocalLines, LocalBinding } from "./codegraph-local-binding.js";
import type { AritySignature, KwargSignature, RelPath, SymbolDefinitionKind, SymbolId } from "./codegraph-symbols.js";
import type { RubyTypeRef, TypeRef } from "./language.js";

/**
 * Per-file extraction emitted by the TypeScript walker (and, in slice 3,
 * by other-language walkers) for graph construction. The walker calls
 * `ExtractionSink.write(extraction)` once per file after chunking
 * completes for that file.
 */
export interface FileExtraction {
  relPath: RelPath;
  language: string;
  imports: ImportRef[];
  /**
   * Imports that bring in types only and load nothing at runtime
   * (bd tea-rags-mcp-r8hme.12) — TypeScript's statement-level `import type` /
   * `export type … from`. Kept OUT of {@link FileExtraction.imports}: nothing
   * that reads the runtime import list (receiver binding, dispatch gates) may
   * see them. Resolved through the same import→file path into
   * `GraphEdges.typeOnlyFileEdges` — which, since bd tea-rags-mcp-89k7k.31, is
   * also mirrored into `GraphEdges.fileEdges` at callWeight 0 so the file
   * graph counts the compile-time dependency — and read by the
   * structure-vs-history judgement from its own table. Absent when the file
   * has none.
   */
  typeOnlyImports?: ImportRef[];
  chunks: ChunkExtraction[];
  /** Lexical scope chain at file top level — usually `[]` for TS, may be
   *  e.g. `["module Acme"]` for Ruby (slice 3). */
  fileScope: string[];
  /**
   * Optional per-class field-type map: `className → fieldName → typeName`.
   * Populated by walkers for languages with static field-type annotations
   * (TS, Java) so resolvers can resolve `this.field.method()` cross-class
   * calls to `<typeName>#<method>` / `<typeName>.<method>`. Languages
   * without type annotations (Ruby, Python untyped) leave this undefined
   * or empty — resolver falls through to short-name lookup.
   */
  classFieldTypes?: Record<string, Record<string, string>>;
  /**
   * The same `fieldName → typeName` facts as {@link FileExtraction.classFieldTypes},
   * addressed by the RUN-GLOBAL class key `<relPath>::<dotted class FQ>` rather
   * than by the class's short name (bd tea-rags-mcp-f0xaa).
   *
   * Two properties `classFieldTypes` cannot have. A short name is ambiguous
   * run-global — two `Base` classes in two files conflate — so that channel can
   * only ever be read per-file, and a base class declared elsewhere is therefore
   * invisible to a subclass. This key is the one `classAncestors` uses, so a
   * linearized ancestor key looks the fields up directly: polar's
   * `SyncServiceBase.__init__` assigns `self.client` once and 60-odd subclasses
   * in other files call it.
   *
   * Populated by the Python walker and its annotation facet pass. Languages that
   * have not pulled on the cross-file read leave it undefined and keep reading
   * the short-name channel. Plain Record for NDJSON round-trip.
   */
  classFieldTypesByClassKey?: Record<string, Record<string, string>>;
  /**
   * Module-scope VALUES, keyed `<relPath>::<name>` → what the value holds (P4,
   * bd tea-rags-mcp-m99j1.1.15). `apps = Apps()` at module scope in
   * `django/apps/registry.py` is `{ "django/apps/registry.py::apps": Apps }`;
   * a caller that imports `apps`, or a function of the same module reading it
   * as a global, types its receiver from here. Merged run-global (keys name
   * their declaring file, so files never collide). Populated by the Python
   * annotation facet pass only. Plain Record for NDJSON round-trip.
   */
  moduleValueTypes?: Record<string, RubyTypeRef>;
  /**
   * A field assigned from a CALL, as `<relPath>::<dotted class FQ> → field →
   * callee SPELLING` (bd tea-rags-mcp-w205u, E4.6c).
   *
   * The sibling of {@link FileExtraction.classFieldTypesByClassKey} for the
   * shape a walker cannot type at all. `self.payment_repo =
   * PaymentRepository.from_session(session)` names no class: what the field
   * holds is whatever that callee RETURNS, and only the resolver — which has
   * every file's `structuredReturnTypes` — can say. So the walker records the
   * spelling verbatim (`PaymentRepository.from_session`, `get_geo_provider`,
   * `self._init_transport`, arguments stripped) and the resolver folds it ONE
   * level. `callResultBindings` already does exactly this for a
   * single-IDENTIFIER target; a `self.<field>` target had no channel.
   *
   * Class-key addressed and NOT also short-name addressed: the own-class read
   * goes through the same key (the caller's own class is declared in the
   * caller's file), and the MRO walk needs the qualified form anyway.
   *
   * A field this file also TYPES is absent here — the type is the better answer
   * — and a field two methods assign from DIFFERENT callees is dropped rather
   * than resolved last-write-wins, because a conflict is not a fact.
   *
   * Plain Record for NDJSON round-trip; absent when the file has none.
   */
  classFieldCallResults?: Record<string, Record<string, string>>;
  /**
   * Optional per-class Rails association map: `className → accessorName →
   * modelType`. Populated by the Ruby walker from class-body association macros
   * (`belongs_to`/`has_one`/`has_many`/`has_and_belongs_to_many`); the accessor
   * name is the macro's first symbol verbatim (`:user` → `user`,
   * `:agents` → `agents`) and the model type is the associated constant —
   * honouring an explicit `class_name:` override (`belongs_to :author,
   * class_name: "User"` → `User`, NOT `Author`). Drives compound-receiver
   * chain typing: `event.user.agents` binds each prefix left-to-right
   * (`event.user` → User, `event.user.agents` → Agent) so the existing
   * local-type strategy resolves the deepest call exactly. Languages without
   * Rails-style associations leave this undefined.
   *
   * Plain Record (NOT Map) so the value round-trips through the NDJSON spill.
   */
  associationTypes?: Record<string, Record<string, string>>;
  /** Winning explicit Ruby class_name literals: reader coordinate -> declaring owner; projected into persisted return references. */
  associationDeclarationScopes?: Record<string, string>;
  /**
   * Optional per-class superclass + mixin map: `className → ancestor[]`.
   * Walkers populate this when the source declares an explicit inheritance
   * chain (`class Foo < Bar` in Ruby) or module mixin (`include Mod`).
   * The first entry is the direct superclass; subsequent entries are
   * mixins in declaration order. Resolvers walk this list when a
   * receiver-typed method lookup misses on the bound class, so inherited
   * AR methods like `User.find(id).save` find their target via
   * `User → ApplicationRecord → ActiveRecord::Base`. Languages without
   * explicit inheritance markers leave this undefined.
   *
   * Plain Record (NOT Map) so the value round-trips through the NDJSON
   * spill: `Map` serialises to `{}` and loses every entry.
   */
  classAncestors?: Record<string, readonly string[]>;
  /**
   * FQs declared in COMPACT form (`class A::B::C`), whose intermediate
   * namespaces are NOT open lexical scopes. Consumed by the Ruby ancestor-FQ
   * canonicalization so a compact class's raw ancestor is not prefix-walked
   * through a namespace it never opened (bd lawlq.3.7). Array (not Set) for
   * NDJSON-spill round-trip.
   */
  compactDeclaredClasses?: readonly string[];
  /**
   * Ruby classes / modules carrying a mixin whose module the walker cannot read
   * — `include some_var`, an `include` inside a block it cannot attribute
   * (bd tea-rags-mcp-2m83f.48). Such a class, and everything that inherits or
   * mixes it in, may reach any module. Array for NDJSON-spill round-trip.
   */
  unresolvedMixinClasses?: readonly string[];
  /**
   * Explicit ORM table overrides declared in a class body, keyed by class FQ
   * (`Firm` → `companies` for `self.table_name = "companies"`). Consumed by the
   * project-scope schema-column pre-pass at the pass-1→pass-2 barrier: an
   * explicit declaration always beats the table→model inflection guess, and a
   * table a declaration claims can never be inflected onto a namesake model
   * (bd tea-rags-mcp-8l5fo). Populated by the Ruby walker; languages with no
   * such convention leave it undefined.
   *
   * Plain Record (NOT Map) so the value round-trips through the NDJSON spill.
   */
  classSchemaTables?: Record<string, string>;
  /**
   * Optional per-class superclass map for languages with single inheritance
   * via an `extends` clause (TypeScript / JavaScript / Java). Keyed by the
   * fully-qualified class name (`Outer.Inner` for nested classes); value is
   * the parent class as written at the call site, qualifying segments kept
   * intact (`A.B.C` stays `A.B.C`). Resolvers walk this to route `super()`
   * / `super.foo()` calls to the parent class's method — without it, the
   * super branch self-loops to the enclosing class's own method.
   *
   * Differs from `classAncestors` in two ways:
   *   1. Single value per class (TS/JS/Java have one extends parent), not
   *      a list of mixin ancestors.
   *   2. `implements` clauses and TS interface heritage do NOT populate
   *      this map — those are type-only and carry no runtime dispatch.
   *
   * "Extends" here is always the SUPERCLASS. Ruby's `extend Mod` is a
   * class-method mixin that happens to share the word: it belongs in
   * `classAncestors` / an `inheritanceEdges` entry with `kind: "extend"`, and a
   * walker that files it here fabricates a superclass every `super` resolution
   * then trusts.
   *
   * Plain Record (NOT Map) so the value round-trips through the NDJSON
   * spill in the codegraph provider — Map serialises to `{}` and loses
   * every entry.
   */
  classExtends?: Record<string, string>;
  /**
   * Optional per-class `prepend Module` list: `className → prepended[]`.
   * Ruby's `prepend M` inserts M BEFORE the class itself in the method
   * resolution order — `M#foo` wins over the class's own `def foo`. The
   * walker collects every `prepend ModuleName` call at class body level
   * here so the resolver walks prepended modules BEFORE the class's own
   * method table. Later `prepend` calls take priority in MRO, so the
   * walker emits them in source-declaration order and the resolver
   * iterates the array in REVERSE when checking inheritance.
   *
   * Same plain-Record discipline as `classAncestors` for NDJSON round-trip.
   */
  classPrependedAncestors?: Record<string, readonly string[]>;
  /**
   * Ruby `def self.extended(base)` hooks that mix modules into `base` (bd
   * tea-rags-mcp-89k7k.35.31): `module FQ → the base.include / base.prepend
   * calls its hook makes`, in source order. `extend M` puts M on the singleton
   * class only, but Ruby then runs `M.extended(klass)`, so what the hook
   * includes lands on the INSTANCE ancestry — the resolver substitutes it where
   * an instance lookup drops the singleton-only M. Each module is canonicalized
   * against the hook module's lexical nesting when this file declares it, and
   * kept as written otherwise. Plain Record for NDJSON round-trip.
   */
  extendedHookMixins?: Record<string, readonly RubyExtendedHookMixin[]>;
  /**
   * Optional `functionName → declaredReturnTypeName` map for languages with
   * static return-type declarations (Go). Lets a resolver bind a variable
   * assigned from a function call (`x := New()`) to that function's DECLARED
   * return type so `x.method()` resolves to `<ReturnType>#method` — even when
   * the function is declared in a different file (the map is merged run-global
   * by the codegraph provider in pass-1, mirroring `classExtends`).
   *
   * Recorded by the walker ONLY for single-return signatures whose return is
   * a concrete named type (bare `type_identifier`, `*Type` pointer unwrapped,
   * or the bare last segment of `pkg.Type`). Multi-return signatures
   * (`func New() (*Engine, error)`) and untyped returns are OMITTED — guessing
   * which return feeds the variable reintroduces the m46z false positives.
   * The resolver applies the final safety gate (return type must exist as a
   * struct/type symbol in the table). bd tea-rags-mcp-6g9c.
   *
   * Plain Record (NOT Map) so the value round-trips through the NDJSON spill.
   * Languages without static return types leave this undefined.
   */
  functionReturnTypes?: Record<string, string>;
  /**
   * Optional `tableName → DispatchTable` map for const lookup-table
   * dispatch (bd tea-rags-mcp-n0zj). Populated by walkers that recognise
   * module-level `const NAME = { … }` whose values are object literals
   * (S1) or plain identifiers (S2). The provider merges these run-global
   * (keyed by name + defining relpath) so the resolver can fan a
   * `TABLE[key].field(...)` call out to every candidate function. Plain
   * Record (NOT Map) for NDJSON-spill round-trip. Languages whose walkers
   * don't emit dispatch tables leave this undefined.
   */
  dispatchTables?: Record<string, DispatchTable>;
  /**
   * Optional `fnSymbolId → invokedParamIndices` map for the bounded
   * single-hop inter-procedural join (bd tea-rags-mcp-n0zj). For each
   * in-file function / method, lists the parameter positions invoked as
   * `param(...)` inside its body ("callback params"). The resolver joins
   * this with a call site's `CallRef.dispatchArgs`: when a dispatch
   * candidate-set is passed at a callback-param position, the CALLEE fans
   * out to the candidates. Enables `collectSymbols(tree, langConfig.nameOf)`
   * → `collectSymbols → {tsNameOf, rbNameOf, …}` edges. Plain Record for
   * NDJSON-spill round-trip; undefined when no params are invoked.
   */
  callbackParams?: Record<string, number[]>;
  /**
   * Sites that pass a function reference into a parameter, keyed
   * `<relPath>::<callee member>` (P2, bd tea-rags-mcp-m99j1.1.19). A decorator
   * `@d def f` counts as the call `d(f)`. Joined run-global with a call's
   * {@link CallRef.calleeParam}: the functions passed into a def's parameter are
   * what the def's `param(...)` invokes. Keys name the passing file, so files
   * never collide. Populated by the Python walker only. Plain Record for
   * NDJSON round-trip; undefined when the file passes none.
   */
  callableArgSources?: Record<string, CallableArgSource[]>;
  /**
   * Optional unified inheritance edge list (bd tea-rags-mcp-f10y). New capture
   * surface superseding the per-kind classAncestors/classExtends/
   * classPrependedAncestors Records (which stay for the phased resolver-forward
   * path). TS walkers emit `implements` / interface-extends here — those have no
   * legacy Record. The normalizer reads BOTH this field and the legacy Records.
   * Plain array for NDJSON-spill round-trip.
   */
  inheritanceEdges?: InheritanceEdgeDecl[];
  /**
   * Optional structural contracts the file declares (bd tea-rags-mcp-39xca.14):
   * TypeScript interfaces and object type aliases, Python `Protocol` classes.
   * The pass-1→pass-2 barrier matches them against the symbol table's owners
   * and adds a derived `structural` hierarchy row for every owner that conforms
   * without declaring it, so the CHA cone reaches it. Undefined for a file
   * declaring none and for languages without structural types.
   */
  structuralContracts?: StructuralContractDecl[];
  /**
   * Optional per-class instance-variable type map: `fqClassName → ivarName →
   * typeName`, built from DECLARED ivar types — `RubyTypeFact` entries of
   * `kind:"ivar"` (YARD / Sorbet / RBS). The ivar name is recorded with the
   * leading `@` (`"@account"`, `"@user"`). Lets the resolver bind
   * `@ivar.method()` calls to `<typeName>#method`. Mirror of
   * `CallContext.ivarTypes`; persisted via the NDJSON spill.
   *
   * **Empty today (bd tea-rags-mcp-wr7ku).** No inline type source emits
   * `kind:"ivar"` yet — YARD carries ivar types on `attr_*` readers, not on the
   * ivar itself — so this stays undefined until a sidecar source (Sorbet
   * `T.let` / RBS `@x: Foo`) lands. Ruby's live ivar channel is
   * {@link FileExtraction.classFieldTypes}, filled by AST inference over
   * `@x = Const.new`. The two are NOT mirrors of each other: one carries
   * declarations, the other inference, and `ivarTypes` outranks
   * `classFieldTypes` at every reader precisely because of that.
   *
   * Plain Record (NOT Map) for NDJSON-spill round-trip. Undefined for languages
   * without ivar annotations.
   */
  ivarTypes?: Record<string, Record<string, string>>;
  /**
   * Optional `"<fqClass>#<method>" → RubyTypeRef` map of structured method return
   * types. Populated by the Ruby type-source propagation engine (Increment 1,
   * Task 1.1) from YARD / Sorbet / RBS annotations and AST inference. The key
   * format is `"ClassName#method"` for instance methods and `"ClassName.method"`
   * for class methods (the codegraph fqMethodKey convention). Lets the resolver
   * thread `recv.method().member` chains to the precise structured return ref
   * (union / container preserved) for annotated Ruby code. Mirror of
   * `CallContext.structuredReturnTypes`; persisted via the NDJSON spill.
   *
   * Plain Record (NOT Map) for NDJSON-spill round-trip. Undefined for languages
   * without structured return annotations.
   */
  structuredReturnTypes?: Record<string, RubyTypeRef>;
  /** Ruby `attribute` declaration returns only, keyed by their declaring owner. */
  attributeCastReturnTypes?: Record<string, RubyTypeRef>;
  /**
   * Ruby instance defs whose tail reads one record off a receiverless reader
   * through relation hops, keyed `"<fqClass>#<method>"` → the member chain
   * (`["posts", "visible", "first"]`). The resolver types the chain; absent
   * when the file declares none (bd tea-rags-mcp-m99j1.2.4).
   */
  relationReaderChains?: Record<string, readonly string[]>;
  /**
   * Optional program-wide instantiation set for RTA cone pruning (bd
   * tea-rags-mcp-pffv): the fully-qualified constants this file instantiates
   * via `Klass.new` or a factory/finder in `RUBY_INSTANCE_RETURNING`
   * (`User.find`, `Account.create!`, `Const.where(...).first`). The provider
   * merges these run-global (pass-1 barrier, mirroring `functionReturnTypes`)
   * so `ConeDispatchResolver` can prune a CHA cone to the subtypes that are the
   * nearest definer of `m` for some INSTANTIATED type — cutting false fan-out.
   *
   * Plain array (NOT Set) so the value round-trips through the NDJSON spill.
   * Undefined for languages whose walkers don't collect instantiation sites.
   * Ruby publishes {@link rubyInstantiationSites} instead.
   */
  instantiatedTypes?: string[];
  /**
   * Ruby's instantiation sites, unresolved (bd tea-rags-mcp-0qaht.65). A Ruby
   * constant names a class only through lexical lookup against what the
   * project DECLARES, which a per-file walk cannot see — pre-qualifying by
   * scope recorded mastodon's top-level `AccountReachFinder` as
   * `SuspendAccountService::AccountReachFinder`. The barrier resolves each site
   * into the run's `instantiatedTypes` set. Deduped; plain array for NDJSON.
   */
  rubyInstantiationSites?: RubyInstantiationSite[];
  /**
   * Argument types observed at call sites whose CALLEE IS SYNTACTICALLY KNOWN
   * — no resolution required (bd tea-rags-mcp-bvalc). Populated by the Ruby
   * walker for `Const.new(...)` and constant-receiver factory verbs; the
   * pass-1→pass-2 barrier folds them per callee coordinate into parameter
   * types (see `foldKnownTargetParamTypes`).
   *
   * These sites are the increment that dodges the interprocedural fixpoint:
   * the target of `Firm::Service.new(x)` is `Firm::Service#initialize`
   * regardless of what any other call site resolves to, so the fold can run at
   * the barrier — before ANY call is resolved.
   *
   * Plain array (NOT Map) for NDJSON-spill round-trip. Undefined for languages
   * whose walkers don't collect call-site argument types.
   */
  knownTargetCallArgs?: KnownTargetCallArgs[];
  /**
   * Per-class map of `@ivar` fields assigned VERBATIM from a method parameter:
   * `fqClassName → "@ivar" → { method, param }` (bd tea-rags-mcp-bvalc). The
   * unresolved half of an ivar's type — the walker knows WHICH parameter the
   * field copies but not that parameter's type, which only the barrier's
   * interprocedural fold can supply.
   *
   * Populated by the Ruby walker for INSTANCE methods only (a `@x` inside
   * `def self.m` is a class-level ivar — a different storage slot). An `@ivar`
   * fed by two different (method, param) coordinates in one class is DROPPED,
   * not last-write-wins: two origins mean two candidate types and Increment 1
   * never picks between them.
   *
   * Plain Record (NOT Map) for NDJSON-spill round-trip.
   */
  classFieldParamLinks?: Record<string, Record<string, ClassFieldParamLink>>;
  /**
   * The file's `#[macro_use] extern crate <name> [as alias];` declarations, in
   * SOURCE ORDER (bd tea-rags-mcp-s3i8m.4 B2). Rust admits a macro-loading
   * `extern crate` at the crate root only, so only a crate-root file carries
   * the list, and it scopes every file of that crate: a bare `m!` the crate
   * does not declare reaches the `#[macro_export]` macro of the LAST listed
   * crate that exports `m`. Read run-global as
   * `CallContext.rustMacroUseCratesByFile`. Absent when the file has none.
   */
  rustMacroUseCrates?: readonly RustMacroUseCrate[];
  /**
   * The `importText` of every `use` statement of a Rust file, in source order
   * (bd tea-rags-mcp-s3i8m letCall S4a): the per-file use set the resolver
   * reads run-global as `CallContext.rustUseImportsByFile`. Absent when the
   * file has no `use`.
   */
  rustUseImports?: readonly string[];
  /**
   * The `use` statements a Rust file writes below its top level, in an inline
   * `mod x { }` or in a function body (bd tea-rags-mcp-d9z2r.1). The file-edge
   * resolver counts `super` and `self` from there and keeps a body's bindings in
   * that body; nothing else reads it. Absent when every `use` sits at the file's
   * own module level.
   */
  rustNestedImports?: readonly RustNestedImport[];
  /**
   * Every name this file's `from <module> import <name>` statements bind, and
   * where each came from (bd tea-rags-mcp-xpl83.3).
   *
   * The channel exists for one question the import mapper cannot otherwise
   * answer: WHICH FILE DECLARES a name an importer asked for. netbox's
   * `core/models/__init__.py` declares nothing and star-imports six siblings, so
   * mapping `core.models` to it is right and useless — the `ObjectType` behind
   * `from core.models import ObjectType` lives one hop further on, and netbox
   * declares a namesake elsewhere that makes guessing illegal.
   *
   * Recorded for EVERY module: a plain module re-exporting is legal Python too,
   * and the consumer only follows the channel when the file it mapped to
   * declares nothing under the name. A plain `import a.b` binds a MODULE PATH
   * rather than an exported name and is deliberately absent.
   *
   * Plain array (NOT Map) for NDJSON-spill round-trip. Undefined for a file with
   * no `from` import, and for languages whose walkers do not collect them.
   */
  moduleReexports?: readonly ModuleReexport[];
  /**
   * The file's build constraint as written (bd tea-rags-mcp-e6xx) — Go: the
   * expression of the `//go:build` line above the package clause
   * (`!nomsgpack`, `linux && amd64`). The resolver evaluates it to tell
   * build-tag twins apart: two same-package declarations of one name, each
   * compiled under a different tag set, of which the default build compiles one.
   *
   * Undefined for a file without one and for languages without file-level
   * build constraints.
   */
  buildConstraint?: string;
  /**
   * Every TYPE declaration the file carries, the primary declaration and the
   * re-openings alike, in source order (bd tea-rags-mcp-y99pg.1).
   *
   * A symbol id cannot say which file holds a type's own declaration: Swift's
   * `extension Request` composes exactly the id `class Request` does, so a type
   * re-opened across files reads as ambiguous, and a type the project only
   * EXTENDS (`extension JSONDecoder`) reads as one it declares. This is the fact
   * both questions need. Undefined for a file declaring no type, and for
   * languages whose walkers do not collect it.
   */
  typeDeclarations?: readonly TypeDeclarationFact[];
  /**
   * How many members each class, interface or object-type declaration writes
   * are BEHAVIOUR and how many are DATA (bd tea-rags-mcp-ffxfc) — one entry per
   * {@link typeDeclarations} fact whose members the walker reads, joined to it
   * by `typeId` and `line`. Naming data only: no resolver reads it, and the
   * `cg_symbols` rows a member may also have are untouched by it. A fact with no
   * entry has no census (unknown), which is not a census of zero. Undefined for
   * a file with none, and for languages whose walkers do not take it.
   */
  typeMemberCensus?: readonly TypeMemberCensus[];
  /**
   * How many of the file's types declare behaviour without implementing it and
   * how many implement it (bd tea-rags-mcp-r8hme.8) — the input of Martin's
   * abstractness A that the architecture report's main-sequence detector sums
   * per component. Which declaration is which is each language's census pass
   * (`kernel/type-abstractness-pass.ts`). Present with both counts 0 when the
   * census ran and found no type; absent for a language with no census pass.
   */
  typeAbstractness?: TypeAbstractnessCensus;
  /**
   * Every named value a symbol declares — parameters, locals, fields — with the
   * type the SYNTAX states, when it states one (bd tea-rags-mcp-4p3sb.1).
   *
   * Syntactic facts only: the kernel identifier-declaration pass never sees the
   * native walker's type channels, so a declaration typed only by a binding, a
   * field type or a return type is joined at sink time, not here. File-scope
   * declarations (no owning chunk) are out of scope.
   *
   * Plain array (NOT Map) for NDJSON-spill round-trip. Undefined for a file
   * declaring nothing, and for languages whose passes do not collect it.
   */
  identifierDeclarations?: readonly IdentifierDeclaration[];
  /**
   * Every field read or write a method makes, one fact per access site, in
   * source order (bd tea-rags-mcp-zy6hx, D0) — the input of
   * `cg_symbols_edges_field`, aggregated at sink time.
   *
   * Filled by a language's facet pass (`ExtractionFacetPass`, appended through
   * `mergeExtraction`). Undefined = not collected: a language without the pass,
   * or a file whose methods access no field — the sink builds no rows from
   * either, so the file's stored rows are replaced by none. Plain array (NOT
   * Map) for NDJSON-spill round-trip.
   *
   * Honesty rule, the one call resolution follows: an owner the pass cannot
   * type is recorded as `unknown`, never guessed — and `unknown` is admitted
   * only for `this` / `self` and declared parameters, never for an arbitrary
   * local (see {@link FieldAccessOwnerKind}).
   */
  fieldAccesses?: readonly FieldAccessFact[];
  /**
   * Every env variable read the file makes, one fact per read site and key, in
   * source order (bd tea-rags-mcp-rgogz). Collected by the kernel pass every
   * composed walker runs. Undefined when the file reads none. Plain array (NOT
   * Map) for NDJSON-spill round-trip.
   */
  envVariableReads?: readonly EnvVariableReadFact[];
  /**
   * What the file uses through its package imports, as `<qualifier>.<Name>` in
   * the file's own spelling, each once, sorted (bd tea-rags-mcp-anc5i). For a
   * language whose import names a package rather than a file: the resolver reads
   * it to find the FILES the import depends on, and nothing else does. A
   * qualifier a local hides is left out; one that is no import may be listed,
   * because the walker cannot always tell. Plain array for NDJSON-spill
   * round-trip. Undefined when the file uses none, and for languages whose
   * walkers do not collect it.
   *
   * Java and Kotlin import a package's names into the file, so there is no
   * qualifier to write (bd tea-rags-mcp-d9z2r.2): `Name` is a name used bare,
   * `.name` one read off a receiver, which only an extension answers. Collected
   * when the file has a wildcard import, without the names the file itself
   * declares or imports one by one.
   */
  packageQualifiedNames?: readonly string[];
  /**
   * The simple names of the types a Kotlin file mentions or declares, those it
   * imports included (bd tea-rags-mcp-d9z2r.2): an extension brought by a
   * wildcard counts only when its receiver type is among them. Collected beside
   * `packageQualifiedNames`.
   */
  mentionedTypeNames?: readonly string[];
  /**
   * The package the file declares and what it declares at package level (bd
   * tea-rags-mcp-d9z2r.2) - Java and Kotlin, where a statement imports a
   * declaration by package and name and the directory need not mirror either.
   * Read run-global as `CallContext.packageDeclarationsByFile`. Undefined for
   * other languages, and when a syntax error hides the `package` clause.
   */
  packageDeclaration?: PackageDeclarationFact;
  /**
   * The readable path of each Bash `source` / `.` statement, keyed by its
   * import's `importText` (bd tea-rags-mcp-d9z2r.3). A statement whose path the
   * text does not give has no entry. Only the file edges read it. Plain Record
   * for NDJSON-spill round-trip; undefined when the script has none, and for
   * every other language.
   */
  sourcedScriptPaths?: Record<string, SourcedScriptPath>;
}

/** One package-level declaration of a file ({@link PackageDeclarationFact}). */
export interface PackageLevelName {
  readonly name: string;
  /**
   * Absent = a type. `callable` is a function or a property, `extension` one with
   * a receiver, `alias` a type alias; Java can name none of these three.
   */
  readonly kind?: "callable" | "extension" | "alias";
  /** An extension's receiver type by simple name; absent when it is a type parameter or a function type. */
  readonly receiverType?: string;
  /** A Java type without `public`: its own package sees it, an import does not. */
  readonly hidden?: true;
}

/** What a file adds to its package - `FileExtraction.packageDeclaration`. */
export interface PackageDeclarationFact {
  /** Empty for the default package, a file without a `package` clause. */
  readonly packageName: string;
  readonly names: readonly PackageLevelName[];
  /** Methods, fields and properties of the file's types: inside a type they win over an imported name. */
  readonly memberNames?: readonly string[];
  /** The file's types that name a supertype or nest a type, nested and anonymous ones included. */
  readonly typeShapes?: readonly PackageTypeShape[];
  /** The grammar left a part of the file unread, so `names` may miss a declaration. */
  readonly incomplete?: true;
}

/** What a type hands down: its supertypes and nested types by simple name; `name` is empty for an anonymous one. */
export interface PackageTypeShape {
  readonly name: string;
  readonly supertypeNames: readonly string[];
  readonly nestedTypeNames: readonly string[];
}

/**
 * What a {@link SourcedScriptPath} is relative to:
 *
 * - `unstated` — a plain relative path; the shell takes the working directory.
 * - `scriptDirectory` — the directory of the script holding the statement.
 * - `unreadVariable` — a variable whose value the script does not show.
 */
export type SourcedScriptPathOrigin = "unstated" | "scriptDirectory" | "unreadVariable";

/** The path of a sourced script, normalized, without the part its origin stands for. */
export interface SourcedScriptPath {
  origin: SourcedScriptPathOrigin;
  path: string;
}

/**
 * Who owns an accessed field ({@link FieldAccessFact.ownerKind}):
 *
 * - `self` — the method's own instance (`this.x`, `@x`, TS `#x`);
 * - `class` — class-level state (a static TS field, a Ruby `@@x` or a
 *   class-level ivar);
 * - `param` — a declared parameter of the method whose type the pass knows;
 * - `unknown` — `this` / `self` or a declared parameter whose owning type the
 *   pass cannot resolve. An access on an arbitrary local is not a fact at all.
 */
export type FieldAccessOwnerKind = "self" | "class" | "param" | "unknown";

/**
 * How a field is accessed ({@link FieldAccessFact.accessKind}). A compound
 * assignment (`+=`, `||=`) is two facts, one `read` and one `write`; `unknown`
 * is an access the pass cannot classify.
 */
export type FieldAccessKind = "read" | "write" | "unknown";

/** One env variable read site (`FileExtraction.envVariableReads`). */
export interface EnvVariableReadFact {
  /** The variable name as the source spells it. */
  readonly name: string;
  /**
   * True for a key after the first of one read (`env("NEW", "OLD")`): the code
   * still accepts the name, but documents owe the reader only the first one.
   */
  readonly isAlias: boolean;
  /** 1-based source line of the key. */
  readonly line: number;
  /** The symbol whose range encloses the read; absent at file scope. */
  readonly symbolId?: string;
  /**
   * The whitespace-collapsed read, widened to the fallback expression it is the
   * left side of, so an inline default is part of it. At most 200 characters.
   */
  readonly expression: string;
}

/** One field access site (`FileExtraction.fieldAccesses`). */
export interface FieldAccessFact {
  /**
   * The accessing method's symbolId — the id `cg_symbols.symbol_id` holds, as
   * the walker composes it. A split method's `#partN` chunk fragments are
   * chunker artifacts and never appear here: their accesses belong to this id.
   */
  readonly symbolId: string;
  readonly ownerKind: FieldAccessOwnerKind;
  /**
   * The owning type's raw NAME as the source states it: the enclosing class
   * for `self` / `class`, the parameter's bound type for `param`. Absent when
   * unknown. A name, not a resolved id — a reader joins it to
   * `cg_type_declarations` when it needs the declaring file.
   */
  readonly ownerType?: string;
  /** The parameter name the field is read through, for a `param` owner only. */
  readonly receiver?: string;
  /** The field name with its sigil kept: TS `#x`, Ruby `@x` / `@@x`. */
  readonly fieldName: string;
  readonly accessKind: FieldAccessKind;
  /** 1-based source line of the access. */
  readonly line: number;
}

/**
 * One declaration's member census ({@link FileExtraction.typeMemberCensus}). A
 * member is a METHOD when it is callable and a FIELD when it holds a value;
 * each count is of distinct member names, so overloads and an accessor pair
 * count once. What is callable is each walker's reading of its own syntax,
 * documented on the code that takes the census.
 */
/**
 * One `base.include(X)` / `base.prepend(X)` a Ruby module's `self.extended`
 * hook makes on the object that extends it (bd tea-rags-mcp-89k7k.35.31).
 */
export interface RubyExtendedHookMixin {
  readonly kind: "include" | "prepend";
  readonly module: string;
}

/**
 * One Ruby `Klass.new` / factory / finder site as Ruby's constant lookup sees
 * it (bd tea-rags-mcp-0qaht.65). The walker has no symbol table, so it records
 * the constant as written plus the lexical nesting it was written in, and the
 * pass-1 barrier resolves it against the run's declared classes into the RTA
 * instantiation set.
 */
export interface RubyInstantiationSite {
  /** The constant as written, root anchor stripped (`GraphQL::ExecutionError`, `Cat` for `::Cat`). */
  readonly name: string;
  /**
   * `Module.nesting` at the site, innermost first, each level fully qualified
   * by lexical composition. A compact `class A::B` is ONE level (`A::B`): Ruby
   * does not put `A` on the nesting there.
   */
  readonly nesting: readonly string[];
  /** Written `::Cat` — looked up at the top level only. */
  readonly rootAnchored: boolean;
}

/**
 * The identity of a {@link RubyInstantiationSite}: two sites with the same
 * name, anchor and nesting resolve alike, so the walker, the extraction merge
 * and the run-global union all dedupe on this one key.
 */
export function rubyInstantiationSiteKey(site: RubyInstantiationSite): string {
  return [site.rootAnchored ? `::${site.name}` : site.name, ...site.nesting].join("\u0000");
}

export interface TypeMemberCensus {
  /** The {@link TypeDeclarationFact.typeId} of the declaration counted. */
  readonly typeId: string;
  /** Its {@link TypeDeclarationFact.line}: a Ruby class body re-opened in one file is two declarations. */
  readonly line: number;
  readonly methodCount: number;
  readonly fieldCount: number;
  /**
   * A class's async instance methods (bd tea-rags-mcp-ek2cu): `async`, or a
   * `Promise` / `PromiseLike` return head; the constructor and statics are not
   * counted. Absent = unknown — a language or declaration kind the census does
   * not judge.
   */
  readonly asyncMethodCount?: number;
}

/** A file's type-abstractness census ({@link FileExtraction.typeAbstractness}). */
export interface TypeAbstractnessCensus {
  /** Types that declare behaviour and leave its implementation to others. */
  abstractTypeCount: number;
  /** Types that implement behaviour. */
  concreteTypeCount: number;
}

/**
 * What a declared identifier is to its owning symbol. `return` is the symbol's
 * own declared return type: the pass emits it from a syntactic return
 * annotation, the sink-time row builder from the language's return-type
 * channels. `constant` is an immutable binding that belongs to no instance and
 * no call — a file-scope `let`, or a type-level `static let` (bd
 * tea-rags-mcp-0qaht.30); the naming lexicon reads it under the language's
 * `constant` casing role.
 */
export const IDENTIFIER_DECLARATION_KINDS = ["param", "local", "field", "constant", "return"] as const;

export type IdentifierDeclarationKind = (typeof IDENTIFIER_DECLARATION_KINDS)[number];

/** A kind that declares a VALUE — every kind but `return`, which types its owning method's result. */
export type ValueIdentifierDeclarationKind = Exclude<IdentifierDeclarationKind, "return">;

/**
 * The value kinds, derived from {@link IDENTIFIER_DECLARATION_KINDS}: the
 * ontology report reads concepts from exactly these rows, and the naming
 * lexicon leaves exactly these free when no convention binds them. One list, so
 * a new value kind reaches both readers by construction (bd tea-rags-mcp-q2eqs).
 */
export const VALUE_IDENTIFIER_DECLARATION_KINDS: readonly ValueIdentifierDeclarationKind[] =
  IDENTIFIER_DECLARATION_KINDS.filter((kind): kind is ValueIdentifierDeclarationKind => kind !== "return");

/**
 * Where a declared identifier's type came from. The pass emits `annotation` and
 * `constructor`; the sink-time row builder joins `binding`, `field-type` and
 * `return-type` from the language's type channels (a `return` row always
 * persists as `return-type`, whichever producer typed it) and derives `finder` from the
 * bound callee and the language's finder vocabulary. `call-return` is never
 * persisted: the `cg_identifiers` reads compute it by joining the bound call to
 * its single exact target's `return` row.
 */
export type IdentifierTypeSource =
  | "annotation"
  | "constructor"
  | "binding"
  | "field-type"
  | "return-type"
  | "finder"
  | "call-return";

/** The type sources a `cg_identifiers` row may carry on disk — every one but the query-time join. */
export type PersistedIdentifierTypeSource = Exclude<IdentifierTypeSource, "call-return">;

/**
 * How many values of its type a declared identifier holds (bd
 * tea-rags-mcp-4p3sb.26). A collection annotation is read as its ELEMENT
 * (`candidates: Doc[]` → `Doc`) so the lexicon groups `candidates` with `Doc`;
 * `many` is what keeps it apart from a `fallback: Doc`, which holds one. Absent
 * means `one`.
 */
export type IdentifierTypeMultiplicity = "one" | "many";

/** One identifier declaration (`FileExtraction.identifierDeclarations`). */
export interface IdentifierDeclaration {
  /** A `return` declaration's name is the function's own short name. */
  readonly name: string;
  /**
   * `return` (bd tea-rags-mcp-4p3sb.21): the function's written return
   * annotation. Always typed — an unannotated function declares no return — and
   * owned by the chunk that IS the function, never by an enclosing one.
   */
  readonly kind: IdentifierDeclarationKind;
  /** 1-based line of the declared name. */
  readonly line: number;
  /**
   * The innermost chunk containing the declaration; for a `return`, the function's own chunk.
   * A file-scope declaration no chunk covers is owned by its FILE — the `relPath`
   * a file is addressed by everywhere else (bd tea-rags-mcp-0qaht.30).
   */
  readonly ownerSymbolId: string;
  readonly typeName?: string;
  readonly typeSource?: Extract<IdentifierTypeSource, "annotation" | "constructor">;
  /**
   * `many` when `typeName` was read through a collection — the annotation or
   * constructor named its element (`Doc[]`, `list[Doc]`, `[]Doc{}`), or the
   * declaration itself collects its values (`...rest`, `*args`, `opts ...T`).
   * Set only with `typeName`; absent means `one`.
   */
  readonly typeMultiplicity?: IdentifierTypeMultiplicity;
  /**
   * The OUTERMOST call a `local` / `field` is bound to, split the way the
   * language's walker splits that call's `CallRef` — so the sink-time row builder
   * finds the `CallRef` (and its `callText`) by `(startLine, member, receiver)`.
   * `x = find_x!(id)` → `{ member: "find_x!" }`, `row = Doc.find(id)` →
   * `{ member: "find", receiver: "Doc" }`. Absent on params, on values that are
   * not a call, and on calls the walker emits no `CallRef` for.
   */
  readonly boundCallee?: IdentifierBoundCallee;
  /**
   * `true` when the value consumes the bound call's wrapper — Rust `f()?`,
   * TypeScript `await f()` (bd tea-rags-mcp-bjzaf) — so the call-return join
   * types the local as the target's unwrapped `typeName`; absent, the local
   * holds what the target returns, its {@link returnWrapper} included. Set only
   * with `boundCallee`.
   */
  readonly boundCallUnwrapped?: true;
  /**
   * On a `return`: the wrapper head `typeName` was read through — a Rust
   * `Result<T, E>`, an async TypeScript function's `Promise<T>` (bd
   * tea-rags-mcp-bjzaf). A caller that binds the call without unwrapping it
   * holds the wrapper, not `typeName`. Absent when the return was read as
   * written.
   */
  readonly returnWrapper?: string;
}

/** The callee a declared identifier is bound to — a `CallRef`'s `member` / `receiver` pair. */
export interface IdentifierBoundCallee {
  readonly member: string;
  /** Absent for a receiverless call (`CallRef.receiver === null`). */
  readonly receiver?: string;
}

/** The keyword a type's own declaration is written with ({@link TypeDeclarationFact.declarationKind}). */
export type TypeDeclarationKind = "class" | "struct" | "enum" | "actor" | "protocol";

/**
 * One type-level declaration a file carries (`FileExtraction.typeDeclarations`)
 * — a type, a type alias, or a file-level constant (bd tea-rags-mcp-vi0wx,
 * spec §1b). Every walker may publish it; which resolvers READ it is a separate
 * capability fact (`LanguageCapability.codegraph.resolverReadsTypeDeclarations`),
 * so a language publishing facts for the naming lexicon does not widen any
 * resolver's run-global maps. The fields below `conforms` are Swift resolver
 * detail and stay absent in every other language.
 */
export interface TypeDeclarationFact {
  /** The type's composed id, nesting included: `Request`, `Request.State`. */
  readonly typeId: string;
  /**
   * The language-neutral kind of the declaration (`class`, `interface`,
   * `enum`, `type_alias`, `constant`, …) — what the naming lexicon's type roles
   * read. On a re-opening it is the kind of the declaration it re-opens when
   * the walker knows it, else the language's nominal default: a consumer that
   * needs a TRUE kind reads own declarations (`reopens: false`) only.
   */
  readonly symbolKind: SymbolDefinitionKind;
  /** 1-based line the declaration starts on — where a naming finding points. */
  readonly line: number;
  /**
   * `true` for a RE-OPENING — a declaration that adds members to a type
   * declared elsewhere (Swift `extension`) — and `false` for the type's own
   * declaration. A type with re-openings only is not the project's type.
   */
  readonly reopens: boolean;
  /**
   * The keyword of the type's OWN declaration — `class`, `struct`, `enum`,
   * `actor` or `protocol` (bd tea-rags-mcp-y99pg.35). What a consumer reads it
   * for is what the kind can hold: only a class carries an implementation the
   * Objective-C runtime dispatches a selector to. Absent on a re-opening, and
   * on a fact written before the walker published it — a consumer treats that
   * as "any kind".
   */
  readonly declarationKind?: TypeDeclarationKind;
  /**
   * The supertypes this declaration names — superclass and protocols alike, in
   * clause order, generic arguments dropped (`Base<T>` → `Base`). A re-opening
   * lists the conformances IT adds (`extension SecTrust: AlamofireExtended`).
   * Absent when the declaration names none.
   */
  readonly conforms?: readonly string[];
  /**
   * The type's own generic parameter names, in order (`Protected<Value>` →
   * `["Value"]`) — the positions {@link fieldTypeArguments} and
   * {@link memberClosureParameters} are read against (bd
   * tea-rags-mcp-y99pg.13). Absent on a non-generic type and on re-openings.
   */
  readonly genericParameters?: readonly string[];
  /**
   * Stored properties this declaration types with generic arguments, by
   * property name: `let mutableState: Protected<MutableState>` →
   * `{ mutableState: ["MutableState"] }`. Each argument is the nominal its type
   * text names, `null` where it names none. Absent when no property has any.
   */
  readonly fieldTypeArguments?: Readonly<Record<string, readonly (string | null)[]>>;
  /**
   * Stored properties this declaration initializes with an UNSPECIALISED
   * construction and no annotation, by property name: `let state =
   * Protected(State())` → `{ state: { type: "Protected", arguments: [{ label:
   * null, type: "State" }] } }` — each argument's label and the nominal it
   * constructs, `null` where it constructs none. What the constructed type's
   * {@link genericInitializers} bind its generic arguments from (bd
   * tea-rags-mcp-y99pg.26). Absent when no such property has an argument of
   * known type.
   */
  readonly fieldConstructions?: Readonly<Record<string, SwiftFieldConstruction>>;
  /**
   * A generic type's initializers that take a parameter typed exactly as one
   * of its {@link genericParameters}: each one's argument labels in order
   * (`null` for `_`) and, per position, the generic parameter it binds or
   * `null` — `init(_ value: Value)` → `{ labels: [null], binds: ["Value"] }`
   * (bd tea-rags-mcp-y99pg.26). Absent when none does. Rust: the associated
   * fns of an inherent impl that return the type itself, each with its
   * {@link GenericInitializerFact.name} — `fn new(ptr: &T) -> Trusted<T>` →
   * `{ name: "new", labels: [null], binds: ["T"] }` (bd tea-rags-mcp-s3i8m).
   */
  readonly genericInitializers?: readonly GenericInitializerFact[];
  /**
   * What a `type_alias` declaration stands for, in its own file's spelling,
   * its {@link genericParameters} left as written: `pub type DomRoot<T> =
   * Root<Dom<T>>` → `Root<Dom<T>>` (bd tea-rags-mcp-s3i8m). Set by the Rust
   * walker; absent on every other kind and when the aliased type has no
   * nominal spelling.
   */
  readonly aliasedType?: TypeRef;
  /**
   * For each method taking ONE function-typed parameter, the types that
   * function's parameters are declared with, by method name:
   * `func write<U>(_ closure: (inout Value) throws -> U)` → `{ write: ["Value"] }`.
   * An entry is a nominal — spelled with its generic arguments when every one
   * is a concrete nominal (`Result<URLRequest, Error>`, bd
   * tea-rags-mcp-y99pg.32) — one of {@link genericParameters} (bound per
   * receiver by its type arguments), or `null`. A method whose overloads disagree maps
   * to `null`. Absent when no method takes a closure.
   */
  readonly memberClosureParameters?: Readonly<Record<string, readonly (string | null)[] | null>>;
  /**
   * The methods whose return IS their closure's result, every overload of the
   * name agreeing: a method generic `U` declared as the return and as what the
   * one closure parameter returns — `func read<U>(_ closure: (Value) throws ->
   * U) rethrows -> U`. A call passing a key path `\.p` there returns the type
   * of `p` on the closure's parameter (bd tea-rags-mcp-y99pg.37). Absent when no
   * method is one.
   */
  readonly closureResultMembers?: readonly string[];
  /**
   * An enum's cases that carry a payload, by case name, each payload slot's
   * nominal type in position order (`case group(ExampleGroup, count: Int)` →
   * `group: ["ExampleGroup", "Int"]`, `null` for a slot no nominal names) —
   * what a `case .group(let g)` pattern in another file binds `g` to (bd
   * tea-rags-mcp-y99pg.16). Absent when no case carries a payload.
   */
  readonly enumCasePayloads?: Readonly<Record<string, readonly (string | null)[]>>;
  /**
   * The id this declaration's members compose under when it differs from
   * {@link typeId}: `extension Collection<String>` composes
   * `Collection<String>#qualityEncoded` while its typeId is `Collection` (bd
   * tea-rags-mcp-y99pg.19). Absent when the two agree.
   */
  readonly spelledAs?: string;
  /**
   * The return type of each FUNCTION-typed alias this declaration's body
   * declares: `typealias Handler = (Callback) -> DataRequest` →
   * `Handler: "DataRequest"` — what calling a stored closure of that alias
   * yields (bd tea-rags-mcp-y99pg.22). Absent when none.
   */
  readonly functionAliasReturns?: Readonly<Record<string, string>>;
  /**
   * What a re-opening's `where` clause says `Self` is inside its body:
   * `extension Download where Self: DataSerializer` → `types: ["DataSerializer"]`
   * (a `Self == X` constraint names `X` the same way), with the declaration's
   * 1-indexed line span — the constraint holds inside THIS body only, and a
   * file routinely re-opens one protocol several times under different
   * constraints. Absent when the clause constrains nothing about `Self`.
   * Rust: every trait impl re-opening carries one for its span, `types` being
   * a generic `Self`'s bounds (`impl<T: B> Tr for T` → `["B"]`), else empty.
   */
  readonly selfConstraints?: SelfConstraintFact;
  /**
   * The UpperCamelCase attribute types each stored property of this
   * declaration carries, in source order: `@Published var result` →
   * `{ result: ["Published"] }`. The candidates for the property's WRAPPER —
   * which one is (if any) is a question about the attribute's type, answered
   * at resolve time — and so for what `$result` projects (bd
   * tea-rags-mcp-y99pg.33). Absent when no property carries one.
   */
  readonly propertyAttributeTypes?: Readonly<Record<string, readonly string[]>>;
  /**
   * The properties this declaration declares OPTIONAL (`let error: AFError?`),
   * in source order — the ones whose value is an `Optional` of the type the
   * field channels publish for them (bd tea-rags-mcp-y99pg.33). Absent when
   * none is.
   */
  readonly optionalProperties?: readonly string[];
  /**
   * The member typealiases this declaration's body declares, each to the
   * nominal path it aliases (`typealias Output = DataStreamRequest.Stream<…>`
   * → `{ Output: "DataStreamRequest.Stream" }`). How a type satisfies an
   * associated type of a protocol it conforms to, and so what `Self.Output`
   * in that protocol's members means on it (bd tea-rags-mcp-y99pg.33). An
   * alias of a function, tuple, optional or metatype is left out. Absent when
   * none is nominal.
   */
  readonly memberTypeAliases?: Readonly<Record<string, string>>;
  /**
   * Stored properties whose declared type IS one of {@link genericParameters},
   * by property name: `var value: Value` inside `Protected<Value>` →
   * `{ value: "Value" }` — what a receiver's generic arguments substitute (bd
   * tea-rags-mcp-y99pg.34). Absent when none is.
   */
  readonly genericFieldParameters?: Readonly<Record<string, string>>;
  /**
   * A re-opening's `where` clause and the lines it scopes (bd
   * tea-rags-mcp-y99pg.34): inside `extension Protected where Value ==
   * Request.MutableState`, `self` is a `Protected<Request.MutableState>`.
   * Absent on a declaration without one.
   */
  readonly whereClause?: SwiftWhereClauseFact;
}

/** A constrained re-opening's `where` clause (`TypeDeclarationFact.whereClause`). */
export interface SwiftWhereClauseFact {
  /** 1-based first and last line of the re-opening the clause scopes. */
  readonly startLine: number;
  readonly endLine: number;
  /** Same-type requirements, type text as written: `Value == Request.MutableState` → `{ Value: "Request.MutableState" }`. */
  readonly sameType?: Readonly<Record<string, string>>;
  /** Conformance / superclass requirements, the nominal named: `ExtendedType: Bundle` → `{ ExtendedType: "Bundle" }`. */
  readonly bounds?: Readonly<Record<string, string>>;
}

/** A re-opening's constraints on `Self` (`TypeDeclarationFact.selfConstraints`). */
export interface SelfConstraintFact {
  /** The nominals `Self` conforms to or equals, in clause order. */
  readonly types: readonly string[];
  readonly startLine: number;
  readonly endLine: number;
}

/** A stored property's initializing construction (`TypeDeclarationFact.fieldConstructions`). */
export interface SwiftFieldConstruction {
  /** The constructed type as written, generic arguments absent. */
  readonly type: string;
  /** Each argument's label (`null` when unlabelled) and the nominal it constructs (`null` when none). */
  readonly arguments: readonly { readonly label: string | null; readonly type: string | null }[];
}

/** One initializer of a generic type (`TypeDeclarationFact.genericInitializers`). */
export interface GenericInitializerFact {
  /** The initializer's own name where a language names it (Rust `new`); absent for Swift `init`. */
  readonly name?: string;
  /** Argument labels in order, `null` for an unlabelled parameter. */
  readonly labels: readonly (string | null)[];
  /** Per position, the type's generic parameter that parameter is typed as, or `null`. */
  readonly binds: readonly (string | null)[];
}

/**
 * One name a `from <module> import <name>` statement binds into its own module's
 * namespace (bd tea-rags-mcp-xpl83.3).
 */
/**
 * One `#[macro_use] extern crate` of a Rust crate root (bd
 * tea-rags-mcp-s3i8m.4 B2) — `FileExtraction.rustMacroUseCrates`.
 */
export interface RustMacroUseCrate {
  /** The crate as written after `extern crate` — the name its macros come from. */
  readonly crateName: string;
  /** The `as` name of a renamed crate; macros keep their own names, so it never scopes them. */
  readonly alias?: string;
  /** `#[macro_use(a, b)]` imports these macros only; absent for a bare `#[macro_use]` (all of them). */
  readonly macros?: readonly string[];
  /** 1-based line of the `extern crate` item. */
  readonly line: number;
}

/** One Rust `use` below the file's top level (bd tea-rags-mcp-d9z2r.1); text and line name its `ImportRef`. */
export interface RustNestedImport {
  readonly importText: string;
  /** 1-based line of the statement. */
  readonly startLine: number;
  /** The inline modules around it, outermost first; empty in a function body at the top level. */
  readonly modulePath: readonly string[];
  /** The lines of the function body (any `{ }` block) it is written in, 1-based and inclusive. */
  readonly blockLines?: { readonly startLine: number; readonly endLine: number };
}

export interface ModuleReexport {
  /**
   * The LOCAL name the statement binds — what an importer of THIS module sees.
   * `"*"` for `from <module> import *`, which binds no single name and stands
   * for whatever the source module exports.
   */
  readonly exportedName: string;
  /** The source module exactly as written: `".object_types"`, `"core.models"`, `".."`. */
  readonly sourceModule: string;
  /**
   * The name the SOURCE module exports it under — the two differ under `as`.
   * Absent for a star entry, which names nothing in particular.
   */
  readonly sourceName?: string;
  /**
   * The inline `mod x { }`s holding the statement, outermost first: it exports
   * from that module, not from the file's (Rust, bd tea-rags-mcp-d9z2r.1). Read
   * for file edges only. Absent at the file's own level.
   */
  readonly modulePath?: readonly string[];
}

/**
 * Argument types at ONE call site whose callee is known from syntax alone
 * (bd tea-rags-mcp-bvalc).
 *
 * KEY CONTRACT of the parameter-typing channels. The run-level fold joins four
 * channels by string equality: `targets` here and the folded `paramTypes` are
 * keyed `<classKey>#<method>`, typed class fields (`typedClassFields`) are keyed
 * `<classKey>|<field>`, and {@link ClassFieldParamLink} maps are keyed by
 * `classKey`. `classKey` is language-defined (Ruby's fully-qualified constant
 * path, a Python file-qualified class key, ...) but the emitting walker MUST
 * spell it identically across all four channels — the fold never re-spells it.
 * The definition side of the join is `ChunkExtraction.paramCoordinate` (falling
 * back to the chunk's `symbolId`), which names the def a chunk holds in the same
 * spelling. Where a derived field lands depends on the language's class-field
 * channel: the per-file `classFieldTypes` (Ruby) or the run-global
 * `classFieldTypesByClassKey` (Python), whose own keys then double as the
 * typed-field gate.
 */
export interface KnownTargetCallArgs {
  /**
   * Callee coordinate candidates in the symbolId convention
   * (`"Fq::Type#initialize"` / `"Fq::Type.build"`), ordered INNERMOST LEXICAL
   * SCOPE FIRST — Ruby's own constant-lookup order. The barrier picks the first
   * candidate that is a real method definition; a call site whose constant
   * resolves to nothing in-project contributes nothing.
   */
  readonly targets: readonly string[];
  /**
   * Per-POSITION argument type. `null` where the argument shape is not
   * conservatively typeable (a literal, a bare method result, an untyped
   * local). A `null` never votes and never vetoes — it is simply absent
   * evidence. The array is truncated at the first argument that breaks
   * positional correspondence (splat / double-splat / keyword pair).
   */
  readonly argTypes: readonly (RubyTypeRef | null)[];
}

/**
 * Where a {@link KnownTargetCallArgs} candidate the walker spelled really runs
 * (bd tea-rags-mcp-m99j1.1.42). Both keys are `classKey`s in the key contract
 * above; the member is the candidate's own.
 */
export interface KnownTargetCallee {
  /** The class whose definition of the member executes — an ancestor when the member is inherited. */
  readonly definingClassKey: string;
  /** The class the call instantiates, at its declaring address. */
  readonly instanceClassKey: string;
}

/**
 * Re-address ONE candidate coordinate (`<classKey>#<member>`) that names no
 * indexed definition, or `null` when the language cannot tell where it runs.
 * Never guesses: an ambiguous re-export or an ancestry it cannot fully read is
 * `null`.
 */
export type KnownTargetCalleeLocator = (coordinate: string) => KnownTargetCallee | null;

/**
 * The `(method, parameter)` coordinate an `@ivar` copies its value from. Links
 * are keyed by `classKey` then field; see the key contract on
 * {@link KnownTargetCallArgs}.
 */
export interface ClassFieldParamLink {
  /** Short name of the enclosing instance method, e.g. `"initialize"`. */
  readonly method: string;
  /** Parameter name the field is assigned from, e.g. `"firm"`. */
  readonly param: string;
}

/**
 * The export name that stands for the WHOLE module on
 * {@link ImportRef.importedExportNames} / {@link ImportRef.reexportedExportNames}
 * and on the file edge they persist onto: a namespace import, `export *`,
 * `import m` in Python, a require bound whole. Taking it takes the whole
 * surface, so no single name settles it.
 */
export const WHOLE_MODULE_EXPORT_NAME = "*";

export interface ImportRef {
  /** Raw import path as written, e.g. `"./utils"`, `"@/lib/foo"`, `"react"`. */
  importText: string;
  /**
   * The import binds names for type facts but loads nothing at runtime
   * (bd tea-rags-mcp-r8hme.12) — Python's `if TYPE_CHECKING:` block. It stays on
   * `imports[]` because a resolver reads its bindings to type annotations; the
   * resolution runner routes its FILE edge to the type-only table (and, since
   * bd tea-rags-mcp-89k7k.31, into the file graph at callWeight 0 alongside
   * it). Contrast {@link FileExtraction.typeOnlyImports}, which holds
   * type-only imports a resolver must not see at all. Absent on every runtime
   * import.
   */
  typeOnly?: true;
  /** Lexical position used by resolvers that need it (TS aliases, Python
   *  relative imports). 1-based line number. */
  startLine: number;
  /**
   * Optional LOCAL binding names introduced by this import statement
   * (bd tea-rags-mcp-2v16). For `import { RankModule, Foo as Bar } from "./m"`
   * this is `["RankModule", "Bar"]` — the names a call receiver can reference
   * in the importing file. Captures named specifiers (local name for
   * aliases), the default import binding, and the `* as ns` namespace
   * binding. Lets a resolver map a receiver DIRECTLY to its source module
   * via an exact name match instead of the kebab→Pascal filename-normalize
   * heuristic. Omitted (undefined) for bare side-effect imports
   * (`import "./polyfill"`) and for languages whose walkers don't populate
   * it — every other-language walker keeps emitting `ImportRef` unchanged.
   */
  importedNames?: string[];
  /**
   * Optional map from each LOCAL binding name to the name the MODULE exports it
   * under (bd tea-rags-mcp-w65s7). `import { create as createAction } from
   * "./repo"` is `{ createAction: "create" }`; an unaliased `{ create }` is the
   * identity entry `{ create: "create" }`, so the map is a COMPLETE binding
   * table for every specifier that names a member.
   *
   * Distinct from {@link importedNames}, which answers "what can a RECEIVER be
   * called here" and is also the dispatch-table gate. This one answers "if this
   * identifier is CALLED, which exported member does it reach" — the question a
   * bare call asks, and the one an alias makes unanswerable from the local name
   * alone. A default import and a `* as ns` namespace bind no single exported
   * member, so they appear in `importedNames` and NOT here.
   *
   * Every shape that introduces a callable module binding feeds it: ESM named
   * specifiers, `require` destructures, destructured dynamic `import()`, and a
   * member destructured off an already-imported namespace
   * (`const { pathIds } = DirectoryHelper`) — the last of which adds a key
   * WITHOUT adding to `importedNames`, since it is neither a receiver name nor
   * a dispatch table.
   */
  importedBindings?: Record<string, string>;
  /**
   * Names this statement takes from the TARGET module's export surface
   * (bd tea-rags-mcp-r8hme.2), in the target's spelling — `import { a as b }`
   * takes `a`. `default` is a default import, `*` the whole module (a
   * namespace import, `import m` in Python, a require bound whole). Absent when
   * the statement names nothing (a side-effect import) or the walker does not
   * record it. Carried onto the persisted file edge; the facade check reads it.
   */
  importedExportNames?: string[];
  /**
   * Names a source re-export forwards from the target (`export { a } from`),
   * in the target's spelling; `*` for `export * from` / `export * as ns from`.
   * Absent on every statement that is not a source re-export.
   */
  reexportedExportNames?: string[];
  /**
   * The IMPORTER-FACING side of {@link reexportedExportNames}
   * (bd tea-rags-mcp-zl3so): each name this file exports mapped to the target
   * name it forwards — `export { a as b } from` is `{ b: "a" }`,
   * `export * as ns from` is `{ ns: "*" }`. Present only when some forwarded
   * name is renamed, and then COMPLETE (an unrenamed forward is an identity
   * entry), so a reader never has to merge it with the source list. Absent =
   * every forwarded name is exported under its own spelling. Read through
   * `exposedReexportNames` / `reexportSourceName`
   * (`contracts/reexport-bindings.ts`), never directly.
   */
  reexportedExportBindings?: Record<string, string>;
}

export interface ChunkExtraction {
  /** Single-expression delegated member; null = a computed body, absent = unknown. */
  delegatedSelfMember?: string | null;
  symbolId: SymbolId;
  /** Lexical scope chain enclosing this chunk, e.g. `["Acme", "Auth", "User"]`. */
  scope: string[];
  /**
   * The scope this chunk's OWN calls run in, when it is not `scope` — a TYPE
   * chunk, whose declaration sits in its parent's scope while a computed
   * property or a stored-property initializer in its body runs inside the type
   * (bd tea-rags-mcp-3ievc). Absent for every other chunk, and for every chunk
   * of a language whose `nameOf` never sets `opensSelfScope`. Read it through
   * {@link chunkCallerScope}, never directly.
   */
  bodyScope?: string[];
  calls: CallRef[];
  /** 1-based start line of the chunk in the source file. Optional so
   *  walkers that don't track line info keep working. */
  startLine?: number;
  /** 1-based end line of the chunk. Optional, see startLine. */
  endLine?: number;
  /**
   * Per-chunk variable-to-type bindings emitted by walkers that can
   * statically infer the receiver type of a method call (`var.method()`).
   * Currently populated by the Python walker (gated by
   * `CODEGRAPH_PY_LOCAL_TYPE_TRACKING`) from three sources:
   *   - constructor assignments: `var = ClassName(...)` → `{ var: "ClassName" }`
   *   - PEP 526 variable annotations: `var: ClassName = ...` → `{ var: "ClassName" }`
   *   - function argument type hints: `def f(self, req: HttpRequest)` →
   *     `{ req: "HttpRequest" }` for the body of `f`.
   *
   * Resolvers consult this map BEFORE the import-receiver match so an
   * unambiguous local type pins `var.method()` to that type's class even
   * when the short-name has multiple project-wide definitions.
   *
   * Shape: `Record<string, LocalBinding[]>` (NOT `Map`) so the structure
   * round-trips through the NDJSON spill (`JSON.stringify` / `JSON.parse`)
   * — `Map` would serialize to `{}` and silently lose data. Each variable
   * carries an array of position-aware bindings (one per assignment on its
   * path); read via {@link resolveLocalBindingType} at a call's line.
   */
  localBindings?: Record<string, LocalBinding[]>;
  /**
   * Per-chunk `varName → calledFunctionName` map for variables assigned from
   * a function call (`engine := New()` → `{ engine: "New" }`). DISTINCT from
   * `localBindings` (which maps to a TYPE): this maps to the CALLED FUNCTION's
   * short name, because the walker cannot know the function's return type from
   * the chunk alone (the function may be declared in another file). The
   * resolver looks the called name up in `CallContext.functionReturnTypes` to
   * obtain the return type, then resolves `varName.method()` against it.
   *
   * Populated by the Ruby walker (bd tea-rags-mcp-6g9c). It is CHUNK-WIDE — one
   * entry per name, no position — which is why Go moved its call bindings to
   * the position-aware `callResultBindings` (bd tea-rags-mcp-e6xx); the Go
   * resolver still reads an entry here as a binding in scope on every line.
   *
   * Plain Record (NOT Map) for NDJSON-spill round-trip, same as localBindings.
   */
  localCallBindings?: Record<string, string>;
  /**
   * Per-chunk `varName → CallResultBinding[]` — the locals assigned from a call
   * whose RETURN TYPE the walker cannot know, recorded as the callee SPELLING
   * for the resolver to fold (bd tea-rags-mcp-z68v9). See
   * {@link CallResultBinding} for why this is a second channel beside
   * `localCallBindings` rather than a widening of it.
   *
   * Populated by the Python walker under `CODEGRAPH_PY_LOCAL_TYPE_TRACKING`,
   * for single-identifier targets only: tuple unpacking, a chained or
   * subscripted callee, and a module-level assignment are all omitted. And by
   * the Go walker (bd tea-rags-mcp-e6xx) for a single-LHS short var decl whose
   * RHS calls a plain identifier or a package selector (`x := New()`,
   * `x := pkg.New()`), with `endLine` / `scopeEndLine` carrying Go's scope.
   *
   * Plain Record (NOT Map) for NDJSON-spill round-trip, same as localBindings.
   */
  callResultBindings?: Record<string, CallResultBinding[]>;
  /**
   * Every name the function this chunk represents binds as a LOCAL — typed or
   * not — sorted and deduped (bd tea-rags-mcp-m99j1.1.57). `localBindings` holds
   * only the bindings a walker could TYPE and `callResultBindings` only call
   * results, so "assigned here from an expression nothing types"
   * (`client = OAUTH_CLIENTS[platform]`) was invisible to a resolver deciding
   * whether a bare receiver is a local of unknown type. Names only: in Python a
   * name assigned anywhere in a body is that body's local on every line of it.
   *
   * Populated per def chunk by the walkers that publish it; each language owns
   * its binding forms and scoping rule (Ruby, whose locals are lexical, drops a
   * name read as a receiver before its first assignment — bd
   * tea-rags-mcp-m99j1.1.59). Absent on any other chunk and when the def binds
   * nothing.
   */
  assignedLocals?: string[];
  /**
   * Per def chunk: every local and ivar the def assigns → the 1-based lines of
   * its assignments, ascending (bd tea-rags-mcp-2m83f.43). Residual receiver
   * narrowing splits one receiver text into two receivers at each assignment
   * between its calls. Populated by the Ruby walker; absent when the def assigns
   * nothing.
   */
  localAssignmentLines?: Record<string, number[]>;
  /**
   * Which of this chunk's `localBindings` are EXACT constructions — name →
   * binding lines, see {@link ConstructedLocalLines} (bd tea-rags-mcp-0qaht.66).
   * Set by the walkers that can prove one; absent when the chunk has none.
   */
  constructedLocals?: ConstructedLocalLines;
  /**
   * Positional-arity envelope of the method definition this chunk represents
   * (bd xlnub). Populated by the Ruby walker for `method` / `singleton_method`
   * nodes. Undefined for non-method chunks and for languages whose walkers
   * don't compute arity.
   */
  arity?: AritySignature;
  /**
   * Positional parameter NAMES of the method definition this chunk represents,
   * in declaration order (bd tea-rags-mcp-bvalc). Only the LEADING run of
   * plain required positionals is recorded — the list is truncated at the first
   * optional / splat / keyword / block parameter, past which a call site's
   * argument index no longer corresponds to a fixed parameter. Empty run ⇒
   * undefined.
   *
   * Kept beside {@link AritySignature} rather than inside it: arity is
   * persisted on `SymbolDefinition` and consumed by the arity narrower, while
   * names exist only to map a call site's argument POSITION to a parameter
   * NAME at the pass-1→pass-2 barrier.
   */
  paramNames?: string[];
  /**
   * The parameter-typing FOLD COORDINATE of the definition this chunk holds —
   * `<classKey>#<method>` / `<classKey>.<method>`, spelled under the key
   * contract on {@link KnownTargetCallArgs} (bd tea-rags-mcp-m99j1.1.17).
   * The fold indexes `paramNames` under it, and pass-2 reads the folded
   * parameter types back under it when seeding this chunk's `localBindings`.
   *
   * Absent ⇒ consumers use `symbolId`, which IS the coordinate when the
   * language's class key is its symbolId class prefix (Ruby's fully-qualified
   * constant path — Ruby leaves this unset). A walker whose class key differs
   * from that prefix (Python's file-qualified `relPath::Cls` against a
   * `Cls#m` symbolId) MUST spell it here: the trajectory never re-spells keys.
   */
  paramCoordinate?: string;
  /**
   * DECLARED access level of the definition this chunk represents (bd xlnub),
   * mapped per language onto one three-value union. Ruby's walker fills it from
   * the class-body visibility state machine (`private` / `protected` / `public`
   * bare calls, inline `private def`, symbol form); every other native language
   * fills it through its declared-visibility pass (bd tea-rags-mcp-jwjyr.1,
   * `<lang>/walker/passes/declared-visibility.ts`, or the def-signature pass for
   * Python). Undefined wherever the language states no provable level — Java
   * package-private, a Python `_name`, a TypeScript declaration outside a class.
   *
   * The same word means different reach per language (Ruby: no explicit
   * receiver; TypeScript/Java: the declaring class; Swift: the file; Go: the
   * package; Rust: the module tree), so a consumer never reads `"private"`
   * without that language's access rule — see `VisibilityAccessPolicy`.
   */
  visibility?: "public" | "private" | "protected";
  /** Keyword-arg signature of the method this chunk represents (bd d9o7o).
   *  Populated by the Ruby walker; undefined for non-method chunks. */
  kwargs?: KwargSignature;
  /** Method yields or takes an `&block` param (bd d9o7o). `false` = proven
   *  non-yielder; undefined for non-method chunks. */
  acceptsBlock?: boolean;
  /**
   * The method this chunk represents is an ABSTRACT STUB — a declaration with no
   * implementation (bd tea-rags-mcp-bcdfe). Populated by the Ruby walker for the
   * three conservative shapes the self-dispatch spec admits: an empty body, a
   * single-statement `raise NotImplementedError`, or a single-statement `super`.
   * Consumed by the codegraph self-dispatch discovery, where a stub is NOT a
   * concrete definition of its member (so the template's hook stays abstract-in-A
   * and the REDIRECT terminal fires).
   *
   * Only ever `true` — absent means "not a stub / not captured", so the field
   * costs nothing on the ~99% of defs that carry a real body. Detection is
   * deliberately narrow: mis-marking a real base method as a stub would fabricate
   * hook edges (spec "Risks" → abstract-stub conservatism).
   */
  isAbstractStub?: boolean;
  /**
   * Declaration kind of the symbol this chunk represents (bd tea-rags-mcp-vi0wx),
   * set by each walker from its own declaration node. Threaded onto
   * `SymbolDefinition.symbolKind` and persisted in `cg_symbols`; absent =
   * the walker recorded none (unknown, never a guessed kind).
   */
  symbolKind?: SymbolDefinitionKind;
}

export interface CallRef {
  /** A model-reference constant anchored at the root; never a method call. */
  absoluteConstant?: true;
  /** A position-scoped is_a? guard on the same Ruby receiver expression. */
  receiverTypeGuard?: { receiver: string; name: string; rootAnchored?: true };
  /** The enclosing method tests the receiver's root against a class (`is_a?`, `case … when Const`): it is polymorphic there. */
  receiverTypeTested?: true;
  /** Source text of the call expression, e.g. `"Foo.bar()"` or `"User.find"`. */
  callText: string;
  /** Receiver part for member calls, `"Foo"` in `"Foo.bar()"`. `null` for
   *  free calls like `"bar()"`. */
  receiver: string | null;
  /** Member part for member calls, `"bar"` in `"Foo.bar()"`. The free-call
   *  name otherwise. */
  member: string;
  startLine: number;
  /**
   * 0-based column of the call expression's start on `startLine` (bd
   * tea-rags-mcp-0qaht.55) — what places the call against a binding's
   * `conditionSpan` on the same line. Optional: ABSENT means unknown, and the
   * call reads every binding exactly as before. The Ruby walker records it for
   * a call inside the condition of a modifier guarding an assignment, the one
   * place a same-line position decides which binding is in force.
   */
  startColumn?: number;
  /**
   * Position of the call's member-name token — the `b` of `a.b()`, the last
   * segment of `a::b()`, the name of `m!()` (bd s3i8m.6 R3-1): 1-based line,
   * 0-based UTF-16 column. What a compiler-grade index (the rustc driver)
   * keys a reference by, and what tells a nested call from the call it sits
   * in when both start at one column. Optional: ABSENT means unknown.
   */
  memberStartLine?: number;
  memberStartColumn?: number;
  /**
   * The receiver exactly as the source spells it, where a language's
   * `receiver` normalizes sugar away: Swift strips optional chaining and
   * force unwraps (`a?.b!` → `a.b`) so the receiver matches the names
   * bindings are keyed by, and only this text still says which links read a
   * member off an `Optional` and which off what it wraps (bd
   * tea-rags-mcp-y99pg.33). Absent when identical to `receiver`.
   */
  writtenReceiver?: string;
  /**
   * Present when this call dispatches through a lookup table
   * (bd tea-rags-mcp-n0zj). The resolver expands it to fan-out edges over
   * the run-global tables and SKIPS normal receiver resolution for this
   * call. See `DispatchRef`: `field: null` ⇒ S2 (the entry is the
   * function), `key: null` ⇒ dynamic key (fan-out all entries).
   */
  dispatch?: DispatchRef;
  /**
   * Present when this NORMAL call passes a dispatch candidate-set as an
   * ARGUMENT (bd tea-rags-mcp-n0zj). `receiver`/`member` still identify
   * the callee so the resolver can resolve which function is called, then
   * join `argIndex` against that callee's `callbackParams`: if the callee
   * invokes the parameter at `argIndex`, the callee fans out to the
   * candidates. The candidate mirrors `dispatch` — it may itself be
   * `TABLE[k].field` or a dispatch-bound local.
   */
  dispatchArgs?: { argIndex: number; candidate: DispatchRef }[];
  /**
   * Set by the walker when this call is a dynamic dispatch whose target is NOT a
   * statically-known literal — `send(var)` / `public_send(expr)` / `__send__(x)`
   * with a non-literal first argument. The codegraph counts an UNRESOLVED
   * dynamicSend as `callsUnresolvable` (statically undeterminable), excluded from
   * the resolveSuccessRate denominator — distinct from `externalSkipped`
   * (framework) and from a genuine internal miss (bd cai0).
   */
  dynamicSend?: boolean;
  /**
   * The literal `<receiver>.call(…)` / `.apply(…)` / `.bind(…)` member call the
   * walker UNWRAPPED this ref from (bd tea-rags-mcp-f2u54). `receiver`/`member`
   * above name the invoked function; this names the invoker as written.
   *
   * The unwrap is a syntactic bet that the invoker's receiver is a function. It
   * is wrong whenever the receiver is an OBJECT whose type declares a member of
   * that name — `this.connection.call(fn)` on a class with a real `call` method
   * — and only the resolver, holding the symbol table, can tell the two apart.
   * So the walker keeps both readings and the resolver picks (bd
   * tea-rags-mcp-g7h1y).
   */
  functionInvokerSite?: { receiver: string; member: string };
  /**
   * The callee is a PARAMETER of an enclosing def (P2, bd
   * tea-rags-mcp-m99j1.1.19): `view_func(*a)` inside `wrapped`, inside
   * `def csrf_exempt(view_func)`. `ownerSymbolId` is the chunk symbolId of the
   * def that declares the parameter — the nearest def binding the name, seen
   * through closures — and `position` its CALL-SITE position (a method's
   * receiver takes none). Absent when any def between the call and the owner,
   * or the owner itself, rebinds the name. Read with
   * `FileExtraction.callableArgSources`. Python only.
   */
  calleeParam?: { ownerSymbolId: string; position: number };
  /**
   * Set by the walker when this call site is a JSX component tag rather than a
   * call expression — `<Foo prop={x} />`, which is sugar over
   * `React.createElement(Foo, …)` (or the automatic runtime's `jsx(Foo, …)`).
   * `member` is the tag's own name and `receiver` the qualifier of a dotted tag
   * (`<UI.Panel />` → `UI` / `Panel`), so every receiver-shaped pass reads the
   * site exactly as it reads `UI.Panel()`.
   *
   * Load-bearing for the JSX resolution pass, which locates the site by JSX AST
   * shape (`JsxOpeningElement` / `JsxSelfClosingElement`) rather than by
   * `CallExpression` and must not pay for a Program build on ordinary calls
   * (bd tea-rags-mcp-b4pvp).
   */
  jsx?: boolean;
  /** Positional argument count at the call site (bd xlnub). */
  argCount?: number;
  /** Keyword-arg key names at the call site (bd d9o7o). */
  kwargKeys?: string[];
  /** Call passes a `**opts` double-splat — unknown runtime keys (bd d9o7o). */
  hasKwargSplat?: boolean;
  /** Call passes a block (`{ … }` / `do … end`) (bd d9o7o). */
  passesBlock?: boolean;
  /** Constant root of the Ruby call producing the collection for a symbol-to-proc call. */
  blockPassSourceConstant?: string;
  /**
   * Per-POSITION argument atoms (bd tea-rags-mcp-emazx): a name-shaped Symbol /
   * String literal, or a bare identifier; `null` for anything else. Truncated at
   * the first argument that breaks positional correspondence (splat, keyword
   * pair, block-pass), trailing nulls trimmed, absent when every slot is null.
   * Read by the self-dispatch argument channel: at a call site a literal
   * composes a hook name, inside a template body an identifier names the
   * parameter it forwards.
   */
  positionalArgAtoms?: readonly (CallArgAtom | null)[];
  /**
   * The source text of each argument a parameter could be typed from (bd
   * tea-rags-mcp-2m83f.44): `positional` per position, truncated at the first
   * argument that breaks positional correspondence (splat, keyword pair,
   * block-pass), `null` for a literal; `keyword` per passed key. Typed in pass 2
   * by the language's resolver against the caller's bindings, then bound to the
   * callee's parameters once the call has a single exact edge. Absent when no
   * argument is typeable.
   */
  argExprs?: CallArgExprs;
  /**
   * The dispatched-name TEMPLATE of a `send` / `public_send` / `__send__` whose
   * name is an interpolated string or symbol with exactly ONE interpolation of a
   * bare identifier — `send("can_#{ability}?")` →
   * `{ prefix: "can_", suffix: "?", identifier: "ability" }` (bd
   * tea-rags-mcp-emazx). Absent for anything computed.
   */
  sendNameTemplate?: SendNameTemplate;
}

/** Argument expressions a callee's parameters may be typed from (bd tea-rags-mcp-2m83f.44). */
export interface CallArgExprs {
  readonly positional?: readonly (string | null)[];
  readonly keyword?: Readonly<Record<string, string>>;
}

/** One positional call argument, as far as the self-dispatch argument channel reads it (bd emazx). */
export type CallArgAtom = { readonly literal: string } | { readonly identifier: string };

/** `prefix#{identifier}suffix` — the dispatched name a dynamic `send` composes (bd emazx). */
export interface SendNameTemplate {
  readonly prefix: string;
  readonly suffix: string;
  readonly identifier: string;
}

/**
 * Sink the chunker writes to. The codegraph enrichment provider implements
 * it. Call order: `write(extraction)` once per file → `finish()` once per
 * ingest batch.
 */
export interface ExtractionSink {
  write: (extraction: FileExtraction) => Promise<void>;
  finish: () => Promise<void>;
}

/**
 * One call site whose callee is pinned — one exact static edge, or every arm of
 * a cone — with each argument's type or `null` when untyped (bd
 * tea-rags-mcp-2m83f.44). A cone site is one observation per arm.
 */
export interface CallerArgObservation {
  /** The callee's symbolId — the parameter-typing coordinate. */
  readonly target: string;
  /**
   * How many arms the site's cone resolved to (bd tea-rags-mcp-m99j1.2.1); absent
   * for a single-edge site. Each arm carries the site's arm count, so a reader
   * counts call SITES instead of (site, arm) pairs.
   */
  readonly arms?: number;
  /** Per position, up to the first argument that breaks positional correspondence. */
  readonly positional: readonly (RubyTypeRef | null)[];
  /** Keyword argument name → type. */
  readonly keyword?: Readonly<Record<string, RubyTypeRef | null>>;
  /** Positional argument count; absent when a splat makes it unknowable. */
  readonly argCount?: number;
  readonly hasKwargSplat?: boolean;
}

/** A persisted {@link CallerArgObservation} with the file that made it and that file's language (bd tea-rags-mcp-2m83f.49). */
export interface PersistedCallerArgObservation {
  readonly sourceRelPath: string;
  readonly language: string;
  readonly observation: CallerArgObservation;
}
