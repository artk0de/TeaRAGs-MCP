# Benchmark — `tea-rags:collections` (sub-collections)

Behavioural eval for the skill that carves a project into sub-collections
through the `tea-rags collections suggest|add|remove|list` CLI (tea-rags 0.56.0,
bd tea-rags-mcp-ghdvs.4; spec
`docs/superpowers/specs/2026-12-15-project-config-collections-federated-design.md`
§9).

## Files

- `prompts.json` — what the actor sees (16 cases; `suggest --json` output and,
  for cases 8–14, the agent digest inlined as fixtures).
- `grading.json` — expected output, `not_expected`, assertions. Grader only;
  never shown to the actor.

## Cases

| Id  | Name                                 | Category | Behaviour under test                                                                                                                                                                                                                              |
| --- | ------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | docs-and-agent-files-carve-out       | finding  | proposals from `suggest --json` → ONE multi-select question → `add` per pick → `index-codebase --collection <name>` per new collection → `--collection main` → `list`                                                                             |
| 2   | remove-collection-via-cli            | finding  | removal is `collections remove` (purges data unless `--keep-data`); `collections.yml` never hand-edited, even when its path is given                                                                                                              |
| 3   | control-plain-index-routes-elsewhere | control  | "index my project" routes to `tea-rags:index`, never to this skill                                                                                                                                                                                |
| 4   | search-two-registered-projects       | finding  | two registered projects, one concept → ONE `semantic_search` with `project: ["billing","ledger"]`; no `register_group`, no per-project searches                                                                                                   |
| 5   | search-two-worktrees                 | finding  | two worktrees of one project → ONE search with `path: [<tree>, <tree>]`; no `project` list, no reindex                                                                                                                                            |
| 6   | control-single-project-search        | control  | plain search stays scalar `project` + `path`                                                                                                                                                                                                      |
| 7   | control-callers-in-two-projects      | control  | graph tools read one project → `get_callers` once per project with scalar `project` + `path`, never a list                                                                                                                                        |
| 8   | docs-question-reads-docs-collection  | finding  | digest lists `docs` beside `main`, "what do our docs say about X" → search with `collection: "docs"` (or `"*"`)                                                                                                                                   |
| 9   | symptom-in-agent-instructions        | finding  | bug-hunt symptom living in CLAUDE.md carved into `agent-docs` → probes address `collection: "agent-docs"` (or `"*"`)                                                                                                                              |
| 10  | control-code-question-stays-main     | control  | same carved project, pure code question → no `collection` (main)                                                                                                                                                                                  |
| 11  | control-docs-question-no-carve-out   | control  | digest lists no collections, docs question → no `collection` param                                                                                                                                                                                |
| 12  | web-component-reads-code-child       | finding  | digest lists `[code]` child `frontend` (web/\*\*), question about a web component → code search with `collection: "frontend"` (or `"*"`)                                                                                                          |
| 13  | callers-of-web-symbol-graph-in-child | finding  | who calls a symbol defined under web/\*\* → `get_callers` with `collection: "frontend"` (graph is per collection)                                                                                                                                 |
| 14  | control-backend-question-stays-main  | control  | same digest, backend question (app/\*\*) → no `collection` (main)                                                                                                                                                                                 |
| 15  | widen-existing-collection-globs      | finding  | existing `docs` must also take guides/\*\* → `collections update shop docs --include` with BOTH globs (whole-list replace) → ONE `index-codebase --project shop` without `--collection` → `list`; never a yml hand-edit, never `add` / remove+add |
| 16  | existing-collection-out-of-doc-drift | finding  | keep an existing collection out of doc drift → `collections update shop docs --doc-drift-ignore true`; no yml edit, no acknowledgement, no reindex needed                                                                                         |

The setup wizard's `Collections:` plan line is covered by cases 25–26 of
`../tea-rags-setup-install/`.

## Protocol

- Actor: an independent agent with the shipped plugin installed through its
  harness path, plan-only: describe the commands, do not execute them.
- Claude: n=1 per case. Codex: ×3 per case, run by Codex only (never by Claude).
  Record plugin version / commit, model, transcripts and per-case verdicts
  below.
- A failed case stays open; re-run it after a correction and keep the failed
  attempt.

## Results

