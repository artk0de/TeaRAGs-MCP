# domains/language/python — navigator

## Resolver

- **`importText` is a persisted contract, not an internal string.** The walker's
  `collectPythonImports` emits `"a.b"`, `"a"` for `from a import b, c`, `"."`,
  `".a"`. The mapper, the external vocabulary and `importedName` all parse it.
  Changing its shape is a walker-version bump and a reindex, not a refactor.
- **`import a.b` binds `a`.** Python binds the TOP package unless the statement
  aliases; `importedBindings` records `{ a: "a.b" }`. Getting this backwards
  makes every `os.path.join` look like a call on a module named `path`.
- **Ask membership, never the disk.** `hasFile` / `hasFilesUnder` are the only
  oracle in `resolver/`. Pass 2 runs against a hydrated symbol table whose
  working tree may have moved on, and a per-import `statSync` is a syscall storm
  on a 24k-file corpus.
- **Empty `__init__.py` files are real files with zero symbols.**
  `hasFilesUnder` cannot tell one from a PEP 420 namespace directory, and the
  two get different answers — always ask `hasFile` for the `__init__.py` itself.
- **Never call `symbolTable.lookupByShortName` here — call
  `lookupPythonSymbolsByShortName`.** One table is built per run over every
  `CODEGRAPH_LANGUAGES` extension and `SymbolDefinition` carries no `language`
  field, so the raw lookup answers with any file that spells the name: polar's
  `range(...)` resolved to `Paginator.tsx#range`. The wrapper in
  `resolver/strategies/short-name-lookup.ts` (re-exported by
  `resolver/strategies/shared.ts`) keeps `.py` candidates only, and the
  extension list is the literal in `vocabulary/source-extensions.ts` because
  `language` is a leaf domain that may not import the registry from
  `trajectory/`.
- **A BARE call reaches module scope, an enclosing function, an import, or a
  builtin — never a class body.** `globalShortName`'s `receiver === null` arm
  rejects a pick that is none of those: `open(path, mode)` in one file cannot
  name `FlaskClient#open` in another, and a builtin no frame of the caller's own
  file shadows DROPs rather than picking a namesake (`importedName` sits one
  slot earlier and answers first when an import bound the name). In the
  CROSS-FILE guess that closes the arm the rejection runs AFTER
  `pickSingleCandidate`, never as a filter before it — filtering first would let
  an unreachable candidate stop counting toward ambiguity and mint a new
  cross-file edge. The same-file arms above it are the opposite case and are a
  bullet of their own below. The `self` arm keeps the full candidate set,
  because `self.open()` IS attribute lookup down the MRO.
- **`PythonCallResolver` owns exactly ONE `PythonImportFileMapper`** (and ONE
  `PythonAncestorLinearizerCache` built over it) and hands it to every
  collaborator its constructor builds — the chain, the external vocabulary, the
  receiver and union ports, the dispatch components — so a second instance is a
  second cold cache and a licence for two consumers to answer the same import
  differently.
- **That mapper's memo is TWO memos, because the answers have two lifetimes.**
  Source roots and the import→file answers derived from them are keyed by
  symbol-table identity and invalidated on `size()`; the re-export halves
  (`resolveExportedName` / `resolveExportedModule`) are keyed by the IDENTITY of
  `ctx.moduleReexports`. Both halves sit beneath `ctx.runScope`, which is what a
  run is — neither object is (bd tea-rags-mcp-39xca.6; the lifetime rule lives
  in `../../trajectory/codegraph/CLAUDE.md`). Both provider and table outlive a
  run, so keying the re-export answers by the table let run N+1 read run N's
  declarers whenever `size()` had not moved: an `__init__.py` whose re-export
  target changed without adding or removing a symbol resolved through the old
  file forever (bd tea-rags-mcp-11qqk). The run half carries the table and its
  size as a generation stamp, because those answers ALSO read membership and a
  cold pass-1 refusal must not outlive the growth that turns it into a hit.
- **The mapper answers TWO different questions, and only the second one follows
  re-exports.** `mapImportToFile` says which file a MODULE names;
  `resolveExportedName` says which file DECLARES a name, walking the file's own
  `from` statements out of the walker's `moduleReexports` channel. They diverge
  wherever a package re-exports — netbox's `core/models/__init__.py` declares
  nothing and star-imports six siblings. Four rules make the follow safe to add
  to a shipped path, and all four are load-bearing: it is consulted ONLY after
  the direct candidate filter fails to leave exactly one candidate, so nothing
  that resolves today moves; a file that declares the name is returned
  UNCHANGED; EXPLICIT entries beat stars, because an `as` alias names the source
  spelling and a star cannot; and stars are unanimous or REFUSED, because two
  sources declaring the name is the same ambiguity the caller declined to guess
  at. `MAX_REEXPORT_HOPS` is 3 with a visited set — a deeper tower or a
  re-export cycle answers the pre-seam refusal rather than a guess, and `null`
  means "no better answer than the file you came in with", never "absent". A
  star never carries a leading-underscore name: the walker records no `__all__`,
  and without one Python's star import skips them. `importedName`'s
  module-member read asks this walk LAST (`moduleReexportOutcome`), only after
  the project-wide declaration hop declines — django's gis `models.CharField`
  reaches `db/models/fields` two stars away, outside the package the hop's
  tie-break retries in (bd tea-rags-mcp-m99j1.1.73).
- **A THIRD question exists, and it terminates on a FILE rather than a
  declaration.** `resolveExportedModule` asks which file a package binds a name
  to as a MODULE, for the shape neither of the other two can answer:
  `from . import _datatable as datatable` declares no symbol, so `declaresName`
  is false at every hop and `resolveExportedName` returns `null`, while the
  composed `..components.datatable` names no file for `mapImportToFile` to find.
  The name denotes a sibling module and the answer is that module's file — 259
  polar rows. It shares the channel, the hop budget and the visited set with
  `resolveExportedName`, and it is DETERMINISTIC where that one is
  unanimity-gated: an explicit alias names exactly one module, so there is
  nothing to pick between. Stars carry no `sourceName` and are skipped, never
  dereferenced. `importedName`'s module arm asks it LAST, only once the composed
  module text has failed to pin a member, so every site that resolves today
  resolves to the same target.
- **A FOURTH question answers "this name is a library's", and it is the only one
  of the four whose answer is a DROP.** `reexportsFromLibrary` walks the same
  channel and reports whether every explicit chain for the name ends at the
  stdlib or an `external` mapping. `resolveExportedName`'s `null` cannot stand
  in for it — "no project file declares it" is also what an unindexed file looks
  like. `importedName`'s module arms ask it after the direct declaration and
  BEFORE the project-wide declaration hop, which otherwise pinned polar's only
  `select` (a backoffice form helper) on every `sql.select(Model)` whose
  `sql.py` re-exports sqlalchemy's (bd tea-rags-mcp-m99j1.1.32).
- **`chainType` (and `relationChain`, through the same fold) are the ONLY
  readers of `structuredReturnTypes`.**
  `resolver/strategies/python-chain-type.ts` sits between `localBinding` and
  `importedName` and folds the receiver through the kernel walk with
  `createPythonReceiverTypePorts(mapper, linearizers)` — called once in the
  constructor, off the resolver's own mapper and linearizer cache, never per
  call site. It is terminal BOTH ways: a folded type that resolves gives an
  edge, a folded type whose file is outside the project DROPs rather than
  falling through to `globalShortName`. It does NOT copy `localBinding`'s
  file-only fallback — that is measured for a DIRECT binding and unmeasured for
  a type reached by folding hops. `memberTypeOf` reads `classFieldTypes`
  (attribute) before `structuredReturnTypes` (return); their two key conventions
  are under Mechanics below. A `container` or `union` receiver yields nothing on
  purpose — `list[Foo]` types the list, not an element. A link with NO argument
  list goes to `memberAttributeTypeOf` instead (`PythonMemberAccess`, bd
  tea-rags-mcp-m99j1.1.20), and so does the `self.<field>` strategy: it skips
  the return of any def the symbol table declares under that spelling, because
  `obj.method` is a bound method. A descriptor (`@property`, `@cached_property`)
  still types, because the walker's descriptor pass records it in
  `classFieldTypes`, which is read first. `memberTypeOf` stays the CALL read
  every in-language caller uses.
