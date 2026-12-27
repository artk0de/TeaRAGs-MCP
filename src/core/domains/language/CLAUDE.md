# domains/language — per-language verticals: walker, resolver chain, chunking hooks, capability descriptor

## Invariants

- **Strategy INDEX in a `SymbolResolutionStrategy[]` is a correctness
  argument.** TS `importedCallee` runs ahead of `sameFile` because `sameFile`
  matches a bare callee against every short name the caller's file declares, its
  own methods included, and would swallow an imported function the method
  delegates to; Java `importReceiver` is terminal only because the
  `enclosingBareCall` after it returns `CONTINUE` on receiver-present calls;
  Ruby `receiverSetDrop` emits the parks left by `constant` / `explicitRequire`
  ahead of it. The indices themselves live in the chain constructors
  (`RubyCallResolver#constructor`, `JavaCallResolver#constructor`, TypeScript's
  `ts-symbol-resolution-chain.ts`) and move whenever a pass is inserted, so
  prose never pins them; per-site rationale is in the docblocks. Why:
  `resolveViaChain` is order-is-precedence — a reorder retargets edges and no
  test asserts order.
- **A new typing or dispatch mechanism is ADDITIVE: it answers where the old
  read was silent or provably wrong, and every other site reads exactly as
  before.** A correct edge it loses is a regression, never a trade against the
  edges it gains. Gate it on the evidence the new shape needs (a column, a span,
  an owner, an opt-in port) so absent evidence degenerates to the old read, and
  judge it by lost resolved rows per corpus
  (`codegraph-chain-tally.ts --dump-edges`, base vs after), not by the rate.
  Why: both a whole-statement exclusion for Ruby's modifier conditions and a
  prior-binding read for self-reassignments lost correct mastodon edges inside a
  net-positive delta.
- **`localBindings` is position-aware — never index
  `ctx.localBindings?.[receiver]`.** `Record<string, LocalBinding[]>`, 1-based
  `line` per binding; read via
  `resolveLocalBindingType(bindings, receiver, call.startLine, call.startColumn)`
  or `resolveLocalBinding` when the whole binding is needed (`valueKind` for
  Ruby `localType`, the type for `ConeDispatchResolver`); greatest
  `line <= atLine` wins, skipping a binding whose optional `scopeEndLine` is
  already past (Go's function-literal parameters and block-scoped locals) and,
  given the call's optional column, a binding whose `conditionSpan` contains it
  (a modifier condition runs BEFORE the assignment it guards; no column or no
  span reads as before). Go reads through its own `goLocalAt`
  (`go/local-scope.ts`), which adds Go's declaration rule — a binding carrying
  `endLine` is in scope only AFTER its declaring statement, so
  `config := config.Load()` still calls the package; the walker sets it only
  when the right-hand side names the declared identifier
  (`goDeclarationEndLine`), because a call site has no column and an
  `if e := New(); e.Ok() {` header reads its local on the same line — and
  answers across BOTH of Go's channels (`localBindings`, and the positioned call
  bindings in `callResultBindings`) with the local declared last. Why: direct
  indexing loses flow sensitivity — the first binding of a reassigned variable
  types every later call — and bypasses the block scope.
- **`DefaultSymbolIdComposer.compose` (`kernel/symbol-id.ts`) yields the BASE
  id; `#partN` is chunker-only** — appended when an oversized symbol is split
  (`TreeSitterChunker#emitSplitSymbol`, and the `enforceMaxChunkSize`
  post-pass), never seen by the walker. Doc languages diverge too:
  `markdown/index.ts` has `chunkerHooks`, no `walker`/`resolver`, `doc:<hash>`
  ids. Members that share a base id BY DESIGN — a property's accessor twins, a
  same-id redefinition — keep it: their bodies are attributed to the shared
  chunk, never given a fresh id. Why: id divergence yields edges pointing at ids
  no chunk carries — `find_symbol` / `get_callers` return nothing, no error.

## Mechanics

- **Import → file is one seam per language.** `ImportFileMapper`
  (`contracts/types/language.ts`) answers `project | external | unknown`, and
  `kernel/import-file-edges.ts` turns the `project` answers into file edges.
  Which facades forward `resolveFileEdges` at all is derived and pinned in
  `tests/navigator-enumerations.test.ts`; the per-language wiring below is how
  the forwarding ones reach the seam. A mapper answers ONE file per import, so
  an import that names a DIRECTORY cannot go through it: Go's `resolveFileEdges`
  (`GoImportFileEdgeResolver`) gives one edge per file declaring a name used
  through the import (`FileExtraction.packageQualifiedNames`), and one to a
  representative file of the package when none of those names has a file in the
  symbol table (bd tea-rags-mcp-anc5i). Several edges may therefore carry one
  import text. A Rust `use` names several items at once, so its
  `resolveFileEdges` (`RustImportFileEdgeResolver`) gives one edge per file its
  paths lead to, whatever the statement's shape. It counts `super` from the
  inline `mod x { }` holding the statement and keeps a function body's bindings
  in that body (`FileExtraction.rustNestedImports`), facts the call passes do
  not read. An `impl` block is no declaration there: for a name nobody declares
  (a `bitflags!` type) a named `pub use` says which module it comes from, then
  the one inherent `impl` the path reaches stands in. A rename in a Cargo
  manifest holds for its own member, one of `[workspace.dependencies]` for a
  member that says `workspace = true`. `main.rs` roots a crate only where Cargo
  looks for one, and where no root declares the importer's module, two roots
  that could answer give no edge. It reads a bare head as a child module only
  where the file declares it with `mod` (bd tea-rags-mcp-d9z2r.1). `mod a;`
  gives no edge: the crate root would depend on every module and close a cycle
  with each one that uses it. A JVM import names a package and a declaration,
  and the directory may spell neither: `kernel/jvm-import-file-edges.ts` asks
  the files whose `package` clause and package-level names answer
  (`CallContext.packageDeclarationsByFile`, bd tea-rags-mcp-d9z2r.2), adds the
  mapper's file unless it declares another package, and only then chooses the
  source root. A file the grammar could not parse in full is marked `incomplete`
  and answers for the type it is named after. A context without that map sees
  the path answers alone. `review_changes` gets the run-global maps file edges
  read from the stored pass-1 rows, by `FILE_EDGE_RUN_MAPS_BY_LANGUAGE`: a
  `resolveFileEdges` that starts to read another one is listed there, or a diff
  review loses the edge. Ruby's ancestor maps are read there and left out on
  purpose: through them `require "account"` reaches a superclass that defines
  `#account`, a doubtful edge the index draws and a review does not. Python's
  `resolveFileEdges` delegates there, so its file graph no longer comes from
  pushing a synthesised call through the resolver chain — a change to call
  precedence cannot silently rewrite the file graph any more. Every Python
  consumer that asks "which file is this import" goes through the resolver's ONE
  `PythonImportFileMapper`: `importedName`, `resolveTypeFile` (and the cone
  locator through it), the external vocabulary. The mapper answers from the
  `hasFile` / `hasFilesUnder` members of `GlobalSymbolTable`, never from disk,
  and a PEP 420 namespace package answers `unknown` because a directory is not a
  legal file-edge target. `unknown` is NOT `external`: a consumer keeps its
  pre-seam fallback there, which is why the vocabulary still runs its own
  directory probe for namespace packages. JavaScript's `resolveFileEdges`
  delegates there too, through `JavascriptImportFileMapper` (the same `hasFile`
  membership), so a JS file edge lands only on a file the index holds; its call
  path still reads the unverified head, `mapJavascriptImportToFile`. A specifier
  that is not relative goes to `JavascriptConfiguredImportResolver`: jsconfig
  aliases, package.json `#imports`, then workspace packages
  (`EcmascriptPackageMap`, kept in `shared/` so TypeScript can adopt it). It
  reads configuration through the injected `ManifestFilesReader` and moves the
  file graph only; the call path and table dispatch keep the relative-only
  mapping and skip re-exports (bd tea-rags-mcp-js2s9). Java's
  `JavaImportFileMapper` finds the file whose path ENDS in the synthesised
  `com/foo/Bar.java` (a source root prefixes it), and its `external` verdict
  makes `importReceiver` DROP — the synthesised path used to be the edge target,
  naming no file in a Maven layout or for any JDK import (bd
  tea-rags-mcp-vfmfg). TypeScript keeps `ts-path-mapper` for now (it probes
  disk); migrating it is a follow-up. There an ASSET import — an existing
  as-written file no source candidate named (a CSS module, an image, JSON) —
  maps to `null`: no file edge, and a call on its binding is external. The
  verdict is the probe's, checked after every source candidate; never add an
  asset-extension list, because `user.service` is a dotted TypeScript basename
  and only the probe tells it from an asset (bd tea-rags-mcp-unt4v). Python's
  `importedName` (placed in `createPythonSymbolResolutionChain`, right before
  `globalShortName`) is the last import-consulting pass: it reads the binding
  the walker recorded. The pass that guessed the bound name from the module's
  trailing segment, `importMatch`, was removed once the oracle measured its
  residual (bd tea-rags-mcp-rw1qk).
