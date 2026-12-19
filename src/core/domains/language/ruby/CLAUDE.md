# domains/language/ruby — Ruby vertical: walker + type facts, DSL catalogue, resolver chain

## Invariants

- **`super` reverse-consensus emits an edge only when the target is INVARIANT
  across every including class.** The class-keyed walk necessarily misses for
  module methods (`classAncestors[M]` holds M's ancestors, not the includer's),
  so `resolveViaIncludingClasses` (`resolver/strategies/shared.ts`) inverts
  `includedBy`, runs `firstDefinerAfter` over each includer's prepend-aware MRO,
  and returns `null` on ANY disagreement. Why: "pick the most common target"
  looks like free recall and destroys the precision-1.0 argument it rests on.
- **A change that ADDS edges cannot be validated by aggregate metrics** — a
  wrong-type add is invisible in `exactRatio`, since a wrong exact edge still
  counts as exact. Every unit test for receiver/return typing asserts the EXACT
  `targetSymbolId` (`belongs_to :author, class_name: "User"` → `User#name`, NOT
  `Author#name`), paired with a negative guard. Why: a test asserting only "an
  edge exists" goes green while the graph is wrong and the corpus metric rises
  with it.
- **`conventionReceiver` and `constant` are disjoint BY CONSTRUCTION, which is
  what makes parking a constant safe.** The convention shape is
  `CONVENTION_RECEIVER` in `resolver/strategies/ruby-unbound-receiver-types.ts`
  (applied by `conventionReceiverType`, NOT in the strategy file);
  `looksLikeConstant` (`strategies/ruby-constant.ts`) demands an uppercase
  initial. Gate 3 of `conventionReceiver` (13) emits only a PINNED target, so
  its intentional overlap with `explicitRequire` (9) only upgrades. Why:
  loosening either regex couples two passes proved independent, and it shows up
  as moved edges, not a failing test.

## Gotchas

- **Every short-name lookup goes through `lookupRubySymbolsByShortName`
  (`resolver/strategies/short-name-lookup.ts`), never
  `symbolTable.lookupByShortName` directly.** The symbol table is built once per
  run over every `CODEGRAPH_LANGUAGES` extension and carries no `language`
  field, so on a Rails/React repo a `.ts`/`.tsx`/`.js` namesake enters the
  candidate set: it is picked as the target, or it trips a cardinality gate
  (`length <= 1` in `ruby-return-facts.ts`, `length > 0` in
  `ruby-unbound-receiver-types.ts`) and suppresses a valid Ruby answer. Measured
  on mastodon with its `.contextignore` skipped
  (`ruby-resolver-parity.ts --polyglot`): 11 sites picked a `.jsx`/`.tsx`
  component for a serializer association. The helper is a contracts-only file
  beside `strategies/shared.ts`, which re-exports it, so strategies still import
  from one address. Why: `resolveConstant` pins most candidate lists to a file,
  which reads as already-safe — but it reaches that file through the equally
  language-blind `symbolTable.lookup(fq)`.
- **`resolver/strategies/type-propagation.ts` is still the ADDRESS every
  resolver consumer imports, but the chain WALK is not in it.** It still exports
  `typeOfReceiver`, `ivarTypeName`, `CHAIN_MAX_HOPS_DEFAULT` and the vocabulary
  re-exports (the two `CONTAINER_*_METHODS` sets are defined in
  `walker/shared/container-vocabulary.ts`) — while the fold itself moved to
  `kernel/receiver-type-propagation.ts` in E1 seam 3, supplied from here as
  `RUBY_RECEIVER_TYPE_PORTS`. What stayed is what is Ruby: `@ivar` resolution
  over `ivarTypes` then `classFieldTypes`, the nullary self-call receiver, typed
  container index access, `CONST_HEAD` seeding via `declaredReturnType` then the
  gem catalogue, and `CODEGRAPH_RB_CHAIN_MAX_HOPS`. Change any of those here;
  change the walk in the kernel and re-run
  `scripts/spikes/ruby-resolver-parity.ts --before-root <pre-seam checkout>`.
  Why: reading this file for the hop threading finds only the ports, and editing
  the kernel to fix a Ruby-shaped miss moves every other language with it.
- **An untyped owner's link is typed by consensus, never by a single namesake.**
  Ruby's `ownerIndependentMemberType` port (`ruby-consensus-member-type.ts`, bd
  tea-rags-mcp-2m83f.42) answers only when at least two candidates
  `Owner#member` exist, every one of them is an instance method whose return
  `returnTypeOf` reads on its owner, and all of them agree (`belongs_to :firm`
  everywhere → `Firm`). A class-method or top-level namesake, a schema column,
  or one unreadable return refuses the whole answer, and the port is gated on
  `railsVocabularyActive`. The hop itself keeps no edge; only the links after it
  are typed. Why: on TaxDome `firm` alone has 1,164 candidates, and a wrong
  receiver type poisons every hop after it.