- **An absolute import is probed only at a `sys.path`-shaped root — never at a
  package.** `mapAbsolute` tries `""`, the seeded roots (caller's own first),
  then the caller's ancestors that sit ABOVE every package on its chain
  (`scriptRootsOf`: package-free script trees such as polar's `dev/cli/`, and
  the parent of a PEP 420 top-level namespace package). Probing every ancestor
  was how `import jwt` inside `polar/kit/jwt.py` bound the caller itself and
  `import stripe` bound `polar/integrations/stripe/` (bd
  tea-rags-mcp-m99j1.1.31); a probed directory is never memoised as a root for
  the next caller.
- **The stdlib check runs BEFORE the mapper — in two places.** Before m99j1.1.31
  the mapper probed every caller ancestor, so `import json` from
  `src/flask/tag.py` landed on flask's own `src/flask/json/__init__.py`; a
  source root can still hold a stdlib-named module, and which one the
  interpreter binds is a sys.path-order question no static root inference
  answers. `PythonExternalVocabulary` carries the guard, and so does
  `PythonImportedNameSymbolResolutionStrategy.resolveBinding`, which DROPs when
  an ABSOLUTE `importText` heads a stdlib module — measured cause, the ancestor
  scan reaching `netbox/utilities/json.py` and turning 45 stdlib calls into
  in-project phantoms. Absolute-import semantics are what make the DROP correct
  rather than merely conservative: a project `json.py` is reachable as
  `from utilities import json`, never as `import json`, so a RELATIVE `.json`
  import is deliberately left alone.
- **`importedName` answers THREE receiver shapes, and only SINGLE-HOP ones, each
  arm falling to the next on a decline.** A class receiver (`Device.objects`)
  resolves through the symbol the binding names; a module receiver
  (`columns.ColorColumn()`) resolves through the module text the binding
  composes — an `import_statement` records a MODULE PATH in `importedBindings`,
  a `from` form records an exported NAME, and
  `importedBindings[local] === importText` is the discriminator; a module-level
  VALUE (`client.query()` after `from .client import client`) resolves by short
  name inside the one file the import names, and only when the bound name is
  declared NOWHERE, so an inherited member on a real class never lands there.
  The composed module text is mapped INSTEAD of the parent package, because a
  PEP 420 namespace parent maps to `unknown`. Two ordering facts cost rows when
  they were wrong, so keep them: a declining arm must FALL THROUGH rather than
  return (polar's `from . import pan_transfer` maps to the package
  `__init__.py`, whose re-export hop pins the same-named route handler in
  `endpoints.py` — 8 rows the module arm resolves once it is asked); and the
  single-hop guard gates RESOLUTION only. A dotted receiver still gets the
  `external` verdict on its HEAD, because the fold question and the library
  question are not the same one. Measured cost of answering CONTINUE there: 95
  phantoms on netbox (`ContentType.objects`, `os.path`), 9 on ugnest, 2 on
  flask.
- **The SAME-FILE class-receiver arm walks the MRO too, and its precision gate
  is a uniqueness rule rather than a filter.** `resolveSameFileClassReceiver`
  tries both `Cls.m` and `Cls#m` filtered to the caller's own file first — that
  path is untouched — and only then hops to `resolvePythonInheritedMember` under
  `spellingOrder: "classFirst"`, keyed by
  `pythonBoundClassKey(receiver, ctx.callerFile, ctx)`, which answers `null`
  unless the caller's file declares exactly ONE class of that name. It resolves
  or CONTINUEs, never DROPs, so `resolveStarImport` still gets its turn.
  `classFirst` is what the two class-receiver arms share and the reason the
  option exists at all; the DEFAULT stays `instanceFirst` because `selfMember`
  and `super` ask the same helper about a receiver that is an INSTANCE (10 polar
  rows, bd tea-rags-mcp-w205u, E4.4b).
- **A bare class name as a CHAIN head is seeded by `pythonClassChainHeadSeed`,
  and that is deliberately not `singleHopType`'s `classHead` arm.** `seedHead`
  is reached ONLY from `propagateChain`, so `ObjectType.objects.get_for_model()`
  gets the seed while a single-hop `Cls.member()` receiver keeps falling to
  `importedName` exactly as before — which is what the `classHead` default
  protects, and why the arm was SPLIT rather than switched on. The seed is inert
  by construction: `consumedMembers: 0` hands the first link straight to
  `memberTypeOf`, and stop-at-unknown-hop unwinds the receiver to untyped unless
  that link carries a real field or return fact, so a class with no matching
  attribute reaches the same strategy it reaches today. A local binding on the
  same name WINS — a name Python rebound is a value, not the class.
- **Every CapWords class-head reader goes through `pythonClassHeadName`** — the
  constructor root, `classHead`, the chain-head seed, the `cast` argument (bd
  tea-rags-mcp-m99j1.1.81/.86). It answers the spelling when that places into
  the project, and only on a miss the PLACED key of the project class an import
  renamed (`pythonAliasedClassKey`: `from m import Engine as E2` → `E2()` is an
  `Engine`); `pythonBoundToForeignCall` takes the same fallback. The key, not
  the source name, because the caller binds no `Engine` for a later hop to
  re-place. An alias of a LIBRARY name stays foreign even beside a project
  namesake. A new head reader that probes the bare spelling reads an aliased
  project class as untyped or foreign.
- **A receiver that is nothing but MODULE TEXT gets a fourth arm, and its
  hardest case is a module shadowed by its own assignment.**
  `utilities.fields.ColorField()` spells two or three lowercase hops with no
  value in them, because `import utilities.fields` binds the TOP package;
  `importedName` composes the bound module text with the receiver's remaining
  segments, maps THAT, and reads the member off the file as a unique top-level
  declaration — tried before the multi-hop head check and returning only
  `resolved`, so an external or stdlib head keeps its DROP. The capital-letter
  test in `DOTTED_MODULE_RECEIVER` is load-bearing: PEP 8 spells modules
  lowercase, and it is what keeps `Event.id` — a column on a class, whose fold
  `chainType` owns — out of the module arm. The shadow case is
  `layout = layout.SimpleLayout(...)`: Python evaluates the RHS before it
  rebinds the name, so ON that line the receiver still denotes what the import
  bound, and `pythonSingleHopType` skips a binding established on the call's own
  line WHEN an import bound that same name. Narrow the gate any less and
  `x = Foo(); x.run()` on one line loses its type.
- **The hop split is a PORT; Python and Ruby both take the bracket-aware one.**
  `kernel/receiver-type-propagation.ts` still defaults to `receiver.split(".")`;
  `createPythonReceiverTypePorts` supplies `splitReceiverHops`, which splits on
  `.` at bracket depth 0 and counts quotes, so `Notification(user=self.user, …)`
  is ONE hop and `datatable.Datatable[Benefit, S](…)` is two. Ruby opted in on
  445 taxdome residual sites (`Serializer.new(result.data).as_json`, bd
  tea-rags-mcp-2m83f.53). An UNBALANCED receiver, which a truncated call text
  produces, yields the whole string as one hop. `splitAtBracketDepthZero` is the
  one scanner; the `cast` argument reader asks it for `,` rather than growing a
  second.
- **A chain HEAD can be a call, and three arms answer one.**
  `pythonSingleHopType`'s `endsWith(")")` branch strips the generic subscript
  before the class test (`Datatable[Benefit, S](…)` → `Datatable`), then tries
  `typing.cast(T, x)` — where the type IS argument one — then a lowercase call
  whose callee has a recorded return. That last arm USED to be gated on the
  symbol table pinning exactly one project definition of the name, because a
  bare key let a second same-named def speak for the first; the per-file key
  retired the gate and unlocked polar's 17 `get_client().member` heads (bd
  tea-rags-mcp-1v12o.1.7). Reachability still bounds it when no binding narrows:
  the caller's own module scope or an import that maps into the project, and
  nothing wider. `PYTHON_CLASS_HEAD` still refuses a bare lowercase NAME — that
  is E4.1.3's falsified population, and only a CALL with a recorded return
  qualifies.
- **A namesake short name is narrowed by the binding for THAT name, through one
  funnel.** `pythonImportBoundFile` (`strategies/python-type-addressing.ts`)
  takes the candidate files a short name is declared in and keeps the one the
  caller's own import binding maps to — `mapImportToFile`, then one
  `resolveExportedName` / `resolveExportedModule` hop; no binding and the
  caller's own file declares the name, that file; anything else refuses. Both
  halves that used to refuse these rows now ask it: `resolveTypeFile` BEFORE its
  import-SET filter, which conflates "a file this caller imports something from"
  with "the file this caller's binding names" and so kept both polar
  `Subscription` candidates, and `pythonCallBindingType`'s bare-callee arm,
  which had no narrowing at all. The set-filter stays as the fallback, so a row
  it answers with no binding in sight still resolves to the same file. E5.1a's
  call-result arm needed a SECOND guard — the class the run-global fact named
  had to be declared in the narrowed file — because the bare key carried no
  provenance; E5.1c's per-file key states the provenance outright and the guard
  is gone (Mechanics below).
- **A module-alias seed asks the HEAD's own module, not the caller's imports.**
  `pythonModuleAliasSeed` keeps its original arm (the caller imports the module
  AND `resolveTypeFile` pins the class) and falls back to one step wider: map
  the head's import through `receiverModuleText`, then E4.6a's
  `resolveExportedModule` when that maps nowhere, and require the resulting file
  to DECLARE the class as a unique top-level symbol — exact-symbolId `lookup`,
  the same gate `moduleMemberOutcome` uses. The caller never imports
  `Datatable`, only the module that holds it. `receiverModuleText` moved to
  `strategies/python-receiver-binding.ts` so both readers ask it the same way. A
  third arm asks `resolveExportedName` when that file RE-EXPORTS the class
  instead of declaring it (django's `sql.DeleteQuery(model)`, a star-importing
  `sql/__init__.py`) and hands the type on as a PLACED class key, because the
  caller binds neither the class nor its module and a bare name would be
  re-placed from the caller's imports (bd tea-rags-mcp-m99j1.1.58).
