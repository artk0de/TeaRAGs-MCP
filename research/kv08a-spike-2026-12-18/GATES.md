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

## Revision 3: short-name precision (bd tea-rags-mcp-bbkic)

Measured 2026-12-19. Two live misses on taxdome motivated it: a bare `Firm`
resolved `exact` to a TypeScript prototype model while a Ruby model has the same
id, and a bare `String` from a type column resolved `unique-name` to the one
in-project class with that short name. The rules:

- **B1, id collision.** A symbol id is unique per file. An id defined in several
  files is `ambiguous`, with every file as a candidate, and the ambiguous
  locality gates decide. The index now counts definitions, one per id and file,
  so a suffix or short-name hit on such an id is ambiguous as well.
- **B2, builtin type words.** A bare single-segment mention in one constant set
  (`String`, `Integer`, `Error`, `Promise`, `JSON`, …; `isBuiltinTypeName`)
  never resolves through a unique short name. It resolves only by its exact id
  and is kept only when the target is the one candidate under the doc's locality
  root (`symbol:builtin-type-local` / `symbol:builtin-type-remote`).
- **B3, unanchored bare members (not adopted).** A bare name whose only
  resolution is a unique short name to a member (`Owner#m`, `Owner.m`) kept only
  when the same section names the owner's short name, the target file's stem or
  a directory of its path.

**Method.** `rescore --reresolve <alias>` re-reads each symbol mention from the
pool's section text and resolves it again, with the current production resolver,
against the project's current symbol table, then gates it with every candidate
path. Before and after run the same procedure on the same pool, so the
comparison is free of index drift. A labelled row whose target changed (another
id, or the same id in another file) is excluded, because its label judged the
old target. tea-rags used a fresh pool extracted from the index (20418 doc→code
edges); taxdome used the spike's pool and the same 120-row samples as above.
"Before" is revision 2 with candidate-path uniqueness applied, so its numbers
sit slightly off the acceptance table above.

| Corpus   | Rules    | Kept pool | Kept labelled | Pool-weighted | Doc files ≥1 code edge | Sections ≥1 code edge |
| -------- | -------- | --------- | ------------- | ------------- | ---------------------- | --------------------- |
| tea-rags | before   | 17872     | 95/97         | 97.69%        | 518/777 (66.7%)        | 46.8%                 |
| tea-rags | B1+B2    | 17669     | 94/96         | 97.67%        | 518/777 (66.7%)        | 46.7%                 |
| tea-rags | B1+B2+B3 | 17420     | 93/95         | 97.65%        | 512/777 (65.9%)        | 46.0%                 |
| taxdome  | before   | 14003     | 45/46         | 97.85%        | 412/1737 (23.7%)       | 25.1%                 |
| taxdome  | B1+B2    | 14110     | 45/46         | 97.88%        | 410/1737 (23.6%)       | 26.1%                 |
| taxdome  | B1+B2+B3 | 14035     | 44/45         | 97.74%        | 410/1737 (23.6%)       | 26.0%                 |

- **B1 on tea-rags** reclassifies 232 edges and retargets 12. The 444 ids
  defined in more than one file are mostly script-local helpers (`main` in 41
  files). One labelled correct row is lost: a plan naming a helper two files
  define.
- **B1 on taxdome** reclassifies 1596 edges and retargets 714; 5766 ids are
  defined in more than one file, most of them prototype forks. The kept pool
  GROWS by 107. A prototype doc's bare name used to resolve to the first-stored
  definition, often outside the prototype, and was dropped as
  `bare-embedded-remote`. Now it resolves to the definition in its own
  prototype, which is the only candidate under its locality root, and is kept as
  `bare-ambiguous-local` (pool 228 → 1044). That stratum's kept precision rests
  on 2 labelled rows. The one labelled row this retargeted is excluded.
- **B2** drops 40 taxdome edges that no longer resolve (builtin words that
  matched one class by short name) and 8 as `builtin-type-remote`. Nothing
  changes on tea-rags.
