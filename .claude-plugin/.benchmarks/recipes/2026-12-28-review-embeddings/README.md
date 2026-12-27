# Could embeddings choose the recipes of a review, 2026-12-28

Today the paths of the changed files choose the recipes and the reviewer reads
every `when_on_review` line. Compared here: similarity of the diff to those
lines, best line of a recipe, best part of the query.

Queries: 20 short diffs of `../2026-12-28-review-conditions` (a rule broken or
kept) and the 10 merge requests of `../2026-12-27-on-review` (120–220 lines, one
known rule each). Candidates = the recipes whose `paths` cover the changed
files. Models: `granite-embedding-english-r2` (the one of the recipes index) and
`jina-embeddings-v2-base-code`, local, CPU. `described` = `sonnet` first writes
one line per change without seeing the recipes ($0.34 for 40 diffs).

Needed rule among the first 10 (worst place in brackets):

| Order of the list                 | 10 merge requests, lists of 11–38 | 20 short diffs, lists of 1–36 |
| --------------------------------- | --------------------------------- | ----------------------------- |
| today: narrowest `paths` first    | 7 (14)                            | 15 (27)                       |
| granite, whole diff               | 8 (12)                            | 20 (10)                       |
| granite, by hunk                  | 9 (15)                            | 20 (10)                       |
| granite, described                | 9 (15)                            | 19 (12)                       |
| jina-code, whole diff             | 7 (17)                            | 20 (4)                        |
| jina-code, by hunk                | 8 (15)                            | 20 (5)                        |
| jina-code, described              | 9 (11)                            | 19 (13)                       |
| no cut, the reviewer reads it all | 10                                | 20                            |

- As a filter: every variant loses a needed rule of the merge requests at a cut
  of 10. A score threshold that keeps every needed rule of the short diffs lets
  4 to 7 of the 10 diffs about another subject through.
- As an order: better than today's for most variants, small sample.
- The list is longer on real merges than in the cases: 60 last merges of main,
  median 47 rules, p90 88, maximum 114 (median 23 files, p90 197). One rule is
  about 420 characters, so 114 rules are about 48 000 characters. Whether a
  reviewer still applies every line of such a list was not measured.

Limits: one known rule per diff, others may apply too; ten merge requests; the
short diffs come in pairs of the same rule. Text over 8000 characters was cut.

Repeat: `prep.py`, `scripts/emb.mjs granite|jina`, `scripts/base.mjs` in one
folder, with `TEA_RAGS_CHECKOUT` = a built checkout.
