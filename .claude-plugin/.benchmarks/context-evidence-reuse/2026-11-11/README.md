# Context evidence reuse — GWX Integration, 2026-11-11

The user reported indiscriminate semantic searches and repeated reads. The
requested change is in TeaRAGs skills and plugin policy, not TaxDome code.

## Incident provenance

Confirmed Codex thread: `GWX Integration`,
`01a1a207-f9dd-7203-99f6-93a61a1dc0e6`, cwd `/Users/artk0re/Dev/Job/taxdome`.
Initial session timestamp: `2026-11-03T15:29:54.433Z`. First human prompt begins
“установи sdd kit к себе в харнесс из проекта” and requires TeaRAGs,
data-driven-generation and Revizorro. Source:
`/Users/artk0re/.codex/sessions/2026/11/03/rollout-2026-11-03T18-29-54-01a1a207-f9dd-7203-99f6-93a61a1dc0e6.jsonl:1`,
`:16`. Its measured snapshot contained 39,055 records / 130,251,090 bytes; the
source is an active, append-only conversation and can grow after analysis.

Rejected title matches: `Создай дизайн бакета GruntWorx`
(`01a1ac6d-0090-7d32-a815-848bb01e328f`) and
`Уточнить тип авторизации GruntWorx` (`01a1c623-52a1-7883-8616-aeceadabb484`):
separate design/terminology threads, not the active implementation. The verified
thread name uses GWX, which is why searching only for “GruntWorx” in thread
titles missed it.

## Observations, with record coordinates

All record coordinates below refer to that same absolute transcript path.

- `:38276`, `:38286`, `:38296`: the same upload-template query runs three times,
  relaxing battleTested to production and then widening its directory. This
  matches extract-project-patterns' prescribed locality cascade. Repeated
  wording alone does not prove these three calls were all unnecessary.
- `:38892`: review of explicitly named client-registration files runs
  semantic_search with blastRadius. The old receiving-code-review skill
  explicitly required this tool and rejected targeted find_symbol/get_callers as
  replacements, even when targets were already known.
- `:38975`: tests-at-risk runs another semantic query for client-registration
  scenarios. The old tests-as-context recipe required a lookup rather than
  checking whether relevant specs/setup were already held.
- `:34923`, `:38112`: executing-plans is opened again; `:34923`, `:38199`:
  data-driven-generation is opened again. A compaction occurs at `:38040`. Its
  internal summary is encrypted, so this analysis cannot prove that every
  previously fetched instruction/body remained visible after that compaction.
  The fix therefore distinguishes retained text from genuinely missing text.
- Within one uncompacted window, `:36712` fetches connection service bodies;
  `:37234` fetches criticalPath metadata for the same symbols. These are
  different evidence requests, not duplicate body reads. The policy must keep
  this distinction instead of banning every repeated locator.

## Cause and change

Core reuse policy conflicted with specific skills' unconditional “first call
must be semantic_search” rules. Workflow handoffs also failed to distinguish a
chosen, qualified template from a request to discover one. Other instructions
required opening references in the current turn and treated global pendingFiles
as invalidating current source evidence.

Core and CHAINING now put an evidence handoff before tool choice. The executor
and review skills fetch missing signals for named targets with find_symbol;
callers use graph tools. DDG, template extraction and test recipes consume held
references first. A bounded brainstorm uses known targets; broad area research
retains its risk scans. Editing a known skill reuses its structure. Missing or
edited source still requires a read; unknown behavior still requires discovery.

Source versions: tea-rags **0.55.14**, dinopowers **0.25.4**. All four harness
packages and generated agent context were regenerated. No runtime installation,
release, commit or push is part of this change.

## Behavioral method and limitations

`cases.json` contains neutral prompts and synthetic evidence; `grading.json` is
controller-only. `run.py` launches a fresh native Codex process per case, with
read-only sandboxing and an MCP fixture that records actual tool calls. The
actor receives generated Codex skill text and actual output from the shipped
SessionStart core/context hooks and UserPromptSubmit routing hook. It does not
receive grading or previous answers. The fixture deliberately returns
unavailable evidence; the cases test evidence selection and stopping, not a
fabricated successful implementation.

CLI: **codex-cli 0.167.0**. One run per case/variant, no explicit model
override; the native runtime default model is used. Its exact resolved
model/effort is not exposed in these ephemeral JSON event streams and is
**unverified**. No claim about a particular model or statistical reliability is
made.

This is hook-output replay plus native tool use, not a live plugin-installation
or TaxDome-backend test. It does not prove long-conversation retention or
quantify tokens/time saved in the original session. Other harnesses have
generator tests, not independent behavioral model runs. Tool results, final
answers, source fingerprints, invocation and injection evidence are retained
under `evidence/`.

Original infrastructure attempts are retained separately and excluded from
behavioral scoring: sandbox initialization failure; missing readOnly MCP
annotations; and a preliminary replay that omitted the core hook. Corrections
used new output directories and never overwrote failed attempts.

## Validation

Baseline behavior is reproduced on HEAD: known-task-signals uses semantic_search
and selected-template uses find_similar even though the selected qualified
reference is supplied. Both fail the new contract. Final results are in
`evidence/final/results.json`; inspect actual tool calls and final answers, not
merely the runner's verdicts.

Final native replay: **9/9 PASS**, including both controls. Manual inspection of
all nine final answers confirmed the requested stopping behavior and that
zero-call cases actually reused supplied evidence rather than refusing work.
Baseline: **0/2 PASS** on the two reproduced regressions. The original
resume-known-body control already passed and is not claimed as a new gain.

Generator/resource tests: 160 passed on the first five-file run; three Codex
hook-budget failures were corrected by shortening core. The affected three
budget tests then passed (71 unrelated Codex tests skipped in that rerun). Shell
checks passed: context budgets 42, skill sizes 17, resource references 27,
search-tool dialect 6. `git diff --check` passed.

TeaRAGs review_changes examined the nine policy/skill files: no introduced
architecture findings, but naming/architecture/norms are not judged for Markdown
(`noCodegraphLanguage`); cohesion has no data. This is not an architecture pass.
History-only cochange suggestions were inspected: decision-tree is a guide
index; pagination describes result pagination, not evidence handoffs;
systematic-debugging already has retained-suspect and known-symbol routes. Their
generated mirrors need no change. Cursor writing-plans is a separate planning
workflow; common reuse precedence is supplied through the changed core and
CHAINING rather than a hand-edit of that generated file.

Unrelated pre-existing work in README.md, .tool-versions,
src/core/domains/language/capability/readme.ts and TeaRAGs.code-workspace was
preserved. No GitLab or GitHub delivery was requested or performed.

## Reproduction

Run from the repository, with a new output directory each time:

```sh
/opt/homebrew/bin/python3 .claude-plugin/.benchmarks/context-evidence-reuse/2026-11-11/run.py --variant before --out /private/tmp/tea-rags-reuse-before --cases known-task-signals,selected-template
/opt/homebrew/bin/python3 .claude-plugin/.benchmarks/context-evidence-reuse/2026-11-11/run.py --variant after --out /private/tmp/tea-rags-reuse-after
```

Native app-server initialization requires permission to run outside a nested
filesystem sandbox on this host. Actor tool access itself remains read-only.