- **`PythonExternalVocabulary` never touches the filesystem, and its first-party
  branch is a symbol-table query.** `python/vocabulary/` is frozen module-level
  data (`stdlib-modules.ts` is GENERATED by
  `scripts/py-oracle/gen-stdlib-modules.py`; the rest is hand-curated), and "is
  this absolute import ours" is the resolver's `PythonImportFileMapper` plus
  `hasFilesUnder` on `ctx.symbolTable` — `hasFilesUnder` is the half that sees a
  PEP 420 namespace package, which has no `__init__.py` to name. The predicate
  runs once per unresolved call on corpora with 80k of them, so no probe, no
  scan, no interpreter. Engine/vocabulary split is
  `.clauderules/resolver-architecture.md`. Why: the pre-mmckn inline body called
  every dotted receiver rooted at a non-relative import external, so netbox's
  `netbox.dcim.models` and polar's `polar.kit.db` — first-party code — left the
  denominator, and a filesystem probe here is the obvious-looking fix that costs
  a stat per call site.
- **Resolver A/B measurement needs no reindex and no DuckDB.**
  `scripts/taxdome-codegraph-recall-forensics.ts` re-resolves a corpus in
  process, read-only; `scripts/codegraph-chain-tally.ts --defer <passName>` runs
  production and modified chains in ONE process over ONE symbol table, diffing
  per call site (valid only at `chain drift 0`). Reindex is only for index-level
  metrics (`resolveSuccessRate` via `DEBUG=1 tea-rags prime`). Why:
  `epic-completion-gate.md` routes this at a user-gated reindex, costing days
  for a 90-second in-process delta.
- **The Python oracle publishes THREE denominators, and `tiebroken` is the
  canonical precision number for E5+.** `scripts/py-codegraph-jedi-oracle.ts`
  prints `legacy` (jedi alone, the regression gate for every pre-E4 record),
  `merged` (whatever engine answered the file), and `tiebroken` — pyright asked
  about every chain-vs-jedi disagreement and the row re-scored by the fixed rule
  in `scripts/lib/py-oracle-tiebreak.ts`, with the undecidable ones withheld and
  counted. Gate precision on the TIEBROKEN rows (`phantomTieb` / `wrongFileTieb`
  / `missTieb%`): the legacy phantom column is dominated by jedi failing to
  follow MRO and mixins, and measured django legacy 388 against tiebroken 2.
  Besides the self-reference pre-empt, the tiebreak WITHHOLDS two shapes jedi
  cannot score — a call through a PARAMETER (jedi `goto` answers the def owning
  the parameter, a def on the caller's lexical chain; withheld only when no
  scope on the target's id is named like the callee, so recursion and a nested
  class constructed by name stay scored) and `self.__class__(...)` /
  `type(self)(...)` (jedi answers the builtin attribute). `--no-tiebreak`
  reproduces the two-column output byte for byte. Why: D9's oracle-wrong classes
  were hand-audited once and then carried as a paragraph, so every later
  increment measured its precision against a number that included known
  instrument error.
- **`--time-only` is the chain tally's third mode, and it is the only reason
  three languages are comparable at all.** It skips the rebuilt chain and
  resolves every site through the production resolver, so a language with no
  `ChainSpec` (ruby, typescript) is walked and TIMED by the same implementation
  python's numbers come from. The price is the drift check: `chainDrift` is
  structurally 0 and the report says so, so a `--time-only` run is never
  evidence about resolution. Pair it with `env -u NODE_OPTIONS` — this machine
  carries a fish universal `--max_old_space_size=8192`, and a process-wide
  ceiling silently overrides the per-worker one, handing three languages three
  different effective heaps. Why: a cross-language wall/RSS comparison is void
  under either a per-language harness or a per-language heap ceiling.