- **`-> Self` is recorded as a MARKER and substituted by the reader, through one
  helper.** The annotation facet resolves `Self` against the enclosing class
  everywhere except a RETURN, where it emits the literal name `Self`
  (`PYTHON_SELF_RETURN`). `pythonSubstituteSelfReturn` puts the class the
  RECEIVER names in its place, so `AccountRepository.from_session(s)` types as
  `AccountRepository` and not as the `RepositoryBase` that declared the
  classmethod — which is what the following hop needs. Two readers apply it and
  there is no third: `pythonInheritedMemberType` on the arm it answers from
  (which is what lets `selfField` read it on the same terms), and
  `pythonCallBindingType` terminally, so the marker cannot reach
  `resolveOnBoundType` — where the literal `Self` names no file and DROPs — down
  any arm a later seam adds (bd tea-rags-mcp-1v12o.1.6). A class receiver
  substitutes that class, an instance receiver its own type, an untyped receiver
  nothing. The substitution reaches a marker at ANY depth — a container element,
  a tuple position, a union arm, a generic argument (`-> Iterator[Self]` read by
  a loop) — because a nested marker left in place is read downstream as a class
  literally named `Self` (bd tea-rags-mcp-m99j1.1.83).
- **`callResultBindings` is folded at RESOLVE time, and that is the only layer
  where it can be.** The walker records the callee SPELLING a local was assigned
  from (`repository = SubscriptionRepository.from_session(session)` →
  `SubscriptionRepository.from_session`); `localBinding` folds it through the
  shared chain engine and reads the return off that class up the MRO. A
  cross-file return type and the callee's own hierarchy are both in scope only
  in the resolver, never in the walker. ONE hop — the returned ref is never
  re-folded — and a real `localBindings` entry always wins, because a walker
  binding is a type it READ and a fold is an inference. A callee spine rooted at
  a call is recorded only when the root is ONE CapWords identifier
  (`template = Engine().from_string(code)` → `Engine().from_string`, bd
  tea-rags-mcp-m99j1.1.74); `make().build()` stays declined. The bare-callee arm
  is opt-in through `createPythonCallBindingPorts` rather than added to the
  shared `pythonSingleHopType`: globally on, `Cls.member()` would be answered by
  `chainType` one pass EARLIER than `importedName` and through the legacy
  `classExtends` walk instead of the MRO. This is a SECOND channel and not a
  widening of `localCallBindings` — that one is bare-name-keyed and pairs with
  `functionReturnTypes`, which Python drops outright (one `def get(self) -> Foo`
  would speak for every `get` in the corpus). Its bare-callee arm admits a SOLE
  module-level def with no reachability test (`"acceptSoleDef"`), where the
  chain head and the field arm require the caller to reach it
  (`"requireReach"`); both are pre-E5.1c rules kept apart because each was
  measured on its own path, and neither can pick between two candidates.
- **A class field has TWO addresses, and the qualified one is what crosses a
  file.** `classFieldTypes` is per-file and keyed by class SHORT name;
  `classFieldTypesByClassKey` carries the same facts under the file-qualified
  `` `${relPath}::${dottedFq}` `` key `classAncestors` already uses, unioned
  run-global and threaded onto `CallContext`. `pythonInheritedMemberType` reads
  the own-class key first, then each linearized ancestor key, and falls back to
  the short-name map exactly as before — which is what lets a field declared by
  an ANCESTOR's `__init__` type a `self.<attr>` receiver at all. Both field
  collectors share one `self.<field>` reader so the two addresses cannot
  disagree about a type. The qualified arm was DEAD in production from f0xaa
  until E4.6c — `ResolverInputs` carried the channel and neither `CallContext`
  literal copied it in, so the MRO walk answered through the SHORT-name map
  while both offline harnesses built the qualified one and every oracle number
  in between was measured with an arm production did not have. Threading it is
  what makes the two agree; the guard that keeps them agreeing lives in
  `trajectory/codegraph/CLAUDE.md`.
- **A field assigned from a CALL is a spelling, not a type.**
  `classFieldCallResults` (`<relPath>::<dottedFq> → field → callee spelling`) is
  what the walker writes when it cannot name a class —
  `self.payment_repo = PaymentRepository.from_session(s)`,
  `self._provider = provider or get_geo_provider()`,
  `self._transport = self._init_transport(…)`. `pythonInheritedMemberType` folds
  it LAST, after both type channels miss on the class and on every ancestor, and
  ONE level: each arm re-enters the declared-member read, never the exported
  entry point, so a callee whose own return is itself a field call is silence.
  Three spellings and no fourth — a bare project function, `Cls.method` on a
  class that resolves into the project (its `-> Self` naming the RECEIVER
  class), and `self.<method>`.
- **A field with a type fact is never also a call-result fact, and a conflict is
  neither.** The walker excludes a field the type channels already answered for,
  and DROPS a field two methods assign from different callees rather than taking
  the last write — two spellings return two types, and a field that holds either
  is not evidence for a receiver.
- **A guarded fallback RHS still names a class.** `param or Default()` types
  from the RIGHT operand (the left is a bare name with no competing claim), and
  a ternary types only when BOTH arms call the same callee. `A() or B()` and
  `A(x) if p else B(y)` are unions and decline — the engine never widens. A
  ternary with ONE `None` arm is `Optional[X]` spelled as a value and reads as
  its other arm, for fields, locals and module values alike
  (`pythonOptionalValueArm`, bd tea-rags-mcp-m99j1.1.71); that arm is then read
  by the plain-RHS rule, so an arm it cannot type stays untyped. A function
  LOCAL whose two arms both construct a class is the one exception to the
  decline: `passes/python-conditional-local-facts.ts` publishes it as a `local`
  union fact, shaped exactly like an annotated `x: A | B`, so the union
  component places and fans it (bd tea-rags-mcp-m99j1.1.77). Fields and module
  values still decline — no field union carrier exists, and the shape was 0
  sites on flask / django / httpx / polar when measured.
- **A member is looked up through the field type's MRO, not verbatim.**
  `resolvePythonMemberOnTypeThroughMro` owns the two steps between a type NAME
  and the C3 walk (name → file, file + name → class key); `selfField`,
  `chainType` and `localBinding` all ask it, so `self.client.build_request()`
  finds `build_request` on a mixin base of `SyncClientBase` instead of missing.
  A defining class pins ITS spelling, an external boundary before any definition
  DROPs, an unreadable hierarchy CONTINUEs, and ambiguity stays a CONTINUE —
  there is no fan-out here.
- **`namingConvention` is the one GUESS in the chain, and it survives on four
  gates.** `data_source.sync()` is a `DataSource` because that is the dominant
  naming discipline of every OO language. The neutral half — the class must
  EXIST, and it must have NO subtypes — is `kernel/naming-convention.ts`;
  Python's end is the alphabet it camelizes on, `classExists` demanding EXACTLY
  ONE project declaration of the short name (Ruby accepts several because
  Zeitwerk makes the FQ recoverable; Python has no such guarantee),
  `hasSubtypes` reading `classAncestors` because there is no `ctx.hierarchy`
  snapshot on this path, and the TERMINAL — the member must pin a symbol on the
  guessed class or its MRO, or NOTHING is emitted, never a file-only edge. It
  also declines for a receiver a real type fact already answers and for one
  bound from a call whose CALLEE HEAD the project does not declare; the second
  is the whole phantom story, and gating on the head's origin rather than on the
  binding's mere presence is what keeps `user = User.objects.get(...)` answered
  while `user = authenticate(...)` is not. It NEVER DROPs — a DROP would claim
  the receiver's type is known-and-foreign, which a guess cannot establish.
- **A bare call resolves against the caller's own file BEFORE the ambiguity
  guard, and the arms inside that run in LEGB order — `E`, then `G`, then
  builtins.** Python resolves local → enclosing → MODULE → builtins for a bare
  name and never consults another file, so `globalShortName`'s same-file arms
  are the answer the interpreter gives, not a tie-break. The enclosing arm goes
  first: a def in the caller's own frame chain (deepest frame wins,
  `Cls.method#inner` before `Cls#inner`) beats the file's top-level namesake,
  which is what `_list_tabs#url` and `Blueprint._merge_blueprint_funcs#extend`
  need. Both same-file arms filter BEFORE the pick, which the final cross-file
  guess must never do — a frame in the caller's own chain is the binding the
  interpreter reaches, not one namesake among many, so a project-wide tie cannot
  make it wrong. `receiver === null` only, in every arm (`self.x()` is attribute
  lookup down the MRO), and a name declared twice in one frame declines rather
  than guessing an order.
- **`callerScope` omits the caller's own container, and `callerSymbolId` is the
  only witness for it.** `isEnclosingScope` therefore admits one trailing
  segment of slack — that is how a call in `_list_tabs`' body
  (`callerScope: []`) reaches `_list_tabs#url` at all. The slack is blind on its
  own: it admits any container the file declares at that depth, a class body the
  LEGB walk never enters included. The enclosing arm therefore spends the slack
  only when the extra segment equals the last segment of `callerSymbolId`, and a
  `@property` whose body calls the builtin of its own name — netbox's
  `ASNRange#range` — is what a prefix-only test costs. Frames at or below
  `callerScope`'s own depth need no witness. The trailing cross-file guess keeps
  the blind form — it sits behind the cardinality guard, where E4.0.5 measured
  the over-admission at zero cost.
