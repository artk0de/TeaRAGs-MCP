# Review — reading review_changes

Call contract (changes.base, files, sections allowlist) = tool schema. This
guide = how to read each section of the answer. Impact tier, maintenanceCost,
hub cuts, norm ledgers = same as `tea-rags://guide/architecture`.

## Envelope

`workTree`, `base`, `mergeBase`, `changedFiles`, `indexLag`, `notices` (an empty
diff names the trees and bases it did not look at), `notJudged` = every file
some section did not judge, ONCE, grouped by reasons:
`{reasons: {<section>: reason}, details?, relPaths}`; inside a section
`notJudged` = its count. A section NOT requested is OMITTED from the map; a
requested one whose substrate is missing answers `built: false` + reason —
absence is not not-built.

`configErrors: [{section, message, hint}]` = a `.tea-rags/` file that `section`
reads is broken (`boundaries.yml`, `collections.yml`, `config.yml`).
Non-blocking: every other result stands. ALWAYS tell the user, in the final
answer too: which file, what is wrong, what was not judged, the fix from `hint`.
Never drop the row as noise, never call the skipped part clean, never edit
`boundaries.yml` without the owner's consent.

Sub-collections: each changed file is judged against the collection that owns
it. No `collection` → one review per owning collection, merged; `collections` =
`[{collection, changedFiles}]` and every merged row carries `collection`.
`collection` given → only its files; the rest are in
`filesInOtherCollections: [{collection, relPaths}]` — review them with that
`collection`, never read them as clean.

## naming

Verdicts on every declaration the change adds, judged against project vocabulary
— the complete list. Never hand-list a diff's names into get_naming_lexicon.
`declaredTerms` = owner's words (`.tea-rags/terms.yml`) new type names spell:
compare `means` with what code does. Alternative `source: declared` = owner
rejects `replaces` here; same thing meant → rename.

## incompleteChange

Co-change partners of the diff's files the diff does NOT touch.