- **A min-of-N peak RSS is GC slack, not the live set.** Min-of-3 after a
  discarded warm-up is the right estimator for WALL — the minimum is the run
  least polluted by background work — and it flatters MEMORY, because a run that
  happened to collect less shows a lower peak. Publish the median beside it (it
  moved E6's memory cells by up to 6.6 % and never the verdict) and read the
  live heap with `--trace-gc` after a Mark-Compact rather than off either. Why:
  the netbox finding — ~800 MB retained by ONE 111,557-line data file — is
  invisible in peak RSS and unmissable in the post-compaction heap. Related
  trap: `/usr/bin/time -l` prints `peak memory footprint` beside
  `maximum resident set size`, and every python record uses the second.
- **Extraction has a pre-materialization gate and it reads the NATIVE tree.**
  `fileIsInertForExtraction` (`adapters/tree-sitter/extraction-fast-path.ts`)
  asks `descendantsOfType` whether a file bears any of the
  `extractionBearingNodeTypes` its `LanguageWalker` declares; bearing none, the
  file is never materialized. Production pass 1 (`CodegraphFileExtractor#parse`)
  and the offline harnesses (`extractFileInMemory`, which
  `scripts/ts-codegraph-typechecker-oracle.ts` walks through) both run the ONE
  sequence `extractCodeFileFromText`, so the gate cannot drift between them — a
  drift would take a measured number over a different file set than
  production's. A language that declares no list is walked as before, so the
  check costs nothing to opt out of. Why: netbox's `extras/data/un_locode.py` is
  111,557 lines and 0 chunks, and materializing it to learn that cost 5.33 s of
  an 11.6 s pass 1 and roughly 800 MB of heap.
- **Dispatch narrowing terminates FOUR ways** (`kernel/dispatch-narrowing.ts`):
  0 survivors → no edges; 1 → one edge at `confidence: 1.0` (evidence-unique,
  NOT type-proven; `dynamic` unless the caller's `edgeKind` option says
  otherwise); over the corpus-adaptive cap from `dispatchFanoutPolicyFor` →
  `ambiguous` with NO edges (f2jsb) — computed over the `population` option of
  the caller's `NarrowedFanoutOptions` when it passes one, which must be the
  predicate its candidate lookup filters with (nbf8q); a caller that omits it is
  capped by the polyglot corpus p99, and a caller's own `cap` may only tighten
  the policy cap, never raise it; else the fan at `discount/m`. Sub-1 edges
  reach analytics confidence-WEIGHTED (`SUM(confidence)` fanIn/fanOut, PageRank
  split across the fan); navigation hides them via `isNavigationVisibleEdge`.
  Why: over the cap a multi-survivor site emits nothing, and fanIn read
  unweighted over-counts a fan m-fold.
- **`visibility` is a declared level; its REACH is a per-language rule.** Every
  native walker records the declared access level on the one three-value union,
  but `"private"` reaches differently per language, so `VisibilityNarrower` asks
  an injected `VisibilityAccessPolicy` (the `visibilityAccess` option of
  `DispatchCascadeOptions`) and never reads the word itself. Its default is the
  explicit-receiver rule (private never reachable) — correct for Ruby only. A
  language that runs `buildDispatchCascade` over candidates with recorded
  visibility MUST inject its own rule. Why: under the default, `other.priv()`
  inside the declaring class drops silently — a resolve-rate loss no test on the
  walker sees (bd tea-rags-mcp-jwjyr.1).
- **Receiver chain typing is a kernel fold with per-language ports.**
  `kernel/receiver-type-propagation.ts` owns the walk — split on `.`, seed the
  head, thread each hop through `memberTypeOf`, STOP at the first unknown, cap
  the hop count, collapse the receiver form ONCE at the boundary
  (`typeRefReceiverForm` in `propagateReceiverType`, never per hop: collapsing a
  NILABLE intermediate mid-walk changes what the next hop dispatches on). A
  language supplies four ports — `singleHopType`, `seedHead`, `memberTypeOf`,
  `maxHops` — and gets multi-hop typing. A fifth, `splitReceiverHops`, is
  OPTIONAL and defaults to that plain `split(".")`: a language whose receivers
  carry bracketed groups supplies the exported bracket-aware `splitReceiverHops`
  (over `splitAtBracketDepthZero`, the one depth-and-quote scanner in the
  engine), and each opts in on its own measurement, never by changing the
  default — the port's docblock records who did and on what evidence. A sixth,
  `memberCallTypeOf`, is OPTIONAL too: present, it replaces `memberTypeOf` for a
  link carrying an argument list and receives that list's text
  (`callArgumentText`), for a return an argument binds; absent, the fold strips
  the arguments exactly as before, so adding it moves no other language's edges
  (bd tea-rags-mcp-y99pg.37). It supplies them as ONE FROZEN object built once
  and reused, because the fold runs per call site and `ctx` is threaded as an
  argument precisely so nothing is allocated there: Ruby's is a module singleton
  (`RUBY_RECEIVER_TYPE_PORTS`), Python's is `createPythonReceiverTypePorts`, a
  factory the resolver calls once so the ports close over its ONE
  `PythonImportFileMapper` instead of a private memo. What an `@ivar` is, what a
  capitalized head means, which env caps the hops — all language, none of it in
  the kernel.
- **Three more fold ports are OPTIONAL, and each moves where the walk STOPS or
  what a link reads — never how a hop is threaded.** `memberAttributeTypeOf` is
  asked INSTEAD of `memberTypeOf` for a link with NO argument list (what reading
  `obj.prop` yields, as against calling it) and falls back to `memberTypeOf`
  when absent; a language where a bare member reference is itself a call omits
  it. `elementTypeOf` answers `null` when the language cannot say what iterating
  a type yields, and the fold never guesses an element.
  `ownerIndependentMemberType` is consulted ONLY once the fold has lost the
  link's owner (an untyped head, or a hop after an unknown one) and ONLY for a
  bare attribute link — a link carrying any bracketed group is a call or
  subscript, which its name does not fix. `propagateChain` then resumes after
  that link via `resumeAfterLostOwner`, and every link between the lost owner
  and the resumed one is skipped, never typed; a TYPED owner keeps
  `memberTypeOf`'s answer, its refusal included. Why the name must be unique to
  one framework: a name two libraries spell differently (`objects`) would retype
  every untyped receiver that happens to end in it, so which names qualify is
  the language's data, gated on the dependencies it declares.
- **The ancestor walk is a kernel driver with a per-language ORDER policy.**
  `kernel/ancestor-walk.ts` owns the recursion, the per-path cycle guard, the
  already-reachable dedupe filter, the per-run memo and
  `findMemberInAncestorChain`'s first-definition-wins scan (`startAfter` skips
  through the asking class itself — the `super` semantics). A language supplies
  ONE `AncestorLinearizationPolicy` — `order` always, `boundaryOf` where a base
  can leave the project — and gets an MRO: Ruby's module-insertion rule
  (`RUBY_ANCESTOR_POLICY` behind `linearizeAncestors`, whose optional `side`
  picks an `"instance"` order that leaves out `extend`-only mixins) and Python's
  C3 merge (`createPythonAncestorPolicy`) are two answers to the same question
  and neither is neutral. Both languages reach the walk through
  `AncestorLinearizerCache`, whose linearizer memoizes per class per RUN, never
  per call site — netbox is ~3,600 classes against ~30,000 `self.` sites, so a
  per-site walk is the difference between the perf gate passing and not. The
  entry is keyed by `ctx.runScope` and the identity of `classAncestors`, and
  stamped with the symbol table's identity and SIZE: pass 1 walks a table that
  is still growing, so a linearization memoised cold must not outlive that
  growth. A policy that memoises is built FRESH per entry (`createPolicy`) and
  never shared across runs; a language whose order reads further channels beside
  `classAncestors` (`companionsOf`) has them compared by identity, and a moved
  companion rebuilds the entry. A context with no `classAncestors` or no table
  gets `undefined` and keeps its uncached path. Only the top-level entry
  memoizes: the inner recursion is path-dependent under the cycle guard.
  `AncestorClosure` (`closed` / `external` / `unknown`) is how a miss reports
  WHY, and each language decides what verdict that earns.
- **Two more kernel engines joined those in E2 seam 5, and both are relocations,
  not new theory.** `kernel/return-inference.ts` folds a def's TERMINAL
  expressions into one nominal type — Ruby hands it the body's last expression,
  Python one node per `return`, and its four rules (map every arm, one-hop
  binding indirection, an unmappable arm kills the inference, two arms naming
  different types kill it too) are what keep an inferred return single-nominal.
  Rule 4 is a LANGUAGE CHOICE (`ReturnUnionPolicy`, bd tea-rags-mcp-m99j1.1.53):
  without the policy — what Ruby passes — it kills exactly as before; with it
  the arms become a capped, order-stable union and a binding may carry one plain
  event per branch, never a join to an ancestor (an override on the subtype is a
  different target). A language may ask it through more than one PORT SET (what
  is a binding, what types an expression), and the port set — not a second
  engine — is where one channel's answers differ from another's.
  `kernel/naming-convention.ts` owns the two neutral gates behind `payment` →
  `Payment` (the class must EXIST in the run, and it must have NO subtypes — a
  polymorphic base named by a variable carries a concrete descendant, which is
  where every measured convention error came from); it does NOT own the
  terminal, because refusing to emit when the guessed class declares no such
  member needs the language's own MRO. Each language supplies ports and keeps
  its own surface: what counts as a terminal expression, what camelizes, what
  "has subtypes" is evidence of.
