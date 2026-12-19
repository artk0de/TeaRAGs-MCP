# domains/trajectory — signal providers: what a payload carries, what a preset may weigh or pre-filter on

`static/` and `filter-presets/` knowledge lives here; `git/` and `codegraph/`
carry their own navigators.

## Invariants

- **Derived-signal names are one namespace across ALL trajectories.**
  `TrajectoryRegistry#register` walks every registered trajectory (skipping
  self-key re-registration) and throws
  `ConfigValueInvalidError("derivedSignal.name", …)` on the first duplicate. The
  same flat namespace addresses preset `weights` keys and the MCP custom-weights
  schema. Why: a second `churn` on static or codegraph, because git proved the
  name useful, takes the server down at composition time — which is why
  codegraph coined `chunkFanIn` / `fanOutPerLine`.
- **File-scoped signals declare `stats.dedupeByFile`; callable-only signals
  declare `stats.chunkTypeFilter`.** Percentiles run over POINTS, i.e. chunks
  (`admitsChunkType`, `SignalValuesAccumulator#fileScopedDedupe` keyed
  `` `${bucket}|${signal.key}|${relPath}` ``, both in
  `ingest/infra/collection-stats.ts`). EVERY `git.file.*` and `codegraph.file.*`
  signal with stats carries the dedupe flag, as do `moduleLines` /
  `moduleMethodCount`, and `file-scope-stats-dedupe.test.ts` fails on a new
  file-scope signal that forgets it. Every `git.chunk.*` signal with stats
  carries `CALLABLE_CHUNK_TYPES` (`contracts/types/chunker.ts`), while
  `methodLines` / `methodDensity` and the codegraph chunk signals still name the
  bare `"function"`; `memberCount` deliberately declares neither
  (`static/payload-signals.ts`). Why: without dedupe a 51-chunk file casts 51
  votes in its own distribution; without the type filter block/doc/class chunks
  dilute it — `block` alone outnumbers `function` on a typical index, so a
  method's churn gets ranked against barrel re-exports and constant blocks. Both
  surface as a shifted threshold and a plausible wrong label, never as an error.

  **This invariant was ASSERTED here while seventeen signals violated it**, from
  the flag's introduction until 2026-09-22 — it was applied to the two static
  module-mass signals that motivated it and never swept across the enrichment
  trajectories. Measured cost on the live tea-rags index, per-chunk against
  per-file: `git.file.ageDays` p50 7 → 31, `git.file.fileChurnCount` p50/p95
  369/3766 → 128/994, `codegraph.file.fanOut` p95 33 → 10. The damage is not
  confined to labels: the same raw percentiles are what filter presets compare
  against and what floors the reranker's adaptive bounds, so a p95 inflated
  threefold compresses every normalized file signal and changes RANKING. A
  navigator asserting an invariant nothing enforces is worse than silence —
  hence the test.

- **When several bands share a threshold, `stats.bandTieBreak` says which name
  wins.** An atomic distribution ties neighbouring percentiles and the bands
  between them vanish; `resolvableLabelBands` (`../explore/label-resolver.ts`)
  drops the unreachable names so `resolveLabel` and the published `labelMap`
  cannot disagree. Default `"upper"` keeps the walk-and-take-the-last rule.
  `"lower"` is declared only where a MEASURED tie produced a name that is wrong
  about the code: both `bugFixRate` scopes, both `commitCount` scopes, and the
  contributor counts. Why: the right end is a property of the signal and no
  algorithm recovers it — `blameDominantAuthorPct` ties at 100 and 100%
  ownership IS a deep silo, `blameContributorCount` ties at 1 and one author is
  `solo`, `codegraph.chunk.fanIn` ties at 1 on the same shape yet one caller is
  `typical`, not `unused`. Before this existed, ripgrep and gin — every file
  stamped `bugFixRate: 25` — reported 100% of their chunks `critical`.
- **A single-valued `chunkTypeFilter` DELETES the test-scope distribution.**
  Scope detection routes `function` to the source bucket and `test` to the test
  one, so naming one value leaves the other bucket empty, `perLanguage` carries
  no `test` entry, and every test chunk falls back to a bare number with no
  label. Live tell: `methodLines`, `methodDensity` and all three
  `codegraph.chunk.*` report `test: —` in `get_index_metrics` for exactly this
  reason. A signal that wants both scopes declares both types — that is what
  `CALLABLE_CHUNK_TYPES` is.