- **`importMatch` is GONE — its residual did not earn the slot** (bd
  tea-rags-mcp-rw1qk). The trailing-segment heuristic survived the
  `importedName` demotion holding only the receivers nothing bound, and the
  seeded oracle measured that residual: netbox 35 rows / 0 `match` (15 phantom,
  2 wrongFile, 18 chainOnly), flask 6 / 0, httpx 0, polar 60 / 9 `match` / 29
  phantom, ugnest 2 / 2 `match`. Eleven right answers against 44 phantoms is a
  losing trade for a precision-gated program, so the pass was deleted rather
  than parked. A dotted or unbound receiver now falls to `globalShortName`.
- **An inherited member is found on a C3 MRO, and the class KEY is
  file-qualified while the ancestor VALUES are import-qualified.** The key is
  `` `${relPath}::${dottedFq}` `` (`pythonClassKey` /`parsePythonClassKey` in
  `strategies/python-class-key.ts`, re-exported through `strategies/shared.ts`)
  — `classAncestors` is run-global, so two `Base` classes in two files must not
  conflate, and the caller side rebuilds it from `ctx.callerScope`. **The two
  scopes are not the same scope, and a class declared inside a FUNCTION is where
  they part**: the walker's `collectPythonClassAncestors` accumulates class
  containers only, while the chunker's `callerScope` also carries the enclosing
  `def`, so `_AuthenticatorSignature` inside `def Authenticator()` is keyed
  `…::_AuthenticatorSignature` and asked for as
  `…::Authenticator._AuthenticatorSignature`. An absent key is NOT a class with
  no bases — it linearizes to a singleton and reads `closed`, which suppresses
  every fallback the flavour below would have allowed (measured: one polar
  `super()` row, bd `9fgdi` gate record). The VALUES carry the DEFINING file's
  import binding (`a.b::Base`, `.base::Base`, `django.db::Model`, bare for a
  same-file class or a builtin), never the asking file's: that is what makes
  `MRO(RepositoryBase)` one order for every call site and therefore memoizable
  once per run behind `PythonAncestorLinearizerCache`.
  `createPythonAncestorPolicy` resolves the spellings and `mro.ts` merges them;
  the driver is the kernel's.
- **"Once per run" is keyed by `ctx.runScope` and, beneath it, the IDENTITY of
  `classAncestors` — never by the symbol table** (bd tea-rags-mcp-z99hp, bd
  tea-rags-mcp-39xca.6). The cache and the pooled table both outlive a run, and
  the kernel linearizer memoises against the ctx it captured, so a table key
  handed run N+1 every one of run N's MROs. The table and its `size()` still
  STAMP the entry: base spellings resolve through membership, so a cold pass-1
  refusal must not outlive the growth that turns it into a pin.
- **The ancestor policy asks `resolveExportedModule` for a base spelling that
  mapped NOWHERE, and only on the `unknown` branch.** `..components.datatable`
  is a package module ALIAS — `from . import _datatable as datatable` in the
  package's `__init__.py` — so `mapImportToFile` reads `unknown` and the MRO
  stops at a base it cannot name. The policy splits the text the way
  `joinModulePath` composed it, keeping a leading dot RUN with the package, and
  retries through E4.6a's sibling-module hop. The `unknown` gate is the guard,
  not a nicety: `mapAbsolute` answers `external` for an absolute text no root
  maps, and asking there would let a project package that happens to bind the
  last segment capture `django.db.models` (19 polar `super()` rows, bd
  tea-rags-mcp-w205u, E4.4c).
- **A base bound by `from m import *` arrives as a DISJUNCTION the walker
  wrote,** `bare|m1::Base|m2::Base` in declaration order, because only the
  walker still holds that file's star modules — the read path has the CALLER's
  imports, never the definer's. First `project` verdict wins; when none does the
  answer is `unknown`, NOT `external`, since "no candidate I could check is a
  project class" is weaker evidence than "this base IS a library class" and the
  two produce opposite verdicts one bullet down. A builtin bare head is decided
  before the split.
- **Two boundary flavours, and they are not interchangeable.** A miss reports
  `closed` (every branch ended on a project class), `external` (a branch left
  the project) or `unknown` (a branch could not be classified). `selfMember`
  CONTINUEs on `unknown` alone and DROPs the other two — a blanket CONTINUE
  hands netbox's 540 and polar's 193 `agreeExternal` rows to `globalShortName`
  and buys phantoms. `super` never CONTINUEs at all: it walks the same MRO with
  `startAfter: true` (dispatch begins after the enclosing class, never on it)
  and DROPs on anything but `closed`, because its fall-through is a known
  false-edge family (bd `pic4` / `4rgg`).
- **`classExtends` survives and is not redundant.** It stays single-base and is
  the walker-v2 fallback every ancestor consumer keeps for an index written
  before `classAncestors` existed, and it is `pythonTypeOwnsMembers`'s
  corroboration channel and the tail of `resolvePythonMemberOnType`, which is
  how `selfField` reaches a base class at all. The cache answers `undefined` for
  such a run, and each strategy takes its pre-seam path rather than answering
  from an empty map. **It is also keyed by the class SHORT name and unioned
  run-global, so a namesake in another file OVERWRITES it** — polar declares
  `CheckoutDoesNotExist` twice and the legacy `super()` walk left the MRO on the
  loser. `resolveSuperViaClassExtends` declines its FIRST hop when the enclosing
  class's own `classAncestors` name no such base AND the short name is declared
  in more than one file; both clauses are load-bearing, because netbox's
  star-import truncation makes the two channels disagree on a class declared
  once and must stay byte-identical. Every DEEPER hop of that walk, and every
  other reader of the map, still trusts a run-global short-name index (bd
  tea-rags-mcp-w205u, E4.4c — a channel defect, not a `super()` one).
- **Chain order is a correctness argument, not a preference.** Eleven passes:
  `super`, `clsMember`, `selfField`, `selfMember`, `callableParam`,
  `localBinding`, `chainType`, `relationChain`, `namingConvention`,
  `importedName`, `globalShortName`, composed in ONE place
  (`createPythonSymbolResolutionChain` in `resolver/python-chain-factory.ts` —
  both offline harnesses call it, because the hand-copied duplicates drifted and
  voided every number the oracle printed; read the order there, never from this
  list). The guards (`super`, `selfField`, `selfMember`, `localBinding`) DROP
  rather than fall through, which is what keeps `serializer.is_valid()` off an
  unrelated class. `callableParam` sits ahead of the import / naming /
  short-name passes because a parameter shadows every module-scope name, and
  ahead of `localBinding` only to keep
  `localBinding → chainType → relationChain → namingConvention → importedName`
  contiguous: it DECLINES a call whose name the walker bound in the chunk, so a
  typed binding still answers first.
- **A Django relation of a model is `relationChain`'s, never a guess's** (bd
  tea-rags-mcp-2m83f.32.4). `chainType` spares a typed miss on Django's own
  `QuerySet[Model]` / `Manager[Model]` from its DROP; `relationChain`
  (`resolver/strategies/python-relation-chain.ts`, the kernel's
  `OrmRelationChainSymbolResolutionStrategy`) resolves the member on the
  queryset class one of the model's managers carries — pinned and agreed by
  every manager — and DROPs otherwise. A PROJECT queryset or manager never
  reaches it: query verbs keep the project class (`pythonFrameworkReturnType`),
  so `chainType` resolves those directly.
- **`cls` is the enclosing class, and `clsMember` is the only pass that says
  so.** It sits directly after `super` and asks `selfMember`'s question with
  `spellingOrder: "classFirst"`, because `classifyMethod` files a `@classmethod`
  as `Cls.m` while an undecorated `def` is `Cls#m` — the option reorders the two
  spellings and never excludes either, so `cls.instance_method()` still
  resolves. Three facts gate it, and a decorator check is NOT among them:
  `CallContext` carries no decorator channel, so the evidence is an enclosing
  class, a `cls` the walker did not BIND here, and an MRO that owns the member.
  The binding test is PRESENCE in `localBindings` / `callResultBindings` rather
  than the binding nearest the call, matching `classifyReceiverKind` exactly, so
  a chunk that writes `for cls in classes:` declines on both sides of the
  rebinding. Unlike the other receiver-idiom passes it CONTINUEs on a miss
  rather than DROPping: a DROP variant measured against all five corpora moved 0
  rows and 0 edges, so the guard is free — and free is not load-bearing, so it
  stays unclaimed rather than shipped on an argument (bd tea-rags-mcp-w205u,
  E4.4a).