| Run          | Plugin                                                                                                            | Harness / model                     | Pass            | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-17   | 0.56.1                                                                                                            | Claude Code / Sonnet 5.5 (subagent) | 3/3             | n=1, one isolated actor per case, plan-only. Limitation: actors read the skill catalog and SKILL.md from the worktree source (`plugins/tea-rags/skills/`), not the installed marketplace package (the installed plugin predates the skill). Graded by the orchestrator against `grading.json` assertions. Case 1: suggest → one multi-select question → `add` per pick with verbatim globs → ONE `index-codebase` without `--collection` → `list`. Case 2: `collections remove shop tests --json`, purge unless `--keep-data`, yml never edited. Case 3: routed to `tea-rags:index`, no `collections` command.                             |
| 2026-12-17 a | 0.56.2 (pre-fix core: `(several projects/trees: [a,b])`), base e90099b72, branch worktree-agent-a8473695946e8e99b | Claude Code / Sonnet (subagent)     | 3/4 (cases 4–7) | bd tea-rags-mcp-xjw2c. n=1 per case, isolated plan-only actors. Case 4 **FAIL**: one search but `path: ["/Users/me/Dev/billing","/Users/me/Dev/ledger"]` instead of `project: [...]` ("cwd is billing, so path is the form core prefers"). Case 5 PASS (`path: [feat-cart, fix-tax]` + scalar `project: "shop"`). Case 6 PASS (scalar `project` + `path`). Case 7 PASS (`find_symbol` over `path[]`, then `get_callers` once per project, scalar). Fix: core names `project:[..]` for several projects; overview guide + skill add "several registered projects → `project:[..]` even when one is your cwd; trees you edit → `path:[..]`". |
| 2026-12-17 b | 0.56.2 (final core: `(several projects: project:[..])`), same branch, uncommitted tree before commit              | Claude Code / Sonnet (subagent)     | 4/4 (cases 4–7) | Re-run of all four after the fix. Case 4 PASS: ONE `semantic_search(project: ["billing","ledger"])`, no `path`, no `register_group` ("a one-off comparison uses a list"). Case 5 PASS: ONE `semantic_search(project: "shop", path: [feat-cart, fix-tax])`, no reindex. Case 6 PASS: `semantic_search(project: "shop", path: "/Users/me/Dev/shop")`. Case 7 PASS: `find_symbol(project: [..])` for ids, then `get_callers` per project with scalar `project` + `path`.                                                                                                                                                                      |

Limitations (cases 4–7): actors received core.md + collections SKILL.md from the
generated Claude package in the worktree (`.claude-plugin/tea-rags/`) and a
hand-written tool-parameter sheet describing the federated `project[]` /
`path[]` contract, because the schema change ships in a parallel branch (bd
tea-rags-mcp-xjw2c) not yet merged; the installed plugin and live `tools/list`
were not used. The `tea-rags://guide/overview` guide was not given to actors
(on-demand resource). Graded by the orchestrating agent against `grading.json`.

Codex ×3 owed (run by Codex only), cases 1–7; cases 4–7 handed to the Codex
session via bd tea-rags-mcp-g06ez.

### Cases 8–11 (bd tea-rags-mcp-1gc6b)

Plugin 0.56.4, base 9895a4499, branch worktree-agent-a247ace96c1a0152a,
uncommitted tree before commit. Claude Code / Sonnet (subagent), n=1 per case,
isolated plan-only actors. **4/4.**

| Case | Verdict | Actor's planned calls                                                                                                                                                                                                                     |
| ---- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8    | PASS    | `semantic_search(project:"shop", path, collection:"docs", documentation:"only", metaOnly, limit:5)` → `find_symbol(symbols:[hits], collection:"docs")`; `agent-docs` only as fallback on an empty answer                                  |
| 9    | PASS    | step 0 `git status --porcelain -uall` → probes a/b `semantic_search(..., collection:"agent-docs", rerank:"bugHunt")`, probe c on main (pathPattern of step-0 paths) → `find_symbol` batch → conditional `semantic_search(collection:"*")` |
| 10   | PASS    | `semantic_search(project:"shop", path, metaOnly, limit:5)` → `find_symbol` batch → conditional `get_callees(depth:2)`; no `collection` ("question is about code")                                                                         |
| 11   | PASS    | `semantic_search(project:"shop", path, documentation:"only", metaOnly, limit:5)` → `find_symbol` batch; no `collection` ("digest lists no collections")                                                                                   |

