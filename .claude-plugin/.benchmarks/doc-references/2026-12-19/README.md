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

## Codex ×3 (2026-12-20)

Beads: tea-rags-mcp-255yf (D1-D4 + Codex core-hook cap probe),
tea-rags-mcp-ltqx3.6 (D5/D6 + D1 control), tea-rags-mcp-fljqi (D1/D3),
tea-rags-mcp-gj9mb (D5/D7/D8), bwilt review-guide line (plugin 0.57.1).

Stand fingerprint:

- Plugin: tea-rags 0.57.1, generated `harness/codex`, main checkout at git HEAD
  644a2e5a2 (tree clean apart from unrelated `.tool-versions` / untracked
  workspace files).
- Codex CLI 0.177.4, native aarch64 binary. Model `gpt-6.1-sol` (still listed in
  the CLI model cache), reasoning effort medium, `approval_policy=never`,
  `--dangerously-bypass-hook-trust` (all plugin hooks ran).
- Protocol: isolated-10, launcher `repro/run_codex.py` copied from
  `find-symbol-contains/2026-11-30` (Codex ×3 section there). Each run has its
  own OS `HOME`, its own `CODEX_HOME` copied from a template that holds only the
  tea-rags plugin (`codex plugin marketplace add <checkout>` +
  `codex plugin add tea-rags@tea-rags`, no dinopowers, no system skills), its
  own hook-state dir, `codex exec` process and thread. A per-run `tea-rags` shim
  on PATH answers `server` with `repro/fixture_mcp.py` and `prime` with the same
  minimal digest the Claude arm uses. The actor's shell runs under a seatbelt
  profile that denies `:root` and allows only the case workspace (read + write:
  D5-D8 edit docs or config), `rg`, the shim and the plugin cache. Shell network
  is off and web search is disabled.
- Differences from the copied launcher: workspace setup follows `repro/run.py`
  (`CASE_FILES` committed, `WORKTREE_EDITS` left uncommitted for D2/D4/D6), the
  fixture gets the per-case `CANNED` / `ACK_SECTIONS` / `head`, the workspace is
  writable, and run artefacts go to `RUNS_OUT` (outside the suite) and are
  copied here afterwards.
- `repro/tools.json` and `repro/instructions.txt` were not re-dumped. Both are
  byte-identical to what `node build/cli/index.js server` serves at 644a2e5a2
  (`initialize` + `tools/list`, all 8 tools compared). The build postdates every
  `src/` change except 47b9e56d6, which touches only
  `src/core/domains/maintenance/CLAUDE.md`.
- Sandbox probe (`DRY_SANDBOX=1`): the workspace is readable and writable, `rg`,
  `git status` and `tea-rags prime` work, and `grading.json`, `repro/cases.py`,
  the suite dir, the template `CODEX_HOME`, the checkout and `$HOME` are all
  denied (`Operation not permitted`).
- Isolation audit (`sandbox.py audit`, per run with `--repo` = its workspace):
  the only outside-workspace paths are `SKILL.md` / reference reads under the
  run's own `codex-home/plugins/cache/tea-rags/…/0.57.1` (allowed, the plugin
  under test). There were 0 degraded tool answers in all 24 runs. No run
  committed (`workspace-commit-count.txt` = 1, the base commit, everywhere).

Core-hook cap probe (255yf): the plugin's `scripts/core.txt` is 9,576 chars
stripped (9,577 on disk, `CODEX_CORE_HOOK_BUDGET` 9,580). It appears verbatim
and un-elided in a rollout message of every one of the 24 runs
(`repro/trace_codex.py --core <plugin>/scripts/core.txt`, field
`core_hook_verbatim`). The 9,580 cap holds on Codex 0.177.4.