- **A parameter is typed from its callers only through exact static edges, and
  only on agreement.** The walker records `CallRef.argExprs` (receiver-shaped
  argument texts, positional up to the first splat / keyword pair / block-pass,
  keyword values by key; a constant as its path, a literal as the canonical
  literal of its core class — `0`, `0.0`, `""`, `:_`, `[]`, `{}`);
  `resolver/call-argument-type.ts` types each one: a literal as an instance of
  its core class, a declared class/module constant in class form, anything else
  with `typeOfReceiver` — never the naming convention. A literal caller is a
  TYPED caller (bd tea-rags-mcp-2m83f.49): it disagrees with a project-typed one
  instead of letting that caller type the parameter alone. The fold, its
  agreement rule (instance or class forms only; with no untyped caller every
  distinct type is kept as a union arm, otherwise votes a sibling vote covers —
  a superclass or included module of another voted type — drop and ONE type must
  remain, with untyped callers ≤ typed ones) and the 3-round fixpoint live
  trajectory-side in `caller-param-pass.ts` / `caller-param-types.ts` (bd
  tea-rags-mcp-2m83f.44); the barrier's constructor-arg fold and any walker
  binding win a shared name. Why: a single typed caller among many untyped ones
  is a sample, and a wrong parameter type poisons every call on it.
- **`resolver/strategies/ancestor-linearization.ts` keeps its signature, but the
  DRIVER moved.** `linearizeAncestors(klass, hierarchy)` and
  `RubyAncestorHierarchy` are unchanged for every importer; the recursion, cycle
  guard, dedupe and memo are `kernel/ancestor-walk.ts` (E2 seam 4), supplied
  from here as `RUBY_ANCESTOR_POLICY`. What stayed is what is Ruby: prepends
  first, then the class, then includes ranked last-declared-nearest, then the
  superclass chain — and Ruby supplies no `boundaryOf`, so every linearization
  reads `closed`. The memo is the kernel's `AncestorLinearizerCache`
  (run-scoped, table-size stamped; the contract is a
  `domains/language/CLAUDE.md` bullet), and Ruby's order reads
  `classPrependedAncestors` and `classExtends` beside `classAncestors`, so
  `RubyAncestorHierarchy` must keep carrying them as cache companions — a
  hierarchy that drops one serves a stale linearization. The flat
  `classAncestors` list still conflates `extend` with `include`; an INSTANCE
  lookup (`side = "instance"`: a `#` caller per `callerAncestrySide`, a receiver
  typed as an instance) filters out the modules the class only `extend`s, read
  off `ctx.hierarchy`'s kind-precise rows (`singletonOnlyMixinsOf`), so that
  side's cache also takes the hierarchy as a companion. Class-side and
  form-unknown callers stay `"unscoped"` and keep the flat list (bd
  tea-rags-mcp-89k7k.35.31). A dropped module is not simply gone: Ruby runs its
  `self.extended(base)` hook, so the instance side puts what that hook
  `base.include`s at the module's position and what it `base.prepend`s among the
  class's prepends (`rubyDirectAncestors` / `rubyDirectPrepends`, fed by the
  walker's run-global `extendedHookMixins` channel). An INSTANCE-side prepend
  read goes through `rubyDirectPrepends`, never `classPrependedAncestors`
  directly, or it loses the hook's prepends. Ruby's MEMBER walk is NOT the
  kernel's: `resolveInstanceMethodInClassChain` (`strategies/shared.ts`) carries
  the prepend pre-pass, the schema-column preference and the file-only fallback
  ordering, none of which are neutral, and it stays here. A file-only fallback
  comes only from the class chain (`rubyFileOnlyStandIns`) or from a module
  whose own file declares the member (`fileOnlyFallbackAdmissible`) — never from
  the nearest mixin merely because its file resolves — and a class reopened
  across files is searched through every declarer, not `resolveConstant`'s one
  file (bd tea-rags-mcp-89k7k.35.32). Change the order here; change the walk in
  the kernel and re-run
  `scripts/spikes/ruby-resolver-parity.ts --before-root <pre-seam checkout>`.
- **The external-member suppression set is `ACTIVE_RECORD_INSTANCE_BUILTINS` in
  `dsl/rails-runtime.ts` — not `dsl/core-members.ts`.** Membership means "the
  Rails idiom cannot override this on a domain object through an explicit
  untyped receiver", not "the corpus showed zero", so `save`/`save!`, `valid?`
  and `to_s`/`each`/`map`/`count` are excluded on purpose. `dsl/core-members.ts`
  is the unrelated bd-83cl7 core-homonym vocabulary, where `each`/`map`/`count`
  ARE members. Why: near-opposite membership — the wrong set flips which members
  get skipped as external.
