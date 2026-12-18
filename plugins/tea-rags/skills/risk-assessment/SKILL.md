---
name: risk-assessment
description: >-
  Assess project/domain health — multi-preset risk scan (bugs, hotspots, tech
  debt) into evidence groups. Use to evaluate risks, assess code health, find
  zones needing attention — NOT one-preset asks like bug-prone areas
  (analytics-rerank), NOT bug symptoms (bug-hunt) or an unframed "something's
  off in X" (dinopowers:systematic-debugging), NOT refactoring candidates ("what
  to refactor in X", "cleanup X" → explore), NOT risks of named `Class#method`
  symbols (explore PRE-GEN). Answer: phases 0–5, agreement legend, selected
  tables (Symbol, File:Line, Risk Type, Key Signals, Tests, Commits) + case
  cards, One table, Next steps, final Output: line
codex-description: >-
  Assess project/domain health with multi-preset risk evidence, support and
  ranking agreement. Use for risks, code health and zones needing attention. NOT
  one-preset asks (analytics-rerank), bug symptoms (bug-hunt), unframed
  malfunction (systematic-debugging), refactoring candidates or named-symbol
  impact (explore), or tests-at-risk (tests-as-context).
argument-hint: "[scope — domain, subsystem, or 'whole project']"
---

# Risk Assessment

!`tea-rags resource "tea-rags://project/{alias}/metrics?section=labelMap,resolve" --path "$PWD" || true`

**Not this skill — check first:** user feels something is wrong / off in an area
and names no risk dimension (risk, health, debt, hotspots) → stop here, route to
dinopowers:systematic-debugging (unframed symptom: bug-hunt skipped there). No
scan. Prompt names symbol ids (`Class#method`, `Class.static`), even beside an
area word ("pipeline") → stop here, explore PRE-GEN PG-2 replaces this scan;
plan line copied with the prompt's ids:
`find_symbol(symbols=["<id1>", "<id2>", …], rerank="techDebt", metaOnly=false)`.

**Answer contract — reports AND plan-only answers.** Copy the skeleton below:
plan-only → its numbered steps first, one line per phase, never merged or moved
to a preamble; then the Phase 5 tables themselves (format: Phase 5), headings +
header rows, `[planned; not run]` in cells not gathered yet. Prose, a column
list or `Output:` alone is NOT the map. Hand-off only when the user is about to
generate in the scope ("before implementing" / "before generating X"): resolved
scope + per-symbol overlay labels, no extra block or scan. Naming DDG only as
the map's consumer ("what data-driven-generation should be careful with") → full
phases 0–5 here, the map IS the hand-off: no DDG / explore routing, no extra
block. `Output:` = last line, verbatim:

```
0. SCOPE — resolve exact requested/resolved scope and population; preserve explicit spelling.
1. SCAN — primary + broad-scope stratified presets; retain filters, pages, limits and stop reasons.
1b. STRUCTURAL — same parallel block, source scope; mass/centrality candidates, not automatic smells.
2. MERGE — observation identity, k/N ranking agreement, support/population, three evidence lanes.
3. EXPAND — All-agreement candidates; only supported benign observations may supply negativeIds.
4. ENRICH — up to 10 lane-selected observations, including One; bodies, tests, temporal/structural context, exposure.
4b. COMMITS — bounded evidence per selected observation, preserving level and range.
5. OUTPUT — Phase 5 tables + cards, limits and next steps.
Output: Agreement legend + Scope/sample + Overview + Findings + Risk patterns + Structural context + Summary + Next steps
```

Card lines, `## Overview` and the `→` offer line print in the user's language;
labels (`Problem:`, `What's wrong:`, `Commits`) stay as written.

No `## Label maps` above → read
`tea-rags://project/<alias>/metrics?language=<lang>&section=labelMap,resolve`
(ReadMcpResourceTool). `## Codegraph resolve` present = codegraph active.

## Phase Order (MANDATORY — do not skip any phase)

🛑 STOP — read all phases before scanning. Order = the numbered steps of the
skeleton at the top. Phase 1b MUST run in the same parallel block — structural
debt is git-blind, a big quiet method never reaches Phase 1. Stratified scan
MUST run even when Phase 1 found enough hits — single-preset risk maps are
biased. Report signal pairs — single-signal reports mislead.

## Top Anti-patterns (read before scanning)

- **Scanning tests and docs as risk.** Dimension presets pick a risk profile,
  not a code population — tests are often half the corpus and churn hardest.
  Every Phase 1/1b call carries `testFile: "exclude"` +
  `documentation: "exclude"`.