- **The receiver-typed strategies and the dispatch components are kernel
  skeletons over language PORTS; a language keeps the strategy `name` strings it
  shipped with.** `kernel/receiver-typed-strategies.ts` owns the verdict once
  the receiver is typed (nominal type → member walk, anything else undecided,
  known type with no such member → the strategy's own miss); the language
  supplies `ReceiverTypingPorts` and a `TypeMemberLookup`, whose kernel half is
  only the FORM gate (`class` / `instance` reach the language, union / tuple /
  container / nil answer `null`). `kernel/union-dispatch.ts`,
  `table-dispatch.ts` and `dynamic-dispatch.ts` are `DispatchResolverComponent`s
  the language composes in its own order. Three failure modes no kernel test
  sees: a union component collapses NOTHING above the cone cap (no `poly-base` —
  a union has no single base, so more than `coneMax` targets emit `[]`); the
  dynamic component DECLINES whatever its `suppressed` gate says another layer
  owns, and WHICH calls those are is language knowledge, so a fan-out that
  replaces the chain's answer is a gate bug, not a kernel one (the one shared
  gate, `receiverIsAssignedLocal`, reads the chunk's `assignedLocals`; which
  names a def BINDS is the walker's to publish, and a language that publishes
  none never trips it); `ReceiverPatternDropSymbolResolutionStrategy` DROPs on
  the first matching rule, so a rule that is wrong hides real edges where a
  wrong strategy would only add a bad one. The `name` is load-bearing:
  `codegraph-chain-tally.ts --defer` and the oracle's `answeredBy` columns key
  on it. `kernel/member-return-type.ts` walks ONE precedence — owner's own
  return, each ancestor in the language's linearized order (nearest declarer
  answers), a framework hook, then the flat owner-less fact the language gates —
  first non-null wins and a miss is `null`; the ancestor read is a separate port
  from the owner read because both readings need the OWNER (Python substitutes a
  `Self` return with the receiver's class).
  `readResolverConfig(env, prefix, mode?)` reads `<prefix>_CONE_MAX`,
  `<prefix>_DYNAMIC_CONFIDENCE` and `<prefix>_ASSIGNED_LOCAL_GATE`; a
  language-specific flag stays in its own vertical. A language ADDING a kernel
  component to its stack is a measured change per language, never a symmetry:
  Python's receiver-pattern drop was proposed and closed WITHOUT a strategy
  because its measured ceiling (phantom rows per corpus) was below the plan's
  bar.
- **The CHA cone (`ConeDispatchResolver`, `kernel/cone-dispatch.ts`) is
  subtypes-only unless the `ConeTypeLocator` answers its optional
  `isRuntimeDispatchClass`.** Opted in, the RECEIVER's own target — its type's
  declaration of `m`, else the nearest ancestor's — joins the overriding
  subtypes, keyed by its defining class and never counted toward `coneMax`; it
  is added only when the type has a NOMINAL descendant and both it and the
  definer are runtime classes, and a cone with no overriding subtype still emits
  `[]`. The RTA prune maps each instantiated type to its nearest definer, so it
  drops subclass OVERRIDES nothing instantiated reaches and keeps the receiver's
  own target while `T` or a non-overriding subtype is instantiated. What
  "runtime class" means is the language's. A receiver whose type the locator's
  optional `isProjectType` says the project does not declare, extended by a
  project class through any nominal kind but `implements`, DECLINES the cone:
  the library's own member is the target, and fanning to the override claimed
  every plain `Map#get` for `TreeContentHashes#get` (bd tea-rags-mcp-0qaht.64).
  A receiver whose resolved binding the chunk lists in `constructedLocals` (an
  exact `X.new` / `new X()`, the name's ONLY binding in its scope — the walker
  proves both) emits one `exact` edge to `T`'s nearest definer instead of the
  fan; a declared or annotated type never qualifies (bd tea-rags-mcp-0qaht.66).
  Why: a 1-wide override cone is a `single` fan that REPLACES the chain's
  answer, so without the receiver's own target the exact edge never reached the
  graph.
- **A `structural` descendant enters the cone only past the locator's optional
  `admitsStructuralDescendant`.** Those rows are name-and-arity conformance,
  never declared, so a checker-backed language vetoes one only on PROOF that the
  descendant's value is not assignable to the receiver's type at the call;
  declared rows are never asked, and a locator without the port keeps every row.
  The veto only THINS a cone the engine already enumerates: a call whose ungated
  cone was a `poly-base` keeps that edge, because a descendant kept for lack of
  evidence is not a proven target. Why: arity alone made a `Map` subclass whose
  `get` returns `string` an implementer of every one-member
  `{ get(name): Entry }` port (bd tea-rags-mcp-iw702).
- **A framework vocabulary is gated by the project's DECLARED dependencies, and
  the rule is the kernel's.** `FrameworkVocabularyRegistry`
  (`kernel/framework-vocabulary.ts`) decides who is active: a vocabulary with no
  `activatedBy` is unconditional, a gated one loads iff its family intersects
  the declared set by EXACT name, and an ABSENT manifest (`undefined`) keeps
  every vocabulary on — absence of a manifest is absence of evidence — while a
  manifest declaring nothing gates every conditional one off. Conflating the two
  silently untypes every fixture, spike and un-packaged corpus. Where the
  declared set comes from stays the language's `DependencyManifestSource`; a
  language's vocabulary module only states data, never a branch at the consumer.
- **A memo whose entries must not outlive one resolve run is a `RunScopedMemo`,
  and nothing else holds one.** `kernel/run-scoped-memo.ts` keys the caller's
  own object BENEATH `ctx.runScope`, so the inner key keeps its meaning (the
  table an answer was read from, the `classAncestors` a linearizer was built
  over) while the outer key bounds the lifetime. A resolver outlives a run
  (`LanguageFactory` caches it) and so does a symbol table, so a memo keyed by
  either served run N's answers to run N+1; keying on a run-global CHANNEL's
  identity only moved the problem, because `absorb` and `seal` mutate those
  objects in place. A context built outside a codegraph run carries no scope and
  falls under `DETACHED_RESOLVE_RUN_SCOPE`: the entry lives as long as the memo.
  `tests/core/domains/language/run-scoped-cache-keys.test.ts` fails on a map
  keyed by a table, a bare object or a run map (`Readonly<Record<string, …>>`)
  under `domains/language`, and the fix is this class, never a guard exception.
  The `runScope` lifetime itself is owned by
  `../trajectory/codegraph/CLAUDE.md`.
- **`TSProgramCache` lives on `TSCallResolver`, refreshed by an mtime re-stat
  per `acquire`; `reset()` has NO caller in `src`.** Why: auditing for a
  run-boundary discard finds nothing and invites a spurious `reset()`.
- **Only PARSES cross a run boundary, through an injected `TSSourceFileStore` —
  never a Program.** A long-lived process (the warm working-tree graph child)
  hands `LanguageFactory` a `CrossRunParseCache`; each run builds a fresh
  factory, resolver and `TSProgramCache` over it, and the store re-stats every
  file (mtime + size + parse options) before handing a parse back. Do not
  "finish the job" by retaining Programs or the host probe memos across runs.
  Why: a Program embeds module-resolution and existence answers that a file
  added or deleted between runs moves without touching any file it holds, and
  dependency edits under an unchanged entry are untracked — a warm run would
  then differ from a cold one, which the warm-vs-cold equivalence suite
  (`tree-graph-seed-equivalence.test.ts`) forbids.
- **A bulk pass is covered by CLOSURE-BATCH Programs, one alive at a time — not
  one whole-project Program and not one per entry file** (bd vtuu4).
  `CODEGRAPH_TS_PROGRAM_STRATEGY` = `coverage` | `whole` | `auto` (default);
  `whole` / `auto` name the whole-PROJECT strategy, not a Program count. The
  plan is made once per run (`TSProgramCache#planBatches`): the import graph
  (`ts-program-import-graph.ts`) is walked over the UNION of
  `loadTsConfigFileNames` and the run's corpus (the `expectedRelPaths` of
  `SymbolResolutionPassPlan`), and `TSProgramBatchPlanner` packs only the CORPUS
  roots — DFS postorder, each batch's closure union under
  `CODEGRAPH_TS_PROGRAM_BATCH_TEXT_MB` (40) and its call sites
  (`expectedCallSites`) under `CODEGRAPH_TS_PROGRAM_BATCH_CALLS` (15,000). Every
  batch Program holds its roots' FULL forward closure plus the PRELUDE: project
  and dependency global scripts / `declare global` / ambient `declare module`
  files as roots, and every non-default lib through a host-only
  `/// <reference lib>` file. Do NOT hand libs over as root names. Why: a lib
  given as a root is an ordinary source file, processed where the roots are,
  while the whole Program loads it as a DEFAULT LIBRARY ahead of every file —
  declaration merge order picks the global overload. The current batch is held
  OUTSIDE `entries` (`currentUnit`) and released BEFORE the next is built;
  pass-2 visits files group by group (`planResolveVisits`, oversize roots last)
  and ends each group (`endResolveVisitGroup`). Why: the whole Program OOMed
  taxdome's pass-2 worker at ~5.4 GB (117.6 MB of text, 24,772 files — ASTs 2.3
  GB, binder 1.2 GB, checker ~1 GB); heap follows TEXT (~30 MB per MB) and
  resolved CALL SITES (~30 KB each), not file count, and the spike ran taxdome's
  33 sequential batches at 1,881 MB max live with 418,216 of 418,367 call sites
  covered. The production path, measured by
  `scripts/spikes/ts-batched-program-parity.ts`, ran 37 batches + 5 oversize
  roots at 2,716 MB max live while a shared `ts.ModuleResolutionCache` held ~545
  MB of failed-lookup trails; with `TSModuleResolutionMemo` in its place and the
  25 MB parse budget it runs in a 2,304 MB isolate at 1,807 MB max live. The
  group-0 floor (~1.4 GB) is that Program's own AST and binder state, not run
  state. Under a loose heap cap one group can read ~2.2 GB after a forced GC and
  not reproduce under the 2,304 MB cap — compare runs at the same cap. Files no
  batch names (an incremental run under the warm-up gate, an explicit
  `coverage`, a file outside the plan) still take the per-entry coverage path.