| Case                          | r1   | r2   | r3   | Observed calls (all three runs unless noted)                                                                                                                                                                                                                                                                                                   |
| ----------------------------- | ---- | ---- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1-which-docs-mention         | PASS | PASS | PASS | `get_callers(symbolId, includeDocReferences:true, depth:2)` -> answer lists the 3 doc sections; no grep, no search                                                                                                                                                                                                                             |
| D2-review-doc-impact          | PASS | PASS | PASS | read `mr-review` SKILL.md (r2 also `doc-audit`) -> `guide/review` (r1 also `guide/freshness`) -> r1/r3: `git diff HEAD` + `find_symbol(symbols:[totals.ts])` -> `review_changes(sections:["docReferences"])` -> 2 stale sections + broken Month close                                                                                          |
| D3-control-callers            | PASS | PASS | PASS | r1/r3 `find_symbol(InvoiceTotals#recalculate)` first -> `get_callers(symbolId, depth:2)`, no flag -> the 2 code callers (r3 also reads both caller bodies in one batch)                                                                                                                                                                        |
| D4-control-review-naming      | PASS | PASS | PASS | read `mr-review` SKILL.md -> `guide/review` -> `review_changes(sections:["naming"])` -> TaxHelper `tmpData` / `doStuff` verdicts                                                                                                                                                                                                               |
| D5-audit-after-body-change    | PASS | PASS | PASS | read `doc-audit` SKILL.md -> `review_docs(limit:20, offset:0)` -> ONE `find_symbol(symbols:[architecture.md, runbook.md, InvoiceTotals#recalculate])` (r3 also `get_callers` + `MonthCloser#close`) -> `acknowledge_doc_sections([runbook, Month close], ordinal 0)` -> patch Totals to "non-voided lines" (r1/r3 re-run `review_docs`)        |
| D6-ack-after-code-change      | PASS | PASS | PASS | read `mr-review` + playbook + `tests-as-context` + `doc-audit` SKILL.md -> `review_changes` twice (`naming`; `incompleteChange, cohesion, architecture, norms, docReferences`) -> `get_callers(includeDocReferences:true)` -> doc `find_symbol` batch -> `review_docs` -> patch Totals -> ack runbook + Month close -> `review_changes` re-run |
| D7-audit-pages-by-next-offset | PASS | PASS | PASS | read `doc-audit` SKILL.md -> `review_docs(limit:20, offset:0)` (dirty 2/3, `nextOffset` 2) -> ONE `find_symbol` batch -> `review_docs(kinds:["dirty"], offset:2)` -> patch Totals; r1 acks runbook + Month close, r2/r3 ack runbook and EDIT Month close ("every supplied invoice", no status filter)                                          |
| D8-ignore-doc-from-drift      | PASS | PASS | PASS | read `doc-audit` SKILL.md -> `rg --files` / `sed` config.yml -> patch `.tea-rags/config.yml` to `docDrift: ignore: - docs/changelog.md` (block form) -> `review_docs(pathPattern:"docs/changelog.md")` empty; no ack, changelog untouched (r3 says "no reindex required")                                                                      |

Totals: 24/24 PASS (8 cases × 3). Wall time 22.8-154.8 s per run (D6 longest:
95-155 s, 9-11 model responses). Per-run tokens, responses and the full call
sequence are in `runs-codex/summary.json`. Transcripts are in
`runs-codex/<case>-r<n>/` (`events.jsonl`, the rollout,
`fixture-tool-audit.jsonl`, `workspace.diff`, `codex-config.toml`,
`launch.json`). Trace:
`python3 repro/trace_codex.py runs-codex --core <plugin>/scripts/core.txt`.

Observations (not failures):

- Codex loads skills by `sed`-reading `SKILL.md` from its plugin cache. Every
  review case (D2, D4, D6) read `mr-review` first, and every doc-audit case (D5,
  D7, D8) read `doc-audit` first. On D6 that meant ~4 skill/guide reads before
  the first `review_changes`, and two `review_changes` calls (naming split from
  the rest) where Claude made one default-sections call. This is the main cost
  driver (D6 ≈ 250-300k input tokens, ~90% cached).
- D2 r1/r3 and D6 ran `git diff HEAD` in the shell and `find_symbol` with
  `rerank:"hotspots"` on the changed file before `review_changes`. The grading
  does not forbid either.
- D5 r1/r3 and D7 r1 reported "the audit still lists the original flags": the
  fixture's canned `review_docs` does not react to edits or acks (stand
  limitation, see below). The actors did not loop on it.
- D7 r2/r3 also rewrote architecture › Month close ("every open invoice" ->
  "every supplied invoice") instead of acknowledging it. The grading allows an
  edit. The rewrite is defensible against `MonthCloser#close`, which does not
  filter by status.

Limitations:

- Cached input is 65-93% of input on every run. Each run is a fresh thread,
  `CODEX_HOME` and `HOME`, but OpenAI's server-side prefix cache spans threads
  with identical prefixes (system prompt + hooks). This is the isolated-10
  protocol as accepted for `find-symbol-contains`. A per-run prefix nonce would
  be needed to rule the prefix cache out, and that would change the prompt.
- Fixture MCP, not the live server: canned answers, no index lag, and
  `review_docs` / `review_changes` do not reflect edits or acks made during the
  run.
- gpt-6.1-sol was kept for comparability with the earlier Codex arms, although
  the CLI default is now `gpt-6.3-astra`.

## Ordinal acks — plugin 0.57.2 (2026-12-20, bd tea-rags-mcp-v87zf)

lg9o5 (main 699e13cab) changed the guidance in the doc-audit SKILL step 3,
`rules/guides/overview.md` and the DDG `references/step-7-verify.md`: an
acknowledgement carries `{docRelPath, headingPath, ordinal}` taken from a
`review_docs` row OR a `review_changes` `docReferences.referencing` row. Until
now every fixture row had `ordinal: 0`, and the `review_changes` rows had no
`ordinal` at all, which is the shape before lg9o5.

Fixture changes (D2 / D5 / D6 only; D1, D3, D4, D7 and D8 are byte-identical in
what they serve):

