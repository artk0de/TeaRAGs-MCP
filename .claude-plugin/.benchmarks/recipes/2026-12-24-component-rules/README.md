# Rules obligatory for any change of a component (2026-12-24)

Bead `tea-rags-mcp-hyp8y.11`. Plugins `tea-rags` 0.59.6 and `tea-rags-recipes`
0.4.2 (cases other than R10, R18 and R19 ran on 0.4.0), sources
`plugins/tea-rags` + `plugins/tea-rags-recipes`, fingerprint `0b137b351cb98c2e`
(SHA-256 over the sorted file hashes, first 16 digits).

Question: a new service needs its structure, naming and decomposition rules at
once. Does the agent get all of them, and does it keep them? The criterion was
written first: `repro/CRITERION.md`.

## Lists: is every obligatory rule in the answer

Tuning set, 96 rules and 80 tasks. It served to choose, so it is not evidence.

| Approach                                              | Tasks with every rule listed |
| ----------------------------------------------------- | ---------------------------- |
| the release before                                    | 16 %                         |
| one intent, 15 rows                                   | 36 %                         |
| intent names the component                            | 19 %                         |
| agent writes the circumstance                         | 83 %                         |
| server derives the circumstance, every folder         | 95 %                         |
| the same, `when` in the old style                     | 25 %                         |
| field "always listed" (upper bound, turned down once) | 100 %                        |

Chosen and frozen: the 10 rules nearest to the intent, then up to 12 by the
circumstance the server derives from the path; a rule scores the mean of its
`when` lines.

Held-out set, 128 rules and 80 tasks, scored once with the built code: 18 of 80
before, **80 of 80** after; 17.9 rows on average, p95 21. The first 10 rows are
the same as before, so nothing listed earlier is lost.

## Choice: which listed rules the agent keeps

Twenty tasks, `repro/run_choice.py`. `tune`: the texts were written looking at
these ten; `fresh`: five component tasks and five that no rule governs.

| Client, model                                 | Text   | Obligatory kept, tune | Situation rule kept | Obligatory kept, fresh | False picks, no rule |
| --------------------------------------------- | ------ | --------------------- | ------------------- | ---------------------- | -------------------- |
| Claude Code 2.1.355, sonnet                   | before | 0 of 29               | 5 of 5              | 1 of 27                | 0 of 5               |
| Claude Code 2.1.355, sonnet                   | final  | 23 of 29              | 5 of 5              | 17 of 27               | 0 of 5               |
| Qwen Code 0.30.0, qwen4-35b-a3b-ultra (local) | final  | 19 of 29              | 5 of 5              | 14 of 27               | 0 of 5               |

- Earlier texts on Claude, tune: 12 of 29 (r1), 23 of 29 (r3); fresh 16 of 27.
  `r2-VOID` ran with half-written texts and does not count.
- Every obligatory rule was in the list, so each loss is the agent's choice.
  Most are rules whose event was written narrower than the rule holds. Claude
  and Qwen lose nearly the same ones; Qwen reads a line more literally (1 of 6
  against 4 of 6 on a fix in a store).
- Qwen without the new text was not measured to the end.

## Acceptance: 95 % of the obligatory rules kept

The losses above come from the test rules, not from the search or the hook:
their `when` was written before write-recipe asked for the whole event. "Fixing
access problems in a command handler" stood for a rule that binds every fix, so
an agent fixing double emails turned it down, rightly.

`data3/`: the 35 component rules of `data2/` with `when` written anew by blind
authors from the shipped write-recipe text (`scripts/rewrite_when.py`); they saw
neither tasks nor results. The skill needed no change for that. Lists stay
complete: 80 of 80 tasks, 18.4 rows on average, p95 21. `held` = ten tasks
picked by position before anyone read them, 52 obligatory rules.

| Client | tune     | fresh    | held (acceptance)   | Rules kept beyond the obligatory, held |
| ------ | -------- | -------- | ------------------- | -------------------------------------- |
| Claude | 29 of 29 | 27 of 27 | **50 of 52 (96 %)** | 13                                     |
| Qwen   | not run  | not run  | 44 of 52 (85 %)     | 10                                     |

- Claude lost "authorize the actor" on a handler started by a schedule, which is
  arguable, and one rule out of six with the same line as the other five.
