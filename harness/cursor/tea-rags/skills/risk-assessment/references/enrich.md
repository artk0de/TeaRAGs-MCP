# Phase 4: ENRICH — risk-assessment

> **Resources in Cursor:** if a `tea-rags://` resource cannot be read (no
> resource tool, or the read fails), run
> `tea-rags resource "<uri>" --path "$PWD"` in the terminal — same content.

Loaded by `SKILL.md` Phase 4. Phase 2 lane-selected candidates (cap 10),
including strong single-ranking findings.

For every selected observation, retaining its file/method/class level:

**1. Code review** — Phase 1/1b scans contain metadata and signals only
(`metaOnly: true`). Every selected row needs its body: the card's
`What's wrong:` line describes the code, not the signals. Reuse bodies already
in context (including EXPAND results). Collect the remaining selected symbolIds
into ONE `find_symbol(symbols: [<ids>], metaOnly: false)` batch; no body fetch
for discarded candidates. Surrounding context → `find_symbol` (Rule 5), not
Read. Never re-fetch an unedited body already held.

**2. Test presence lookup — stratified, NEVER one batched call.**

Candidates come from different domains. Joining every symbol name into one
`hybrid_search` makes BM25 score them as a single bag of terms, so the domain
owning the largest test files takes every slot and every other candidate returns
empty. Empty then reads as "untested" — a fabricated finding, and the most
damaging output this skill can produce, because it looks like a real result.

Procedure — one call per domain cluster, reusing the Phase 1 stratification:

```text
1. Group selected candidates by relativePath directory prefix
   (same grouping as the Phase 1 dominant-domain count).
2. Per cluster: hybrid_search
     query      = that cluster's symbol names only
     testFile   = "only"
     metaOnly   = true
     limit      = 15
3. Verdict per candidate comes ONLY from its own cluster's call.
```

Typically 2-3 calls, not 1. That is the correct cost — a wrong "untested"
verdict costs the operator far more than two extra scroll queries.

- Symbol present → test path; coverage unmeasured. This lookup alone does not
  inspect assertions.
- Symbol absent from its own cluster → not found in bounded search; coverage
  unavailable, never proven untested.
- Symbol absent from a call another domain dominated → **no verdict**, re-query

**Exact alternative (preferred when the test path convention is known).**
`find_symbol({relativePath: "<mirrored test path>", metaOnly: true})` is an
exact lookup — no BM25, no crowding, no stratification needed. Mirror the source
path into the test root (`src/core/foo/bar.ts` → `tests/core/foo/bar.test.ts`).
Miss = that mirrored path was not found, not proof no other test exists. Use
this when the layout mirrors predictably; fall back to stratified
`hybrid_search` when it does not.

**3. Structural amplifier + cycles (codegraph axis).** ONLY when graph tools
registered (`## Codegraph resolve` above). Tools absent — skip, note structural
risk not assessed (never claim "no cycles" / "no hubs"). See
`tea-rags://guide/navigation` "Graph navigation" for off-routing.

- **Blast-radius amplifier (`architecturalHub`).** Run `rank_chunks`
  `rerank="architecturalHub"` scoped to same `pathPattern`, same
  `testFile`/`documentation` exclusions as Phase 1, `metaOnly: true`.
  Cross-reference resulting `isHub=true` / high-`fanIn` files with selected
  candidates by `relativePath`. Risk candidate ALSO a hub = **blast-radius hub**
  — annotate impact with its evidence: static dependencies indicate potential
  propagation, not guaranteed runtime effects. Amplifier on already-identified
  risk, NOT another MERGE preset — clean high-fanIn hub with healthy git signals
  is backbone, not risk.
- **Structural-violation amplifier (`get_architecture_report`).** Only when the
  task explicitly requests architecture diagnostics or structural refactoring; a
  risk/health scan alone does not authorize it. Reuse an existing report where
  available. Otherwise skip this amplifier; do not load the diagnostics skill or
  report merely to gather context. Eligible task: run once:
  `get_architecture_report(path: "<your working directory>", pathPattern: "<same scope>", detectors: ["stableDependencies", "mainSequence", "hubLikeDependency", "silentCoupling", "shotgunSurgery"])`
  — report which detector families ran, were unavailable, or were omitted, and
  why. Include temporal families silentCoupling and shotgunSurgery when
  evaluating maintenance coupling; do not imply that a three-family view covers
  all architecture. Candidate inside a component with an SDP, mainSequence or
  hubLike violation (match on the component's files, same overlap rule as
  blast-radius hubs) = **structural-violation** context, separate from ranking
  agreement. Component flagged `compositionRoot`, `entryPoint` or
  `foundationTerminal` does not establish a violation: the position is its job
  (triage data). Preserve the detector’s own `tier` as provenance: critical
  (change cascades into wide reach) > active (edge co-changes beyond chance) >
  structural-only; untiered (mainSequence, hubLike) ranks as structural. A
  violation alone, without an identified risk candidate, is
  `architecture-diagnostics` territory — not a risk row. Zero judged = "not
  judged", never "clean".