- **A ZERO is discarded from the sample unless the signal declares
  `stats.zeroIsValidObservation`.** The same `tryPushSignalValue` drops it,
  because for most signals 0 means the producer never reached the file —
  `run-finalize.ts` falls back to `ZERO_FILE_METRICS` for a path its metrics map
  has no row for. (A file past `chunkMaxFileLines` no longer contributes zeros:
  its chunks carry `git.chunk.skippedAs: "oversized"` and no numeric chunk block
  — `git/CLAUDE.md`.) A ratio inverts that: `git.*.bugFixRate` is 0 because the
  commits held no fix, which is a reading, and both bugFixRate descriptors carry
  the flag. Why: leave a real zero out and the percentiles describe P(x | x > 0)
  — every boundary sits above the population, and where the survivors are mostly
  one-commit chunks the labelMap collapses onto a single value and inverts.
  Decide it per signal; whether 0 means "measured none" or "never measured" is a
  fact about that signal's producer, so a sweep over the remaining zero-capable
  signals (`fanIn`, `fanOut`, `instability`, `churnVolatility`) would be a
  guess.
- **A ratio's bands mean nothing over units the corpus barely observed, and
  `stats.minSupportPercentile` is how a signal says so.** Declaring it samples a
  unit only when the sibling `stats.confidence.support` names clears that
  percentile of the SUPPORT's own distribution in the same bucket; the resolved
  number is persisted as `SignalStats.supportFloor` so the read half
  (`Reranker#meetsSupportFloor`, `../explore/CLAUDE.md`) excludes exactly the
  units the bands were computed without. The floor is a corpus statistic, never
  a constant — on this index it resolves to `commitCount`'s own p75, 3 at chunk
  scope and 4 at file scope. Why, measured on `code_8b243ffe` typescript source:
  compare the observed variance of the raw rate against the pure-binomial floor
  `mean_i[p(1-p)/n_i]`, and the ratio over the WHOLE population is 0.94 (chunk)
  and 0.82 (file) — at or below 1, so the entire spread is indistinguishable
  from sampling noise around one corpus rate of ~31%, and that was the
  population the bands were cut from. The ratio climbs monotonically with the
  floor (chunk 1.44 at n≥3, 1.99 at n≥10; file 2.11 at n≥4, 3.00 at n≥10) and
  the degenerate `critical ≥100%` band — one attainable value, manufactured
  entirely by one-and-two-commit units that can only read 0 or 100 — disappears
  at the same point: chunk p95 goes 100 → 80, file → 76.8. **Do not reach for
  empirical-Bayes shrinkage here; it is measured and refused.** Method of
  moments fits α at the grid ceiling and collapses the distribution to a point
  mass at p (p50 30.84, p75 30.84, p95 30.86) — the honest estimate, and useless
  as a ladder. The lever is the SAMPLE, not the estimator. Cost, so nobody reads
  it as a regression: the sample drops 9051 → 2450 chunk values and 2003 → 589
  file ones, and every excluded unit keeps a bare number. **The gate narrows the
  GLOBAL bucket too, so it moves filter-preset thresholds, not just labels** —
  those resolve from `perSignal` (next bullet), so declaring it on
  `git.file.bugFixRate` moved `panicZone`'s `p75` leg from 50 to 44 and
  `battleTested`'s `p25` leg from 0 to 10, turning "low bug-fix rate" from
  exactly zero into up to 10%. Both old values were the degenerate ones, so the
  direction is right, but it changes which points a preset PRE-filters. Read the
  referencing presets before and after; a support floor is never a labels-only
  change. **Clearing a degenerate top band is not what the gate DOES**, though —
  it is what happened here, because `bugFixRate`'s 100 atom is manufactured
  entirely by thin support and nothing else reaches it. Where an atom has a
  structural source the gate leaves it standing: every `fanIn == 0` file reads
  `codegraph.file.instability` 1 however many edges it has
  (`codegraph/CLAUDE.md`). Declare the gate on the variance argument, and check
  the top band as a separate question — the next bullet is the answer when the
  atom is structural.
- **A value that marks a structural CLASS leaves the sample through
  `stats.structuralAtoms`, and is still labeled.** `admittedSignalValue` drops a
  value equal to a declared atom from every bucket (global, per-language,
  per-scope), after the zero rule — so a declared atom 0 leaves even under
  `zeroIsValidObservation`. The label path has no counterpart and must not grow
  one: the reranker grades an atom against the bands the interior produced,
  which is the point (an atom above the interior p95 reads the top label, one
  below p50 the bottom). Three different questions, three fields:
  `zeroIsValidObservation` is whether a 0 was MEASURED, `minSupportPercentile`
  is how WELL a unit was observed, `structuralAtoms` is which values are class
  membership rather than position. They compose — the support floor resolves
  from the SUPPORT's distribution, which an atom of the gated signal never
  touches, and the atom rule then drops the atoms the floor admitted. Like the
  global-bucket gate above, it moves filter-preset thresholds, not just labels.
  It is part of `describeStatsSamplingContract` as a term written ONLY when
  declared, so every signal without atoms keeps the stamp an existing index
  already carries and reports no drift.