- **One batched hybrid_search for test coverage.** BM25 collapses onto the
  domain with the biggest test files; every other candidate returns empty and
  gets reported "untested". Stratify by domain — see Phase 4 step 2.
- **Extra scan for a named dimension.** "hotspots and ownership in X" = the same
  5 presets (4 codegraph off), scoped. Ownership / bus factor surfaces via
  `dangerous` (single-owner) + overlay `blameContributorCount` — never a
  standalone `ownership` call.
- **Treating agreement as severity.** Correlated rankings are provenance; retain
  strong single-ranking ownership and impact evidence.

Full list: [references/anti-patterns.md](./references/anti-patterns.md).

---

## Rules

**Addressing:** every call passes `path=<your working directory>` +
`project=<alias>`; alias unknown / "not registered" → `path` alone, never ask.
Scope inside a digest-listed `[code]` child → scans + `collection: "<name>"`;
whole project → also scan each `[code]` child. A failed metrics / label-map read
never stops the run: Phase 0 still resolves `pathPattern`, the skeleton prints
whole, missing values `[planned; not run]`.

**Lag ≠ unusable:** `changedFiles` / `pendingFiles` / drift on an answer =
distance index↔tree, never licence for Bash `cat` / `sed` / `head` or the
default code read tool over code. Row without `treeState` = current; `treeState`
row → `find_symbol` re-call. Own checkout with `changedFiles` > 0 → incremental
`index_codebase` now (drift `Run:` with `--force*` → `AskUserQuestion`, never
awaited; print `--force not run; reads continue`; then keep working); subagent /
linked worktree → never reindex. Protocol: `tea-rags://guide/freshness` "Lag
never licenses leaving tea-rags".

1. **Execute YOURSELF** — never dispatch a subagent; you ARE one → run it.
2. **Signals from overlay only — never `git log`, `git diff`, `git blame` for
   them.** Git reads, two only: optional Phase 2 global activity context and
   Phase 4 step 7 commit evidence (index stores no commit list) — selected rows
   only, one Bash call, line-scoped `-L`, never a repo-wide log.
3. **No built-in Search/Grep for code discovery** — tea-rags tools only.
4. **Risk scans return signals only (`metaOnly: true`).** MERGE and EXPAND use
   metadata, overlay labels and chunk UUIDs. Reuse bodies already in context;
   fetch missing bodies only for candidates whose code needs review in Phase 4.
5. **Depth → `find_symbol`, never Read** (`tea-rags://guide/navigation`
   After-Search Navigation): full body `symbol=<symbolId>`, file outline
   `relativePath`, neighbour `navigation.prev/nextSymbolId`. Partial `Read` only
   for non-symbol text (config, data). Never read full files.
6. **Minimize tool calls — but never batch across a ranking boundary.** Batch
   what shares a ranking space: all rank_chunks in one message (separate calls),
   All-group UUIDs into one find_similar (vector math, order-free). Do NOT batch
   symbol names into one `hybrid_search` — BM25 scores the join as one bag of
   terms and the biggest-file domain takes every slot (see Phase 4 step 2).
   Target: ≤20 calls domain scope, ≤25 broad scope (codegraph off: −1 / −2 — no
   criticalPath), commit evidence's one Bash call included. Phase 4 god-class
   attribution adds ≤5 (one outline per eligible `godModule` hit); bounded
   co-change/cohesion adds ≤2.

## Flow

```
0. SCOPE RESOLUTION   → pathPattern + scopeType
1. SCAN               → rank_chunks × 5 risk presets      ─┐ one parallel block
1b STRUCTURAL         → rank_chunks × decomposition, godModule ─┘
2. MERGE              → risk presets ONLY — structural results never increase agreement
3. EXPAND             → find_similar from All only
4. ENRICH             → find_symbol depth + test evidence + codegraph context + refactoring exposure
                        + god-class attribution + classify + commit evidence (git)
5. OUTPUT             → overview + top-10 risk map with case cards + structural
                        risks + structural debt + next steps
```

## Phase 0: SCOPE RESOLUTION

Translate $ARGUMENTS into `pathPattern` and `scopeType`.

**Shortcut:** `pathPattern` provided directly as argument (e.g., by a caller
skill) → use as-is, `scopeType = "domain"`, skip resolution.