- **Cycles (`find_cycles`).** Run `find_cycles scope=file pathPattern=<scope>`.
  Scope filters global SCCs by intersection; it does not build an induced domain
  graph. Report global component size and matched-scope members separately, only
  when established. Preserve omissions/truncation: returned groups are not a
  complete domain cycle count. No result means no returned static cycles under
  the stated scope/limits, not proof of runtime acyclicity. hasModelEdge and
  modelEdgeCount disclose provenance, not whether removing model edges breaks
  the SCC; that requires sensitivity analysis. Resolution coverage is not target
  accuracy or runtime reachability. Preserve exact requested/resolved scope:
  snake_case paths never silently include camelCase paths.

**3b. Bounded temporal/cohesion context.** Graph tools unavailable → disclose
that temporal/cohesion evidence was not assessed; do not call absent tools. For
up to three distinct selected files, reuse held evidence or call
`find_co_changed(project, path, files, limit: 3)` once. Report both directional
confidences, support, observation unit/window, structural-link status and sample
initiatives. Read actual provenance: current bundles contain one commit/SHA
each; burst-id deduplication and detector logical-change units are separate.
Never restore session unions or assume a fixed 90-minute window. Samples from
one initiative are not independent business dependencies. Co-change is
association, not proven functional coupling; test co-movement is maintenance
evidence, not coverage. `built:false`, missing history and omitted partners are
explicit limitations.

When one file dominates method candidates, inspect cohesion for at most two such
files: reuse reports, else
`review_changes(project, path, files: [...], sections: ["cohesion"])`. Explicit
files can be reviewed whole without a diff. Read only that section; this does
not authorize architecture diagnostics. Missing substrate/notJudged/truncation =
unavailable/partial, never cohesive. No new graph or estimator is introduced by
this report.

**4. Refactoring exposure — heuristic, not measured effort.** For every selected
risk or structural candidate, show a vector of evidence already available:

| Dimension               | Evidence                                              | Missing value         |
| ----------------------- | ----------------------------------------------------- | --------------------- |
| Incoming impact         | own chunk fanIn/PageRank; file propagation separately | unknown at that level |
| Outgoing responsibility | own fanOut + methodLines/member mass                  | unknown               |
| Validation              | test presence and confidence from step 2              | coverage unavailable  |

Do not add these into cheap/moderate/expensive engineering-cost labels: they are
uncalibrated exposure proxies, not time or effort measurements. A long isolated
method may have low incoming impact and high outgoing responsibility. Missing
chunk metrics on class/block rows yield **partial exposure**, with known and
missing inputs visible. Never borrow one method's centrality for the class. A
repair recipe describes a possible change, not measured cost or guaranteed
safety; keep its preconditions and validation uncertainty.

Tests: distinguish test present / coverage unmeasured, absent by exhaustive
inventory, unavailable data, executed validation (command/result/scope), and
measured coverage (artifact, matching revision/time/ranges, coverage kind).
Passing a test is not measured coverage. A matching line-coverage artifact can
establish only its reported line ranges, not branch coverage or future safety.
No coverage ingestion subsystem or runner is added here.

**5. Mass eligibility and attribution** — `godModule` is a ranking of mass AND
centrality; rank alone establishes neither a god class nor a god module.

1. Check actual file moduleLines/moduleMethodCount with matching language,
   source/test population and labels. Require a returned `god-module` mass label
   on either dimension before that wording; large/busy alone is not that band.
   Missing labels = unverified mass, not a guessed threshold. A small central
   component stays visible as backbone/high-impact context.