- **The dict-table component leads the dispatch stack, and it answers only calls
  the walker tagged.** `PythonTableDispatchResolver` reads `CallRef.dispatch` /
  `dispatchArgs` and returns nothing for every other call, so the cone and
  `dynamic` keep their order behind it (bd tea-rags-mcp-pbwd). Two rules carry
  its precision. The TABLE is chosen through the caller's own evidence
  (`pythonImportBoundFile` — its import binding for the name, or its own file),
  never by a namesake. An ENTRY resolves the way a direct call spelled the same
  way would: in a table the caller's file declares it goes through the
  production chain as a MODULE-scope call, so a local of the calling function
  can never shadow it; in an imported table the caller's imports say nothing
  about the table file's names, so it is looked up from that file through
  `moduleReexports` alone — `resolveExportedName` for a name,
  `resolveExportedModule` for a `module.fn` head. A walker-tagged site skips the
  exact chain, so the walker's gate is what keeps a call off it: in-file tables
  plus the names a module-level `from` import binds, MINUS imported CapWords
  names, because `ConfigAttribute[bool]("TESTING")` is a generic instantiation
  the chain resolves.
- **Two components sit between the table and the cone: `callableParam` and
  `union`.** `PythonCallableParamDispatchResolver` fans SEVERAL functions passed
  into an invoked parameter as `cone`; exactly one passed function is the
  chain's `callableParam` answer and fans nothing, so the two never emit the
  same edge. Each builds a `PythonCallableParamTargets` over the resolver's one
  mapper and reads the run-global `callableArgSources` record; the per-member
  index lives in a `RunScopedMemo`, because the record is mutated in place
  across passes, so its identity is not the run (a WeakMap keyed by it served
  one run's index to the next). The union component is the kernel
  `UnionDispatchResolver` over `createPythonUnionDispatchPorts` (the chain fold,
  then the call-result binding) and `createPythonTypeMemberLookup`; the SAME
  ports back `PythonUndecidableCallClassifier`, so "is this receiver typed" has
  one answer across dispatch and the miss classifier. A union reaches it through
  a return annotation or a union-annotated parameter / local (bd
  tea-rags-mcp-m99j1.1.30). The binding form carries the arms in `typeRef` and
  an EMPTY `type` (`pythonTypeChannels` blanks the kernel store's first-arm
  name), because every `type` reader would otherwise type the receiver as that
  one arm; `pythonPlacedBindingUnion` places the arms from the caller's own file
  with the return-arm rules and kills the union on any arm that names no project
  class — a surviving partial union would fan as the whole receiver. A dead
  union counts as a fact only when an arm places to a LIBRARY or builtin class
  (evidence the receiver may be no project class — polar's jinja
  `Template | str`); one that dies on arms nothing places (a project type alias,
  an unresolved name) is hidden from every reader by
  `pythonVisibleLocalBindings`, which the runner applies per chunk through the
  facade's `visibleLocalBindings` BEFORE parameter seeding — so the
  receiver-kind classifier, every presence gate and `namingConvention` see no
  binding at all (httpx `timeout: TimeoutTypes | UseClientDefault` →
  `Timeout#as_dict`). The EVIDENCE union is evidence, not a type: resolution
  keeps reading it, while the call-site classifiers — receiver kind and miss
  bucket — read the map `pythonClassifierLocalBindings` leaves, through the
  facade's `classifierLocalBindings` (bd tea-rags-mcp-m99j1.1.65). Without that
  split httpx `value: str | bytes` → `value.encode()` moved from a `dynamic`
  `coreAmbiguous` homonym to a `localVar` in-project miss with no edge behind
  it.
- **Python's cone keeps the RECEIVER's own declaration** (bd
  tea-rags-mcp-m99j1.1.84), opted into by
  `PythonConeTypeLocator#isRuntimeDispatchClass`; the kernel contract, RTA prune
  included, is a `domains/language/CLAUDE.md` bullet. Measured case: django's
  `lookups = MultiValueDict(); lookups.appendlist()` was a 1-wide cone to the
  `QueryDict` override. Python's runtime-class answer: a `typing.Protocol` is
  not one — its direct `classAncestors` name `typing::Protocol` — so its stub
  stays out even when another Protocol subclasses it nominally (polar's
  `RepositoryProtocol`).
- **Behind them, `resolveDispatch` composes
  `[table, callableParam, union, cone, dynamic]` — `dynamic` is ON by default
  since bd tea-rags-mcp-m99j1.1.57 (`CODEGRAPH_PY_DYNAMIC_DISPATCH=0` drops it),
  and as the LAST component it declines every receiver another layer owns.** The
  flag is read once at composition, in production and in the oracle's parity
  stack alike, so a flag-off run is the pre-E4.1.3 cone byte for byte. The
  runner asks `resolveDispatch` BEFORE `resolve` and lets a non-empty fan
  REPLACE the chain's answer, so `resolver/dispatch/python-dispatch-gates.ts` is
  where the component earns its slot: bare / `self` / `cls` / dotted /
  call-or-index head / capitalised (`_LEADING_UNDERSCORE` included) /
  builtin-named receiver, a receiver with a local binding in force or an import
  binding, a name the caller's def ASSIGNS (the walker's `assignedLocals` — any
  local, typed or not, since a typed one was declined a gate earlier), a
  receiver bound to a call the project cannot type (foreign head, or a
  `self.<member>` no file declares), a `coreAmbiguous` or builtin-named MEMBER —
  then, last because it is the only expensive one, the chain itself. Python
  cannot probe two named passes the way Ruby does (a bare name is answered by
  `namingConvention`, `importedName` OR `globalShortName`, and its guards DROP
  rather than continue), so `PythonChainAnswerProbe` runs the composed chain and
  memoises per `CallRef` identity with the `CallContext` identity beside it —
  `PythonCallResolver.resolve` reads the same entry, which is what keeps the
  runner's dispatch→resolve pair at ONE chain run per site. The fan cap is
  Python's own `PY_DISPATCH_FAN_MAX` (4, `CODEGRAPH_PY_DISPATCH_FAN_MAX` to
  re-measure), read ONCE at composition and floored by the corpus-adaptive
  policy in `resolveNarrowedFanout`; the cascade takes neither the
  duck-vocabulary nor the literal-receiver injection, because the runtime-member
  question is asked one gate earlier and a literal receiver never survives the
  shape gates. It DOES inject its visibility access rule (enclosing class, bd
  jwjyr.1).
- **The `dynamic` component's first measured precision was NOT the plan's
  estimate, both E4.1.3 stop rules fired, and that is why the flag was parked
  off until the decline gates caught up** (bd tea-rags-mcp-w205u; numbers in
  `docs/superpowers/plans/2026-09-10-python-e4-1-dispatch-fanout.md`, Task
  E4.1.3). It fires on ~5× the sites E4.0.4 attributed to `untypedNameReceiver`,
  and the extra ones are receivers whose real type is a LIBRARY type: +83 new
  1:1 matches against +85 new fabricated edges across the five corpora, and
  `recall@fan` 0.344 on polar (n=122) against a 0.85 bar. What no gate could see
  then was the receiver's type — a module-scope `log = structlog.get_logger()`
  is invisible because `callResultBindings` reach the resolver per CHUNK, and an
  `except … as e` or a Django queryset local carried no binding fact at all. The
  latter is what `assignedLocals` now answers.
- **A framework's answer is placed by the MODULE that declares its class, never
  by the short name.** The vocabulary spells `django.db.models.options.Options`,
  `…manager.Manager`, `…query.QuerySet`; `resolveTypeRefFile` /
  `pythonTypeRefClassKey` (`resolver/strategies/python-type-addressing.ts`)
  place that spelling the way an ABSOLUTE import of the module would, through
  `PythonImportFileMapper#mapImportToFile` — a project file only where the
  corpus IS the framework, external everywhere else — and keep the spelling
  intact through the chain fold, the MRO member walk and the member-return
  ports. The alias read and the caller's own-file read never stand in for it.
  Why both halves matter: django declares TWO `class Options`, so a short-name
  placement through the caller's imports refused to guess and dropped every
  `self.model._meta.get_field` hop from a file that never imports it; and on a
  corpus that merely USES the framework, a project class named `Manager` would
  capture the hop. The qualification lives in the nominal `name`, so it survives
  every `TypeRef` copy (args / `Self` substitution) — a new slot on the contract
  would be the wrong fix. Declared facts always beat vocabulary:
  `frameworkReturnType` is consulted after every declaration on the owner and
  its ancestors. `ownerIndependentMemberType` is Python's `_meta`-style hop and
  qualifies a name only when its vocabulary entry says `nameUniqueToFramework`;
  `objects` never does.
- **Python run-global class addresses come from the leaf
  `resolver/strategies/python-class-key.ts` (`pythonClassKey`,
  `parsePythonClassKey`).** `python-import-file-mapper.ts` spells class keys and
  `python-type-addressing.ts` imports the mapper, so the spelling had to live
  where both reach it without closing an import cycle (the resolver import-graph
  guard fails on one). `python-type-addressing.ts` re-exports both names; new
  code imports from the leaf. Never inline the `<relPath>::<classFq>` literal —
  `::` and not a dot, because `Outer.Inner` is a legal class FQ and would not
  split.