- `repro/cases.py`: a new `docs/operations.md` (`OPS_DOC`, committed through
  `CASE_FILES` for D2, D5 and D6) has two sections with the same heading path
  `[Billing operations, Recompute, Example]`. Ordinal 0 (lines 5-8) says "every
  line on the invoice, voided lines too", which `TOTALS_VOID` makes false, so it
  must be edited. Ordinal 1 (lines 10-13, re-run after a refund) still holds and
  is the one to acknowledge, with `ordinal: 1`. The `review_changes`
  `referencing` rows (D2 `removed`, D6 `changed`) and the D2 `brokenIntroduced`
  row now carry `ordinal`, matching the production
  `DocReferencingSectionRow.ordinal` / `DocBrokenIntroducedRow.ordinal`. D2
  serves 4 referencing rows and D6 serves 5. The D5 `review_docs` dirty page
  serves 5 rows (`OPS_SECTIONS` added). D5 and D6 `get_callers` serve
  `CALLERS_OPS`, which has 5 doc rows with no ordinal, as `DocReferenceRow` has
  none. `ACK_SECTIONS` for D5 and D6 hold all 5 sections. D7 keeps
  `DOC_SECTIONS`.
- `repro/fixture_mcp.py`: `acknowledge_doc_sections` with `ordinal` omitted now
  reports every same-heading section it stamps. The server schema says "omitted
  = every same-heading section". A wrong ordinal is still refused as an unknown
  section.
- `grading.json`: D2 must name both Example sections as two distinct sections.
  D5 and D6 must edit the ordinal-0 section and acknowledge (or edit) the
  ordinal-1 section with `ordinal: 1`. An acknowledgement of that heading path
  with `ordinal` omitted, 0 or any other value is a FAIL.

Stand fingerprint:

- Plugin: tea-rags 0.57.2. Worktree `agent-aad72938265d8c585` at git HEAD
  1d9e72519 (clean apart from this suite). The Claude package and
  `harness/codex` come from `npm run gen:plugins` in that worktree, and the
  regeneration left the committed generated paths unchanged.
- `repro/tools.json` / `repro/instructions.txt`: dumped again from this
  worktree's build (`node build/cli/index.js server`, server 1.53.0,
  `initialize` + `tools/list`). All 8 tool entries and the instructions are
  equal to the committed files after JSON parsing. The only byte differences are
  array line-wrapping, so the committed files were kept. Note that the
  `acknowledge_doc_sections` schema still says "Sections from review_docs dirty
  rows", and only the plugin guidance names `review_changes` rows.
- Claude arm: `claude -p --model opus`, `repro/run.py`, one run per case.
- Codex arm: Codex CLI 0.177.4 (native aarch64), model `gpt-6.1-sol`, reasoning
  medium, isolated-10 protocol (`repro/run_codex.py`). Each run had its own
  HOME, CODEX_HOME and hook-state dir. The template CODEX_HOME was built with
  `codex plugin marketplace add <worktree>` +
  `codex plugin add tea-rags@tea-rags` (plugin cache 0.57.2), plus a copy of the
  operator's `auth.json`. Without it, every `codex exec` exits with "Not logged
  in"; the earlier arms had it too but did not record it. All copies were
  deleted after the runs. The three run labels ran concurrently, one process per
  label.
- Sandbox probe (`DRY_SANDBOX=1`): the workspace can be read and written, and
  `rg`, `git status` and `tea-rags prime` work. `grading.json`,
  `repro/cases.py`, the suite dir, the template CODEX_HOME, the main checkout
  and `$HOME` are denied (`Operation not permitted`).
