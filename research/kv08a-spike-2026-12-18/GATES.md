# kv08a — doc→code reference acceptance gates

Follow-up to [REPORT.md](./REPORT.md) for the narrowed bead
`tea-rags-mcp-kv08a`: the doc→code reference primitive. Run 2026-12-19 on
`d1fa9420f`. The pipeline is offline and read-only.

- Gates: `acceptDocReference` in `scripts/lib/kv08a/doc-edges-core.ts`. Its
  JSDoc lists every rule.
- Harness:
  `npx tsx scripts/kv08a-doc-edges.ts rescore --in <sample.labelled.jsonl> --edges <edges.jsonl> [--out <json>]`.
- Tests: `tests/scripts/kv08a-doc-edges.test.ts`, one block per gate.

Scope: doc→**code** edges only. These are symbol edges plus links to a non-doc
file or a directory. Doc→doc links pass every gate untouched and are excluded
from every number below.

Inputs are the same three labelled samples of 120 rows as the spike. The full
edge pools were regenerated with `extract`: tea-rags from the index,
graphql-ruby `--from-disk`, both identical in size to the spike's pools. For
taxdome the spike's private `edges.jsonl` was used. Only aggregates appear here;
no taxdome text.

## Acceptance

Gate: pool-weighted doc→code precision ≥ 90% on tea-rags and taxdome.

| Corpus             | Doc→code pool kept    | Kept labelled | Kept, pool-weighted | Unsure interval | Wilson 95% low (unweighted) |
| ------------------ | --------------------- | ------------- | ------------------- | --------------- | --------------------------- |
| tea-rags           | 20130 → 17695 (87.9%) | 95/97 (97.9%) | **97.7%**           | [95.7%, 97.8%]  | ≈92.7%                      |
| taxdome            | 23328 → 14151 (60.7%) | 45/46 (97.8%) | **97.9%**           | [96.4%, 97.9%]  | ≈88.6%                      |
| graphql-ruby (n/g) | 1180 → 831 (70.4%)    | 72/84 (85.7%) | 85.6%               | —               | —                           |

The weighted number is post-stratified on the kept pool. Each kind × resolution
stratum's kept-row precision is weighted by that stratum's kept pool size.
Stratum coverage is ≥ 99.4% everywhere. The weighted gate holds on both gating
corpora.

**Caveat: in-sample.** The gates were cut against these same labelled rows, so
the numbers are an optimistic estimate. Taxdome rests on 46 kept rows, and its
Wilson lower bound sits just under 90%. Confirming it needs a fresh sample drawn
from the kept pool and labelled again (held-out).

Kept precision per stratum, kept pool size in brackets:

| Stratum             | tea-rags          | taxdome        | graphql-ruby |
| ------------------- | ----------------- | -------------- | ------------ |
| link\|exact         | 32/32 (5227)      | 8/8 (2788)     | 1/1 (1)      |
| link\|unique-name   | 8/8 (1595)        | 2/2 +1 u (609) | —            |
| link\|ambiguous     | — (5)             | 2/2 (321)      | —            |
| symbol\|exact       | 48/49 +1 u (9002) | 19/19 (5792)   | 26/26 (261)  |
| symbol\|unique-name | 7/8 +1 u (1826)   | 12/13 (3918)   | 45/57 (564)  |
| symbol\|ambiguous   | — (36)            | 2/2 (723)      | —            |

The spike's ungated doc→code precision was ≈81% on tea-rags and ≈62–65% on
taxdome.

## Gates and the counts behind them

Each cell is labelled correct/wrong/unsure, then the share of the full doc→code
pool the rule decides.

| Rule                          | Verdict | tea-rags      | taxdome       | graphql-ruby | Why                                                                                              |
| ----------------------------- | ------- | ------------- | ------------- | ------------ | ------------------------------------------------------------------------------------------------ |
| `link:fixture-target`         | drop    | 0/0/0 · 60    | — · 0         | 0/1/0 · 1    | link into `fixtures/`, `.benchmarks/`, `spec/dummy/` (a user-app path resolved to the dummy app) |
| `link:resolved`               | keep    | 40/0/0 · 6822 | 10/0/1 · 3397 | 1/0/0 · 1    | exact / unique-suffix path; links to `tests/**` stay (10/10 correct on tea-rags)                 |
| `link:ambiguous-local`        | keep    | 0/0/0 · 5     | 2/0/0 · 321   | —            | ambiguous suffix, chosen file under the doc's locality root                                      |
| `link:ambiguous-remote`       | drop    | 1/1/0 · 89    | 0/0/0 · 60    | —            | ambiguous suffix outside it                                                                      |
| `symbol:fixture-target`       | drop    | 0/4/0 · 321   | 0/0/0 · 1     | —            | MCP tool names resolved to a benchmark fixture's def                                             |
| `symbol:test-target`          | drop    | — · 0         | — · 0         | —            | symbol defined in a test file, doc not a test doc; no pool hit on any corpus, kept as a guard    |
| `symbol:local-binding`        | drop    | 0/1/0 · 92    | 0/0/0 · 81    | —            | target owned by a function (`fn.local`): a local / param, not an API                             |
| `symbol:qualified`            | keep    | 7/0/0 · 839   | 13/1/0 · 5024 | 49/0/0 · 522 | `A::B`, `Class#m`, `Class.m` whose full name resolved, at any resolution                         |
| `symbol:owner-only`           | keep    | 4/0/0 · 668   | 1/0/0 · 854   | 5/4/0 · 86   | only `Owner` of `Owner.member` resolved; the graphql wrongs are CHANGELOG history                |
| `symbol:owner-only-ambiguous` | drop    | — · 0         | 0/0/0 · 133   | 0/1/0 · 12   | owner itself ambiguous                                                                           |
| `symbol:receiver-match`       | keep    | 0/0/0 · 19    | 1/0/0 · 109   | 1/0/0 · 7    | `recv.member`, `recv` names the target's owner (`order.x` → `Order#x`)                           |
| `symbol:receiver-mismatch`    | drop    | 0/2/0 · 380   | 0/2/0 · 424   | 0/2/0 · 15   | lowercase receiver naming another type, a column or an event                                     |
| `symbol:schema-vocabulary`    | drop    | 0/0/0 · 6     | 4/9/0 · 4414  | 18/7/3 · 295 | bare snake_case without `?`/`!`: columns, tables, enum values, flags                             |
| `symbol:bare-ambiguous-local` | keep    | 0/0/0 · 36    | 1/0/0 · 376   | —            | ambiguous bare name, chosen candidate under the locality root                                    |
| `symbol:bare-ambiguous`       | drop    | 1/5/0 · 1201  | 0/5/0 · 917   | 0/2/2 · 26   | ambiguous bare name elsewhere                                                                    |
| `symbol:bare-embedded-domain` | keep    | 0/0/0 · 1     | 3/0/0 · 871   | —            | bare name from an embedded doc, target past the shared prefix in the same domain segment         |
| `symbol:bare-embedded-remote` | drop    | 1/0/0 · 286   | 1/6/0 · 3147  | —            | bare name from an embedded doc resolving outside its tree: doc-local and prototype identifiers   |
| `symbol:bare`                 | keep    | 44/2/2 · 9305 | 14/0/0 · 3199 | 16/8/0 · 215 | exact / unique bare name from a repo-level doc                                                   |