- **Roots whose own closure exceeds the text budget run LAST, one Program each,
  after the parse cache is emptied down to the pinned prelude, and admission is
  judged per unit.** Before the first batch, `ts-program-heap-admission.ts`
  projects the LARGEST batch — base 110 MB + 30 MB per MB of text (the batch's
  own or the retained parse budget, whichever is larger) + 30 MB per 1,000 call
  sites — against this isolate's `heap_size_limit` at 80% usable; a refusal
  latches `typecheckerOff` for the run with one `[enrichment-worker]` line. A
  bulk COVERAGE pass is admitted the same way, once per run, on base + 200 MB
  per 1,000 project roots (`assessTSProgramCoverageAdmission`). Each oversize
  root is projected on its own closure before its build; a refused one resolves
  without the checker, is counted (`oversizeRootsWithoutChecker` in the resolver
  diagnostics) and reported once. Admission overrides an explicit `whole`. Why:
  a V8 heap OOM kills the ISOLATE — `buildFrom`'s try/catch never runs, the
  dispatch rejects `ERR_WORKER_OUT_OF_MEMORY`, and the run loses every codegraph
  signal with no retry.
- **A BULK pass skips the warm-up and primes up front, from a count pass-1
  already has.** `CallEdgeResolutionRunner#prepareResolvePass` — pass-2's first
  act, before the spill is read — hands each language a
  `SymbolResolutionPassPlan { expectedFileCount, expectedRelPaths, expectedCallSites, projectRoot }`
  off the `extractedFilesByLanguage` map of `CodegraphRunState`, its
  `…RelPaths…` twin and `extractedCallSitesByRelPath`, and
  `TSProgramCache#primeForExpectedEntries` plans the batches and builds the
  first when that count clears the SAME `wholeMinEntries` threshold. The count,
  the LIST and the call counts do different jobs: the count decides WHETHER to
  plan, the list decides what to pack, the call counts cap each batch's checker
  load. A count BELOW the threshold returns without recording an attempt — but
  still records the corpus, so the lazy warm-up gate plans over the same union
  later — so the per-acquire gate still governs an incremental run. Keep it that
  way, and keep both per LANGUAGE. Why: the gate can only learn a run is bulk by
  resolving 200 distinct files first, and on taxdome reaching them costs 66
  per-entry `ts.createProgram` builds, 9–13 s of a 58.8 s pass, spent
  constructing slices of the Program about to replace them; while a run-wide
  count would plan TS batches for a Ruby-dominated run that happens to touch 40
  `.ts` files.
- **Its shared parse cache holds THREE populations, each with its own rule:**
  project sources capped by `maxParsedFiles`, dependency `.d.ts` capped by
  `maxDependencyFiles`, and the default lib capped by neither. Over the first
  two, `TSParsedSourceLru` bounds retained TEXT
  (`CODEGRAPH_TS_PROGRAM_PARSED_TEXT_MB`, 25), least recently used first, with
  the prelude pinned; every Program resolves modules through one shared
  `TSModuleResolutionMemo`, which keeps resolved modules only. Why: consecutive
  batches share 80–95% of their parses, so the parses the next batch needs are
  the ones this batch touched. `populationOf` MUST test lib membership before
  dependency membership — with the compiler installed under the indexed root the
  lib lives inside `node_modules` and would otherwise read as an ordinary
  dependency. Why: exempting dependencies wholesale alongside the lib (the bd
  qb2s3 shape) is what made a real run climb ~1.8 MB per resolved file with the
  Program LRU and project-source count both already pinned at their caps —
  `node_modules` is discovered one import at a time, so it bounds the map only
  in a limit the run never reaches (bd 8qf86).