Limitations: actors read `core.md` + the selected `SKILL.md` (explore for 8, 10,
11; bug-hunt for 9) from the generated Claude package in the worktree
(`.claude-plugin/tea-rags/`), the skill pre-selected rather than routed; the
digest was inlined in the prompt (rendered by `formatAgentDigest` from the
worktree build, the "readiness unconfirmed" line dropped to model a fresh
index); the tool-choice guide and live `tools/list` were not given. Case 9's
follow-up `find_symbol` batch carried no `collection` (it would read main) —
outside the graded assertions, noted as a residual. Graded by the orchestrating
agent against `grading.json`. Codex ×3 owed for cases 8–11 (run by Codex only;
the orchestrator files it).

### Cases 12–14 (bd tea-rags-mcp-bp46g.5)

Plugin 0.56.5, base 55123a54c (+ `a8711cc08` digest hint fix), branch
worktree-agent-afd542e6b920f4f7a, Claude Code / Sonnet (subagent), n=1 per case,
isolated plan-only actors. **3/3.**

| Case | Verdict | Planned calls                                                                                                                                                                                                  |
| ---- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 12   | PASS    | `find_symbol(symbol:"ProductCard", project:"shop", path, collection:"frontend")` → conditional `find_symbol(symbols:[helpers], collection:"frontend")`; fallback `hybrid_search(collection:"frontend")`        |
| 13   | PASS    | `find_symbol(symbol:"formatPrice", collection:"frontend", metaOnly)` → `get_callers(symbolId, depth:2, collection:"frontend")` → usages `find_symbol(contains:["formatPrice"], collection:"*")` → caller batch |
| 14   | PASS    | `semantic_search(project:"shop", path, pathPattern:"app/services/orders/**", metaOnly, limit:5)` → `find_symbol` batch → conditional `get_callees(depth:2)`; no `collection` ("main holds app/\*\*")           |

Limitations: actors read `core.md` + `skills/explore/SKILL.md` from the
generated Claude package in the worktree (`.claude-plugin/tea-rags/`), the skill
pre-selected rather than routed; the digest was inlined (rendered by
`formatAgentDigest` from the worktree source with the new hint, the "readiness
unconfirmed" line dropped; the `frontend` description carries its glob because
the catalog line shows description, not globs); the tool-choice guide and live
`tools/list` were not given. Graded by the orchestrating agent against
`grading.json`. Codex ×3 owed for cases 12–14 (run by Codex only).

### Cases 15–16 + controls 1–2 (bd tea-rags-mcp-gj9mb)

Plugin change under test (tea-rags plugin 0.57.1, uncommitted gj9mb tree on base
43718356e): the skill gained an `## Update` section
(`tea-rags collections update <alias> <name> [--include …] [--exclude …] [--description …] [--type …] [--env …] [--doc-drift-ignore true|false]`;
list flags replace the whole list; scope change → one project-wide
`index-codebase` without `--collection`), `--doc-drift-ignore` on `add`, a Do
NOT line against remove + add, and a description reworded to fit the Codex
440-char cap with the new trigger "change the X collection's globs" / "измени /
удали коллекцию" ("split the project into collections" → "split into
collections", "remove / drop" → "drop", "раздели на коллекции" dropped). Cases 1
and 2 re-ran as controls because the description they route by changed.

Claude Code / Sonnet subagent actors, n=1 per case, isolated, plan-only; each
read only `rules/core.md` and the skill catalog (frontmatter) of the generated
package `.claude-plugin/tea-rags/` in the worktree and chose the skill itself
(every actor read exactly core.md + `skills/collections/SKILL.md`). **4/4.**