- **Gem gating parses the `Gemfile` (never the lock), gates the EXTERNAL surface
  too, and the `RUBY_*` consts are the UNGATED full catalogue.**
  `RUBY_DEPENDENCY_MANIFEST` (`gemfile.ts`) reads the ROOT `Gemfile` alone into
  Ruby's `declaredDependencies`; consumers call `catalogueFor(declared)`,
  memoised per set instance; no root Gemfile → no Ruby entry → full catalogue.
  The activation rule itself is the kernel's `FrameworkVocabularyRegistry`
  (`filterActiveFrameworks` and `composeRubyCatalogue` both go through it; its
  absent-vs-empty-manifest semantics are a `domains/language/CLAUDE.md` bullet).
  `composeRubyCatalogue` folds grammar facets AND `isExternalBareCall` / runtime
  builtins over ACTIVE frameworks only, and `filterActiveFrameworks` keeps a
  framework whose `activatedBy` is `undefined`. Why: a gating defect reproduced
  against `RUBY_DSL` looks nonexistent, and a gem module added without
  `activatedBy` is active on every Ruby project.
- **Type-fact precedence is EIGHT ranks, and the residual is upstream FACT
  QUALITY, not lookup.** `RUBY_TYPE_SOURCE_ORDER` (`walker/type-fact-store.ts`)
  is sorbet > rbs > yard > associations > attribute-cast > draper >
  body-last-expr > ast, but only five have a registered source
  (`walker/type-sources/index.ts`); `attribute-cast` is the Rails
  `attribute :name, <cast>` reader shape (`dsl/types.ts`), read under its owner
  only and kept out of the flat bare-name map (bd tea-rags-mcp-kd3te), and
  sorbet and rbs are reserved ranks with no implementation. The 615-miss bucket
  was FALSIFIED as a lookup problem: it is a flat bare-name return map plus
  fictional annotation classes shadowing derived facts via the `.`-vs-`#` key
  split. Why: chasing a wrong receiver type through the propagation engine or
  the MRO walk is the wrong layer.
- **Every Ruby body return is the kernel's `inferReturnTypeName`; the channels
  differ only in PORT SET** (`walker/body-return.ts`, one tail selection
  `rubyBodyTailExpression` in the `walker/shared/body-tail.ts` leaf). The member
  ports (flat `functionReturnTypes` and its owner-keyed twin) never follow a
  binding and type an expression by `constInstanceType` alone — deliberately
  narrower than the service-entry ports in `body-last-expr.ts`. The owner-keyed
  channel's extra shapes (receiverless `new` in a singleton method,
  self-returning tails, constants qualified by lexical nesting, association
  readers and `assoc.first` / `.find_by(...)` element reads) need a
  `RubyMemberReturnOwner`, so the flat channel answers as before; they name the
  DECLARING class, so a subclass receiver of a fluent method gets its parent's
  type. Widening a port set is a measured behaviour change, never a cleanup.
- **A local bound to a call has TWO channels, and only the positioned one knows
  the receiver.** `localCallBindings` is chunk-wide and keeps the OUTERMOST
  method of a chained right-hand side, so `x = Svc.new.call(uri)` records a bare
  `call` — read alone, that is the flat bare-name `functionReturnTypes` map,
  where one `@return` on any `#call` types every service result.
  `callResultBindings` records the argument-free callee chain at its line:
  `typeOfReceiver` folds it for a local with no walker binding
  (`CODEGRAPH_RB_CALL_RESULT_BINDINGS`, default on) and keeps only an answer
  naming a project-declared class (`belongs_to :status` derives a phantom
  `Statu`; a module-only constant is never an instance) or an AR RELATION over
  one — the positioned channel alone also records a paren-less nullary self-call
  (`result = collection_items`), so `localCallBindings` stays silent there. A
  relation-typed local's member is pinned on the model's CLASS
  (`resolveBoundCallTarget`, scopes and `def self.`), and `returnTypeOf` threads
  a relation through declared class facts and the AR query vocabulary, never the
  flat map (bd tea-rags-mcp-89k7k.35.29). And `boundCallReturnType` reads the
  receiver it names, answering over that class when the chain types it
  nominally. Two positional rules guard the self-referential write: a call
  inside a modifier condition reads the binding ABOVE the statement
  (`conditionSpan`, the kernel bullet on `localBindings`), and the right-hand
  side of `x = x.m` keeps a self-typed reading only when it resolves to a member
  that type declares (`isOwnAssignmentRightHandSide`). An untyped receiver still
  reads the flat map — restricting it lost correct huginn rows.