- Findings pass the co-change significance gate (Poisson test vs configuration
  null n_p·n_q·Qs/M², BH q=0.05 over every pair touching the diff, history minus
  the diff's own commits; summary `cochangeSignificance` + `notSignificant`),
  then Wilson strength and the majority-floored Otsu cut over the corpus.
- partnerKind test-first; generated + version manifests excluded
  (`versionManifestPairs`); structurallyLinked ranks above history-only; cap 50.
- Missing test partner whose source a touched test has as SUBJECT (top scope's
  leading identifier = a symbol the source declares, and it imports the source,
  read from the working tree) = `coveredPartners` note naming that test, not a
  finding.

## cohesion

Per changed file: symbol co-change clusters + split candidates. File with no
data = notJudged `noCohesionData`, never zero (cap 50 reports).

## architecture

Findings in hand (deciding fix / report-only) →
`tea-rags:architecture-diagnostics` Phase 3h: load `repair/<family>.md` of every
family present, one class line per finding — no `preExisting` = introduced,
must-fix (exempt only by `compositionRoot` flag / Known-false-positive entry,
never bare "by design"); `preExisting` + `remedy` = cheap fix; `preExisting`, no
remedy = report-only.

The diff's added edges judged by the boundary detectors: stableDependencies,
leakingAbstraction, cycles, mainSequence delta, silentCoupling, facadeContract,
layeringBackEdge (added edge from lower inferred level up; evidence levels +
`closesKnot`; parent→own subdir never), hubLike (added edges carry component
past get_architecture_report's hub cuts; Ca/Ce before+after; Ce excludes
foundation edges).

declaredBoundaries (owner's `.tea-rags/boundaries.yml`): `forbiddenEdge` = an
import the diff makes break a declared layer rule; `staleLinterFile` = a
generated linter file is out of date or the diff deleted it. Never edit the yml
or add an exception without the owner's consent
(`repair/declaredBoundaries.md`).

- Finding = endpoints (typed by kind, get_architecture_report's endpoint
  fields), structured evidence, subject (endpoints as text), detail, optional
  `remedy` (dry-run-verified edge fix: retargetImport [+addExport] |
  restoreExport; absent = no cheap fix).
- Each family ranked costliest-first before the cap by maintenanceCost
  (get_architecture_report's shrunken mean over the files the finding names, n0
  estimated over this review's findings; <2 measured = 0.5; absent = no git
  readings).
- Findings cap 100, family-aware — every family keeps ≥1 slot; per-family
  `truncated` rides each detector row; `findingCount` stays the family's FULL
  total; rows reconcile findingCount = listed + truncated + persistingCount.
- findings = what the change INTRODUCED + any finding carrying a remedy. Rest
  collapse into `change`:
  - `introducedCount`
  - `nonLocal` — introduced violations no listed finding carries = effect away
    from the diff (e.g. SDP between untouched components) — triage like findings
  - `resolved`
  - `persisting` — `{family, subject}`, no evidence — not the change's
  - `indexLag?`
  - `maybeAlreadyCommitted` — index lacks the merge-base: introduced may hold
    already-committed edits
- Full detector set judged on index vs index+tree edges, keyed by endpoints,
  renames canonicalized. silentCoupling, shotgunSurgery, norms read git/type
  history no edge overlay moves; splitCandidates merge verdicts too = persisting
  by construction. silentCoupling pair flipping in index+tree run alone =
  introduced only when overlay changes an endpoint's edges (incl. endpoint's
  import of shared neighbour); flip carried by third-party edges (shared
  neighbour gains importers) = persisting, never `nonLocal`.
- `tier` (impact tier: structural | active | critical) rides findings and change
  entries — introduced = overlaid run's, else base run's; absent = family
  untierable or no co-change history; pairs touching the diff judged without the
  diff's own commits.
- `change.touchedActive` (`{family, subject, tier}`) = persisting
  active/critical violations the diff touches (finding names it or changed file
  on a carrying edge) — lifted out of persisting (lifted finding stays in its
  row's persistingCount): edit lands on a live cascade.
- Detector-row exclusions: mainSequence `excludedLowConnectionCount` (small-N
  components below connection floor), `excludedFlapCount` (|ΔD| ≤ 0.02 moves,
  not findings), `excludedBelowThresholdCount` (rises ending ≤ served
  distanceThreshold); silentCoupling `excluded` block (production taxonomy's
  counters). Zero over excluded classes is not a clean pass.
- silentCoupling pairs sharing an endpoint list as ONE finding (`partners[]` =
  every pair, `evidence.topPartners` = 3 strongest with expected support λ,
  drillDown = ready find_co_changed call) — row's `findingCount` counts pairs,
  `groupedFindingCount` the findings (= listed + truncated).
- Flags: `foundationTerminal: true` on a D-delta finding = every contributing
  edge ends in an abstract L0 foundation. `entryPoint: true` = touched component
  holds a facade nothing imports (an entry) — placement, not defect.
  `preExisting: true` on cycles/leakingAbstraction = index already holds that
  edge — diff touches a file on it, did not add it; on layeringBackEdge =
  another edge already carried the component pair; on hubLike = already a hub
  before (listed only with a remedy, else in `change.persisting`).

## norms

Each file edge the change ADDS (absent at merge-base) judged by
get_architecture_report's dependency-norm ledgers over the INDEXED graph
(change's own edges never precedent).

- MISFIT = against role pair's established direction; `expectedPath` = that
  direction + support.
- CONFORMS.
- NEW_PATTERN = pair with no history.
- UNJUDGED + reason (notIndexed = new file, untypedRole, weakRole + weakSide
  source|target|both, crossLanguage).
- `exclusionsUnchecked` = report exclusion classes not evaluated (no call data
  on added edges).
- MISFIT first, cap 100 + truncated; `verdictCounts` + `unjudgedReasonCounts`
  pre-cap; `removedEdgeCount` count only; test/tooling edges =
  `nonProductionEdgeCount`.

## docReferences

Markdown doc sections the change makes stale, read against the index's stored
doc references.

- `referencing` = sections whose stored reference targets a file the change
  touches (link) or a symbol it edits (`change: changed`) or removes
  (`change: removed`, listed first). Row: `docRelPath`, `headingPath`,
  `startLine`–`endLine`, `mention`, `target` (symbolId or file). `docInDiff` =
  the doc is in the change too — re-read it before editing.
  `via: "directory membership"` = the change adds, deletes or renames a file
  directly in a directory the section cites; `review_docs` reports the same
  drift as a changed target with `kind: "directory"`. `via: "member surface"` =
  the change edits a type's header or member set (signature, member added or
  removed, field, property); the row lists the sections citing the TYPE. A
  member-body-only edit lists none — the type's surface did not move.
- `undocumentedEnv` = env variables the diff adds without documenting them; add
  each to the doc covering its family (`tea-rags:doc-audit` env rules).
- `brokenIntroduced` = mentions broken after the change and not broken in the
  index. `cause: docEdited` = a changed doc re-extracted from the tree names a
  path or qualified symbol that resolves to nothing; `cause: targetRemoved` = a
  stored reference whose `target` the change removes.
- Fix = update the doc section, or `acknowledge_doc_sections` after checking it
  still holds (or keep the symbol); never read an empty list as "no docs mention
  it" when files are notJudged.
- Index never built doc references → every changed file notJudged
  `docReferencesNotBuilt`; a changed doc with no splitter or text =
  `docSectionSplitterUnavailable` / `docTextUnavailable`. Cap 50 per list +
  `truncated`; `counts` pre-cap.

## recipeTriggers

Recipes the change may have to follow. In the default set only for a project
with a recipes collection. Row = a recipe whose area covers the changed file and
one of whose `triggers` literals occurs in an ADDED line:
`{relativePath, line, trigger, kind, recipe, what}`.

- `kind: unchecked` = the recipe has a `check` literal, absent from the file
  after the change → apply the recipe, or state why it does not apply.
- `kind: unverifiable` = no `check` → read the recipe
  (`find_symbol(relativePath: <recipe>)`), state the verdict.
- No rows = no trigger matched. Rules without `triggers` never show here:
  `recipeReview` lists those with a review condition.
- `check` present → no row. Trigger = literal match, a hint: not a violation
  until the recipe is read against the code.

## recipeReview

Recipes a reviewer has to check the diff against. In the default set only for a
project with a recipes collection. Row = a recipe with `when_on_review` whose
area covers ≥ 1 changed file: `{recipe, whenOnReview, fileCount, files}`,
narrowest area first; `files` only when ≤ 3, the rule itself is in the file.
Recipes for the other kind of change (`create` / `edit`) are withheld.

- `total` > rows = list cut by the response budget, the rest UNCHECKED. Always
  in an all-sections answer over a large change → own call
  `review_changes(changes:{base}, sections:["recipeReview","recipeTriggers"])`;
  still cut → split it by `files`.
- Nothing here is judged. Read the conditions against the diff; keep every
  recipe with ≥ 1 true line, drop the rest.
- Kept → ONE `find_symbol(symbols: [<recipe>, …])`, then a verdict each:
  followed | violated | not applicable. Judge by `what` + body; a true condition
  says "check", not "broken".
- `withoutReviewCondition` = covering recipes that declare no condition: not
  listed, not checked. > 0 → state the count, never "all rules followed", also
  when no row is listed. Their names → `find_recipe(relativePath)`.
- Code not in the local tree (external MR) →
  `find_recipe(mode: "review", relativePath: [<changed files>])`: same selection
  (cut → `truncated.omitted`, split the file list), but the kind of change is
  unknown, so a row carries the recipe's own `mode`.