```
$ARGUMENTS describes...
├─ Broad ("whole project", "all code", no specific area)
│   → pathPattern = none
│   → scopeType = "broad"
│
├─ "<word> <process noun>" — last word pipeline, flow, lifecycle, handling,
│   processing, logic, workflow, a word before it ("<dir> pipeline") — checked
│   BEFORE the location test; the area word is never dropped:
│   → ONE semantic_search(query=<whole phrase>, pathPattern="**/<word>/**",
│     language = primary, limit = 10)
│   → hits → pathPattern = "**/<word>/**" on every scan call, scopeType =
│     "domain"; the phrase stays the query only
│   → 0 hits → <word> is no directory → Concept below, unscoped
│
├─ LOCATION TEST passes — the phrase holds one of: a path ("explore/",
│   "src/x"); a name + container word (domain, module, package, directory,
│   layer, area); one component's agent-noun name ("the chunker", "the parser")
│   → pathPattern = "**/<name>/**" (noun → stem dir: "chunker" → "**/chunk*/**")
│   → scopeType = "domain"
│
└─ Concept (process noun alone, or test fails) — a process, behaviour or topic;
    never guess a directory from its nouns
    → ONE search call (concept/behavior → semantic_search,
      named symbol + context → hybrid_search):
      query = extracted concept, language = primary, limit = 10
    → extract directory prefixes from result relativePaths:
      - Shared prefix → "**/<dir>/**"
      - 2-3 clusters → "{**/dir1/**,**/dir2/**}"
      - Scattered → no pathPattern (scan everything)
    → scopeType = "intent"
```

**pathPattern rules:** Scope = directory-level prefixes. Brace of full file
paths matches ONLY those files — scan misses rest of domain.

**One call only.** Scope resolution not exhaustive.

## Phase 1: SCAN

Run `rank_chunks` × 5 presets. **All 5 calls in ONE message** (parallel).
Codegraph off → 4: skip `criticalPath` (composite, exists in the preset enum
only when codegraph registered — no fallback name).

| Preset         | Surfaces                                                               | Filter preset       |
| -------------- | ---------------------------------------------------------------------- | ------------------- |
| `bugHunt`      | Burst activity + volatility + bug fix rate                             | `panicZone`         |
| `hotspots`     | Chunk-level churn + burst + instability                                | `godMethods`        |
| `techDebt`     | Old + churny + bug-prone + dense code                                  | `abandonedHotspots` |
| `dangerous`    | Bug-prone + volatile + single-owner (bus factor)                       | `fragileSilo`       |
| `criticalPath` | Central methods (pageRank) with bugFix+churn history — regression cost | `hubs`              |

`criticalPath` adds a central-file population filter, not an independent vote:
`hubs` narrows to high-fanIn hub files (tests/docs already stripped by the
mandatory per-call exclusions — do NOT add `production` to the CSV, see Scan
population), so an N/N hit now also means "in the central population". Empty =
no matches to this filtered hub population; no safety conclusion.

**Codegraph transparency:** when codegraph active (`## Codegraph resolve`
above), `bugHunt`, `techDebt` and `dangerous` already absorb structural signals
via reranker override (`bugHunt` gains method-level pageRank) — no parameter
change, risk map sharpens automatically. Explicit structural axis (blast-radius
hubs + cycles) added in Phase 4, not here.

Parameters per call:

```
rank_chunks:
  project: <alias>
  path: <your working directory>
  rerank: <preset>
  filter: { presets: "<filter-preset>" }   ← dimension-specific (see table above)
  language: <primary language>             ← omit on polyglot codebases
  pathPattern: <from Phase 0>              ← AND-composes with filter preset
  testFile: "exclude"                      ← REQUIRED — see Scan population
  documentation: "exclude"                 ← REQUIRED — see Scan population
  metaOnly: true                           ← REQUIRED — signals and UUIDs, no bodies
  limit: 10
```

**Scan population — production code only (MANDATORY).** Dimension presets
(`panicZone`, `godMethods`, …) select a RISK profile, not a code population.
Omit the two exclusions and test + doc chunks compete for the 10 slots on equal
footing — on a typical index tests alone are ~half the corpus, and test churn
outranks production churn because tests change with every feature.

**Do NOT substitute `filter: { presets: "production,<dimension>" }`** — drops
block chunks (barrels, config); why: references/anti-patterns.md.