- **A statically undecidable call leaves the denominator through
  `PythonUndecidableCallClassifier`** (the Python answer to the facade hook
  `targetsUndecidable`; the runner-side contract is a
  `domains/language/CLAUDE.md` bullet). `true` only on PROOF: the receiver types
  to an INSTANCE (a class-form receiver is looked up on the METACLASS, which an
  instance `__getattr__` never sees), the type places to a project class whose
  MRO closure is `closed` and declares no such member (a branch that leaves the
  project may declare it), and a class on that MRO declares `__getattr__` or
  `__getattribute__`. A `metaclass=` base is deliberately NOT a hook: measured
  on django, the typed misses under metaclass-built classes were real
  subclass-only methods, exactly what precision has to keep.
- **A receiver typed by an EXTERNAL constructor is external, and the import
  decides — never the short name.** The question is
  `PythonExternalVocabulary#typeIsConstructedExternally`: a DOTTED type
  (`threading.Event`) reduces to the receiver-root question, stdlib guard
  included; a BARE one must be bound by a non-relative import that does not land
  in the project, and a class of that name declared in the caller's own file
  vetoes it. Builtins are deliberately not an arm (a project may declare its own
  `ConnectionError`). It is a CLASSIFICATION change: edges are byte-identical,
  so an oracle column counted from edges cannot move — read the tally's
  `external` bucket instead.
- **The assigned-local gate is OFF by default** (bd tea-rags-mcp-o9mk8;
  `CODEGRAPH_PY_ASSIGNED_LOCAL_GATE=1` opts in): m99j1.1.91 measured ~10% of the
  rows it suppresses as TRUE edges, and a lost correct edge is a regression.
  Flipping it back ON is epic tea-rags-mcp-qg12x. The next bullet records what
  the gate does when enabled.
- **Un-parked by the assigned-local gate** (bd tea-rags-mcp-m99j1.1.57, after
  the m99j1.1.27 re-measure; `--tiebreak` oracle, flag on vs off). Task 25 left
  one residual a gate could not see: function LOCALS assigned from an expression
  nothing types (`loader = self.app.jinja_loader`,
  `client = OAUTH_CLIENTS[platform]`, a Stripe object named `subscription`)
  fanned onto a project namesake, because `localBindings` holds only typed
  bindings. The walker now publishes `assignedLocals` per def chunk — every name
  the def binds, typed or not, minus its parameters and its `global` /
  `nonlocal` names, plus the closure locals of enclosing defs — and Python's
  scoping rule makes the name-only set exact: a name bound anywhere in a body is
  that body's local on every line of it. The fan therefore dispatches only on
  names the body never binds: parameters, module globals, closure reads. At the
  flip: zero new tiebroken fabricated or wrongFile rows on django, polar, flask,
  netbox and ugnest, httpx byte-identical; django +333 1:1 edges (9952 → 10285),
  dynamic fan precision 14/15 at size p95 4 (`recall@fan` 0.583, n=24, a
  diagnostic); netbox's 21 fan sites are polymorphic families jedi cannot score
  (0 oracle-scored rows, p95 3). Over-cap `ambiguous` sites emit no edge, so
  they cost recall and never precision, and are counted on their own line:
  django 60, netbox 14, polar 1, flask 0, ugnest 0. The price is recall on
  assigned locals the fan used to get right
  (`app = current_app._get_current_object()`): the gate cannot tell a right
  guess from a namesake.
- Resolver architecture rules: `.claude/rules/resolver-architecture.md`.
  Cross-language mechanics: `src/core/domains/language/CLAUDE.md`.

## Walker — monolith + one type-fact pass

### Invariants

- **A framework-shaped facet is gated on the project's DECLARED dependencies,
  and the gate is data on the vocabulary module.** `vocabulary/frameworks/`
  holds one module per framework carrying `activatedBy` (PEP 503-normalized
  distribution names, matched EXACTLY — `django-filter` is not `django`) and the
  facets it switches on; `pythonVocabularyFor(input.declaredDependencies)`
  composes the active set and the walker asks `hasFacet`. The facet names are
  the `PythonVocabularyFacet` union in `vocabulary/frameworks/types.ts` and the
  modules in `vocabulary/frameworks/` are the set of frameworks — read both
  there. Two of them show the rule: `classBodyManagerFactory` is the
  `objects = SomeQuerySet.as_manager()` arm, and `baseClassFactory` reads a
  class base that is a CALL to a framework subclass factory
  (`BaseManager.from_queryset(QuerySet)`) as the TWO classes the produced class
  carries, receiver first — in both the name is evidence only because the
  framework's own classmethod says so. A descriptor decorator is a qualified
  spelling the walker's descriptor pass matches through the file's imports
  (`sqlalchemy.orm.declared_attr`, `sqlalchemy.ext.hybrid.hybrid_property`), so
  a project's own namesake never matches. Why SQLAlchemy has a module: the
  descriptor read skips a member's return whenever the symbol table declares a
  def at `Cls#m` (a plain method read without a call is a bound method), so a
  `@declared_attr def discount(cls) -> Mapped[Discount | None]` was silently
  untyped until its decorator was declared an attribute (polar lost 20 rows).
  The framework's synthesized MEMBER returns (`memberTypes`) are a different
  surface from facets — read by the resolver, never the walker. The BARE arm of
  the same pass (`objects = SomeManager()`, name declared or import-bound) is
  NOT gated: it rests on project-class evidence with no framework in it, and
  gating it was measured to cost polar — which declares no Django and spells no
  `as_manager` — 8 real edges. Gate what the framework OWNS, not the pass that
  happens to serve it. Absent manifest versus empty declared set is the kernel
  registry's rule (`domains/language/CLAUDE.md` framework-vocabulary bullet);
  here, no `pyproject.toml` / `requirements*.txt` anywhere means `undefined`,
  not an empty set. The set is built once per run by
  `adapters/filesystem/dependency-manifests.ts`, which finds every
  `pyproject.toml` / `requirements*.txt` under the root outside the vendored
  dirs (through the git work-tree listing, a directory walk when there is none)
  and unions what `manifest.ts` parses out of them; `domains/language`
  contributes the recognizing and the parsing and touches no filesystem. Both
  production seams thread it — `CodegraphRunState.loadDeclaredDependencies` for
  the codegraph pass, the chunker worker's `buildChunker` for the cross-pass one
  — and so must every harness: `extractFile` takes it as its fifth argument and
  `readCorpusDeclaredDependencies` is what fills it, because a tally walked
  ungated is a measurement of a gate nothing ships.
- **A new Python extraction facet is a new pass, never an edit to
  `extractFromPythonFile`.** `walker/passes.ts` lists them; `walker/passes/`
  holds them. The two paths coexist deliberately — do not collapse one into the
  other. Why: `mergeExtraction` is append-only, so a facet added inside the
  monolith silently outranks every pass instead of being ordered against them.
- **`PYTHON_EXTRACTION_BEARING_NODE_TYPES` (`index.ts`) is a PRE-filter, so it
  must stay a SUPERSET of every node type any pass roots extraction in.** The
  gate runs on the native tree before materialization (the mechanism is a
  `domains/language/CLAUDE.md` bullet): a file bearing none of the six listed
  types is answered with the empty extraction and never walked. Add a pass that
  reads a type absent from the list and every file carrying only that type goes
  silently empty — no error, no chunk, no call, and a green suite stays green
  because every unit fixture contains a `def` or a `call`.
  `scripts/spikes/py-inert-file-proof.ts` is the check that does catch it: it
  runs the REAL walker over every file the list calls inert, on all five
  corpora, and asserts the answer was empty anyway. `future_import_statement` is
  listed beside the two ordinary import forms because tree-sitter-python gives
  `from __future__ import …` a grammar node of its own.
- **`CODEGRAPH_PY_LOCAL_TYPE_TRACKING` gates local bindings ONLY.**
  `pythonLocalTypeTrackingEnabled` (exported from `walker/walker.ts`) suppresses
  the walker's `localBindings` and the pass's `param` / `local` facts. It does
  NOT gate `classFieldTypes`, which the walker builds unconditionally and the
  pass extends. Why: flipping the flag to isolate a local-typing regression must
  not silently take the self-field channel with it.
- **A local binding carries the SPAN of the statement that establishes it, and
  the span is what the import-shadow rule reads.** `LocalBinding.endLine` is the
  `assignment` node's last line, emitted on both assignment branches (annotation
  and constructor) and on NEITHER parameter-hint branch — a `def` parameter is
  not a shadowing statement. Python evaluates a right-hand side before it
  rebinds the name, so throughout `line..endLine` the variable still denotes
  whatever it denoted above: netbox's
  `layout = layout.Layout(\n    layout.Row(…))` puts the module, not the class,
  on lines 205 and 206. `pythonBindingInForceAt` demotes the local back to the
  import over exactly that window, and its retry asks for `bound.line - 1`
  rather than `atLine - 1` — the line before the CALL would find the very
  binding being demoted. ABSENT `endLine` degenerates to the same-line test it
  replaces, so an index written by an earlier walker behaves as before. The
  binding's scope END is the CHUNK, not this field: `pythonLocalBindingsInRange`
  already clips a function-local shadow to its own def.