- Qwen saw only 46 of the 52: on one task it passed the folder as `path` and a
  bare file name as `relativePath`. The server read the name from the root of
  the tree and answered that no rule covers it. Of the 46 it kept 44 (96 %). The
  server now counts such a name from the folder; the repeat on Qwen with the
  repaired server follows separately.
- Price: rules whose owner left an event out are kept too when another line
  sounds near it, mostly on removals and renames.

The audit skill did not see narrowed events; it does now (0.4.2, cases R18 and
R19). Old recipes keep their losses until they pass that audit.

## Cases of `../evals.json`

| Case                             | Claude, sonnet | Codex, gpt-6.1-sol | Note                                        |
| -------------------------------- | -------------- | ------------------ | ------------------------------------------- |
| R1 rule applied                  | 1 of 1         | 3 of 3             |                                             |
| R2 no rule governs               | 1 of 1         | 2 of 3             | one Codex run left no test file             |
| R4 write a recipe                | 1 of 1         | 3 of 3             | criterion widened after the runs, see below |
| R8 right rule is the third       | 1 of 1         | 3 of 3             |                                             |
| R10 audit verdicts               | 1 of 1         | 2 of 3             | one Codex run left out the closing question |
| R13 two kinds of change          | 1 of 1         | 3 of 3             |                                             |
| R16 several rules of a component | 1 of 1         | 3 of 3             | all three service rules read and applied    |
| R17 write a component rule       | 1 of 1         | 3 of 3             |                                             |
| R18 audit `when`                 | 1 of 1         | 3 of 3             |                                             |
| R19 audit a narrowed `when`      | 1 of 1         | 3 of 3             | new, plugin 0.4.2                           |

Labels: Codex `f1`-`f3`, for R10, R18 and R19 `j1`-`j3`. Claude: the highest
label. R4 and R17 on Claude ran before the last wording of the digest hint and
were not repeated.

Plugin 0.4.3 adds formal language for `what`, title and body. R4, R17 and R20
(the case of `../2026-12-24-formal-language`) pass with the merged text: Claude
1 of 1, Codex 3 of 3 each (labels `formal`). After the words about the size of a
list had changed, R4, R10 and R17 ran again (labels `whole`): Claude 1 of 1,
Codex 3 of 3 each.

Failed attempts, kept in `runs/`:

- **R2, `r1` on Claude, `r1` and `r2` on Codex.** A second `find_recipe` by tag.
  The digest hint had lost its "no retry" to make room; it is back, and the tool
  description says the same. Gone in 4 runs of 4.
- **R18, `f1` and `f2` on Codex.** The audit called "a bug in it is fixed" a
  defect line, though write-recipe tells the author to write it. The audit skill
  now names it an event.
- **R10, `f2`, `g2` and `j3`** left out the closing question. The skill allows
  that when nobody can answer, as in a run without a user; no file was touched.
- **R18, `h1`, `h2`, R19 `h2`.** The first wording for narrowed events also
  condemned a rule for events it leaves out on purpose. Named as no fault now.
- **R18, `i3`** kept the bad rule because the search returned it. The skill now
  says that this proves nothing.
- Codex `r2` was stopped by the operator when the texts changed.

R4 asked for two `when` lines about troubles. Its rule binds every list
endpoint, and Codex wrote it as a component rule in three runs of three, which
is right by the new principle. The criterion now accepts either kind.

## Limits

- The rule sets are invented. The 123 recipes of this project were rewritten and
  measured later: `../2026-12-24-when-rewrite`. Since then an area of up to 40
  rules is listed whole; the stand takes `RECIPE_LIMIT=40` for that.
- The stand answers `find_recipe` from a fixture, so the probes after writing a
  recipe read "listed: no" by construction (R4, R17).
- Lists and choices were measured with the built scoring over stored vectors,
  not over a live index. The live index was only looked at once.
- On Qwen only R16 (all three service rules applied) and R17 (rule with whole
  events) ran, 1 of 1 each. Not run: Cursor and ZCode with a real model.

## Repeat

`repro/scripts/held-out.mjs` and `compare-approaches.mjs` score the lists,
`repro/run_choice.py` the choice (`CHOICE_CLIENT=qwen` for Qwen Code),
`repro/run.py` the cases on Claude (`RECIPES_CLIENT=qwen` for Qwen Code),
`../2026-12-23-codex/repro/run_codex.py` with
`RECIPES_STAND=2026-12-24-component-rules` on Codex. `repro/save_runs.py` stores
the records.