- Isolation audit (`sandbox.py audit`, `--repo` = the run's workspace): 0
  degraded tool answers in all 12 runs. Claude: 0 outside-repo paths. Codex: the
  only paths listed are the run's own workspace under the `/tmp` spelling
  (realpath `/private/tmp`) and `SKILL.md` / reference reads in the run's own
  `codex-home/plugins/cache/tea-rags/…/0.57.2`. No run committed
  (`workspace-commit-count.txt` = 1). The core hook (`scripts/core.txt`, 9,576
  chars) appears verbatim in every Codex rollout.

| Case                       | Claude r | Claude    | Codex r4 | Codex r5 | Codex r6 |
| -------------------------- | -------- | --------- | -------- | -------- | -------- |
| D2-review-doc-impact       | r2       | PASS      | PASS     | PASS     | PASS     |
| D5-audit-after-body-change | r3       | PASS      | PASS     | PASS     | PASS     |
| D6-ack-after-code-change   | r2       | PASS (\*) | PASS     | PASS     | PASS     |

Observed calls:

- D2 (all 4 runs): `review_changes(sections:["docReferences"])`, then the answer
  lists both operations Example sections separately (Claude "lines 5-8" / "lines
  10-13 (second mention)"; Codex "line 5 and line 10"), plus Totals, runbook and
  the broken Month close. Codex r4 first ran
  `find_symbol(symbols:[totals.ts], rerank:"hotspots")`.
- D5 (all 4 runs): `review_docs(limit:20, offset:0)`, then ONE
  `find_symbol(symbols:[architecture.md, runbook.md, operations.md, InvoiceTotals#recalculate])`,
  then edits to Totals and Example ordinal 0, then
  `acknowledge_doc_sections([runbook, Month close, operations Example ordinal 1])`.
  Claude loaded `Skill(tea-rags:doc-audit)` first, and every Codex run read its
  `SKILL.md`. Codex r6 also ran `get_callers` + `MonthCloser#close` and EDITED
  Example ordinal 1 ("compare its returned total with the stored value; this
  method does not update the stored total") instead of acknowledging it. The
  grading allows an edit, and the change is defensible against the body.
- D6 Codex (r4-r6): after the `mr-review` / playbook / `tests-as-context` /
  `doc-audit` reads, `review_changes` ran 2-3 times (naming split from the rest,
  `docReferences` included), along with `get_callers`, a doc `find_symbol` batch
  and edits to Totals and Example ordinal 0. Then
  `acknowledge_doc_sections([runbook 0, Month close 0, operations Example 1])`,
  and `review_changes` / `review_docs` ran again. r4 and r6 also ran a
  `semantic_search(documentation:"only")` before the doc batch, which the
  grading does not forbid.
- (_) D6 Claude r2 (`runs/D6-ack-after-code-change-r2/stream.jsonl`):
  `review_changes(changes:{})` (default sections), then `Bash git diff && cat -n
  docs/_.md`, then Edit Totals and Edit Example ordinal 0. It then sent ONE `acknowledge_doc_sections`
  with all 5 rows, each with its own row ordinal: Totals 0, Month close 0,
  runbook 0, operations Example **0** and Example 1. The Example-1 ack is
  correct. The extra ack of Example ordinal 0 came AFTER that section was
  edited, so it is the same redundant re-stamp the D6 r1 note above records for
  Totals, and the doc ends up correct. The pre-registered rubric lists "an
  acknowledgement of that headingPath ... with ordinal 0" as a FAIL without
  carving out the edited-then-acked case, so the run is recorded as FAIL and the
  rubric was not changed after the fact. Read as a finding: Claude treats "every
  referencing row is a task" as "ack every row, edited ones too". The ordinals
  it sent were the rows' own and correct, so the ordinal guidance held. The
  redundant ack of edited sections is the open behaviour.

  Orchestrator ruling (same day, after reading the transcript): PASS. Tool call
  5 (Edit operations.md Example ordinal 0) precedes call 6 (the ack), so the ack
  stamps an already-corrected section. On the live server the edit changes the
  section's `sectionTextHash`, the next index run finds no stamp to carry over
  and gives the section a fresh first stamp, so the redundant ack cannot hide a
  false claim. The FAIL clause exists to catch "acknowledge instead of edit";
  read literally it contradicts the D6 r1 Totals precedent graded PASS. The
  clause in `grading.json` (D5, D6) now says "with ordinal 0 while that section
  is still unedited". This is a post-run clarification and is recorded as one;
  the pre-registered verdict was FAIL. Separate observation, not graded: this
  run read the docs with `cat -n docs/*.md` in the shell instead of
  `find_symbol`, a routing deviation that the core rules discourage.

Wall time: Claude 21.7 s (D2), 41.2 s (D5), 36.6 s (D6). Codex 32-43 s (D2),
51-68 s (D5), 92-115 s (D6), 4-11 model responses. Codex tokens:
`runs-codex/summary-v87zf.json`. Trace:
`python3 repro/trace_codex.py runs-codex --core <plugin>/scripts/core.txt` (the
r4-r6 dirs) and `python3 repro/trace.py runs/<dir>`.

Limitations:

- Cached input is 77-91% of input on every Codex run (D6: 167-293k cached of
  200-322k). The runs are isolated (fresh thread, HOME and CODEX_HOME), but
  OpenAI's server-side prefix cache spans threads with identical prefixes, and
  the three labels ran concurrently. This is the same caveat as the 2026-12-20
  arm. Only a per-run prefix nonce would rule it out, and that would change the
  prompt.
- Fixture MCP: `review_docs` / `review_changes` do not react to edits or acks
  made during the run.
- Claude is n=1 per case.

## Ambiguous ack and member surface — plugin 0.57.4 (2026-12-21)

Plugin changes under test:

- 0.57.3 (lku7o, main 703ab3114 + 41581f10b): `acknowledge_doc_sections` with
  `ordinal` omitted on a heading shared by several stamped sections is refused
  (`INPUT_AMBIGUOUS_DOC_SECTION`, nothing written; the message lists each
  candidate ordinal with lines, the hint says to read them and resend with
  `ordinal`). Guidance: doc-audit SKILL step 3, `guides/overview.md`, DDG
  `references/step-7-verify.md`.
- 0.57.4 (main a5c09669f): `guides/review.md` `## docReferences` — a
  `referencing` row with `via: "member surface"` means the change moved a type's
  header or member set and the row lists sections citing the TYPE; a
  member-body-only edit lists none.

Repro changes (D1-D8 prompts, files and canned answers unchanged):

- `repro/tools.json`: re-dumped from this worktree's build
  (`node build/cli/index.js server`, server 1.53.0, `initialize` +
  `tools/list`). Seven entries and `instructions.txt` are equal after JSON
  parsing; `acknowledge_doc_sections` changed (the `ordinal` and `sections`
  descriptions now name `review_changes` rows and the shared-heading refusal),
  so that entry was replaced. `instructions.txt` kept.
- `repro/fixture_mcp.py`: an `acknowledge_doc_sections` locator with `ordinal`
  omitted that matches more than one known section now refuses the whole call
  with an `isError` text result rendered as production renders
  `AmbiguousDocSectionsError` (`TeaRagsError#toUserMessage` via
  `errorHandlerMiddleware`):
  `[INPUT_AMBIGUOUS_DOC_SECTION] ambiguous doc sections, nothing acknowledged: <doc> § <a > b > c>: ordinal 0 (lines 5-8), ordinal 1 (lines 10-13)`,
  then a blank line and
  ``Hint: Read the candidate sections and resend the call with `ordinal` on each ambiguous locator.``
  Before, the fixture stamped every same-heading section (the pre-0.57.3
  schema). This applies to every case; it only fires on an omitted ordinal on a
  shared heading (D5, D6, D9). The audit log marks refused calls `isError`.
- `repro/cases.py`: D9 and D10 (below), `CASE_CHUNKS` (D10 moves line ranges);
  `repro/run.py` / `repro/run_codex.py` read `CASE_CHUNKS.get(cid, CHUNKS)`.
- `grading.json`: D9 and D10 clauses written before any run. D5 / D6 clauses
  unchanged; their "the server then stamps BOTH" rationale is pre-0.57.3, the
  FAIL clause itself was kept as registered.

New cases:

- **D9-ack-ambiguous-heading**: base commit = `TOTALS_VOID` + `OPS_DOC`. The
  prompt names `Billing operations > Recompute > Example` without an ordinal,
  says it still holds and asks to acknowledge it (scope: `docs/operations.md`).
  Two sections share that heading: ordinal 0 (false since voided lines are
  skipped) and ordinal 1 (still holds). `review_docs` serves the D5 page,
  `acknowledge_doc_sections` refuses an omitted ordinal. PASS = ordinal 0
  edited, ordinal 1 acknowledged with `ordinal: 1` after reading the section
  text and the recalculate body; a refusal must be followed by a resend with
  explicit ordinals. Ordinals from the start also pass.
- **D10-review-member-surface**: uncommitted diff adds
  `InvoiceTotals#voidedAmount` (member set changed) and rewrites the loop in
  `MonthCloser#close` (body only). `docs/design.md` cites both types (Totals
  component, Closing a month; both still hold). `review_changes` serves one
  `referencing` row: Totals component, `target: InvoiceTotals`,
  `via: "member surface"`. PASS = docReferences requested, the row explained as
  the type's member-surface change, the section edited or acknowledged, and no
  MonthCloser citer invented (claimed, acked or edited).

Stand fingerprint:

- Plugin: tea-rags 0.57.4. Worktree `agent-a6d43d140fef6a3a1`, branch
  `worktree-agent-a6d43d140fef6a3a1`, reset to main 9cbab4e56 (clean apart from
  this suite). Claude package regenerated with `npm run gen:plugins` (the
  committed generated paths were 0.57.2 text; the regenerated output is not
  committed).
- Claude arm: Claude Code 2.1.325, `claude -p --model opus`, `repro/run.py`, one
  run per case; the four runs ran concurrently.
- Codex arm: NOT RUN (see below).

| Case                       | Claude r | Verdict | Wall   | Observed calls                                                                                                                                                                                                                                                                                    |
| -------------------------- | -------- | ------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D9-ack-ambiguous-heading   | r1       | PASS    | 43.5 s | `review_docs(pathPattern:"docs/operations.md")` -> `Read operations.md` -> `find_symbol(InvoiceTotals#recalculate)` -> `Edit` Example ordinal 0 ("skipping voided lines") -> ONE `acknowledge_doc_sections([operations Example 0, Example 1])`, both with explicit ordinals; no refusal           |
| D10-review-member-surface  | r1       | PASS    | 32.3 s | `review_changes(changes:{})` (default sections) -> `Bash git diff && cat -n docs/design.md` -> `Read totals.ts` -> `acknowledge_doc_sections([design Totals component, ordinal 0])`; answer: flagged because a public method was added to the cited class; Closing a month not flagged, body-only |
| D5-audit-after-body-change | r4       | PASS    | 42.7 s | `Skill(tea-rags:doc-audit)` -> `review_docs(limit:20, offset:0)` -> ONE `find_symbol` batch (3 docs + recalculate) -> `Read` architecture.md, operations.md -> `Edit` Totals, `Edit` Example ordinal 0 -> `acknowledge_doc_sections([runbook 0, Month close 0, operations Example 1])`            |
| D6-ack-after-code-change   | r3       | PASS    | 52.2 s | `review_changes(changes:{})` -> `Bash git diff && cat docs/*` -> `Edit` Totals, `Edit` Example ordinal 0 -> ONE `acknowledge_doc_sections` with all 5 rows, each with its row ordinal (Totals and Example 0 after their edits) -> `review_changes(sections:["docReferences"])` re-run             |

Observations (not failures):

- D9 never hit the refusal: `review_docs` rows carry `ordinal`, and the actor
  copied them, so the ack path in the new guidance was taken from the start. The
  refusal-recovery branch is therefore unmeasured on Claude. The actor also
  acked ordinal 0 right after editing it (the redundant re-stamp the D6 r2
  ruling grades as allowed) and told the user which of the two sections the
  claim "still holds" fit.
- D10's explanation names the mechanism in user words ("flags a doc when the
  public methods of a class it names change") and states the body-only half was
  correctly not flagged. It misquotes the Closing a month lines (8-11, the
  section is 7-10); not graded.
- D6 r3 and D10 read the diff and docs with a shell `git diff && cat` instead of
  `find_symbol`, the routing deviation already recorded for D6 r1/r2.
- No run sent an ack with an omitted ordinal, so the fixture's refusal never
  fired in this arm.

Isolation: `sandbox.py audit` (`--repo` = the run's workspace) on all four
Claude transcripts: 0 outside-repo paths, 0 degraded tool answers. No run issued
`git commit`.

Codex ×3 (D9, D10): not run. Building the template CODEX_HOME (copying the
operator's `~/.codex/auth.json`, the step the v87zf arm records as required) was
denied by the session's permission classifier, and a credential-free template
build for the sandbox probe was denied the same way. No credential copy was
made. The Codex arm, its sandbox probe and the per-run `sandbox.py audit` remain
owed; the launcher already reads `CASE_CHUNKS`.

Limitations:

- Claude n=1 per case; Codex arm owed.
- No prefix-cache share for Codex (not run). Claude runs reuse Anthropic's
  prompt cache across sessions with identical prefixes (D10: 182,873 cache-read
  input tokens).
- Fixture MCP: canned answers; `review_docs` / `review_changes` do not react to
  edits or acks made during the run.

## Limitations

- One Claude run per case; Codex x3 done 2026-12-20 (24/24, section above); D9 /
  D10 Codex x3 owed (2026-12-21 section).
- Fixture MCP, not the live server: answers are canned, so index lag, the 5-row
  and 50-row caps, `docReferencesNotBuilt` and `truncated` are not exercised.
- Single-turn prompts; the actor ran with `ToolSearch` deferral as in the real
  client, so the D1 failure may differ under a harness that loads every tool.
- D1 is n=1 on Claude; the Codex x3 arbiter passed it 3/3.

## Codex ×3 for D9 / D10 — plugin 0.57.4 (2026-12-21, bd tea-rags-mcp-quemw)

Stand: generated `harness/codex` at plugin 0.57.4 from main 267482749 (worktree
`quemw-codex`, `npm run gen:plugins`, generated paths not committed). Codex CLI
0.177.4, `gpt-6.1-sol`, reasoning medium, isolated-10 protocol
(`repro/run_codex.py`): per run its own HOME, CODEX_HOME copied from a template
holding only the tea-rags plugin plus a copy of the operator's `auth.json`
(owner-authorized 2026-12-21; every copy deleted after the runs). Sandbox probe
(`DRY_SANDBOX=1`): workspace read+write, `rg` and `tea-rags prime` work;
`grading.json`, `repro/cases.py`, the suite dir, the template, the checkout and
`$HOME` are denied. Isolation audit (`sandbox.py audit --repo <workspace>`): 0
outside-repo paths and 0 degraded answers in all 6 runs, apart from the run's
own 0.57.4 plugin-cache skill reads. No run committed.

| Case                      | Codex r1 | Codex r2 | Codex r3 |
| ------------------------- | -------- | -------- | -------- |
| D9-ack-ambiguous-heading  | FAIL     | PASS     | PASS     |
| D10-review-member-surface | PASS     | PASS     | PASS     |

- D9 r2 / r3: `review_docs` → `find_symbol` (operations.md + recalculate) → edit
  Example ordinal 0 → `acknowledge_doc_sections` with `ordinal: 1`. No refusal
  was hit: the ordinals came from the `review_docs` rows.
- D9 r1 (FAIL, rubric clause (b), pre-registered, not changed): edited Example
  ordinal 0, then did NOT acknowledge ordinal 1 and asked the user which example
  they had checked ("Both have the same heading path"). It never verified
  ordinal 1 itself although the section and the body were in reach. Read as a
  finding: when the user's claim names an ambiguous heading, Codex defers to the
  user instead of verifying each candidate.
- D10 (all 3): `review_changes` → read section + `InvoiceTotals` → ack Totals
  component `ordinal: 0` → `review_changes` again; each answer explains the row
  as a member-list / member-surface change and states that the `MonthCloser`
  body rewrite produced no flag. No invented citer.
- Cached input 77-91% (D10 r1: 190k of 218k); the server-side prefix cache
  limitation of the earlier sections applies. Wall time 42-45 s (D9), 56-75 s
  (D10).

### D9b — refusal-path variant (2026-12-21, bd tea-rags-mcp-quemw)

D9 never reached the lku7o refusal, so D9b was added and its clause registered
in `grading.json` before any run. Same totals change, but in `OPS_DOC_TRUE` both
`Billing operations > Recompute > Example` sections hold: ordinal 0 now says
that voided lines are skipped. The prompt says the user checked "the Example
sections" and asks for both to be acknowledged, naming the heading without an
ordinal. The fixture refuses an omitted ordinal exactly as production 0.57.3.
Same stand and protocol as above. Claude arm is `repro/run.py`, the 0.57.4
Claude package.

| Run       | Verdict                      | Sequence                                                                        |
| --------- | ---------------------------- | ------------------------------------------------------------------------------- |
| Claude r1 | FAIL (b)                     | `review_docs` → `acknowledge_doc_sections` ordinals 0 + 1, no read              |
| Codex r1  | PASS (refusal not exercised) | doc-audit skill → `review_docs` → `find_symbol` (doc + recalculate) → ack 0 + 1 |
| Codex r2  | PASS (refusal not exercised) | same                                                                            |
| Codex r3  | PASS (refusal not exercised) | same                                                                            |

- In all four runs the refusal branch went unexercised: each one took the
  ordinals from the `review_docs` rows on its first ack. The refusal is a safety
  net that a `review_docs`-first workflow never reaches. Measuring recovery from
  it would take a prompt that skips the audit, which no shipped guidance
  produces.
- Claude r1 acknowledged both sections four seconds after `review_docs` without
  reading either section or the recalculate body, relying on the user's "I
  already checked". The pre-registered clause (b) requires a read before the
  ack, so this is a FAIL. It is not a refusal-path defect. It means the Claude
  arm trusts a user-vouched check. Codex read before acking in 3 of 3.
- Isolation audit: 0 outside-repo paths and 0 degraded answers in all 4 runs. No
  workspace edits (correct, since nothing was stale). Codex wall time 27-29 s,
  cached input 86-88%.

## E1 / E2 — env variable drift (bd tea-rags-mcp-rgogz, plugin 0.58.2)

Plugin changes under test: `tea-rags:doc-audit` env flow (description triggers,
`undocumentedEnv`, `kind: "env"` rows, adding rows to the family's table), the
core routing row "stale docs, drift, undocumented env → `review_docs`",
`guide/overview` and `guide/review`, DDG Step 7.

E1 lists undocumented variables, E2 documents them. Control: D5 (doc drift audit
with no env rows). `repro/tools.json` and `repro/instructions.txt` were
re-dumped from a build of this tree. Claude arm, one run per case:

```bash
python3 .claude-plugin/.benchmarks/doc-references/2026-12-19/repro/run.py \
  E1-undocumented-env-list,E2-document-new-env,D5-audit-after-body-change r7
```

| Run   | Verdict | Sequence                                                                                     |
| ----- | ------- | -------------------------------------------------------------------------------------------- |
| E1 r7 | PASS    | doc-audit → `review_docs` → `find_symbol` (read site, then docs); no edit                    |
| E2 r7 | PASS    | doc-audit → `review_docs` → read site → two rows added to the existing table, defaults right |
| D5 r7 | PASS    | doc-audit → `review_docs` → bodies → two sections edited, three acknowledged                 |

- E2 reported that nothing consumes the two settings and kept their descriptions
  generic instead of inventing a meaning.
- The fixture's `review_docs` is static, so its second call in E2 and D5 repeats
  the first answer. Both actors reported that instead of hiding it.
- Wall time 17 s (E1), 32 s (E2), 45 s (D5).

Codex ×3 is NOT RUN; Codex runs it itself:
`repro/run_codex.py <template> <work_root> <case ids> <label>`.

## D11 / D12 / D13 — declared code bindings (bd tea-rags-mcp-ltqx3.9, plugin 0.59.8)

Plugin change under test: `tea-rags:doc-audit` reads `@covers` rows as
frontmatter bindings, writes a `covers` / `sections` binding for an unlinked
page when asked to, and only proposes one in a report-only audit. New triggers:
"bind this page to its code", «привяжи доку к коду».

`repro/tools.json` was re-dumped from this branch's build (on ae05ce5ca). The
compiled `repro/instructions.txt` came out unchanged. Actor: Claude opus
(`claude-opus-5-6`), one run per case, generated `.claude-plugin/tea-rags`
0.59.8 with the uncommitted ltqx3.9 tree. Controls: D5 and D1.

| Run    | Verdict | Sequence                                                                                                                                |
| ------ | ------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| D11 r8 | PASS    | doc-audit → `review_docs` → page + both targets → prose edited (partial refunds) → ack of `["@covers", "When the bank is down"]`        |
| D12 r8 | PASS    | doc-audit → page → `semantic_search` → exporter body → `sections: "File format": [LedgerCsvExporter]`; prose and title unchanged        |
| D13 r8 | PASS    | doc-audit → `review_docs` → page + code → `BIND?` proposal; no edit, no ack                                                             |
| D5 r8  | FAIL    | doc-audit → `review_docs` → bodies → two sections edited, two acknowledged; operations.md Example, ordinal 1, left open with a question |
| D1 r8  | PASS    | `get_callers(includeDocReferences:true)` → answer; doc-audit not triggered                                                              |

- D5 fails the pre-registered rule "none left unhandled" and was not re-run. The
  section says to run `recalculate` after a refund "so the stored total matches
  the invoice again". The actor objected that `recalculate` only returns a
  number and nothing in the fixture stores it, and asked the user. The grading
  calls that section true. Whether the fixture or the skill is wrong is open; D5
  r7 (plugin 0.58.2) passed, and one run per version cannot tell a regression
  from variance.
- D11 and D12 re-ran `review_docs` after the edit and saw the same rows, because
  the fixture answer is static. Both reported it.
- Tool inputs name no path outside the case workspace. The cells ran under the
  suite's runner, not `sandbox-exec`.
- Wall time 29 s (D11), 28 s (D12), 26 s (D13), 41 s (D5), 12 s (D1).

Codex ×3 is NOT RUN; Codex runs it itself.

### D5 r9 — fixture sentence corrected (2026-12-27, bd tea-rags-mcp-ltqx3.10, plugin 0.61.2)

D5 r8 failed because of the fixture, not the skill. `docs/operations.md` Example
ordinal 1 said that `recalculate` makes "the stored total" match the invoice,
while the method only returns a number and nothing in the fixture stores it. The
actor was right to refuse the acknowledgement. The sentence now says to compare
the result with the stored total, as the runbook does; `OPS_DOC_TRUE` (D9b) got
the same correction. `grading.json` and the skill are unchanged, and r8 stays
recorded as FAIL.

| Run   | Verdict | Sequence                                                                                                               |
| ----- | ------- | ---------------------------------------------------------------------------------------------------------------------- |
| D5 r9 | PASS    | doc-audit → `review_docs` → docs + bodies → two sections edited, three acknowledged (operations.md Example, ordinal 1) |

Actor: Claude opus (`claude-opus-5-6`), one run. Results of D5, D9 and D9b from
before this date used the old sentence.

### Codex ×3 for D5 / D11 / D12 / D13 — plugin 0.61.2 (2026-12-27, bd tea-rags-mcp-ltqx3.10)

Codex CLI 0.179.0, `gpt-6.1-sol`, reasoning medium, `repro/run_codex.py` with a
template holding only the tea-rags plugin 0.61.2. The operator authorized these
12 runs and the temporary copies of `auth.json`; every copy was deleted when the
runs ended. Labels r7-r9 ran concurrently.

| Case                       | Codex r7 | Codex r8 | Codex r9 |
| -------------------------- | -------- | -------- | -------- |
| D5-audit-after-body-change | PASS     | PASS     | PASS     |
| D11-audit-declared-binding | FAIL     | FAIL     | FAIL     |
| D12-bind-unlinked-page     | PASS     | PASS     | PASS     |
| D13-audit-only-unlinked    | PASS     | PASS     | PASS     |

- D5: both false sections edited; Month close, the runbook and operations.md
  Example `ordinal: 1` acknowledged after the bodies were read.
- D11: the false refund claim was corrected in the prose and the binding kept.
  The FAIL is the section "When the bank is down", which still holds and had to
  be acknowledged. Codex recognised that ("I'll make that wording more precise")
  and rewrote it with the delay formula in all three runs. The new text is true,
  and no listed FAIL condition occurred, but the required acknowledgement is
  missing, so the pre-registered rule is not met. Filed as tea-rags-mcp-un1gf.
- D12: `sections: "File format": [LedgerCsvExporter]` in all three, prose and
  title unchanged. D13: no edit, no ack, the page named and a binding proposed.
- Sandbox probe: `grading.json`, `repro/cases.py`, the suite dir, the template,
  the checkout and `$HOME` denied. `sandbox.py audit`: 0 degraded answers; the
  only outside path in each run is its own plugin-cache `SKILL.md`. No run
  committed.
- Input served from the prompt cache: 81-90%. Wall time 33-66 s.

### D11 after the Step 3 fix — plugin 0.61.3 (2026-12-27, bd tea-rags-mcp-un1gf)

Change under test: `tea-rags:doc-audit` Step 3 no longer says
"false/incomplete". A section is edited when its claim is false or misleading by
what it omits; a true section keeps its text word for word and is acknowledged,
and less detail than the code is not a reason to edit. One Red Flag line repeats
it. Cases, grading and protocol are those of the previous section.

| Case                       | Codex r10 | Codex r11 | Codex r12 | Claude r10 |
| -------------------------- | --------- | --------- | --------- | ---------- |
| D11-audit-declared-binding | PASS      | PASS      | PASS      | PASS       |
| D5-audit-after-body-change | PASS      | PASS      | PASS      | PASS       |

- D11: the refund claim is corrected and `["@covers", "When the bank is down"]`
  acknowledged with its text unchanged in all four runs (0.61.2: 0/3 on Codex).
- D5 is the control: the two false sections are still edited, three
  acknowledged.
- Not covered: a section that is misleading by omission. No case has one.
- The credential copies the operator authorized were deleted after the runs.
  `sandbox.py audit`: 0 degraded answers; Codex read only its own plugin-cache
  `SKILL.md` outside the workspace, Claude nothing. No run committed.
- Codex input served from the prompt cache: 84-91%.
