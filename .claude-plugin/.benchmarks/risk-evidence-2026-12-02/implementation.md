# s969b implementation handoff

Branch: `worktree-risk-report-s969b`; base: `318f6c143`. Source plugin version:
0.55.19. The user authorized local merge into main and worktree cleanup after
the implementation and calibration described below; remote publication is not
part of that landing.

## Scope and status

All nine child scopes have implementation changes; behavioral validation is
explicitly deferred by the user to a separate Claude task. Neither the epic nor
its children are closed by this handoff. The user subsequently authorized a
controller-led TaxDome report calibration. An ordinary incremental index refresh
and bounded live scan ran on Ruby `app/**/getting_paid/**`; no force reindex,
independent model actors, merge or publication ran. TaxDome source stayed clean.

| Child | Implemented change                                                                                                                                                                       | Local evidence / pending evidence                                                                                                        |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Agreement k/N is provenance, distinct from severity; file/symbol/kind identity, exact fallback ranges, containing classes and fragments remain explicit.                                 | Skill and generated packages; agreement-support actor case pending.                                                                      |
| 2     | Raw support/window/population and missing labels stay visible; equal file/chunk rates cannot imply causal localization; healthy history qualifies only its own level.                    | Skill, enrichment and shared signal reference; actor case pending.                                                                       |
| 3     | Defect/ownership/impact selection replaces label-mask sums; global author activity cannot erase scoped blame evidence.                                                                   | Phase 2, three evidence lanes; actor case pending.                                                                                       |
| 4     | fragileSilo requires exactly one blame contributor; zero/unknown and missing ownership fail.                                                                                             | Red reproduced with old predicate; production filter compiler + payload matcher regressions green, including sole/shared-owner controls. |
| 5     | godMethods description and scan guidance describe commit concentration, not size/complexity; quiet large methods remain in independent structural scan.                                  | Existing predicate preserved; compiler/registry tests green; structure actor case pending.                                               |
| 6     | godModule rank does not establish mass; language/population mass labels qualify attribution, complete outlines establish class ownership, caps/truncation remain partial.                | Enrichment contract; small backbone and large class/module controls pending.                                                             |
| 7     | Bounded existing co-change/cohesion reads, directional support and provenance, shared-initiative limitation; architecture remains explicitly requested with detector coverage disclosed. | Existing tool contracts checked; ordinary-risk/architecture actor controls pending.                                                      |
| 8     | Global SCC and scoped intersection remain separate; omitted groups, model provenance and resolution-versus-accuracy limitations retained.                                                | Report/enrichment contract; temporal-scope-control pending.                                                                              |
| 9     | Incoming/outgoing/validation exposure replaces apparent measured effort; presence, executed validation and measured coverage remain separate.                                            | Contract and measured-line/unmeasured-test controls prepared; actor cases pending.                                                       |

## Verification

- 157 selected tests across eight files pass after correcting the Codex
  description length (initial run: 156 pass, one description-budget failure;
  retry: all 74 Codex generator tests pass).
- The nine filter tests pass after a test-adapter type correction
  (`QdrantFilter` spread into the matcher's record input); assertions unchanged.
- `npm run type-check:tests`, targeted ESLint, `git diff --check` pass.
- Build passes; initial sandbox IPC failure was retried successfully.
- `npm run gen:plugins` passes. All 17 skill byte-budget checks pass.
- Full-diff review had truncated generated-file co-change suggestions; narrowed
  source review has no incomplete-change partners, no naming findings and zero
  introduced architecture findings. Markdown/JSON are not graph-judged; cohesion
  is unavailable for the two small filter definitions. Index lag is disclosed;
  the linked worktree was not independently reindexed.
- Suggested generated-file partners were triaged: Codex/Cursor generator and
  size-budget tests ran; generated outputs were rebuilt. Hooks, core policy,
  generator logic and dinopowers are unchanged. No speculative sibling edits.

Runtime logs and full review JSON are archived in the main checkout under
`.superpowers/landings/s969b-20261202/`. The initial failed checks are retained.
At this implementation handoff, the full repository coverage gate and post-merge
gates were not run. The authorized live calibration is recorded separately
below. These checks do not substitute for the deferred behavioral cases.

## Authorized controller calibration

Private report and raw responses:
`.superpowers/landings/s969b-20261202/calibration/report.md` and its adjacent
JSON files. The candidate build supplied ranking filters; no global plugin
install was needed. TaxDome revision:
`f6afa5faea08fff13058fb98b5387143f0efbb9c`.

The scan produced 60 risk-ranking positions, 55 distinct observations across 44
files, with three 2/5 agreements and 52 single-ranking observations. Independent
structural scans did not increase agreement. Ten candidates were enriched
through separate defect-history, ownership and impact lanes. The report retains
sole ownership despite healthy history, ungraded 100% rates with one commit,
differing file/chunk labels at the same raw rate, partial exposure, test
presence without coverage, and global SCC size versus scoped intersection and
truncation.

Co-change and cohesion were read within the configured file limits.
Architectural detectors were not requested or run. Calibration also records
overlapping ranking pages and a raw-payload/overlay age discrepancy; it does not
silently reconcile them or expand this epic into unrelated engine changes. This
is a controller walkthrough, not an independent shipped-harness behavioral
evaluation or a statistical calibration of defect probabilities. The nine actor
acceptance checks remain pending for the user's separate task.