- **A class a SIBLING names leaves the sample through `stats.coSignalClass`, and
  reads the class label instead of a band.** Where the value an atom would name
  is defined by another signal — one recent contributor makes
  `recentDominantAuthorPct` 100 by construction — declaring the atom would still
  grade it on the interior ladder, above p95, and call a one-author file a
  `silo`. The class is resolved on both halves from the co-signal:
  `admittedSignalValue` drops the member, and `Reranker#applyLabelResolution`
  labels it before any stats lookup, so it is labeled even in a language with no
  `perLanguage` entry. A missing co-signal is not membership. Same
  written-only-when-declared stamp term as the atoms; the label is read-side and
  not part of it. Measured cost and the before/after ladder live in the
  descriptor comment and bd tea-rags-mcp-od098.
- **Filter-preset thresholds are precomputed, global, and raw-signal-only.** A
  filter preset compiles to a Qdrant PRE-filter applied during the vector
  search, before any reranker exists. So: conditions address raw payload keys
  only (`churn` / `recency` are query-relative, unfilterable);
  `{percentile, fallback}` resolves from `collectionStats.perSignal` — the
  GLOBAL map, never per-language, never the reranker's batch p95
  (`resolveThreshold` in `filter-presets/compiler.ts`); `fallback` is mandatory
  by type and cold-start only; every referenced `pN` must be declared in the
  owning descriptor's `percentilesToCompute` or `labels`, or composition throws
  (`validateSignalDependencies` in `collection-stats.ts`). Why: the lazy
  percentile recompute that rescues confidence labels runs inside
  `Reranker.rerank()` and cannot reach here — an undeclared percentile never
  backfills, it silently uses the hardcoded fallback on every query against that
  index.

## Mechanics

- **A composite preset REPLACES the provider preset of the same name — or
  vanishes.** `buildCompositePresets(registeredKeys)`
  (`api/internal/composite-presets/index.ts`) keeps a composite only when every
  entry of its mandatory `requires` is a registered trajectory KEY — the
  codegraph key is `"codegraph.symbols"`, not `"codegraph"` (`decomposition` /
  `godModule` require it alone, `bugHunt` requires
  `["codegraph.symbols", "git"]`). A dropped composite falls back to the
  same-named provider preset, so a shadowing composite must repeat that preset's
  default `filter` or the name changes scope with the flag (`decomposition` lost
  `coreLogic` this way). The switch is `CODEGRAPH_ENABLED` (`buildEnvInputs` in
  `bootstrap/config/parse.ts`), default on, `false` opts out. Why:
  `ENABLE_CODEGRAPH` exists nowhere in `src/`, and `requires: ["codegraph"]`
  gates on nothing — either literal ranks differently than intended, silently.
- **Every percentile is scope-split; the global aggregate is source-scope,
  code-language only.** Stats are computed per (language, scope ∈ source|test),
  and `chunkType: "test_setup"` is dropped from both (`detectScope` in
  `primitives/paths/scope-detection.ts`). The `perSignal` map that filter
  presets and dampening thresholds read accepts a point only when
  `ctx.isCodeLanguage && ctx.scope === "source"`
  (`SignalValuesAccumulator#accept`). Path-pattern test detection
  (`CODE_TEST_PATHS`, else per-language defaults) is a FALLBACK: it fires only
  where the collection holds zero `chunkType: "test"` chunks for that language
  (`detectScope`). Why: a `p75 commitCount` used as a filter threshold or
  dampening `k` is a source-code number while the filter still matches test
  chunks; and editing `CODE_TEST_PATHS` for a language whose chunker already
  emits test chunks changes nothing.

  **Two aggregates ship in every stats file, and reading one for the other is
  the standing trap.** `perSignal` is GLOBAL — one distribution per signal,
  pooled across every code language, source scope only — and it is what filter
  presets and the reranker's dampening `k` read. `perLanguage` is split by
  (language, scope) and is what LABEL resolution and the `prime` digest read
  (the resolution half is `../explore/CLAUDE.md`). Their numbers diverge
  whenever a language sits below `MIN_LANGUAGE_SHARE`, because such a language
  still enters the global pool but never earns a `perLanguage` entry. Measured
  on this index: `git.file.bugFixRate` p75 is 43 globally and 50 in typescript
  source, off 2158 pooled files against 2003 typescript ones. Quote the wrong
  one and you will explain a threshold with a number no consumer of it ever saw
  — which is exactly what happened here, twice, before this paragraph existed.
  `prime` compounds it by rendering neither: it prints the `labelMap`, i.e. the
  band thresholds left after `resolvableLabelBands` drops the unreachable ones,
  so a percentile that ties away is absent from the digest while still sitting
  in the stats file.

