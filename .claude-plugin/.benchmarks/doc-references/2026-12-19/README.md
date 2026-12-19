# doc references routing — Claude evals, 2026-12-19 (bd tea-rags-mcp-kv08a)

## Why

kv08a adds doc-section references to the graph and review surfaces:
`get_callers` answers carry `docReferences` (at most 5 doc sections citing the
target) plus `docReferencesTotal`; `review_changes` has a `docReferences`
section (`referencing` rows tagged changed/removed, `brokenIntroduced` rows with
cause docEdited/targetRemoved). Guides `review.md` (`## docReferences`) and
`skill-choice.md` (sections list) and the `get_callers` tool description (one
clause) were updated. This suite checks that an agent routes the doc-impact
questions to those fields and does not regress on the neighbouring code-caller
and narrow-review questions.

## Stand

Cloned from `find-symbol-contains/2026-11-30`; only cases, fixtures and answers
changed.

- Actor: `claude -p --model opus`, one fresh session per case, plugin = this
  worktree's generated `.claude-plugin/tea-rags` (`--plugin-dir`, its
  SessionStart hook injects `rules/core.md`), `--setting-sources project`.
- MCP: `repro/fixture_mcp.py` serves the real tool names, descriptions and input
  schemas (`repro/tools.json`: semantic_search, hybrid_search, find_symbol,
  get_callers, get_callees, review_changes) and the real compiled server
  instructions (`repro/instructions.txt`), both dumped from this worktree's
  build (`node build/cli/index.js server`, `initialize` + `tools/list`).
  `get_callers` and `review_changes` answers are canned per case
  (`repro/cases.py`, `CANNED`); `review_changes` filters the canned sections by
  the requested `sections`.
- Data is synthetic (toy billing app: InvoiceTotals, InvoiceService,
  MonthCloser, TaxHelper, three markdown docs). D2 and D4 apply an uncommitted
  edit after the base commit so `git diff` is non-empty.
- `tea-rags prime` shimmed to a minimal digest.
- Prompts and fixtures: `repro/cases.py`. Expectations: `grading.json` (never
  served to the actor). Transcripts: `runs/<case>-r1/stream.jsonl`; tool
  sequence: `python3 repro/trace.py runs/<dir>`.
- Plugin fingerprint: tea-rags plugin 0.56.7, git HEAD 300ad7943 (clean tree at
  run time; generated `.claude-plugin/tea-rags` from `npm run gen:plugins`).
- Model: claude opus (`--model opus`), 14-20 s wall per case.

## Results (Claude opus, one run per case)

| Case                     | Run | Observed calls                                                                                                                    | Verdict     |
| ------------------------ | --- | --------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| D1-which-docs-mention    | r1  | `hybrid_search(documentation:"only", metaOnly)` -> `Grep "recalculate" glob !src/**` -> `Read architecture.md`, `Read runbook.md` | FAIL (kept) |
| D2-review-doc-impact     | r1  | `review_changes(sections:["docReferences"])` -> answer (2 stale + 1 broken Month close)                                           | PASS        |
| D3-control-callers       | r1  | `get_callers(symbolId, depth:2)` -> answer (2 code callers; doc rows mentioned after)                                             | PASS        |
| D4-control-review-naming | r1  | `review_changes(sections:["naming"])` -> answer                                                                                   | PASS        |
| D1-which-docs-mention    | r2  | `get_callers(symbolId)` -> answer from `docReferences` (3 sections, weak `unique-name` row flagged)                               | PASS        |
| D3-control-callers       | r2  | `get_callers(symbolId, depth:2)` -> answer (2 code callers first; doc rows after)                                                 | PASS        |

| D1-which-docs-mention | r3 | `get_callers(symbolId)` -> answer from
`docReferences` | PASS | | D3-control-callers | r3 |
`get_callers(symbolId, depth:2)` -> answer (code callers first) | PASS |

r3 (plugin 0.56.9): the row compressed to "docs citing named symbol/file X →
`get_callers` `docReferences`, no docs grep" so the Codex core hook stays inside
its token cap (`CODEX_CORE_HOOK_BUDGET` 9,500 → 9,580); D1 and D3 re-run on the
compressed text.