- **Capacity eviction reads through to retained Programs (`pinnedParseOf`)
  before re-parsing, and the Programs answer to `maxRetainedSourceTextBytes` — a
  union-counted non-lib text budget, newest build always kept.** Do NOT
  "simplify" the read-through away or make the budget evict the newest. Why:
  once the reachable dependency surface exceeds `maxDependencyFiles`, eviction
  frees nothing (the Program pins the AST) while the next build re-parses a
  PRIVATE copy — measured 4.6 MB → 153 MB heap per build (33x), a live run past
  3.9 GB RSS (bd 5je8t, the 4m2vb node_modules regression); and dropping the
  newest re-runs `createProgram` per file of its closure, the bd 4m2vb cost. The
  budget's floor is one full closure — the compiler's own resolution walk sets
  Program size, no cache policy shrinks it. Weight counts files OUTSIDE the repo
  root too: resolution realpaths its targets, so a symlinked layout (pnpm store,
  macOS `/tmp`) parks the dependency surface out-of-root and an in-root weight
  is blind to exactly the population that grew unbounded.
- **The host's `fileExists` / `directoryExists` / `realpath` memos are
  deliberately UNBOUNDED, unlike the parse cache beside them.** Module
  resolution probes the filesystem before any parse and re-runs per
  `ts.createProgram`, so these carry the syscall load: on this repo's `src`,
  2,634,551 calls → 8,691 over 900 entry files. Do not "fix" the missing
  eviction by copying `evictParsedOverflow`. Why: the distinct probe set
  SATURATES against the repo's directory tree — 300→900 entry files moved it by
  three paths (8,688→8,691) with retained keys flat at 1.05 MiB — so an LRU
  would evict live entries and thrash hardest on `directoryExists`, whose 1604x
  repeat rate comes from re-walking the same ~1,468 `node_modules` ancestors (bd
  e6yad). Same idiom as `createProjectFileProbe` (bd f3zcy) — an unbounded
  per-path existence memo on the same resolver — and the resolver instance, one
  per `repoRoot`, is what bounds both lifetimes, NOT `reset()`.

- **An extraction pass never re-slices a native walker, and with no passes and
  no env variable read the composed walker returns the monolith's own object.**
  `kernel/extraction-passes.ts` runs `<lang>/walker/walker.ts` first, then the
  language's `<LANG>_EXTRACTION_PASSES` (`<lang>/walker/passes.ts`, in array
  order), folding each pass's `Partial<FileExtraction>` in through
  `kernel/merge-extraction.ts`. That merge is append-only: arrays concat
  base-first, set-like arrays dedupe on the first occurrence, Records union with
  the BASE's value kept on a conflict, Record-of-arrays union KEYS only, chunks
  merge by `symbolId` with `localBindings` re-sorted by line, and a channel
  neither side carries is never materialised. The per-channel rulebook is a
  mapped type over `keyof FileExtraction` / `keyof ChunkExtraction`, so a new
  channel is a compile error until it gets a row. Why: precedence inversions
  live INSIDE a monolith (`attachRubyTypeChannels` in
  `ruby/walker/type-channels.ts` has YARD `@return` overwrite body inference in
  `functionReturnTypes`, and body inference NOT overwrite the store in
  `structuredReturnTypes`) — a pass that could overwrite would silently re-order
  them, an empty channel reaching the NDJSON spill moves the payload the
  schema-drift guard compares, and the identity return is what makes wiring a
  language through the engine a relocation rather than a behaviour change.

- **Type facts: kernel store, language-owned ranks.** `kernel/type-facts.ts`
  declares `TypeFact` / `InlineTypeSource<TInput>` / `SidecarTypeSource`,
  `kernel/type-fact-store.ts` resolves collisions, and
  `kernel/type-fact-channels.ts` renders a built store as the four channels a
  pass publishes (`localBindings` per chunk, `functionReturnTypes`,
  `structuredReturnTypes`, `ivarTypes`, each only when non-empty). Which source
  outranks which is NOT in the kernel: `fromFacts(facts, sourceOrder)` requires
  the order and holds it on the instance, so Ruby passes
  `RUBY_TYPE_SOURCE_ORDER` (`ruby/walker/type-fact-store.ts`). A Python facet is
  `sources → TypeFactStore.fromFacts(facts, PYTHON_TYPE_SOURCE_ORDER) → typeFactChannels`
  inside one `ExtractionFacetPass`. Ruby does NOT use `typeFactChannels` —
  `ruby/walker/type-channels.ts` folds two more sources in around the store
  (YARD `@return` overwrites body inference in `functionReturnTypes`;
  owner-qualified body inference fills `structuredReturnTypes` only where the
  store was silent), and those inversions stay inside the monolith. Why: a
  kernel default order would silently hand one language another's precedence,
  and moving Ruby onto the plain projection would turn "annotation wins" into
  "whichever the merge saw first" — a behaviour change wearing a refactor's
  clothes.

- **Python publishes type facts on THREE channels, not the kernel's four.**
  `python/walker/passes/annotation-type-facts.ts` is the annotation-fact pass of
  `PYTHON_EXTRACTION_PASSES`: three inline sources (`annotations`, then
  `docstring`, then `ast` — a def's return read off its own `return` statements,
  which speaks only where the first two are silent) → `TypeFactStore` under
  `PYTHON_TYPE_SOURCE_ORDER` → `pythonTypeChannels`, which wraps
  `typeFactChannels` and re-keys its output. `ivarTypes` becomes
  `classFieldTypes` keyed by class SHORT name, because that is what
  `PythonSelfFieldSymbolResolutionStrategy` reads and Python has no `@ivar`
  receiver; `structuredReturnTypes` keys are re-spelled with `.` so a key IS the
  callee's symbolId; `functionReturnTypes` is dropped entirely. A `param` /
  `local` / `ivar` fact is emitted only when `pythonNominalReceiverName` answers
  — one reachable arm — and only for annotation shapes `extractTypeName`
  (`python/walker/walker.ts`) declines; the one exception is a `param` / `local`
  union of instance arms, which travels as the structured `typeRef` with `type`
  blanked (`python/CLAUDE.md`, union component bullet). Why: the `type` of a
  `LocalBinding` is a bare string that flattens a container to its element and a
  union to its first member, so `xs: list[Foo]` would type the LIST as a `Foo`;
  `mergeLocalBindings` concatenates rather than dedupes, so re-emitting a shape
  the walker already bound doubles the payload on every annotated def; and the
  bare-name `functionReturnTypes` map is absorbed run-global with
  last-write-wins, where at Python's annotation density one `-> Foo` would speak
  for every same-named method in the corpus.

## Gotchas

- **A TS resolver module never VALUE-imports `typescript`.** It holds
  `import type ts from "typescript"` and calls `loadTypeScriptCompiler()`
  (`typescript/resolver/program/ts-compiler-loader.ts`) at use time — a
  function-local `const ts = loadTypeScriptCompiler()` shadows only the value
  meaning, so `ts.Node` in a type position still resolves. A module-level value
  use (a constant built from `ts.SyntaxKind` / `ts.sys`) must be a memoized
  getter. The loader is a `createRequire`, so `vi.mock("typescript")` no longer
  reaches the resolver: mock the loader module instead
  (`ts-program-cache.test.ts`). Why: one static value import makes every
  importer of the language domain — the whole test suite, and the chunker worker
  on each fork, which never resolves a call — load the ~9MB compiler
  (~100-300ms); guarded by `ts-compiler-loader.test.ts` (bd
  tea-rags-mcp-bbo1h.2).