2. For eligible hits only, at most five outlines: `find_symbol(relativePath)`.
   Distinct member ids (#partN folded) give per-class member counts only when
   the outline is complete. Truncated outlines or candidates beyond the cap
   retain partial/unverified attribution and known file mass.
3. Eligible mass + one class owning most callables → god-class candidate, with
   class id, count, span and population evidence. Eligible mass spread over
   top-level/multiple owners → god-module candidate, with file evidence. A
   dominant class without eligible mass is not a god class. These remain
   structural candidates until body review establishes a concrete problem.

**6. Risk classification** — hypotheses from comparable supported signal pairs
and body evidence, independent of agreement count.

**BEFORE picking a class, consult pair diagnostics.** Single overlay signals
ambiguous. `../../../references/signal-interpretation.md` gives pair/triple
rules that disambiguate patterns (god module vs bug attractor, healthy owner vs
toxic silo, active development vs coupling, legacy minefield vs proven stable).
Read whenever overlay shows more than one strong signal.

**Key disambiguators** (always check before classifying):

- `imports` is a raw import count, not incoming fan-in. **Codegraph on → use
  real `fanIn` / `isHub` / `transitiveImpact` signals for propagation context**
  — they measure call/import edges, not raw import-line count. See
  signal-interpretation "Structural signals" + blast-radius-hub /
  cyclic-coupling patterns.
- `bugFixRate` separates healthy (stable) from fragile (unstable)
- `ageDays` inverts churn meaning (old+churn = minefield, young+churn = feature)
- `blameDominantAuthorPct` alone does NOT mean silo; pair with bugFixRate or age
- `recentDominantAuthorPct` = activity concentration (who's committing lately),
  NOT who owns live code — only `blame*` speaks to ownership
- path heuristic (`dto/`, `schema/`, `generated/`) flags boilerplate churn

**File × chunk refinement.** File-level signals point to which file. Chunk-level
signals (`chunk.bugFixRate`, `chunk.ageDays`, `chunk.relativeChurn`,
`chunk.blameContributorCount`, `chunk.recentContributorCount`) point to which
method inside. Compare raw observations, denominators and windows before
localization. Different file/chunk label populations (even for the same
fraction) never prove a defect is elsewhere. Without body/behavior evidence, the
following are investigation leads, not causes:

- Coupling point → find chunk with highest `chunk.recentContributorCount`
  (recently-touched-by-many — overloaded API)
- Knowledge silo zoom-in → find chunk with `chunk.blameContributorCount = 1`
  (single live-line owner of a method inside a shared file)
- Legacy minefield → find chunk with highest
  `chunk.bugFixRate + chunk.relativeChurn`
- Bug attractor → find chunk with highest `chunk.bugFixRate`
- Fossil vs active legacy → `chunk.ageDays` inside old file

See `../../../references/signal-interpretation.md` § "Method-level (chunk) pair
diagnostics" for the full table.

See [classification-tiers.md](./classification-tiers.md) for the full
classification table.

**7. Commit evidence** — selected rows (+ Structural debt rows with `Also risk?`
set). Index stores `taskIds` only, no commit list → git is the source; the ONLY
git read in this skill. ONE Bash call, commands joined by `;` (runs in sh, zsh,
fish), one `echo "== <#>"` marker per row:

```text
git remote get-url origin; git status --porcelain -- <file1> <file2> …; echo "== 1"; git log -L<startLine>,<endLine>:<file1> -s --no-merges -n 20 --format='%H %as %s'; echo "== 2"; git log --follow --no-merges -n 20 --format='%H %as %s' -- <file2>
```

- Method / chunk row (has `startLine`–`endLine`) → `-L<start>,<end>:<file>` —
  history of those lines, not the whole file.
- File row (`godModule` god-class / god-module) → `--follow -- <file>`.
- File listed by `git status --porcelain` → keep the `-L` result, card adds
  `(uncommitted edits — ranges may be shifted)`.
- Never a repo-wide `git log`, never `git blame`, never one call per row.

Three commit classes per row:

- **bug-fix** — subject matches `fix:` / `fix(<scope>):` / `hotfix:`, `[Fix]`
  `[Bug]` `[Hotfix]` `[Bugfix]`, `<TICKET-123> fix…`, or
  `fixes|resolves|closes #<n>`.
- **cosmetic** — fixes typo, lint, format, style, whitespace, imports, tests,
  specs, flaky, ci, conflicts, or review. Never picked, never tagged; still
  counted in `<total>`.
- **other** — everything else.

Pick ≤3 per row: bug-fix (newest first), then other (newest first). Subject cut
at 72 chars.

Link — normalize remote to `https://<host>/<owner>/<repo>` (strip `git@`,
`ssh://`, `:port`, `.git`; `host:path` → `host/path`):

| Host                                 | Commit URL              |
| ------------------------------------ | ----------------------- |
| `github.com`, `codeberg.org`, gitea  | `<base>/commit/<sha>`   |
| `gitlab.com`, host containing gitlab | `<base>/-/commit/<sha>` |
| `bitbucket.org`                      | `<base>/commits/<sha>`  |
| other host / no remote               | bare `<sha7>`, no link  |

Print `commits: <rows> rows, remote <host|none>`. Rows with no commit in range →
`Commits: none in history window`.