**Empty dimension result.** Report no matches to the named filter in this
sample/scope, never no such risk. `godMethods` selects chunks concentrating file
commits (churnRatio ≥0.8 + supported file commit count), not oversized methods.
Short methods and class/block chunks can match. Size claims require Phase 1b
methodLines and the correct language/source label map. Do not widen an empty
filter; structural scans remain independent and can find long quiet code.

**Polyglot:** 2+ languages each >10% chunks → omit `language` filter. Group by
language in OUTPUT.

**Domain-stratified scanning (broad scope only):**

Unfiltered `rank_chunks` returns results dominated by highest-churn domain.
Other domains invisible regardless of actual risk.

```
After first scan (5 presets × no pathPattern):
1. Identify dominant domain:
   Count unique relativePath directory prefixes across all results.
   The domain with the most slots is dominant.

2. ALWAYS run second scan (broad scope):
   5 presets × pathPattern = "!**/dominant-domain/**"
   Same parameters, same limit.
   Feed both scans into Phase 2 MERGE.
```

Doubles scan calls for broad scope (10 instead of 5), but guarantees every
domain gets representation. Cost acceptable: rank_chunks is scroll operation,
not vector search. No threshold — always run both scans.

**Empty results:** successful empty scans stay in N; unavailable scans do not.
Disclose both requested and completed counts.

**Pagination:** Stop conditions per-preset:

- Gradient drop > 2× average adjacent gap → stop
- < 3 new unique files on page → stop
- Hard cap: 3 pages (offset 0, 10, 20)

One page usually sufficient.

## Phase 1b: STRUCTURAL SCAN

Two more `rank_chunks` calls, SAME message as Phase 1, same `pathPattern`, same
`testFile`/`documentation` exclusions, `limit: 10`, `metaOnly: true`.

| Preset          | Axis   | Surfaces                                                     |
| --------------- | ------ | ------------------------------------------------------------ |
| `decomposition` | method | Large + dense + high outgoing load (god-method)              |
| `godModule`     | file   | Mass + centrality candidates; verify mass before attribution |

**Scope to the source tree (MANDATORY).** These two presets rank on raw size, so
a single oversized non-shipping file wins every slot by construction — one
measurement harness at 14059 LOC / 283 methods took BOTH presets' full output
and buried every production module. `production` does NOT help here: it filters
by `isTest`/`isDocumentation`, and a script is neither.

Set `pathPattern` to the source root (`src/**`, `lib/**`, `app/**` — whatever
Phase 0 resolved) when scope is broad. Narrower Phase 0 scope already implies
it. Analysis-only trees — `scripts/`, `tools/`, `bench/`, `examples/` — are not
shipped debt; excluding them is not "hiding" anything.

**Why a separate phase.** Structural debt is git-blind. A 300-line method nobody
has touched in two years never churns, never bug-fixes, never reaches Phase 1 —
and never will while decomposition runs as a post-filter over risk hits.

**Results DO NOT enter Phase 2 agreement groups.** Size is not risk. They get
their own OUTPUT section, annotated with risk and refactoring exposure.

Degradation:

- **Codegraph off** (request says so, or prime / `metrics?section=registry` says
  off — an unseen graph tool alone is not off) → `decomposition` resolves the
  size-only static variant. Note "god-method lens unavailable — codegraph off".
  `godModule` resolves the mass-only static variant, still valid.

## Phase 2: MERGE

**Agreement is provenance, never risk severity.** Presets share inputs and have
unequal filters; repeated hits are not independent observations or calibrated
failure probabilities. Keep their names, filters, language/source population,
requested/resolved scope, page sizes, offsets, stop reason and omitted counts. N
= distinct successfully completed presets, including empty results; pages and
stratified passes count once per preset, not as new votes. Failed scans are
unavailable, not clean. Report k/N plus requested/completed scan counts. A zero
All/Most result says nothing about safety. Counts describe selected candidates,
never confirmed defects or a census of the scope.

**Identity before agreement.** File key = relativePath + file level. Chunk key =
relativePath + canonical symbolId + kind. Fold #partN into its owner, retaining
fragment ranges; do not count fragments as independent votes. Same canonical
symbol across rankings counts once per preset. Without an id, only identical
kind + exact inclusive range can deduplicate; otherwise keep separate and mark
identity uncertain. Containing class/block and method ranges remain separate.
Intersection is context, never proof of identity. File hits never promote all
methods in that file. Retain file↔method links explicitly as cross-level
context.