- **An `@overload` stub yields `Cls#m` to the implementation that follows it,
  but only when there IS one.** `collectSymbols` dedups by symbolId keeping the
  first occurrence, so `walker/name-of.ts` returns `null` for a stub whose
  container declares the same name again without an `@overload` decorator. Why:
  the stub's body is `...`, so the winning range carried no calls and every call
  in the implementation fell to the enclosing CLASS chunk — `scope: []`, which
  `pythonEnclosingClass` reads as "no enclosing class". A stub-only group (a
  `Protocol` or ABC body) keeps the first stub: there the stubs ARE the
  declaration, and yielding would delete the symbol rather than relocate it.
- **A property's accessor twins share its symbolId and keep NO range of their
  own, so their bodies are attributed, not ranged.** `@x.setter` / `@x.deleter`
  / `@x.getter def x` compose the getter's `Cls#x` by design (the shared-id rule
  is a `domains/language/CLAUDE.md` invariant), and `collectSymbols` keeps the
  getter's range. `collectPythonAccessorTwinRanges` locates each twin and the
  walker's call ownership treats its body as a range that folds onto the shared
  chunk, together with its local bindings, call-result bindings and
  `assignedLocals` (bd tea-rags-mcp-m99j1.1.76). Twin channels sit on later
  lines than the getter's, so the getter's own calls read exactly what they read
  before. Only the decorator naming the def's OWN property qualifies as an
  accessor twin.
- **A plain same-id redefinition is attributed the same way**
  (`collectPythonRedefinitionTwinRanges`, bd tea-rags-mcp-m99j1.1.80):
  alternative defs in `if/else` / `try/except` branches, a nested helper
  redefined in another branch, a re-declared class and its colliding members.
  The owner is the chunk whose scope EQUALS the twin's scope and whose id names
  it, ending before the twin starts; none or several → the twin keeps its old
  attribution. A re-declared class joins because the index already models the
  shared id as one class: its unique members own chunks under that id and its
  bases are filed under it. Before this a top-level twin's calls were DROPPED
  (no enclosing chunk) and a twin class's method read `self` through the
  enclosing test method.
- **Class-body assignments (`objects = <QS>.as_manager()`) feed the SAME two
  field channels as `self.<field> = …`, and they merge UNDERNEATH:** a
  constructor assignment for the same field name wins. Reversing the spread
  order silently retypes every field a class declares twice. Attribution is to
  the INNERMOST enclosing class and the field name is taken verbatim — no
  spelling is special-cased.
- **A Python signature is NOT a Ruby signature, because a Python positional
  parameter may be passed by name.** `walker/passes/python-def-signatures.ts`
  fills the four neutral channels the kernel's `ArityNarrower` / `KwargNarrower`
  read (`arity` / `kwargs` on the chunk, `argCount` / `kwargKeys` /
  `hasKwargSplat` on the `CallRef`). `arity` counts positional slots only, with
  a leading `self` / `cls` DROPPED for a def declared directly in a class body —
  the call site never passes the receiver — and kept for a `@staticmethod`,
  which binds nothing implicitly. `kwargs.required` holds KEYWORD-ONLY params
  with no default, because those are the only ones a call MUST name;
  `kwargs.optional` holds every nameable param — the positional-or-keyword names
  in declaration order, then the keyword-only defaults. That last part is
  load-bearing: `KwargNarrower`'s extra-unknown-key rule drops a candidate whose
  declared set misses a passed key, so filing `def f(timeout)` without `timeout`
  in `optional` would drop it on `f(timeout=3)`. A param left of `/` is
  positional-ONLY and is absent from `optional` while still counting toward
  arity. `*args` sets `arity.hasSplat`, `**kw` sets `kwargs.hasSplat`, and a
  bare `*` opens the keyword-only region without either. On the call side a
  `*xs` splat OMITS `argCount` rather than guessing — a missing count is "no
  evidence, keep every candidate", a wrong one drops the right target. Python
  writes `visibility: "private"` ONLY for a name-mangled method (`__name`, not a
  dunder); `_name` is a convention, not a keyword, and stays unrecorded. The
  dispatch cascade reads it under the ENCLOSING-CLASS access rule it injects,
  never the explicit-receiver default — mangling makes `obj.__x` legal inside a
  class of the declaring name. No `acceptsBlock`; the block narrower keeps every
  candidate on absent evidence. `paramNames` is NOT a signature fact here: the
  param-arg-types facet pass writes it on `__init__` chunks only, always paired
  with `paramCoordinate` (`<relPath>::<dotted class FQ>#__init__`), because a
  Python symbolId is not the fold coordinate and the trajectory never re-spells
  one. A `@property` is not marked in any way — an attribute read is not a call
  site, so no `CallRef` ever reaches its signature.
- **The class-body reader emits only on project-class EVIDENCE, and is SILENT
  rather than external otherwise.** A bare `X()` and `X.as_manager()` both take
  `declared ∪ importBound` — an import binding is enough because the emitted
  fact is a NAME, not an edge, and `resolveTypeFile` still has to place it in
  the project (widened for polar's `_client = SlackClient()`, E4.6c; it was
  declared-only until then). `objects = models.Manager()` emits NOTHING: the
  receiver of the dot is a module and nothing per-file can say which one. A
  class-valued attribute (`select_widget = Select`, no call) takes the same
  evidence plus a CapWords spelling and records the class, read as the instance
  calling it builds (bd tea-rags-mcp-m99j1.1.58). Why the silence matters: an
  external fact makes `chainType` DROP where the call falls through to a later
  strategy today, so absence — which leaves the receiver untyped and `chainType`
  on CONTINUE — is what keeps that path byte-identical. There is no manifest
  gate and no framework registry to consult.
- **A dotted constructor on a VALUE receiver names no class.** Every reader of
  `<recv>.<Upper>(…)` strips it to `<Upper>` and places that by short name,
  which is sound only when `<recv>` is a NAME a module or class is bound by
  (`mod.Client`, `self.Inner`, `cls.Inner`). `pythonConstructorReceiverIsValue`
  (`walker/passes/python-constructor-receiver.ts`) decides syntactically that an
  attribute of an attribute of `self` / `cls`, a name rooted at an enclosing
  parameter, or a computed expression is a value, and every channel that reads a
  constructor spelling asks it at its decision point — field types, call-result
  fields, local bindings, the return fixpoint, call-argument types (bd
  tea-rags-mcp-m99j1.1.85). A new channel that skips it types django's
  `self._lib.Client(...)` (an injected module) as whatever project class is
  called `Client`. A BARE CapWords callee answers the same way when it is a
  def-local every binding of which assigns a value (call, await, subscript,
  `None`): `DatabaseWrapper = type(self.connection); DatabaseWrapper(...)`
  shadows every class of that short name under LEGB. A binding that calls a
  method on `self` / `cls` (`ModelForm = self.get_form(...)`, the class-hook
  idiom), an alias, an import inside the def or a module-level binding keeps the
  callee a name (bd tea-rags-mcp-m99j1.1.90).
- **A `Mapped[T]` annotation is TRANSPARENT, and that is a language-level
  reading rather than a framework one.** SQLAlchemy 2.0's declarative column
  states "this attribute holds a T" exactly as `ClassVar[T]` does, so `Mapped`
  sits in `PYTHON_TRANSPARENT_FIRST` beside `Annotated` / `Final` / `InitVar`
  and bare `Mapped` in `PYTHON_DECLINED_TYPE_NAMES`. Nested forms fall out of
  the existing rules — `Mapped[list[T]]` is a container of `T`,
  `Mapped["Customer"]` unquotes. An unknown generic base still keeps the BASE
  (`QuerySet[Foo]` is a `QuerySet`); `Mapped` is the exception the annotation
  states outright.

### Mechanics