- **B3** decides 259 tea-rags and 105 taxdome edges and cuts the kept pool by
  249 and 75 (the rest were dropped by a later gate anyway). In the labelled
  samples it dropped one correct row on each corpus and no wrong one. Precision
  falls on both corpora, so B3 fails the adoption gate (precision must rise,
  doc-file yield drop ≤ 3 points on both) and was reverted. Its doc-file cost
  was 0.8 points on tea-rags and 0 on taxdome. The live tea-rags examples behind
  it (`computeFileMetadata` in an old plan, `toRelPath` in a repair guide) are
  not in either labelled sample, and the sample does not show the rule's
  benefit.

## Revision 4: extraction precision (bd tea-rags-mcp-ac9l0)

Measured 2026-12-19. A probe of the tea-rags index found 255 of 3858 broken rows
that were markup, not references, most of them in `website/docs` MDX. The rules:

- **F3, markup in `<…>`.** A closing tag (`</summary>` → `/summary`: one leading
  slash, no other, no extension), a self-closing tag (`<br/>`) and an email
  address (`<noreply@anthropic.com>`) are not autolinks. `<https://…>` and a
  repo-path autolink still are.
- **F4, fenced code.** The splitter drops every code-block chunk whatever its
  fence language. A ` ```markdown ` or ` ```md ` fence carries
  `language: "markdown"` and used to pass as prose. The chunk is recognised by
  its code-block name and a first line strictly inside a fence.
- **F8, tiny docs.** A document under the chunker's 50-character floor yields no
  chunk. The splitter reads it as one section (frontmatter and fences left out,
  headed by its H1).
- **F9, outside the project.** A link whose every anchored reading climbs above
  the project root resolves `outside-project`: no edge, never broken.
- **F10, HTML comments.** `<!-- … -->` is masked before symbol and link
  extraction, offsets kept.
- **B5, heading path.** A merged small-doc chunk's path lists sibling headings
  after the opener (`["Billing guide","Refunds","Invoices"]`). The splitter
  keeps only the chain every merged section shares (`["Billing guide"]`); a path
  that only nests is unchanged. `MarkdownChunker` is untouched, so no chunking
  version moves.

**Method.** The stored pool's `edges.jsonl` is not in this directory, so
`rescore --reresolve` cannot replay the broken rows and labelled precision was
not re-measured (the rules touch links and section text, not symbol resolution).
Instead an offline pass split every tracked `.md`/`.mdx` file of the repository
with the production splitter, extracted each section's references against
`git ls-files` with `pathExists` on the working tree and no symbol table, and
counted the broken LINK rows. Before is HEAD `d13ee0fc7`'s source, after is this
revision, on the same tree. The scope differs from the index (every tracked doc,
docs sub-collections included), so the absolute count sits above the
index's 3858.

| Rules  | Docs with a section | Sections | Symbol mentions | Broken links | closing tag | self-closing | email | `../` |
| ------ | ------------------- | -------- | --------------- | ------------ | ----------- | ------------ | ----- | ----- |
| before | 1813/1856           | 12837    | 61926           | 4783         | 294         | 22           | 38    | 155   |
| after  | 1815/1856           | 12734    | 61597           | 4398         | 3           | 0            | 0     | 137   |

Broken links fall by 385 (8.0%). The three remaining "closing tag" rows are
docs-site routes (`/changelog` in a markdown link), which stay dead by design.
The 137 remaining `../` rows read inside the root and are stale paths in old
plans (a relative `index.js` import path). Sections fall by 103, the fenced
markdown blocks dropped, and two tiny docs gain a section.

## Verdict

The primitive meets its acceptance on both gating corpora:

- tea-rags 97.7% and taxdome 97.9% pool-weighted, against a 90% gate;
- 88% of the tea-rags doc→code pool and 61% of the taxdome pool kept;
- code-adjacent genre yield within 2–7 points of ungated.

Next step before production: draw a fresh sample from the KEPT pool and label it
to replace the in-sample estimate, with priority on taxdome `symbol|unique-name`
and `symbol:bare`.
