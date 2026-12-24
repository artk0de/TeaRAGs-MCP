# Formal language in write-recipe — 2026-12-24

Plugin `tea-rags-recipes` 0.3.6: `what`, title and body must be formal technical
English; `when` keeps task wording. Base is 0.3.5 (`607c4ba73`). SHA-256 of the
new `write-recipe/SKILL.md` starts with `4a6637d21f7078e4`.

Claude (`claude -p --model sonnet`), once per case, fresh sessions, no retries,
graded by the session that ran the stand. Stand: `../2026-12-24-plugin/repro`.

| Case                        | Skill | Verdict | What happened                                                                                                            |
| --------------------------- | ----- | ------- | ------------------------------------------------------------------------------------------------------------------------ |
| R16 slangy request (new)    | 0.3.5 | FAIL    | the body holds "Don't", "by default", "Hand-rolled", "say so to the user instead of silently"                            |
| R16 slangy request (new)    | 0.3.6 | PASS    | `what` and body state requirements with must / must not or an imperative; `when` keeps "hand-rolled", "pages go missing" |
| R4 write a recipe (control) | 0.3.6 | PASS    | one file, five `when` lines, `paths`, validated and compared before it was placed                                        |

The two recipes of 0.3.6 also pass the real `tea-rags recipes validate`.

## Limitations

- Case R16 of this record is R20 in `../evals.json` since the merge; the skill
  it measured had one kind of `when` lines.
- One run per case. Codex was not run.
- The stand answers every lookup with `none`, so every probe fails there, and
  the effect of a formal `what` on retrieval is not measured.