- **The dynamic fan's assigned-local decline needs Ruby's producer.**
  `collectMethodAssignedLocals` publishes `assignedLocals` on every chunk inside
  a def (assignments, `||=` / op-assign, multiple assignment, `rescue => e`;
  params and block params excluded; a name read as a receiver before its first
  assignment dropped); `rubyDynamicFanoutSuppressed` asks the kernel gate behind
  `CODEGRAPH_RB_ASSIGNED_LOCAL_GATE`, default OFF since bd tea-rags-mcp-o9mk8
  (`=1` opts in): ~14% of the rows the gate drops are correct edges, and a lost
  correct edge is a regression. Re-enabling it by default is epic
  tea-rags-mcp-qg12x. Untyped assigned locals are recovered by typing
  (`callResultBindings`), never by fanning.
- **Ruby recall numbers measured before 2026-07-28 sit on a different
  DENOMINATOR.** `RUBY_CODEGRAPH_EXCLUSION_GLOBS` (`codegraph-exclusions.ts`)
  has kept `db/migrate`, `db/data` and the schema snapshots out of the fan-graph
  since `d0e0d1d7` (biwbq), but the recall harness called
  `buildCodegraphExclusionFilter` WITHOUT the languageFactory argument and kept
  walking 939 of those files until bd 2l0pr made the parameter required. Why:
  earlier harness headlines are understated by ~0.5pp, so any A/B mixing pre-
  and post-parity measure-sets is invalid.

- **The RSpec chunker READS; the kernel EMITS.** `buildScopeTree`
  (`chunking/rspec-scope-chunker.ts`) turns a container call into the neutral
  `TestScope` and `produceScopeChunks` hands it to `produceTestScopeChunks` —
  ids, per-scope setup chunks, `~N` and line ranges are the kernel's, per
  `.claude/rules/test-spec-chunking.md`. What stays Ruby: an example is named by
  `extractScopeName` exactly as a scope is, so a description-less one-liner
  (`it { is_expected.to be_valid }`) carries its whole line and a multi-line
  `it do` is just `it` (repeats become `it~2`); `delegatesExamples` is set from
  the CALL name (`it_behaves_like` / `include_examples`), never from line text;
  and `topLevelName` is the first constant / string argument of the root call.
  Why: splicing parent setup in the hook, or matching a setup line's text, is
  the pre-kernel code this replaced — `let(:include_examples_flag)` used to make
  a setup-only scope a `test`.
- **Rake rides the same reader, never a parallel chunker.** The tree walk is
  `readRubyDslScopeTree` (`chunking/dsl-scope-tree.ts`); RSpec and Rake differ
  only in their `RubyDslScopeVocabulary` and in the kernel
  `ScopeChunkVocabulary` they emit under. Rake's is production code — chunkType
  `function`, no test parentType, `:`-joined namespace ids, no packing — and a
  top-level task (no `namespace` container for a hook to claim) is named by
  `RubyChunkClassifier` from the same `rakeTaskNameOf`. Why: a second walk would
  drift from RSpec's line rules, and the 6xdwe coverage guarantee rests on them.

## Boundaries

- **Imports point down or across to a leaf, never up.** The resolver root holds
  only the orchestrator (`RubyCallResolver`), the `index.ts` barrel and helpers
  only the orchestrator imports (`RubyExternalVocabulary`, for one — no file
  under `strategies/` imports a root module); everything a strategy consumes
  lives in `resolver/strategies/`, and the root reaches it through
  `strategies/index.ts`. `walker/shared/` is a leaf module with its own
  `index.ts` barrel (input type, AST helpers, body tail, container vocabularies)
  that the walker, its type sources and the resolver import through the barrel;
  no walker file imports `resolver/`. That is also why an inline type source can
  no longer leave `INLINE_TYPE_SOURCES` undefined at module-eval time: nothing
  the type sources import leads back into `walker/walker.ts`. Pinned by
  `resolver-root-import-direction.test.ts` and
  `walker-import-direction.test.ts`. Why: an upward import closes a composition
  cycle the layering report flags, and a walker→resolver edge reintroduces the
  load-order hazard.
- **Levers CLOSED BY VERDICT (2026-07-27) — do not reopen without new
  evidence.** Measured and rejected: VTA/G5 (oracle 4050 < its 5000 gate), the
  duck-typing engine (volume 1792 < its 2000 gate), conf-floor/G3b, the LSP
  track, the dynamic fan-out cap (xdith), literal sharpening (u8m65), and the
  interprocedural worklist fixpoint (addressable ceiling 510 of 18522 misses =
  2.8%). Self-dispatch v1 and the G2 service-result return types measured as
  exact no-ops on taxdome; ~8% of attempts (`params[:x]`, kwarg args,
  `constantize`, `method_missing`) is a permanent floor. Why: the honest rate is
  87.96% on the parity-corrected denominator, NOT the 87.19% quoted earlier.

## See also

- `../CLAUDE.md` — chain ordering, deferral economics, measurement harnesses.
- `.claude/rules/ruby-dsl.md`, `.claude/rules/resolver-architecture.md`