| Agreement group | Membership (check One first) | Meaning                               |
| --------------- | ---------------------------- | ------------------------------------- |
| One             | k=1                          | One ranking selected this observation |
| All             | k=N, k>1                     | All completed rankings selected it    |
| Most            | k=N−1, k>1                   | All but one selected it               |
| Some            | 2≤k<N−1                      | Several selected it                   |

Print all groups, empty ones as `none`. These are agreement groups, not severity
levels. Preserve strong single-ranking evidence.

**Ownership context.** Optional global commit-author summary is labelled global
activity, with its history/window and denominator. It cannot establish scoped
ownership or live-line ownership. Never merge dangerous into bugHunt or remove
owner findings merely because one author dominates global commits. Report
measured blame ownership and support; unknown/zero/missing blame is unavailable,
not sole ownership. A sole-owner project can have a project-wide bus factor;
that does not make its ownership evidence disappear.

**Comparable selection, no mask sum.** Never sum exposed labels: preset masks
have different widths and populations. Keep independent defect-history,
ownership and propagation/impact lanes. Choose up to 10 enrichment candidates:
round-robin the lanes (defect, ownership, impact), one unselected observation
per lane, preserving within-preset rank and deterministic path/symbol ties. A
row shared by lanes consumes one slot. List remaining counts per lane and why
any strong candidate was omitted. Agreement is a column, not the selection
priority; One rows selected this way receive bodies, evidence and next steps
too.

**Support and population.** Every claim records observation level, raw value,
returned numerator/denominator, window, language + source/test population and
support/label state. Missing numerator or window = unknown; never
reverse-engineer an exact count from a rounded percentage. No label ≠ healthy:
distinguish ungraded low support, unavailable data and measured healthy labels.
A raw 1/1 100% without a label remains low-support/ungraded, never assigned
critical. File and chunk labels use different distributions: equal raw fractions
with different labels do not locate bugs elsewhere. A causal localization needs
comparable support/windows and body or behavior evidence.

**Healthy history.** Agreement never changes due to healthy labels. A supported
healthy label only qualifies defect-history at that observation's own level;
file healthy cannot exonerate a method and vice versa. Preserve ownership and
propagation independently. Only a candidate with no remaining concern may enter
negativeIds; unknown support is not evidence of health.

## Phase 3: EXPAND

Use one `find_similar` call for All-group chunk UUIDs (k=N>1); no candidates →
skip. Bodies are not required to seed it. negativeIds may contain only supported
benign observations with no remaining ownership/impact concern (Phase 2), never
merely healthy-demoted rows. Omit negativeIds when none qualify.

```
find_similar:
  project: <alias>
  path: <cwd>
  positiveIds: <All-group UUIDs>
  negativeIds: <supported benign UUIDs, if any>
  rerank: bugHunt
  metaOnly: true
  testFile: exclude
  documentation: exclude
  pathPattern: <Phase 0 scope>
  limit: 10
```

Broad scope: one unscoped pass and one `!**/dominant-domain/**` pass. Domain
scope: one pass only, preserving the exact pattern. Related results carry their
own support/labels, level and identity. Never inherit the seed's agreement or
risk classification. Include concerning defect history, volatility or
established sole ownership as investigation leads, not confirmed defects. Keep
exposure and ownership independent of healthy defect-history labels.

## Phase 4: ENRICH

Read [references/enrich.md](./references/enrich.md). Apply its steps to Phase
2's up-to-10 lane-selected observations, including selected One-group findings:

1. Body review; reuse held bodies and batch missing symbols.
2. Test presence lookup, stratified by domain or exact mirrored path; confidence
   separately.
3. Graph impact and scoped static SCC context. Architecture diagnostics only if
   explicitly requested. 3b. Bounded co-change (≤3 files) and cohesion (≤2
   dominant files); disclose missing data.
4. Incoming/outgoing/validation exposure, partial when inputs are missing; never
   measured effort.
5. Mass eligibility, then class/module attribution with outline cap and
   uncertainty.
6. Supported signal-pair hypotheses, confirmed against body/behavior evidence.
7. Bounded commit evidence, preserving file/method level and range.

Any selected observation can carry impact/structural context; agreement does not
escalate or suppress severity. Proposed action follows the verified problem.

## Phase 5: OUTPUT

Copy this structure. Use the user's language for prose; keep card labels.
Plan-only: same tables with `[planned; not run]`, no fabricated findings.