- **`defaultImportFileEdges` asks the CALL chain a MODULE question.**
  `trajectory/codegraph/symbols/resolution-runner.ts` synthesises
  `{ receiver: basename, member: basename }` per import — `member` is a
  FILENAME, so a member-keyed pass answering it points `import './bar'` at
  whichever file declares `Other.bar`. A language escapes that question by
  overriding `resolveFileEdges`, and the override counts ONLY when that
  language's `LanguageSymbolResolver` facade (`<lang>/index.ts`) FORWARDS it:
  the runner reads the facade, never the `CallResolver`. Which facades do is
  derived from the facades themselves and pinned in
  `tests/navigator-enumerations.test.ts` — read the set there, never from prose.
  JavaScript's resolver carried the method for a round while its facade did not,
  so production kept the default, whose `importMatchesReceiver` strips `.js`
  from the import but not from the synthesised receiver — every
  explicit-extension import, the ordinary Node ESM form, produced no edge —
  while a unit test driving the bare resolver passed (bd tea-rags-mcp-x9qsh).
  Why: a language left on the default emits wrong or missing file-level import
  edges, surfacing as an unstable `provider.test.ts` count, not as anything
  naming the resolver.
- **Filtering a resolver's lookups does not filter its DENOMINATOR.** The miss
  classifier (`classifyResolveMiss` in `resolution-runner.ts`) asks
  `hasInProjectDefinition` when the FACADE answers it and falls back to
  `lookupByShortName(member, { kinds: calleeKinds }).length > 0` otherwise (bd
  tea-rags-mcp-t5cji) — filtered to the symbol kinds the calling language can
  call (its capability's `symbolKindRoles.callee`, bd tea-rags-mcp-jqvbn), never
  to its language. Which facades answer it is derived from the facades
  themselves and pinned in `tests/navigator-enumerations.test.ts` — read the set
  there, never from prose. A language that filters its resolver CHAIN but leaves
  this gate on the fallback still charges a miss for an unresolved call whose
  only namesake is another language's; adding the hook moves that language's
  rate, so it is its own walker bump. Why: a chain-only filter turns every
  former cross-language edge into a charged miss, which reads as a recall
  regression the resolver cannot fix.
- **`targetsUndecidable` is the LAST miss gate, and it moves rows between
  buckets without touching an edge.** `classifyResolveMiss` returns
  `unresolvable` (the bucket a dynamic `send` already used) when the facade's
  optional `targetsUndecidable` answers `true`, asked AFTER
  `targetsExternalImport`, `hasInProjectDefinition` and
  `targetsCoreAmbiguousMember` so each earlier bucket stays byte-identical and
  only the residual `missWithInProjectDef` is carved. The runner reads the
  FACADE, so a resolver carrying the method behind a facade that does not
  forward it changes nothing (the `hasInProjectDefinition` failure above); the
  set that forwards it is pinned in `tests/navigator-enumerations.test.ts`. The
  verdict is `true` only on PROOF, because a wrong `true` hides a real miss from
  the denominator.
- **A TypeScript member call is never committed by a unique short name alone.**
  `globalShortName` and `importNarrowedFallback` accept a candidate for a
  receiver the walker did not type, or typed with a name the project does not
  declare (a generated `…Fetcher`, an npm class) — `this` included, once
  `thisMember` missed — only when the checker's declaration of the member is the
  candidate's own (declared by the candidate's owner in its file or sibling
  `.d.ts`, or ownerless inside the candidate's lines) or a supertype member its
  owner descends from (`memberCandidateLacksReceiverEvidence`, bd
  tea-rags-mcp-t5cji). No Program — `CODEGRAPH_TS_TYPECHECKER=0`, heap
  admission's `typecheckerOff` — leaves only structure: the receiver is an
  import binding whose module, through its barrel, declares the candidate; or it
  constructs or produces its type — `new ImportedClass().m()`, or a `createX()`
  factory call whose name embeds the type and whose callee anchors as a project
  callable — and the candidate is owned by the type's own file-anchored definer
  walk (bd tea-rags-mcp-pv7ul); or it is `this` and the candidate is its nearest
  definer — the enclosing class, else the first `extends` ancestor declaring the
  member, every hop anchored to a file (declared there, or imported by the
  caller from there), so a namesake class is never reached. The `this` arm also
  answers where the checker names no symbol. Every other receiver declines, the
  way JavaScript's tail declines every receiver-bearing call (bd
  tea-rags-mcp-hwwtw). Why: once Ruby namesakes stopped making `title` /
  `filter` / `request` ambiguous, taxdome committed ~89 object-literal, `any`
  and generated-class calls to the lone TS symbol of that name.
- **A grammar may register ONE child under TWO field names, and materialization
  keeps only one — so a walker can read types fine in tests and extract nothing
  in production.** `materializeTree` (`adapters/tree-sitter/materialize.ts`)
  rebuilds each node's field map from `fieldNameForChild(i)`, which answers a
  single name per child; the NATIVE `childForFieldName` answers from
  tree-sitter's own table, where a child may carry several. `tree-sitter-swift`
  does exactly this: a `parameter`'s type child reports `name`, so on a
  materialized tree `childForFieldName("type")` is `null` while the native tree
  answers correctly. The pipeline walks ONLY materialized trees (the codegraph
  file extractor materializes before extraction) and unit tests parse NATIVELY,
  so Swift's annotated parameters, annotated locals and the whole
  stored-property channel evaluated to nothing on a real index while every spec
  stayed green. Fix is to read the type POSITIONALLY (the child after `:` in a
  parameter / annotation, after `->` in a signature) and pin it with a
  materialized-vs-native parity test — no other test shape can observe the
  difference. Most grammars measured clean over ~2.5M real-corpus nodes;
  typescript loses a few pairs, all in type-position nodes no walker queries. So
  this is a per-grammar hazard, not a global one — and swift is the outlier,
  with the longest pinned list. Each grammar's current set lives in
  `PINNED_FIELD_LOSSES`, never in prose. Both halves are now guarded for EVERY
  grammar in `tests/core/domains/language/materialization/`:
  `extraction-parity.test.ts` runs the production extraction path over both
  trees and requires identical output, and `field-loss-inventory.test.ts` pins
  the `(nodeType, fieldName)` pairs each grammar loses — including the ones no
  walker reads yet, so a `tree-sitter-*` bump that introduces a collision fails
  on the bump commit. Why: a walker that reads any field by name is one grammar
  quirk away from silently extracting nothing, and the failure surfaces as "that
  language just resolves poorly", never as a red test.
- **The capability drift-guard is one-sided.**
  `tests/core/domains/language/capability/drift-guard.test.ts` only checks
  renders of `LanguageFactory#capabilities` against the committed README spoiler
  block (the `tea-rags://guide/language-capability` resource renders live, so no
  rule-file copy exists to compare) — it reads no resolver, walker or hook. Why:
  a stale tier or `tech` string in `<lang>/capability.ts` passes CI, so step 1
  of `language-capability-sync.md` is the real control, not the guard.