- **Two coordinate conventions live side by side.** `classFieldTypes` is keyed
  by class SHORT name with a bare member name (`collectPythonClassFieldTypes` in
  `walker/walker.ts` and the pass's `pythonTypeChannels` both write that shape);
  `structuredReturnTypes` is keyed by the callee's full symbolId for a CLASS
  member (`Outer.Inner#method`) and by `` `${relPath}::${name}` `` for a
  MODULE-LEVEL def (`pythonModuleReturnKey`, bd tea-rags-mcp-1v12o.1.7). A class
  member is ALSO written under its declaring file (`pythonMemberReturnKey`,
  `` `${relPath}::Cls#m` ``, bd tea-rags-mcp-m99j1.1.35): the run keeps a bare
  key's FIRST writer, so with a namesake class the bare key names no file. The
  member read takes the qualified key of the receiver's own class and reads the
  bare key only when no other file declares the member — a guess at whose
  namesake wrote it is a fabrication. The channel re-keying that reconciles them
  with the kernel store's Ruby-shaped output is in
  `passes/python-type-channels.ts`, and the reasoning is in
  `domains/language/CLAUDE.md` → Mechanics. The field facts are ALSO written
  under a third, file-qualified key — what that address is for is a Resolver
  bullet above, and both writers share one reader so the two cannot disagree.
- **A module-level return fact names the FILE that declares it, and a stale
  bare-keyed row is silence.** A class member's owner disambiguates it; a
  top-level `def` has no owner, and the channel is folded run-global, so a bare
  `get_client` key made whichever of polar's six defs was walked first speak for
  all of them — `PolarSelfClient` against `IPGeolocationClient` and
  `GitHub[TokenAuthStrategy]`. Every reader asks `pythonImportBoundFile` which
  file the CALLER's own binding names and then reads that file's fact
  (`pythonModuleReturnType`); the caller's own file answers a same-file callee;
  no binding and no sole candidate is no fact. Pass-1 slices persist the channel
  (bd tea-rags-mcp-8qyax), and a slice written before this key change carries
  bare keys: the two shapes are disjoint, nothing asks for the bare one, and the
  run-global fold is key-agnostic — so an old row costs a fact, never a wrong
  one, until its file is re-walked. This is what retired E5.1a's provenance
  guard, which inferred the same thing from whether the narrowed file declared
  the returned class.
- **`moduleReexports` is collected in the SAME walk as `imports`, and it has to
  be.** One entry per name a file's `import_from_statement`s bind —
  `{ exportedName, sourceModule, sourceName }`, a star as `exportedName: "*"`
  with no source name. `import a` and `from a import a` produce an IDENTICAL
  `ImportRef`, so only the node type separates them and only the walk that sees
  the node can tell. Reconstructing the channel from `imports` afterwards would
  be guessing. Who reads it, and under which rules, is a Resolver bullet above.
- **The annotation pass types a field from an `__init__` PARAMETER, not just
  from a constructor call.** `collectPythonClassFieldTypes` records a field only
  when the RHS is a constructor, so `self.client = client` off a
  `client: SyncClientBase` parameter wrote nothing; the facet pass emits an
  `ivar` fact for `self.<field> = <annotated parameter>` in ANY method — one
  hop, one nominal arm, no attribute chain.
- **A derived local binding carries NO type at walk time, and the resolver folds
  it.** `LocalBinding.valueKind` has derived kinds — `iterationElement` (`for` /
  comprehension targets), `contextEnter` (`with X as name`) and `tupleElement`
  (a flat `a, b = <expr>`) — each with `type: ""`, the value's text in
  `sourceExpression` and the position in `tupleIndex`;
  `pythonDerivedBindingType` (`resolver/strategies/python-iteration-types.ts`)
  folds the value at resolve time, and `isDerivedLocalBinding` (`contracts`) is
  the discriminator. A consumer that reads `.type` off a binding without asking
  it sees an empty string, not "unknown". On the SAME line a typed binding
  outranks a derived one. A fold to a multi-arm UNION leaves
  `pythonDerivedBindingType` under the union-annotated binding's rules
  (`pythonPlacedReceiverUnion`, bd tea-rags-mcp-m99j1.1.68): an unplaceable arm
  untypes it, a library / builtin arm makes it evidence — a fact to
  `pythonDerivedBindingIsFact`, hidden from the classifier bindings. Placement
  happens only there; a fold NESTED in another reads `pythonDerivedBindingFold`,
  the raw arms. That placement reads from the CALLER's file, so a union nested
  in ANOTHER file's container or tuple return (`-> list[A | B]`, arms spelled
  relative to that file) is placed earlier, by `pythonPlacedReturnFact` at the
  return read, where the declaring file is known (bd tea-rags-mcp-m99j1.1.70);
  an arm it cannot place kills the whole fact, as a top-level union's does. A
  single NOMINAL element there is placed by the same read (bd
  tea-rags-mcp-m99j1.1.75) but never killed: one the declaring file cannot place
  keeps its spelling for the caller's fold. `assignedValue` (bd
  tea-rags-mcp-m99j1.1.91) is a plain `name = <attribute read | name>` in a def,
  scoped by `scopeEndLine` to the def's next binding of the name and never
  written for a name the def annotates. It is the one TRANSPARENT kind:
  `pythonLocalBindingInForce` reads past it unless its fold names a project
  class or a library type, so it can only add a type — which is how the
  assigned-local fan gate's lost edges come back as exact ones (the gate is
  opt-in, default OFF, bd o9mk8; epic qg12x). `contextEnter` is `__enter__`'s
  return through the member-return MRO walk and nothing when no project class
  declares one — the constructed instance is never the answer. A
  `@contextlib.contextmanager` / `asynccontextmanager` generator (decorator
  qualified through the file's imports) is the one exception: its annotated
  `Iterator[T]`-family return is recorded as the library manager class carrying
  `T` (`generator-context-manager-marker.ts`), and it enters as `T` (bd
  tea-rags-mcp-m99j1.1.87); an unannotated one stays untyped. `except E as e`
  needs no derived kind: it is a plain instance binding scoped to the handler; a
  tuple `except (A, B)` and starred targets record nothing. This is a DIFFERENT
  mechanism from the annotation pass's `python-iteration-facts.ts` (an `ast`
  fact off an annotated iterable); the two coexist and the annotation one
  declines a bare `dict` iteration, which yields KEYS while `TypeRef`'s
  container carries only a value.
- **The annotation pass's `ast` source infers a def's return through ONE
  memoised, cycle-guarded fixpoint per file (`PythonReturnFixpoint`).** A
  same-class `self.m()` / `cls.m()` delegation, a same-file def whose own return
  is inferred, and a `self.<field>` the class assigns from constructors all
  resolve through it (a `None` write is neutral, any untypable write kills the
  field); `copy.copy(self)` / `copy.deepcopy(self)` yield the `Self` marker.
  Every arm still passes the kernel `return-inference.ts` four rules, so a
  delegation is exactly as precise as its target — do NOT widen an arm past
  them. The descriptor reader maps the `Self` marker to the DECLARING class,
  because a field type has no receiver to substitute. The `annotations` source
  reads a return that names the `self` parameter's own `TypeVar`
  (`def __enter__(self: T) -> T`) as a `Self` return too. A bare `return self`
  publishes the `Self` marker as well (bd tea-rags-mcp-m99j1.1.69), so
  `CursorWrapper#__enter__` entered on a `CursorDebugWrapper` arm stays that
  arm; it travels the fixpoint as a private token because a union treats it
  apart from a self COPY — a `self` arm is the enclosing class there, a copy
  kills the union — and a field written from it is the declaring class. Inside a
  class whose direct base names one of the active ORM's relation classes
  (`models.QuerySet`, `Manager.from_queryset(…)`), a returned
  `self.filter(…).order_by(…)` chain of that ORM's query verbs is a clone of the
  receiver and publishes the same token; no declared ORM, no verbs, no arm (bd
  tea-rags-mcp-2m83f.32.4).
- **Module-level values publish run-global as
  `moduleValueTypes["<relPath>::<name>"]`, and only when module scope binds the
  name to ONE knowable type** (`walker/passes/python-module-value-facts.ts`,
  `CODEGRAPH_PY_MODULE_VALUES`, default on). Every other way a module rebinds
  the name REFUSES it — `client = None` beside `client = Client()`, an augmented
  assignment, a `for` / `with` / tuple target, an import, a same-named `def` /
  `class`, a `global` in any function — because the fact is read from functions
  that run at an unknown point after import. An annotated name publishes only
  when the annotation's head is an import or a `class` the module binds, which
  also keeps an inert module factless for the walker's inert fast path.
- **Callable-value flow has a walker half and a resolver half, joined
  run-global.** The walker records `CallRef.calleeParam` (a bare call naming a
  parameter of an enclosing def, module-level owner only) and
  `FileExtraction.callableArgSources` (every site passing a function reference
  positionally, keyed `<relPath>::<callee member>`; with stacked decorators only
  the INNERMOST receives the function itself). Both are SILENT where the name is
  not what it looks like — a parameter any def between the call and the owner
  rebinds, or an argument whose head any enclosing scope binds. The resolver
  half is the `callableParam` pass and dispatch component (Resolver section).
- **The constructor-argument feed (K7) has a walker half and a barrier half.**
  `walker/passes/python-param-arg-types.ts` writes `paramNames` /
  `paramCoordinate` on `__init__` chunks, `knownTargetCallArgs` at CapWords call
  sites and `classFieldParamLinks` for `self.<field> = <param>` copies; the run
  state folds them across files at the barrier. The walker can only name a
  constructor target from ONE file's syntax, which fails twice — a class a
  package `__init__.py` re-exports, and a class that inherits its `__init__` —
  so the barrier asks the language's `LanguageProvider#knownTargetCalleeLocator`
  (`createPythonKnownTargetCalleeLocator`) about exactly those candidates. It
  answers an INSTANCE class (the re-export followed as the import mapper follows
  it for a type: an alias by its source spelling, stars only when unanimous) and
  a DEFINING class (the first MRO class declaring `__init__`, on a CLOSED
  linearization only — a base outside the project may own the real `__init__`,
  and joining against a def that never runs types a field from arguments it
  never received). Argument typing at the site is deliberately narrow: an
  annotated parameter of the enclosing def with ONE nominal arm (`Optional[A]` →
  `A`; unions and `type[A]` decline) and never rebound in the body, a
  `self.<field>` the class declares or every write of which constructs one
  class, or a published module value. Lambda / comprehension shadowing and
  enclosing-def or class-body bindings decline; the CapWords gate keeps builtins
  out. A new capability of this shape is a `LanguageProvider` field, which the
  barrier looks up per language and skips when absent.
