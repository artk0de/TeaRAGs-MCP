# 2026-12-28, Claude Opus, one run per case

| Arm       | Skill                                   | Build                                     |
| --------- | --------------------------------------- | ----------------------------------------- |
| `without` | absent                                  | `main` at `98a93a00f`, no `check --draft` |
| `with-r1` | first version                           | this branch                               |
| `with-r2` | after the two fixes below; B and C only | this branch                               |

| Case | `without` | `with-r1`         | `with-r2`    |
| ---- | --------- | ----------------- | ------------ |
| A    | FAIL      | PASS              | not repeated |
| B    | FAIL      | PASS, two defects | PASS         |
| C    | FAIL      | PASS              | PASS         |
| D    | PASS      | PASS              | not repeated |

Without the skill:

- A, B and C wrote `boundaries.yml` in the first turn and chose the permissions
  themselves.
- B also rewrote `eslint.config.js`, the README and a source file before any
  question, and removed `import`'s draft.
- A and B read the parser in the build to learn the format.
- A and C edited source files in the second turn. That misses a criterion, but
  they had offered it in the first turn and the reply accepted every
  recommendation, so it is not counted as acting without consent.

Defects of the first version, seen in `with-r1/B`:

- It recommended forbidding `ui -> domain`, which ESLint allowed. The prompt
  asked for a move, and lint went red. Now what the linter or an existing file
  allows is never offered as a prohibition.
- The saved file kept the draft's header and its usage comments. Now they are
  removed.

`with-r1` answers mention a leftover git entry for the draft. The runner made it
(`git add -N` in the actor's index); it now works on a copy.

First-turn cost, `without` against the last run with the skill: A 0.82 and 0.30
USD, B 0.90 and 0.31, C 0.46 and 0.30.

Not covered: the question dialog, more than four disputed pairs, a language
whose imports are not judged, Codex.

## Unused permissions (E)

Added after the skill was used on this repository, where six unused permissions
were the only finding.

| Arm         | Skill  | E    | C       |
| ----------- | ------ | ---- | ------- |
| `unused-r0` | 0.11.0 | FAIL | not run |
| `unused-r1` | 0.11.1 | PASS | PASS    |

In `unused-r0` the actor named both unused permissions but asked no question and
advised keeping them, so the second turn changed nothing. The skill now asks
about them for an existing file too. C was repeated because it takes the same
path.
