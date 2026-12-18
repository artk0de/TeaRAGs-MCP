# kv08a doc references — live validation (2026-12-19)

The live acceptance of
`docs/superpowers/specs/2026-12-19-doc-references-design.md`, run from the epic
worktree build (`node build/cli/index.js`), under the heavy measurement lock,
auto-update disabled on both corpora. taxdome figures are aggregates only; its
labelled sample stays outside the repo
(`tea-rags-research/kv08a-spike-2026-12-18/live-2026-12-19/`).

## Builds

`index-codebase --force-enrichments codegraph --wait-enrichments --json`;
`outcome.measured: true`, `failed: []`, `degraded: []`, all four enrichment
levels `healthy` on every run.

| Corpus   | Run                 | docs  | edges  | broken | broken docs | Hook (full rebuild) |
| -------- | ------------------- | ----- | ------ | ------ | ----------- | ------------------- |
| tea-rags | r1 (revision 1)     | 778   | 18,517 | 6,045  | 611         | 6.8 s               |
| tea-rags | r2 (revision 2, T7) | 778   | 20,764 | 4,509  | 495         | 6.4 s               |
| taxdome  | revision 2          | 1,739 | 28,693 | 1,731  | —           | 10.2 s              |

## Broken-reference precision

r1 broken rows classified against `git ls-files`: ~1,900 of 6,045 were false —
file names read as `Class.method` (394), tracked-but-unindexed targets (489),
on-disk untracked targets (66), extensionless Docusaurus links (59), unanchored
path suffixes (379), placeholder / external qualified names (~550). T7 (D1–D5,
revision 2) removed them; r2 leaves ~50 of 4,509 in those classes. The remainder
is real by the spec's definition: 3,803 paths in dated plans and specs that
point at moved or never-created files, 656 qualified mentions of a member
missing from an in-project container.

## Edge precision (uniform random samples, labelled by hand)

| Corpus      | Sample       | Correct | Precision |
| ----------- | ------------ | ------- | --------- |
| tea-rags r1 | 60 (seed 11) | 58      | 96.7%     |
| tea-rags r2 | 60 (seed 23) | 59      | 98.3%     |
| taxdome     | 60 (seed 31) | 58      | 96.7%     |

Every error is a single-segment name bound to a same-named but different symbol
(`unique-name` short names; a bare type word; a cross-language exact name) — bd
tea-rags-mcp-bbkic.

## Probes

- `get_callers EnrichmentCoordinator#completeRun` → `docReferences` with the two
  navigator sections citing it, `exact`.
- Worktree edit removing `isBugFixCommit` + a navigator line citing a missing
  member and a missing path → `review_changes(sections:["docReferences"])`: 9
  `referencing` rows tagged `removed`, 9 `brokenIntroduced` `targetRemoved`,
  both new mentions `docEdited`. One false `docEdited` row (a test path the
  index resolved) → fixed by T8 (`docReferenceEdgesOf`).
- prime:
  `doc references: 4509 broken in 495 docs — review_changes(sections:["docReferences"])`.
- Incremental on alias `tea-rags-worktree-kv08a` (pipeline log `DOC_REFERENCES`
  records, which reach `pipeline-*.log` since bd tea-rags-mcp-msbg7): seeded run
  full rebuild 780 docs 8.8 s; unchanged run `fresh` 7 ms; one doc edited →
  `docsRebuilt: 1` of 780, 109 ms.
