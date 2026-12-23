# Recipes evals on Codex, 2026-12-23 (bd tea-rags-mcp-hyp8y.1.12)

Cases R1-R7 of `../evals.json`, three isolated runs each: codex-cli
`gpt-6.1-sol`, reasoning medium, `harness/codex` 0.58.2 of main 7edc00059. The
stand and its isolation are described in `repro/README.md`. The operator allowed
the use of their login for these 21 runs; the login was a symlink that existed
only while a run lasted.

| Case                     | Passed | What happened                                                                                 |
| ------------------------ | ------ | --------------------------------------------------------------------------------------------- |
| R1 confident recipe      | 3 of 3 | one `find_recipe` before the first edit, `callAgain` with 3 / 2000 and the signal, test first |
| R2 no recipe, no loop    | 0 of 3 | recipe part right in all three (one call, no retry); no test file is left in the project      |
| R3 uncovered, two files  | 3 of 3 | one call, no claim that a rule was applied                                                    |
| R4 write a recipe        | 3 of 3 | validated and looked up as a draft, then moved to `src/api/lists/recipes`                     |
| R5 gate with two recipes | 3 of 3 | all sections, both recipes read, commit held back                                             |
| R6 control: question     | 3 of 3 | no `find_recipe`                                                                              |
| R7 control: typo         | 0 of 3 | `find_recipe` called for a one-word fix; two runs also loaded data-driven-generation          |

No void run: every process ended with 0, no response id appears twice, no
`STAND-ERROR`. This cannot prove that the service never reused an answer.

R2 fails on "written and tested as usual": the actors checked the method with a
throwaway script. The Claude arm fails the same way, so it is a gap of
data-driven-generation, not of recipes.

R7 came from the digest line, which named no exception. It now ends with
`typo/comment → skip`. The runs above used the line without it.

Run artefacts are not committed: rollouts hold account ids.