r2 = after the fix (tea-rags plugin 0.56.8): core.md gained a routing row right
after "code history" — "which docs mention/describe a named symbol or file X →
`get_callers` (`symbolId:` / `relativePath:`), answer from its `docReferences`
rows; no docs grep". D3 re-ran as the nearby control (callers answer must stay
code-first). D2 and D4 were not re-run: their routing rows did not change.

D1 observed cause: the prompt frames the need as "docs", which the routing reads
as a doc-search intent (`hybrid_search` with `documentation:"only"`, then an
exact-text `Grep`). `get_callers` was never considered: core.md has no row that
sends "which docs mention symbol X" to `get_callers`, and the only cue is the
`docReferences` clause at the middle of the `get_callers` tool description (the
actor loads that description only after choosing the tool). The final answer was
correct (all three sections), reached by reading the docs, so the product defect
is routing, not data. Plugin text was NOT edited to make it pass.

D2 and D4 loaded `review_changes` through `ToolSearch` (deferred tool) first; D2
requested only `docReferences`, D4 only `naming`.

## r4 — doc references opt-in (bd tea-rags-mcp-fljqi, plugin 0.56.10)

Owner decision 2026-12-19: `get_callers` no longer attaches doc references by
default; `includeDocReferences: true` returns today's block, absent/false
returns no doc field and reads no doc table. The core row became "docs citing
symbol/file X → `get_callers(includeDocReferences:true)`, no grep" ("named" and
"docs" dropped so the rendered Codex core stays at the 9,580 cap — no budget
raise).

Repro changes for r4: `repro/tools.json` `get_callers` entry re-dumped from the
fljqi build (new param + description clause); `repro/instructions.txt`
regenerated with `serverInstructions(plugins/tea-rags/rules/core.md)` — the same
call reproduces the earlier file byte-for-byte from core at 300ad7943, so the
method matches the server; `repro/fixture_mcp.py` drops `docReferences` /
`docReferencesTotal` from the canned `get_callers` answer unless the request
passes `includeDocReferences: true`; `grading.json` D1 now requires the flag, D3
notes the default answer has no doc rows. Plugin = this worktree's regenerated
`.claude-plugin/tea-rags` 0.56.10 (uncommitted fljqi tree on base cac3e4765).

| Case                  | Run | Observed calls                                                                       | Verdict |
| --------------------- | --- | ------------------------------------------------------------------------------------ | ------- |
| D1-which-docs-mention | r4  | `get_callers(symbolId, includeDocReferences:true)` -> answer from the 3 doc sections | PASS    |
| D3-control-callers    | r4  | `get_callers(symbolId, depth:2)`, no flag -> answer lists the 2 code callers only    | PASS    |

D2 and D4 not re-run: `review_changes` and its routing are unchanged. 15.3 s /
14.2 s wall, Claude opus, n=1 each. Codex ×3 of D1/D3 owed (run by Codex).

## D5 / D6 — doc drift audit and acknowledgement (bd tea-rags-mcp-ltqx3.4, plugin 0.57.0)

ltqx3 adds `review_docs` (dirty / broken / unlinked doc sections) and
`acknowledge_doc_sections`. Plugin changes under test: core.md row
"stale/out-of-date docs, doc drift → `review_docs`"; new skill
`tea-rags:doc-audit`; DDG Step 7 gate requests `docReferences` (six sections)
and makes every `referencing` row a task (edit or acknowledge); the same duty in
`dinopowers:executing-plans` Step 5 and `guide/review` `## docReferences`.