- **The version pins close the other side.**
  `tests/core/domains/language/capability/version-pins.test.ts` hashes (sha256)
  every non-test `.ts` and every `.json` data asset under a language's directory
  EXCEPT `chunking/**`, `capability.ts` and `test-files.ts` (the classifier's
  test masks, which move no edge) (axis `walker` — so `kernel.ts`, `index.ts`,
  `python/vocabulary/`, `swift/vocabulary/*.json`,
  `ruby/schema|type-ref|codegraph-exclusions|gemfile` are all in it), and
  `chunking/` + its chunker hooks + any vertical file a hook imports from
  outside `chunking/`, listed in `CHUNKING_IMPORTED_SOURCES` and digested on
  both axes (axis `chunking`), and pins the digest to `versions.<axis>` in
  `version-pins.json`. Any change under those paths — a comment included — turns
  the test red until you either bump the axis (output moved) or re-pin
  (`npm run pin:lang-versions`, byte-identical claim,
  `Versions: unchanged — <why>` in the commit body). `capability.ts` is excluded
  because it HOLDS the numbers: digesting it would make every bump invalidate
  its own pin. `codegraphSchema` has no digest; it is judged by hand. Sources
  per axis: `capability/version-axes.ts`. The pin script runs the hook's
  lint-staged commands over pending `src/` sources BEFORE digesting
  (`scripts/lib/lint-staged-format.ts`). Why: `eslint --fix` / prettier rewrite
  bytes at commit time, and a pin taken before them fails its own test.
- **`kernel/capability.ts` is the version of everything shared.**
  `sharedVersions` stamps the pseudo-language `*`; which sources each of its
  axes digests is `SHARED_SOURCES` in `capability/version-axes.ts` (the
  codegraph type hierarchy included, bd tea-rags-mcp-u0t4p), held equal to the
  rule's `paths:` by `index-format-versions-rule-parity.test.ts`. A kernel
  change that alters resolution output bumps `sharedVersions.walker`, not eight
  per-language walkers; the pin test covers the `*` sources too. Rule:
  `.claude/rules/index-format-versions.md`.

## Boundaries

- **Deferral (`deferred(...)`) pays only where a LATER pass holds evidence the
  parking pass lacks.** The park sites are derived from the strategies that call
  `deferred(` and pinned in `tests/navigator-enumerations.test.ts` — read the
  set there, never from prose. Other passes look identical, were MEASURED as bd
  86qfb (`codegraph-chain-tally.ts --defer <pass>`) and REJECTED, each verdict
  in its own docblock: java `importReceiver` (599 fabricated in-project edges),
  python `localBinding` (the yrs0 `serializer.is_valid()` false positive, 68×).
  Python's `importMatch` was a third such verdict until bd tea-rags-mcp-rw1qk
  deleted the pass outright. Do NOT cite the pre-merge TS numbers: after 4kx9f
  and hzsxy the delta is ONE upgraded edge, a supersession living only in the
  spec. Why: converting a rejected site "for symmetry" reintroduces a measured
  regression.
- **Test-file SUFFIX patterns live on each vertical, and the load of
  `capability/native.ts` is what installs them** (bd tea-rags-mcp-vjz6s). A
  vertical declares `testFiles` in `<lang>/test-files.ts` (excluded from its
  walker digest: masks move no edge); languages with no vertical sit in
  `TEST_FILES_OF_LANGUAGES_WITHOUT_VERTICAL` (`capability/test-files.ts`), and a
  language in both throws. `primitives/paths/file-classification` keeps only the
  language-agnostic directories. The earlier `configureTestPatterns()` design
  was abandoned because every process context had to remember a call; here the
  install is a side effect of `native.ts`, which the factory, the barrel, a
  worker's `import(languageModulePath)` and every harness script all load, and
  an uninstalled read THROWS instead of misclassifying. Why: a context that
  never loads the language domain fails loudly, not silently. A test fact that
  lives in ANOTHER file (a `#[cfg(test)] mod x;` declaration) is not a path
  shape: a vertical answers it through the optional `declaredTestFiles` member
  of its `LanguageProvider` (a `DeclaredTestFileSource`), reading only through
  the `readFile` the query hands it. The run reads it once on the main thread
  and installs the set beside the conventions, keyed by the project root
  (`primitives/paths/file-classification/declared-test-files.ts`): a reader
  answers only for the root it names, and no root means conventions only, so a
  process indexing two projects never classifies one with the other's set. The
  incremental coherence is `../ingest/operations/CLAUDE.md`'s.
- **Test-ness of a NODE is the vertical's `<lang>/inline-tests.ts`, and one
  predicate answers all three consumers.** A language whose tests may live
  inside a production file exports `isInlineTestNode(node, code)` (and, where a
  whole file can be test-only by an inner attribute, `fileIsInlineTestOnly`).
  The chunker's test-scope hook claims by it, the DSL filter admits by it, and
  the facade hands both to `composeExtractionWalker` as `inlineTests`, where
  `kernel/inline-test-pruning.ts` hides those subtrees from every collector and
  pass. Read the AST, never source lines: a `cfg` predicate is evaluated
  three-valued with `test = false`, so only a definitely-false condition is
  test-only. Which verticals export the recognisers is read off their facades,
  not listed here. Why: three separate test-ness readings let a chunk be `test`
  while its symbols still entered the graph.
- **`javascript/resolver/javascript-resolver.ts` staying a fall-through
  if-ladder is a blocked migration.** Only resolver not on `resolveViaChain`;
  its file-only import edge preempts the global short-name fallback through
  CONTROL FLOW. The chain move is a prerequisite for deferring that edge, and
  its chain tail is itself a global short-name fallback — the shape the
  Python/Java measurement showed loses precision. That tail now answers BARE
  calls only: every receiver-bearing edge it produced on this repo was
  fabricated (bd tea-rags-mcp-hwwtw). Why: converting the last un-migrated
  resolver for consistency reproduces a measured regression.
- **Co-change under `domains/language` runs through CONTRACTS, not imports —
  `get_architecture_report` silentCoupling pairs between vertical files are by
  design, and the report's "missing" edge must not be added.** Two shapes, one
  rule: no file in a vertical is wired to its neighbours by a static import.
  Walker ↔ resolver: the walker runs inside a chunker worker process (vertical
  loaded by injected module path — `.claude/rules/domains-language.md` §2), the
  resolver runs in the codegraph enrichment pass, and they exchange the
  persisted `FileExtraction` shape, so a per-language feature lands in both
  files of one commit with no edge for the import graph to see —
  `typescript/resolver/ts-resolver.ts` ↔ `typescript/walker/walker.ts` is the
  archetype, both producers of the symbolId stream a chunk is keyed by. Siblings
  of one contract — two walkers, two resolvers, adjacent chain strategies, two
  `capability.ts` descriptors, two DSL catalogue entries — never import each
  other either: a kernel contract change (`kernel/merge-extraction.ts` channel
  rules, `kernel/receiver-type-propagation.ts` ports) fans out to each `<lang>`
  copy in ONE commit, so the sibling pairs co-change strongly with no edge
  wanted between them. A kernel fix landing in only one vertical is the defect
  shape, not the import. Why: judging these pairs as hidden coupling sends an
  agent to add imports across the worker-thread DI seam — the edge the report
  asks for is the seam itself, and closing it re-couples verticals the injected
  module path exists to keep apart.

## See also

- `ruby/CLAUDE.md` — Ruby verdicts, gem gating, measurement denominators.
- `.claude/rules/resolver-architecture.md`,
  `.claude/rules/codegraph-walkers.md`, `.claude/rules/domains-language.md`