**Locality root.** The doc's directory is cut at the first doc-container
segment: `docs`, `doc`, `.claude`, `artifacts` or `references`. The root is null
in three cases, and then the doc is treated as repo-level:

- nothing remains after the cut;
- only one top-level directory remains, such as `website/` or `app/`;
- no code file lies under it.

Without the one-directory floor, `website/docs/**` counted as embedded under
`website/`. That cut its section yield from 10.7% to 2.7% and dropped edges that
were 0 correct / 1 wrong in the sample. The floor moves it to 8.2%.

**Domain segment.** `bare-embedded-domain` recovers cross-layer references, for
example a service-domain navigator naming its domain's model under
`app/models/<domain>/`. That case was 3/0 on taxdome. Sibling prototype forks
and other modules stay dropped (6 wrong).

**Tried and reverted.** A snake_case exception for targets under the locality
root came out 1 correct / 1 wrong on taxdome and would have admitted 419 pool
edges at about 50%. Reverted.

**Not implemented.** The "CHANGELOG mention older than the target's file
creation" gate needs two things per edge: the CHANGELOG section's release date
and the target file's `git log --diff-filter=A` date. Neither is in the edge
record, so the gate is not cheap. It would only move graphql-ruby, where the
CHANGELOG history wrongs live (`owner-only` 4 wrong, `bare` ~5 wrong). In the
tea-rags and taxdome samples, no labelled wrong comes from a CHANGELOG history
mention.

**Approximation.** For ambiguous edges the locality gates check only the CHOSEN
candidate, which is the one closest to the doc. They do not check that it is the
only candidate under the root, because the edge record carries the candidate
count but not every candidate path. The production primitive has the symbol
table and should require uniqueness.

## Yield: sections with ≥ 1 doc→code edge

| Corpus       | Before | After | Files before → after |
| ------------ | ------ | ----- | -------------------- |
| tea-rags     | 50.9%  | 46.5% | 587 → 514            |
| taxdome      | 31.0%  | 25.1% | 435 → 413            |
| graphql-ruby | 43.0%  | 35.6% | 95 → 91              |

By genre, in sections:

| Corpus       | Genre                         | Before | After  |
| ------------ | ----------------------------- | ------ | ------ |
| tea-rags     | `docs/superpowers` (plans)    | 65.5%  | 63.0%  |
| tea-rags     | `src/core` (navigators)       | 87.0%  | 84.6%  |
| tea-rags     | `website/docs`                | 10.7%  | 8.2%   |
| tea-rags     | `plugins/tea-rags`            | 24.2%  | 6.8%   |
| tea-rags     | `.claude-plugin/.benchmarks`  | 15.8%  | 7.2%   |
| taxdome      | `app/services` docs           | 89.7%  | 83.1%  |
| taxdome      | `app/javascript` docs         | 63.3%  | 43.0%  |
| taxdome      | `docs/**` (top three)         | 93–94% | 86–91% |
| taxdome      | `docs` (root)                 | 55.8%  | 50.0%  |
| taxdome      | `.domain_context/domain_docs` | 0.2%   | 0.1%   |
| graphql-ruby | root CHANGELOGs               | 44.3%  | 35.6%  |

The code-adjacent genres keep most of their yield: tea-rags plans and
navigators, and taxdome service-domain docs and `docs/<domain>`. The two large
drops are both the gates removing edges that were wrong:

- **tea-rags plugin and benchmark docs.** Their symbol edges were mostly MCP
  tool names resolved to benchmark fixture defs, 0/4 correct.
- **taxdome `app/javascript`.** The dropped edges are mostly prototype docs
  whose bare identifiers resolve to production or sibling-fork code, 1/6
  correct.

## Verdict

The primitive meets its acceptance on both gating corpora:

- tea-rags 97.7% and taxdome 97.9% pool-weighted, against a 90% gate;
- 88% of the tea-rags doc→code pool and 61% of the taxdome pool kept;
- code-adjacent genre yield within 2–7 points of ungated.

Next step before production: draw a fresh sample from the KEPT pool and label it
to replace the in-sample estimate, with priority on taxdome `symbol|unique-name`
and `symbol:bare`.