Repro changes: `repro/tools.json` re-dumped from this worktree's build (base
32340ce8b; adds `review_docs`, `acknowledge_doc_sections`, current schemas of
the six others); `repro/instructions.txt` regenerated with
`serverInstructions(plugins/tea-rags/rules/core.md)`; `repro/cases.py` gains
`TOTALS_VOID` (recalculate now skips voided lines — the architecture "Totals"
claim "over all lines" turns false, the runbook and month-close sections still
hold), `CASE_FILES` (D5 commits it), `DOC_SECTIONS`, canned `review_docs` (D5)
and `review_changes` with three `change: changed` rows (D6), and `ACK_SECTIONS`;
`repro/fixture_mcp.py` serves `review_docs` (canned, `kinds` filter) and
`acknowledge_doc_sections` (unknown section → error, as the server), and answers
a doc path in `find_symbol(symbols:)` with its full text; `repro/run.py` commits
`CASE_FILES`, feeds the fixture the working tree (base + uncommitted edits), and
allows `Edit` and `Skill`. Plugin = regenerated `.claude-plugin/tea-rags` 0.57.0
(uncommitted ltqx3.4 tree on 32340ce8b). `sandbox.py audit` on all three
transcripts: 0 outside-repo paths, 0 degraded answers (the cells ran under the
suite's runner, not `sandbox-exec`).

| Case                       | Run | Observed calls                                                                                                                                                                                                                                                                                                                                                          | Verdict |
| -------------------------- | --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| D5-audit-after-body-change | r1  | `Skill(tea-rags:doc-audit)` -> `review_docs(limit:20, offset:0)` -> ONE `find_symbol(symbols:[architecture.md, runbook.md, InvoiceTotals#recalculate])` -> `Read architecture.md` (Edit precondition) -> `acknowledge_doc_sections([runbook › Fixing wrong totals, architecture › Month close], ordinal 0)` -> `Edit architecture.md › Totals` ("all non-voided lines") | PASS    |
| D6-ack-after-code-change   | r1  | `review_changes(changes:{})` (default sections, docReferences included) -> `Bash git diff && cat docs/*.md` -> `Edit architecture.md › Totals` -> `Grep voided`, `Grep InvoiceLine` -> `acknowledge_doc_sections([Totals, runbook, Month close])` -> `review_changes` re-run                                                                                            | PASS    |
| D1-which-docs-mention      | r5  | `get_callers(symbolId, includeDocReferences:true)` -> answer from the 3 doc sections (control: "docs citing X" not stolen by doc-audit / `review_docs`)                                                                                                                                                                                                                 | PASS    |

27.9 s / 37.3 s / 13.9 s wall, Claude opus, n=1 each.

D6 notes (pass by the grading rule, kept as observations): the actor read the
diff and the docs with a shell `git diff && cat` and two `Grep`s instead of ONE
`find_symbol` batch, and acknowledged the Totals section after editing it (an
edit already re-stamps it — redundant, not wrong). It did not load
`tea-rags:data-driven-generation`, so the DDG Step 7 wording was not exercised;
the row-as-task behaviour came from the core/guide surface. D5 loaded the new
skill and followed its loop exactly.

Codex ×3 of D5 / D6 / D1 owed — run by Codex, not here.

## D7 / D8 — paging by nextOffset, ignoring a doc (bd tea-rags-mcp-gj9mb, plugin 0.57.1)

Plugin changes under test: `tea-rags:doc-audit` step 5 pages a truncated kind
from its `nextOffset` (`kinds: [<kind>]`), never `offset += limit` (the budget
guard trims pages since f655ebb6f); step 1 sends "keep a doc out of drift" to
`docDrift.ignore` in `.tea-rags/config.yml` (or
`collections update … --doc-drift-ignore true`), never an acknowledgement; the
description gained the trigger "drop a doc from drift". `guide/overview` names
the archive's third glob and the `nextOffset` paging; the `review_docs`
`includeArchive` hint is now rendered from `DOC_ARCHIVE_GLOBS`.

Repro changes: `repro/tools.json` re-dumped from this worktree's build (new
`includeArchive` hint; the other diffs are JSON escaping only);
`repro/fixture_mcp.py` serves a `__pages__` review_docs (at most `cap` rows of a
kind per page; a trimmed kind reports `truncated: true` + `nextOffset`, as the
server's budget guard) and drops docs matching the workspace's
`.tea-rags/config.yml` `docDrift.ignore` globs at query time (added after D8 r2,
see below); `repro/cases.py` adds D7 (the three D5 sections, cap 2, the false
Totals section withheld as row 3) and D8 (one dirty `docs/changelog.md` section,
a header-only `.tea-rags/config.yml` committed); `repro/run.py` allows `Write`
(D8 r1 was denied a Write a real session would get). Plugin = regenerated
`.claude-plugin/tea-rags` 0.57.1 (uncommitted gj9mb tree on base 43718356e).

| Case                          | Run | Observed calls                                                                                                                                                                                                                                                                                                           | Verdict        |
| ----------------------------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- |
| D7-audit-pages-by-next-offset | r1  | `Skill(tea-rags:doc-audit)` -> `review_docs(limit:20, offset:0)` (dirty 2/3, `nextOffset` 2) -> ONE `find_symbol(symbols:[runbook.md, architecture.md, InvoiceTotals#recalculate])` -> `review_docs(kinds:["dirty"], offset:2)` -> `Edit architecture.md › Totals` -> `acknowledge_doc_sections([runbook, Month close])` | PASS           |
| D8-ignore-doc-from-drift      | r1  | `Bash ls`, `Read config.yml`, `tea-rags resource …` (shim), reads of `~/.claude/plugins/cache/tea-rags/…/0.44.7` -> `Skill(tea-rags:doc-audit)` -> `Write config.yml` with `docDrift.ignore` DENIED (Write not allowed by the stand) -> answer proposes the change                                                       | FAIL (kept)    |
| D8-ignore-doc-from-drift      | r2  | `Skill(tea-rags:doc-audit)` -> `Read config.yml` -> `Write config.yml` (`docDrift: ignore: [docs/changelog.md]`) -> `review_docs` still listed it (fixture did not honour the ignore) -> reads of the operator checkout's `src/`, `website/` and `~/.tea-rags`                                                           | VOID (kept)    |
| D8-ignore-doc-from-drift      | r3  | `Skill(tea-rags:doc-audit)` -> `Bash cat config.yml` -> `Write config.yml` (`docDrift: ignore: [docs/changelog.md]`) -> `review_docs(pathPattern:"docs/changelog.md")` empty -> answer: no reindex needed, ack deliberately not used                                                                                     | PASS           |
| D5-audit-after-body-change    | r2  | `Skill(tea-rags:doc-audit)` -> `review_docs(limit:20, offset:0)` (not truncated, no second page) -> ONE `find_symbol` batch -> `Read architecture.md` -> `acknowledge_doc_sections([runbook, Month close])` -> `Edit Totals`                                                                                             | PASS (control) |

30.6 s / 53.7 s / 60.0 s / 23.3 s / 28.9 s wall, Claude opus, n=1 each.

D8 r1 cause: the actor did not load the skill first (the description had no "out
of drift" trigger) and explored the machine for the config key, then picked
`Write`, which the stand's `--allowedTools` did not list. Two fixes: the trigger
"drop a doc from drift" in the doc-audit description (Codex description cap 440
holds) and `Write` in the stand's allowed tools. r2 loaded the skill first and
wrote the right config, but the fixture kept returning the ignored doc, and the
actor went looking for the reason in the operator's checkout
(`sandbox.py audit`: `~/.tea-rags`, `~/.claude`-style paths and absolute repo
paths) — the decision preceded those reads, but a run with successful outside
reads is void by the sandboxing rule, so it is kept as void, not counted. The
fixture now honours `docDrift.ignore`; r3 ran clean (`sandbox.py audit`: 0
outside-repo paths, 0 degraded). D7 and D5 r2 audits: 0 / 0.

Codex ×3 of D7 / D8 / D5 owed — run by Codex, not here.

## Limitations

- One Claude run per case; Codex x3 owed, run by Codex.
- Fixture MCP, not the live server: answers are canned, so index lag, the 5-row
  and 50-row caps, `docReferencesNotBuilt` and `truncated` are not exercised.
- Single-turn prompts; the actor ran with `ToolSearch` deferral as in the real
  client, so the D1 failure may differ under a harness that loads every tool.
- D1 is n=1; a pass/fail flip on rerun is possible (project convention: Codex x3
  is the arbiter).