```
Risk Assessment: [scope]
Scope/sample: requested/resolved pattern; language + source/test population;
requested/completed/failed presets; filters; pages/top-N/stop reasons; omissions.
Agreement: k/N completed rankings selecting this same observation. Correlated
provenance, not severity, independent evidence or calibrated failure probability.
All/Most/Some/One use Phase 2 rules (One checked first); no safety claim from empty groups.

## Overview
- [module] — [observed concern, or hypothesis with uncertainty]

## Findings
Print All, Most, Some and One subsections, including empty ones as none.
Use the SAME columns for selected rows in every group:
| # | Observation (level, id, range) | File:Line | Agreement (presets) | Finding / support | Tests (presence; confidence) | Exposure | Commits |
|---|-------------------------------|-----------|---------------------|-------------------|------------------------------|----------|---------|

Problem: [verified consequence or explicit investigation hypothesis]
What's wrong: [body evidence; no defect established / not reviewed when appropriate]
Commits: [up to 3 linked SHAs, date/subject; retained window; omissions]

Selected by defect-history / ownership / impact lanes, not by agreement or mask sum.
Remaining candidates: [counts per lane and reason for each strong omission].

## Risk patterns
| Pattern / hypothesis | Observations | Evidence pair + population/support | What remains unverified | Next evidence |
|----------------------|--------------|------------------------------------|-------------------------|---------------|

## Structural context
- Graph availability/resolution coverage, not target accuracy or runtime reachability.
- Static SCCs: global component size versus exact scoped intersection; omissions;
  model-edge provenance, sensitivity unmeasured unless actually computed.
- Architecture: not requested / detector families run, omitted, unavailable and why.
- Temporal: support, both directional rates, unit/window, structural links,
  sample initiatives, missing data; co-movement is not functional dependence.

## Structural candidates
| Observation | File:Line | Mass evidence + population | Attribution + completeness | Incoming / outgoing exposure | Validation | Related finding |
|-------------|-----------|----------------------------|----------------------------|------------------------------|------------|-----------------|
Central small backbone and confirmed mass candidates remain distinct.

## Summary
- Selected observation counts and agreement distribution; these are not confirmed defect counts.
- Supported concerns, tentative hypotheses, missing data and omitted candidates.
- Ownership scope and history; global commit share cannot establish scoped live-line ownership.
- Test presence, executed validation and measured coverage counted separately.
- Next action justified by evidence, never agreement alone.

## Next steps
| # | Case | Action | Call / evidence needed |
|---|------|--------|------------------------|
→ Work through the cases here and now, or file a task per case?
```

**Cards.** Every selected row, including One, gets all three card lines. Signals
and commit subjects nominate hypotheses; they do not prove current defects or
user impact. Body not reviewed → explicitly say so. Body reviewed without a
defect → `What's wrong: no defect established`. Do not invent a defect to fill a
mandatory card. Overview groups observations without discarding their level.

**Claims.** Every signal-based finding includes raw value + returned label,
level, support, window and language/source/test population. Unknowns stay
unknown. Exact numerators are shown only when returned, not inferred from
rounded rates. One strong signal can justify an investigation, never a causal
diagnosis. The classification reference supplies hypotheses, not measured
severity.

**Test vocabulary.** Presence = path / not found in bounded search / absence
verified by exhaustive scoped inventory / unavailable. Confidence = coverage
unmeasured / executed validation (command, result, scope) / measured coverage
(artifact, revision, timestamp, ranges and line/branch kind). Passing tests and
test co-movement do not establish coverage. Stale or mismatched artifacts stay
unverified. A search miss alone never means untested.

**Next steps.** One row per case/action, prioritised by verified consequence and
uncertainty. Preserve the finding's row number. Defect hypotheses → bug-hunt;
verified mass or boundary problems → refactoring-planning; incoming impact →
get_callers; unknown test evidence → locate/inspect tests before proposing new
coverage; established ownership concentration → owner review/knowledge transfer.
Batch identical actions only if every observation remains named. Agreement alone
never creates urgency. Missing temporal/cohesion evidence suggests a bounded
read, not an invented finding or a new engine capability.

**Commits.** Use ENRICH step 7. No remote → bare SHA + no web remote; never
guess links. No commit in the bounded window is not no history. Keep
scope/truncation.

**Follow-up.** The offer awaits the user's choice. Read
[../../rules/references/report-follow-up.md](../../rules/references/report-follow-up.md)
when they answer. Do not start a case or create a task before that choice.

Final line verbatim:
`Output: Agreement legend + Scope/sample + Overview + Findings + Risk patterns + Structural context + Summary + Next steps`