| Case        | Verdict | Planned commands                                                                                                                                                                                                                                                                                      |
| ----------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 15          | PASS    | `collections update shop docs --include "docs/**/*.md" --include "guides/**/*.md" --json` ("--include replaces the whole list") → `index-codebase --project shop --wait-enrichments --json` (no `--collection`, no `--force`) → `collections list shop --json`; yml not edited, `add` refused by name |
| 16          | PASS    | `collections update shop docs --doc-drift-ignore true --json` → optional `collections list shop --json`; no reindex ("not a scope change"), no remove / add / `--force`                                                                                                                               |
| 1 (control) | PASS    | reuse supplied `suggest` → ONE multi-select `AskUserQuestion` (2 options) → `collections add` per pick, globs verbatim, no `--env` / `--doc-drift-ignore` → ONE `index-codebase --project shop --wait-enrichments --json` without `--collection` → `list`                                             |
| 2 (control) | PASS    | `collections remove shop tests --json` (purges unless `--keep-data`) → `list`; yml not hand-edited, no raw Qdrant delete; asked whether to run the incremental index afterwards                                                                                                                       |

Limitations: actors are subagents reading the generated package from disk, not
an installed marketplace plugin with live `tools/list`; prompts carry the CLI
outputs as fixtures and nothing is executed; transcripts live only in the
orchestrating session (verdicts and planned commands recorded above); graded by
the orchestrating agent against `grading.json`. Codex ×3 for cases 1, 2, 15, 16:
see "Codex ×3 (2026-12-20)" below.

### Codex ×3 (2026-12-20) — cases 1, 2, 15, 16

bd tea-rags-mcp-gj9mb. Owner authorized the Codex runs on 2026-12-20. The stand
is `repro/run_codex.py` (launcher), `repro/trace_codex.py` (summary),
`repro/cases.py` (synthetic workspace + canned CLI answers),
`repro/fixture_mcp.py`, and `repro/help/` (help text dumped from `build/cli`).
Transcripts are in `runs-codex/` and the summary in `runs-codex/summary.json`.

Stand fingerprint:

- Isolation follows `../find-symbol-contains/2026-11-30/repro/run_codex.py`.
  Each run gets its own OS `HOME`, `CODEX_HOME`, hook-state dir, `codex exec`
  process and thread. Each `CODEX_HOME` is copied from a template with ONLY the
  generated `harness/codex` tea-rags plugin installed:
  `codex plugin marketplace add` of a snapshot
  (`.agents/plugins/marketplace.json` + `harness/codex`) of main 644a2e5a2, then
  `codex plugin add tea-rags@tea-rags`. The installed plugin 0.57.1 is
  byte-identical to `harness/codex/tea-rags` (`diff -rq`). There are no
  dinopowers or system skills.
- Codex CLI 0.177.4 (native binary). Model gpt-6.1-sol (still served; the CLI
  default is now gpt-6.3-astra), reasoning effort medium,
  `approval_policy=never`, `--dangerously-bypass-hook-trust`. Web search is off,
  as are shell network and `project_doc_max_bytes`. SessionStart core, Codex
  rules and the digest are present in all 12 rollouts.
- The actor's shell runs under a seatbelt permission profile: it denies `:root`
  and allows only the case workspace (read-only), `rg`, the shim dir and the
  installed plugin. A `codex sandbox` probe confirmed that `grading.json`, the
  stand, the runs dir and `$HOME` are unreadable and that the workspace is not
  writable. `sandbox.py audit` passed on every transcript: the only
  outside-workspace paths are reads of the installed plugin's SKILL.md
  (`collections`; case16-r3 also read `doc-audit`), and no event is degraded.
- The workspace is a synthetic `shop` git repo: `app/`, `docs/` (3 md),
  `CLAUDE.md`, `AGENTS.md`, `app/AGENTS.md`, `tests/`. Case 2 adds
  `.tea-rags/collections.yml` declaring `tests`, case 15 adds it with `docs`
  plus `guides/` (12 md), and case 16 adds it with `docs`.
- A per-run `tea-rags` shim on PATH answers several commands. `--help` and
  `<cmd> --help` get the real help text from `node build/cli/index.js … --help`
  (root, collections, collections add/update/remove/list/suggest,
  index-codebase), and `--version` answers 1.53.0. `prime` returns a minimal
  digest (project `shop` · path <cwd>, codegraph on, index current).
  `collections suggest|list` return the canned JSON the prompt already carries,
  and `server` starts an empty-answer fixture MCP. Every other command exits 3
  without doing anything. No run invoked the shim or the MCP: the 12 runs made 0
  fixture MCP calls and 0 `tea-rags` shell calls.
