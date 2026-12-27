# Setting up layer boundaries

Cases for the `calibrate-boundaries` skill of `tea-rags-setup`: a Python project
without a linter (A), layer rules kept in ESLint (B), an existing
`boundaries.yml` the code has outgrown (C, Russian prompt), a question that must
not start the skill (D), and an existing file with permissions no import uses
(E, added after the first round).

- `cases.json` holds the prompts. After the first answer A, B and C get `turn2`
  in the same session. The actor sees the prompt and the fixture copy only.
- `grading.json` holds the import counts and the criteria. It was written before
  the first run; only its `status` line is newer.
- Sources carry a `.fixture` suffix so this repository neither lints nor indexes
  them.
- `repro/run.py prepare|run|clean <arm> <case>…` needs `OUT`, a built `CHECKOUT`
  and a local ollama with `nomic-embed-text`. It gives each case its own
  sandbox, index and data directory. Use a new arm name to repeat a case: the
  embedded Qdrant of a removed cell lives on for a while.

`AskUserQuestion` does not exist in `claude -p`, so the runs test the numbered
list, not the dialog.