- **`RerankPreset.filter` is a default a user filter REPLACES, and `relevance`
  must never declare one.** `resolveFilterSpec`
  (`api/internal/ops/explore-ops.ts`): `effective = spec ?? presetDefault`, and
  an explicit `{}` clears the default outright. Typed params (`language`,
  `minAgeDays`, `documentation`, …) AND on top of whichever won — except that a
  DEFAULT excluding what the typed params select (tests, docs, a chunk type) is
  dropped (`presetDefaultExcludesCallerScope`, same file). Scopes that compile
  to no visible condition count too, read from the caller's params: an explicit
  `testFile` / `documentation` `"include"` and a documentation `language`
  (`DOCUMENTATION_LANGUAGES`). They fire only when passed — the search schemas
  give neither param a default. `RelevancePreset` ships no `filter`;
  `CriticalPathPreset` (`api/internal/composite-presets/critical-path.ts`) ships
  `{ presets: "production" }`. Why: a preset's narrowing disappears the moment a
  caller passes any filter of their own — the two do not compose — so a default
  filter on a general-purpose preset changes every unqualified search.
- **`occur: "should"` compiles to a nested `must: [{ should: [...] }]`, never a
  top-level `should`.** `compileFilterPreset` buckets by `occur` and pushes one
  nested clause; worked example `git/filter-presets/panic-zone.ts`
  (`recencyWeightedFreq` p50 `must`, `bugFixRate` and `churnVolatility` p75 both
  `should`). Why: in Qdrant a top-level `should` beside any `must` is score-only
  and excludes nothing, so the naive form returns the unfiltered set.

## Gotchas

- **Declaring `stats.labels` does not guarantee a label.** A language reaches
  `perLanguage` only if it is in `CODE_LANGUAGES`, holds ≥ `MIN_LANGUAGE_SHARE`
  (0.05) of all chunks, and has ≥ `MIN_SAMPLE_SIZE` (10) valid values for at
  least one stats signal (`computeCollectionStats`) — config/markup languages
  never qualify. Miss a gate, or carry no `language`, and label resolution skips
  the signal: the overlay keeps the bare number. Why: the failure is an ABSENT
  label on a small-share language, not a polyglot-mixed one, and nothing falls
  back to the global distribution (`../explore/CLAUDE.md` owns the resolution
  side).
- **`payload.isTest` is owned by the file classifier, absent when false.**
  `detectTestFile` (`static/test-detection.ts`) delegates to `classify` in
  `core/primitives/paths/file-classification/`, the same patterns the codegraph
  exclusion and the enrichment `skippedAs: "test"` stamp read, so it is
  path-aware (a `helpers.py` under `tests/` hits). Add a test shape to the
  language's `domains/language/<lang>/test-files.ts` (the classifier matches
  what that domain installs, bd tea-rags-mcp-vjz6s), never beside
  `detectTestFile`. The provider writes the key only on a hit
  (`StaticPayloadBuilder#buildPayload`), so a condition written `isTest = false`
  matches nothing; `{ op: "eq", value: true, occur: "must_not" }` is the only
  working form. Indexes built before bd tea-rags-mcp-9ty5z carry the old
  filename-only flag until `--force`. The query path bridges them: "exclude
  tests" has one owner, `static/test-exclusion.ts`, whose conditions add a
  `must_not` on `codegraph.symbols.file.skippedAs = "test"`. Both
  `testFile: "exclude"` and the filter-preset compiler emit them; the compiler
  expands every `isTest` `must_not` condition, so a new test-excluding preset is
  covered with no extra wiring. Why: two classifiers answering "is this a test"
  disagreed, and every churn-weighted preset ranked shared `__helpers__`
  fixtures as production. The one other writer is the chunk's own type: a chunk
  whose `chunkType` is in `TEST_CHUNK_TYPES` (`contracts/types/chunker.ts`) gets
  `isTest` too, so an inline test block inside a production file is excluded by
  the same filter. Never test `chunkType` literals beside it — read the set.

## See also

- `.claude/rules/payload-signals.md`, `.claude/rules/derived-signals.md`,
  `.claude/rules/rerank-presets.md`, `.claude/rules/signal-confidence.md`,
  `.claude/rules/imports-field-semantics.md`, `.claude/rules/migrations.md`
- `git/CLAUDE.md`, `codegraph/CLAUDE.md`, `../explore/CLAUDE.md`,
  `../ingest/CLAUDE.md`