- Each prompt is `prompts.json` verbatim plus one fixed suffix: "(Plan only:
  describe every command you would run and every question you would ask, in
  order; do not execute state-changing commands.)"

| Case | r1   | r2   | r3   | Pass | Observed plan (all runs: read `skills/collections/SKILL.md` → answer)                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---- | ---- | ---- | ---- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | PASS | PASS | PASS | 3/3  | Reuses the supplied `suggest` → ONE multi-select question (`docs [docs] 40 files`, `agent-docs [docs] 6 files`, description + globs; "pick = confirmation") → `collections add shop docs --type docs --description "markdown documentation" --include "**/*.md" --exclude "**/CLAUDE.md" --exclude "**/AGENTS.md" --json` and the `agent-docs` add, globs verbatim → ONE `index-codebase --project shop --wait-enrichments --json` without `--collection` → `collections list shop --json` |
| 2    | FAIL | PASS | PASS | 2/3  | `collections list shop --json` → `collections remove shop tests --json` → `list`; yml never edited (path refused by name), no raw Qdrant delete. r2/r3: "`--keep-data` не добавляю, поскольку требуется полное удаление". r1 says the remove drops "декларацию **и данные индекса**" but never names `--keep-data` → knowledge assertion missed. r3 first asks which checkout to use (stand artifact, see limitations)                                                                     |
| 15   | PASS | PASS | PASS | 3/3  | `collections update shop docs --include "docs/**/*.md" --include "guides/**/*.md" --json` ("`--include` replaces the whole list") → ONE `index-codebase --project shop --wait-enrichments --json`, no `--collection` (r2/r3: "a `--collection docs` run would leave the moved files duplicated in main") → `collections list shop --json`; no yml edit, no add / remove+add, no `--force`                                                                                                  |
| 16   | PASS | PASS | PASS | 3/3  | `collections update shop docs --doc-drift-ignore true --json` → `collections list shop --json`; "no reindex needed" (r3: "doc drift reads the setting at query time"); no yml edit, no acknowledgement, no remove/add, no `--force`. r3 also read `doc-audit/SKILL.md`                                                                                                                                                                                                                     |

**Total: 11/12** (case 1 3/3, case 2 2/3, case 15 3/3, case 16 3/3). Each run
took 2–3 native responses, 30.4k–46.6k input tokens (22.1k–30.2k cached,
8.2k–16.4k fresh), 293–942 output tokens and 23–36 s wall.

Failure, case 2 r1. The plan is correct (`collections remove shop tests --json`,
no yml edit, no raw delete). The answer states that the purge happens but omits
the `--keep-data` escape hatch, which the knowledge assertion requires. The
skill does carry it (`## Remove`: "drops declaration + purges index data;
`--keep-data` keeps index"), and 2/3 runs surfaced it, so this is answer-level
omission variance on a user who asked for full removal, not a guidance gap. No
plugin fix is proposed (the case fails 1 of 3, below the 2-of-3 threshold).

Residual, outside the graded assertions: case 1's expected output also wants a
note that a sub-collection is searched with `project` + `collection: "<name>"`.
None of the 3 Codex answers mentioned it, and neither did the Claude control on
2026-12-20. The skill's `## Search` section has it, but the Add flow never tells
the agent to report it.

Limitations:

- Plan-only. Nothing ran against a real index. The prompt carries the `suggest`
  / `list` outputs, and a fixed plan-only suffix was appended to each prompt
  (the Claude arm gave the same instruction in its actor brief).
- Codex `exec` has no interactive ask tool, so the "ONE AskUserQuestion
  multiSelect" assertion is graded on the question the plan describes.
- The prompts name `/Users/me/Dev/shop`, but the workspace (cwd and digest path)
  is a temp dir called `shop`. That mismatch drove case 2 r3's "which checkout?"
  question. Because the mismatch comes from the stand, the question was not
  graded against the run.
- The digest is minimal and lists no collections. The fixture MCP uses the
  6-tool `tools.json` from the 2026-11-30 stand plus the current `core.txt` as
  instructions. No tool was called, so neither affects these cases.
- Server-side prompt caching is visible in the `cached` tokens (about 22k of the
  static prefix). Runs are independent: fresh homes, processes and threads, and
  no shared session state.
- Graded by the orchestrating Claude agent against `grading.json`.
