import type { LanguageCapability } from "../../../contracts/types/language.js";
import { testFiles } from "./test-files.js";

export const capability: LanguageCapability = {
  language: "ruby",
  languageVersion: {
    policy: "grammar-bounded",
    evidence: "tests/core/domains/language/capability/version-policy.test.ts",
    limitations:
      "Installed grammar and project fixtures bound Ruby syntax; no Ruby/MRI release range or runtime conformance certified",
  },
  ast: {
    tier: "full",
    engine: "tree-sitter",
    grammarPackage: "tree-sitter-ruby",
    hooks: [
      { name: "rspecFilter", short: "RSpec block grouping" },
      { name: "commentCapture", short: "comment attachment" },
      { name: "rspecScopeChunker", short: "spec scope splitting" },
      { name: "bodyChunker", short: "method-body splitting" },
    ],
  },
  tests: {
    tier: "high",
    detection: "*_test.rb / *_spec.rb",
    tech: "RSpec scope chunker (one chunk per example, ancestor setup injected)",
  },
  testFiles,
  codegraph: {
    tier: { untyped: "high", yard: "maximum", "rbs/sorbet": "tbd" },
    summary:
      "15-strategy chain + 4 dispatch components + 20-grammar DSL catalogue + YARD type-source + db/schema.rb column accessors",
    tech: "15-strategy chain + 4 dispatch components (table/union/cone/dynamic) + 20-grammar DSL catalogue + arity/kwarg-narrowed fan-out (corpus-adaptive p99 cap) + YARD type-source + db/schema.rb column accessors + naming-convention receiver typing for bare and @ivar receivers (subtype-gated) + .rake chunked as the Rake DSL (task id ns:task, chunk type function, task calls attributed to the task)",
    // Kind roles (bd tea-rags-mcp-jqvbn, spec §1a).
    // Ruby never calls a class by its bare name: `Money(x)` is a METHOD, and the
    // class is only the receiver of `Money.new`.
    symbolKindRoles: {
      callee: new Set(["function", "method"]),
      receiver: new Set(["class", "module", "constant", "function", "method"]),
    },
  },
  // codegraphSchema 2: bd tea-rags-mcp-ex28m — see typescript/capability.ts.
  // walker 2 (bd tea-rags-mcp-kumq2): `lookupRubySymbolsByShortName` restricts every short-name
  // lookup to Ruby symbols, which moved resolver TARGETS on a polyglot repo (11 cross-language
  // picks on mastodon with its `.contextignore` skipped) — a persisted pass-2 result needs the
  // recompute. The kernel relocations in 63832af60..main stayed byte-identical on Ruby — both the
  // walker's extraction and the resolver's targets, measured cross-checkout against 63832af60
  // (bd tea-rags-mcp-e8wbs; the numbers live in that commit body, not here).
  // walker 3 (bd tea-rags-mcp-39xca.9): `self.table_name` overrides are now persisted in each
  // file's pass-1 slice and hydrated at the barrier. Rows written earlier do not carry them,
  // and only a re-walk can backfill them, so the recompute is what makes incremental runs see
  // the overrides.
  // walker 5: a `Const.call` entry whose delegated `#call` is overridden below the
  // delegating class method now lands on that override, and a `super`-delegating
  // override inherits its ancestor template's hook (persisted as `superDelegates` in
  // the pass-1 slice). Edges that sat on the shared `KindOfService.call` node move,
  // and rows written earlier carry no `superDelegates`, so only the recompute moves them.
  // walker 7: bd tea-rags-mcp-nbf8q — the facade answers `hasInProjectDefinition`
  // from Ruby files only, so a miss whose only namesake is a `.ts` / `.py`
  // declaration books as `noInProjectDef` instead of `missWithInProjectDef`.
  // No edge moves; the persisted resolve rate does, and only a recompute
  // rewrites a `cg_run_stats` row the previous walker tallied.
  // walker 8: bd tea-rags-mcp-nbf8q item 4 — the dynamic fan-out cap reads Ruby's
  // own defs-per-member p99 (`RUBY_FANOUT_POPULATION`), not the polyglot corpus
  // one: taxdome 19, not 16. Fans of 17–19 survivors a walker-7 index recorded as
  // `ambiguous` become edges. Bumped past an unreleased 7 because a worktree
  // build may already have stamped an index at it.
  // walker 8: bd tea-rags-mcp-4p3sb.3 — the walker publishes `identifierDeclarations`
  // (params, locals, ivar fields, `X.new` constructor types) for the naming
  // lexicon. Rows written by walker 7 carry none, so only the recompute adds them.
  // walker 10: the naming-lexicon branch (4p3sb.3 as 8, 4p3sb.16 as 9 there)
  // merged with nbf8q item 4 (8 here); neither parent's index holds both.
  // walker 5: release v1.44.2 shipped walker 4 and a release cycle gets ONE
  // walker bump, so every branch-local number above collapses into 5.
  // Same walker 5, bd tea-rags-mcp-ffxfc: every class / module body carries a
  // member census on `cg_type_declarations` (migration 040) — `def`s are
  // methods, `attr_*` names and `Struct.new` / `Data.define` symbols fields; the
  // resolver's `cg_symbols` rows are unchanged.
  // Same walker 5, bd tea-rags-mcp-bjfa0: a constant reached through a value
  // (`adapter::Client.new`) types no return, local or binding; the RTA
  // instantiation set keeps its lexical reading, so persisted edges do not move.
  // chunking 2: bd tea-rags-mcp-j4jrn — the class-body grouper sizes groups to
  // the cap less the reserved header prefix, so a group that the header used to
  // push over the cap is no longer line-cut into `#partN` windows; the cut
  // points and chunk ids of such classes move.
  // walker 6: bd tea-rags-mcp-0qaht — class variables (`@@x`) and memoization
  // (`x ||= v`) publish `identifierDeclarations` rows, and accessor macros
  // declare `field` rows; a walker-5 index carries none of them, so only the
  // recompute adds them to the naming lexicon.
  // walker 8: bd tea-rags-mcp-44cpv (c-1=a). A class whose own methods are all
  // `initialize` — or that defines none, its body holding only attr accessors
  // and constants — leaves the type-abstractness census. Recompute:
  // `--force-enrichments codegraph --languages ruby`.
  // walker 9: bd tea-rags-mcp-zy6hx — field-access facet pass. The walker
  // publishes `fieldAccesses` (`@x`, `@@x`, a parameter's `p.x`, read / write)
  // for `cg_symbols_edges_field`; a walker-8 index has no rows.
  // walker 10: bd tea-rags-mcp-2m83f.34 — `has_one_attached` / `has_many_attached`
  // readers return `ActiveStorage::Attached::One` / `::Many`, and the facade answers
  // `residualExclusion`, so a walker-9 index holds residual rows for column and
  // Rails-framework callees no menu can name.
  // walker 10: bd tea-rags-mcp-2m83f.35 — timestamp columns and attachment tails
  // beside non-project facts leave the residual rows.
  // walker 10: bd tea-rags-mcp-2m83f.32.3 — an AR relation chain resolves the
  // next scope on its model (`Firm.without_deleted.available_for`, a query-method
  // head, a concern's scope typed over the includer), so a walker-9 index holds
  // residual rows and namesake edges for those calls.
  // walker 10: bd tea-rags-mcp-2m83f.36 — attr_reader / attr_accessor return the
  // type of the @ivar they read, so a walker-9 index holds residual rows for
  // reader calls on typed fields.
  // walker 10: bd tea-rags-mcp-2m83f.32.5 — the dynamic fan-out defers a relation
  // chain the `relationChain` pass pins, so a walker-9 index holds residual rows
  // and namesake edges for convention-rooted chains (`document.….documents.ordered`).
  // walker 10: bd tea-rags-mcp-2m83f.42 — an untyped owner's link is typed by the
  // return every candidate agrees on (`record.firm` → `Firm`), so a walker-16
  // index lacks the downstream edges of overflow hops (`record.firm.name`).
  // walker 10: bd tea-rags-mcp-2m83f.24 — a Rails framework instance member on an
  // untyped receiver (`form.save!`, `value.presence`) is externalSkipped unless a
  // namesake sits in the AR model hierarchy, so a walker-9 index holds residual
  // rows and recall misses for those calls.
  // walker 10: bd tea-rags-mcp-2m83f.44 — calls carry `argExprs` and a parameter
  // is typed from its exact-edge callers (`perform(record)` called with an
  // `Invoice`), so a walker-9 index lacks the edges of calls on parameters.
  // walker 10: bd tea-rags-mcp-2m83f.43 — def chunks carry `localAssignmentLines`,
  // so residual receiver narrowing splits a reassigned receiver; a walker-19
  // index groups the calls of a reassigned local as one receiver.
  // walker 10: bd tea-rags-mcp-2m83f.48 — every argument of `include A, B`, `send(:include, X)`,
  // `X.include(Y)`, `X.class_eval { include Y }`, `base.include(Y)` in an `included` hook and a
  // top-level `include` are recorded; an unreadable mixin publishes `unresolvedMixinClasses`,
  // so a walker-9 index misses the reachable overrides of frameworkOverride residual sites.
  // walker 10: bd tea-rags-mcp-2m83f.49 — `argExprs` carry constant paths and
  // canonical literals, so a parameter is typed from `perform(Firm)` (class form)
  // and a literal caller disagrees with a project-typed one; a walker-9 index
  // lacks those parameter types and their edges.
  // walker 10: bd tea-rags-mcp-2m83f.46 — residual rows carry their receiver group and its
  // class targets (`[["Invoice", "Invoice#save"]]`), so the pass asks one class question per
  // group; a walker-9 index holds ungrouped rows and asks per site.
  // walker 10: bd tea-rags-mcp-2m83f.51 — each class target carries its return type and the
  // row names the group of the next chain hop, so an accepted class types `record.firm.name`;
  // a walker-9 index propagates nothing downstream.
  // walker 10: bd tea-rags-mcp-2m83f.53 — a receiver splits into hops at bracket depth
  // zero (`Serializer.new(result.data).as_json` types the constructor's class), `x.class`
  // types as x's class, and a member on an untyped `x.class` with no project class method
  // is external; a walker-9 index leaves those sites in the residual.
  // walker 10: bd tea-rags-mcp-2m83f.52 — a receiver named after a project module narrows to its
  // includers, a member reached only as a framework override no longer empties the constraint
  // set, and an `x.class` receiver is offered class-level members only; a walker-9 index keeps
  // the wider sets and offers `x.class` instance methods.
  // walker 10: bd tea-rags-mcp-2m83f.56 — `assoc.first` / `.find_by(...)` on a has_many / habtm
  // reader (and `@x ||= ` over it) returns the association's element class, read from
  // `source_type:` on a polymorphic through; a walker-9 index leaves `firm.owner.user` untyped.
  // walker 10: bd tea-rags-mcp-2m83f.55 — a class reading a member as a schema column stays in
  // the group's class targets (no target, the column type as its return), and a site every
  // narrowed class reads as a column moves to `noInProjectDef` (`schemaAttribute`) with its
  // over-cap aggregate dropped; a walker-9 index keeps column readers out of the menus and
  // the column reads in the miss.
  // walker 10: bd tea-rags-mcp-2m83f.58 — a `self.class` receiver in an instance method is the
  // enclosing class: `self.class.m` lands on its singleton `m` (coned over subclasses redefining
  // it) and `self.class.new` on its `initialize`; a walker-9 index leaves both to the residual.
  // walker 10: bd tea-rags-mcp-2m83f.59 — a constant receiver's `new` (`C.new`, `A::B.new`) follows
  // the same constructor rule: a declared singleton `new`, else the `initialize` C's ancestry finds;
  // a walker-9 index leaves those calls on C's file-only edge.
  // walker 10: bd tea-rags-mcp-2m83f.60 — a `&block` parameter and a `proc { }` / `lambda { }` /
  // `-> { }` local are typed as core `Proc`, so their `.call` is external; a module's singleton
  // method is never reached through `x.class`, and a `::A::B` receiver reads as a constant; a
  // walker-9 index leaves those calls in the residual.
  // walker 11: bd tea-rags-mcp-q1g6s.10 — `method(:x)` / `public_method(:x)` edge to `#x`;
  // a class method's bare self reads are no self-dispatch hooks; a framework verb on self
  // no longer lands on an unrelated project namesake; `perform_async_<x>` wrappers dispatch
  // to the worker's entrypoint. A walker-10 index keeps the old edges until a recompute.
  // walker 12: bd tea-rags-mcp-m99j1.2.3 — the name-matched fan-out declines a call
  // whose receiver is evidenced to be a value of a core class: a Ruby core member on
  // an untyped receiver (`x.keys` → a project namesake), a chain whose last hop the
  // framework supplies on a root no evidence types (`record.errors.add`), and a
  // `%w[...]` / `%i(...)` literal; only a def on a reopened core class answers
  // (`String#blank?`). A declined call is `coreAmbiguous` or `externalSkipped`; a
  // walker-11 index keeps the wrong-type `dynamic` edges until a recompute.
  // Same walker 12, bd tea-rags-mcp-m99j1.2.1 — callers that pass different
  // classes type a parameter as their UNION (none untyped), a call resolved
  // through cone edges feeds its arguments to every arm, and a union-bound
  // receiver is never read as its first arm (no file-only edge into that arm's
  // file for a member no arm defines). A walker-11 index keeps those edges.
  // Same walker 12, bd tea-rags-mcp-pnut3 / jbib0 / nkar2 / snfen (found by the
  // 2026-12-01 live validation) — a `%w` / `%i` literal is an Array whatever its
  // delimiter, so it is no element reference (`%i[a b].first` reaches
  // `Array#first`) and a call on it no project patch answers is `externalSkipped`;
  // a class that merely spells a core class inside a namespace (`Project::Hash`)
  // is no reopen of it and answers no core-typed receiver; the caller-parameter
  // pass counts a cone site once.
  // Same walker 12, bd tea-rags-mcp-m99j1.2.1 (the monolith labelling of
  // 2026-12-01) — a member the framework answers (`save!`, `id`, `nil?`,
  // `class`, `message`) that the typed receiver's chain does not declare is no
  // file-only edge into the type's file: the call is `externalSkipped`. A chain
  // rooted in a typed value whose hop is DECLARED to leave the project (a
  // `has_one_attached` accessor, bd tea-rags-mcp-6vpb3) fans to no namesake. A
  // forwarded union argument is evidence for each of its arms, so the callee's
  // parameter types (bd tea-rags-mcp-1rxqg). The monolith re-measure sharpened
  // it: a receiver typed through a bound call (`user = signer.user`) is the
  // exact chain's, so it no longer fans to namesakes (bd
  // tea-rags-mcp-94b5a); the file-only edge stays when an in-project subtype
  // declares the member (bd tea-rags-mcp-6dbms); a relation of a project class
  // keeps the chain in the project (bd tea-rags-mcp-51t5g); a hop declared only
  // on a subtype still says what it yields (bd tea-rags-mcp-j9thb). A second
  // re-measure narrowed it: only a FRAMEWORK member keeps the fan off a local
  // assigned from a call — any other keeps its name match, often the right edge
  // (bd tea-rags-mcp-qgmm6); through a relation only the query interface's own
  // members (`exists?`, `pluck`) leave, a scope keeps the name match (bd
  // tea-rags-mcp-8s85u, s4oiz); names are matched by the project's own spelling
  // of the class, a bare one resolved lexically first (bd tea-rags-mcp-6dbms,
  // j9thb); the accessors Rails generates (`body_previously_was`,
  // `Model.column_names`) are framework members, a receiver typed `Object`
  // reaches nothing by file-only, nor does a member only the subtypes declare
  // unless they share the type's file, and callers agreeing on `Object` type
  // nothing. Through a relation the name match keeps what the model and its
  // ancestors declare — a scope, and a reader too, since `X.from(arg)` is typed
  // as a relation by the query vocabulary — and otherwise the class methods of
  // the name; `present?` on a relation is the framework's (bd tea-rags-mcp-e399r,
  // nbwox). A bare association class (`Task`) is read by the project's spelling
  // of it (`Workflow::Task`), else by its last segment, before an arm of the
  // chain is dropped (bd tea-rags-mcp-oahaw, ag8ww). A chain leaves the project
  // only through a hop BEFORE the called member: a reader declared on a project
  // type is reachable whatever it answers (bd tea-rags-mcp-bafe8). A declared
  // value's BARE class is read from the scope that declares it (`Payload` on
  // `OutboxEvent#payload`), as the fact-qualified bindings already do. The
  // caller's nesting is one level per NAME — a compact declaration (`class A::B
  // ::C`) is one scope segment — and every name the project gives a bare class
  // is asked, the one that declares the member answering (bd tea-rags-mcp-j9thb,
  // ag8ww, k7l81). A self-call WITH arguments (`current(id)`) types its receiver
  // by the caller's return fact as the nullary call does (bd tea-rags-mcp-qbc8x).
  // A FLAT return fact's bare class is read from the one type that defines
  // the member (bd tea-rags-mcp-furdj); a constructor's keyword argument types
  // `initialize`, and `@ivar = <param>` copies take the callers' types (bd
  // tea-rags-mcp-k7l81). `attribute :name, <cast>` types its reader by the cast —
  // a column symbol's value class, a project class's `to_type` caster its
  // instances — over the schema column of the same name (bd tea-rags-mcp-bafe8).
  // A column reader the SCHEMA synthesises takes the chain out of the project;
  // a module's includers declare the member the module only documents (bd
  // tea-rags-mcp-uf3bo). A method whose every exit answers `nil` declares it
  // (bd tea-rags-mcp-mmre6). A whole `[...]` / `{...}` literal is a literal of
  // a certain class, not an element reference (bd tea-rags-mcp-wc2ga). The
  // residual closure narrows only a receiver the resolver cannot type
  // (`receiverTyped`, bd tea-rags-mcp-k6shc). A receiver typed by a BARE class name
  // keeps only the namesakes on classes of that name (bd tea-rags-mcp-furdj); a
  // service entry that self-instantiates hands its keyword arguments to
  // `initialize` by name (bd tea-rags-mcp-k7l81). A fact's RELATIVE class name
  // (`Question::Condition` inside `…::Question`) reads from the declaring scope
  // (bd tea-rags-mcp-kd3te); a relation the annotation names without its model
  // is the fan's relation, not a typed receiver (bd tea-rags-mcp-51j76). An
  // `attribute` cast is read under its owner only, never in the flat bare-name
  // map (bd tea-rags-mcp-kd3te, 2h59t). A receiver a FACT types by a bare class
  // name — a parameter typed by its callers, spelled as the association was —
  // is read from the caller's nearest namespace, one level per name, as the
  // naming convention reads it (bd tea-rags-mcp-ikvmh); a written receiver typed
  // with a MODULE reads its includers' agreed declaration (bd tea-rags-mcp-82c5q).
  // A bare-name namesake must stand in the caller's own namespace (bd
  // tea-rags-mcp-01my6).
  // A class that includes `Singleton` answers `instance` with an instance of
  // itself, as `new` does (bd tea-rags-mcp-7haew).
  // chunking 3: bd tea-rags-mcp-k0602 — a `.rake` file is chunked as the Rake DSL: one
  // `function` chunk per task / multitask / file / rule, addressed by its namespace-qualified
  // Rake name (`billing:sync`), `desc` attached; a chunking-2 index holds a `.rake` file
  // as plain Ruby (`--force --file-extension .rake`). Same chunking 3 (one bump per
  // release), bd tea-rags-mcp-30qdc: a class-body group under the 50-char floor (`private`,
  // a lone `include`) folds into a neighbour body chunk instead of being dropped, and a
  // `def` under the child floor is declared by the body chunk holding it
  // (`memberSymbolIds` `Owner#m` / `Owner.m`); `--force --languages ruby` repopulates.
  // Same chunking 3, bd tea-rags-mcp-mfnvp: a value-class container's member chunks are
  // headed by its whole assignment row (`Row = Struct.new(…) do`), nested or top-level.
  // Same chunking 3: a container's leading comment block joins its header block
  // (`lineRanges`, `startLine`); a body-less nested `class X < Y; end` is a member
  // (`Owner::X`); header text keeps row indentation and one blank row per gap; a
  // top-level leaf chunk opens with its comment by the same method rule.
  // Same chunking 3, bd tea-rags-mcp-5ivtb: a class-level DSL statement is declared by
  // its body chunk (`Owner#chapters`, `Owner.recent`, `Owner.validates :title`), and a
  // multi-line statement's continuation rows stay in its own body chunk.
  // Same chunking 3 (one bump per release), bd tea-rags-mcp-9f0yn.3: container rows are
  // grouped per run between two extracted children, so no header chunk spans a method,
  // and every fold stays inside its run: a visibility-only group (`private`,
  // `module_function`) joins the next group of its run whatever the class header
  // length, the previous one when last, and keeps its own chunk when alone.
  // chunking 4: bd tea-rags-mcp-50v59 — a comment directly after `describe … do`
  // (before the first statement) parents to the do_block, not the body, so the
  // RSpec scope reader never collected it and the line sat in no chunk. RSpec now
  // opts into collectRowsAboveBody (Rake's k0602 behavior); a chunking-3 index
  // still drops those lines (`--force --languages ruby` repopulates).
  // walker 14: owner-keyed attribute casts type bare readers without rich inferred facts (bd m99j1.2.7).
  // walker 15: caller-derived Ruby fields carry every nominal union arm to shared dispatch (bd 58rsl).
  // walker 16: incomplete caller evidence agrees after removing nominally covered votes (bd 58rsl).
  // walker 17: pending rooted returns materialize only against exact declarations (bd rseza).
  // walker 18: rooted association literals publish canonical pending references (bd m99j1.2.8).
  // walker 19: dominating receiver guards narrow existing union arms per call (bd m99j1.2.2, 55cz9).
  // walker 20: a rooted overwrite retires the previous ready association fact (bd rseza).
  // walker 21: bare association votes resolve by their declaring namespace before agreement (bd nlgnr).
  // walker 22: declaration scope belongs only to winning explicit association literals (bd nlgnr).
  // walker 23: bd tea-rags-mcp-m99j1.2.2 — for targets and modifier-condition writes invalidate receiver guards.
  // walker 25: bd tea-rags-mcp-58rsl — inferred declared classes retain nominal subtype cones.
  // walker 24: bd tea-rags-mcp-58rsl — retain inferred-bound ambiguity while preserving direct members and unions.
  // walker 26 (bd tea-rags-mcp-m99j1.2.8): direct-body call results retain an owner-qualified convention edge; persist the unconditional assignment marker.
  // walker 27: bd tea-rags-mcp-58rsl — inferred module bounds retain includer cones with the existing RTA pruning and cap.
  // walker 28: bd tea-rags-mcp-58rsl — cone arms respect method form, qualified ownership and mixin side; a union miss never expands its first arm.
  // walker 29: bd tea-rags-mcp-58rsl — normalize nullable receiver unions before blocking first-arm CHA fallback.
  // walker 30: bd tea-rags-mcp-58rsl — observed-union misses decline CHA and namesake fans without masking external classification.
  // walker 31: bd tea-rags-mcp-7xxqd — self.class reader bindings retain singleton sibling constructor types, including external classes.
  // walker 32: bd tea-rags-mcp-yeaf0 — bare receiver fans retain declared ancestor families and respect the receiver side.
  // walker 33: bd tea-rags-mcp-x092p — normalized query-result guards retain framework ownership without changing inferred receiver types.
  // walker 34: single-host concern delegation is recorded before hook discovery (bd spei3).
  // walker 35 (bd tea-rags-mcp-1r591): positioned ||= write agreement types caller arguments and their ivars.
  // walker 36 (bd tea-rags-mcp-1uqa8): bare calls in synthetic method children retain the class owner.
  // walker 37 (bd tea-rags-mcp-m99j1.2): scope lambdas record implicit scope sends at query-chain heads.
  // walker 38 (bd tea-rags-mcp-m99j1): nominal member lookup qualifies ancestors at their declaration.
  // walker 39 (bd tea-rags-mcp-jn5os): bare association introspection does not resolve to a foreign helper.
  // walker 40 (bd tea-rags-mcp-kvh7e): positioned chained call results reject unowned file targets.
  // walker 41 (bd tea-rags-mcp-jg1w3): symbol-to-proc calls preserve external enumeration provenance.
  // walker 42 (bd tea-rags-mcp-8wvpq): attribute assignments dispatch to setters on the receiver or its ancestors.
  // walker 43 (bd tea-rags-mcp-8wvpq): compound attribute assignments also record the ordinary getter call.
  // walker 44 (bd tea-rags-mcp-m99j1.3): calls carry whether their method type-tests the receiver root.
  // walker 45 (bd tea-rags-mcp-m99j1.2.6): call-result bindings mark a block-taking right-hand side.
  // walker 46 (bd tea-rags-mcp-m99j1.2.5): classes built by Class.new and registered with const_set are declared.
  // walker 47 (bd tea-rags-mcp-m99j1.2.4): relation single-record reader chains are new walker output.
  // walker 48 (bd tea-rags-mcp-rgogz): the walk publishes `envVariableReads`; a
  // walker-47 index holds no env read of a ruby file.
  // Recompute: `--force-enrichments codegraph --languages ruby`.
  versions: { chunking: 4, walker: 48, codegraphSchema: 2 },
  // Ruby Style Guide: classes and modules CamelCase, methods and variables
  // snake_case, constants SCREAMING_SNAKE — though a constant naming a class or
  // module value is CamelCase, so pascal is accepted there too.
  naming: {
    // A bare call resolves against `self`, so a local named like a method
    // shadows it at the call site.
    implicitSelf: true,
    casing: {
      type: ["pascal"],
      module: ["pascal"],
      method: ["snake"],
      param: ["snake"],
      local: ["snake"],
      field: ["snake"],
      constant: ["screamingSnake", "pascal"],
    },
    // Core classes, plus the YARD spellings (`Boolean`, `nil`, `void`) the YARD type source emits.
    nonConceptTypes: [
      "String",
      "Integer",
      "Float",
      "Numeric",
      "Symbol",
      "Hash",
      "Array",
      "Set",
      "NilClass",
      "TrueClass",
      "FalseClass",
      "Object",
      "BasicObject",
      "Proc",
      "Boolean",
      "nil",
      "void",
      // Core value types: a variable holding one is named by its role (`expires_at`, `cutoff`), not the type.
      "Time",
      "Date",
      "DateTime",
      "BigDecimal",
      "Rational",
      "Complex",
      "Range",
      "Regexp",
      "MatchData",
      "Struct",
      "OpenStruct",
      // Meta types: a class or method passed as a value is named by role (`handler`, `worker_klass`).
      "Class",
      "Module",
      "Method",
      "UnboundMethod",
      // IO and resource handles: named by what they hold (`entry_file`, `tmp_file`), not a concept.
      "IO",
      "File",
      "Tempfile",
      "StringIO",
      "Pathname",
      // ActiveSupport containers and values, listed qualified because the match is exact: role-named too (`payload`, `params`).
      "ActiveSupport::HashWithIndifferentAccess",
      "ActiveSupport::TimeWithZone",
      "ActiveSupport::Duration",
      "ActiveSupport::SafeBuffer",
    ],
  },
  notes:
    "Codegraph trust is corpus-dependent: high untyped, maximum YARD-annotated; un-annotated Rails drops (a prime number, not a language property).",
};
