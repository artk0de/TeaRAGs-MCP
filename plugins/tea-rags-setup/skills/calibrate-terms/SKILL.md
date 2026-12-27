---
name: calibrate-terms
description: >-
  Draft or re-check .tea-rags/terms.yml — the project's vocabulary that naming
  answers use: business terms and main technical terms collected from docs, type
  names and rename history; user only picks answers for disputed words. Triggers
  on "calibrate terms", "generate terms.yml", "collect project terms", "update
  the glossary", "собери термины", "откалибруй термины", "обнови terms.yml". NOT
  for one name's fit (get_naming_lexicon), NOT for project rules
  (tea-rags-recipes).
argument-hint: "[project alias] [--no-questions]"
---

# Calibrate project terms

Order fixed: collect → select → write meanings → ask ONCE → write → validate →
report. User types nothing: every question = options, recommended first.

`--no-questions` (install runs this skill so) → Step 4 skipped, disputed words
go to the report.

`<project>` = cwd root; `<alias>` = argument, else the `tea-rags projects list`
row whose path = `<project>`. No row → run the install skill first, stop.

## Step 1 — Collect

`node "${CLAUDE_PLUGIN_ROOT}/scripts/terms-candidates.mjs" "<project>" <alias>`
(variable not expanded → `<this skill dir>/../../scripts`). About half a minute
on 2500 types. Output:

| Field      | Holds                                                                             |
| ---------- | --------------------------------------------------------------------------------- |
| `roles`    | last words of type and code file names, ≥ 3 each                                  |
| `subjects` | other words of type names the docs also use                                       |
| `phrases`  | two-word phrases, same condition                                                  |
| `renames`  | word replaced in ≥ 2 rename commits; `liveTypes` = types still using the old word |
| `vanished` | declared terms neither types nor docs mention                                     |

Candidate = `{ term, types, docs, examples, declared? }`; example =
`<path>#<Type>` or `<path>`. `indexError` → type lists empty: go on from docs
only, name the reason in the report.

Then read those present: `<project>/README.md`, `CLAUDE.md` (root or
`.claude/`), `AGENTS.md`, plus ≤ 5 docs that define the domain — glossary,
product spec, domain or design docs; long one → its headings, then the defining
sections only. Existing `<project>/.tea-rags/terms.yml` → read it too.

## Step 2 — Select

| Section     | Takes                                                                                                      | New per run, at most |
| ----------- | ---------------------------------------------------------------------------------------------------------- | -------------------- |
| `business`  | things and actions of the domain the product serves — what its user or owner says: `invoice`, `chargeback` | 25                   |
| `technical` | main roles (`mapper`, `resolver`), mechanisms and data shapes the project named itself                     | 40                   |
| `misc`      | abbreviations, product and tool names with a project meaning                                               | 10                   |

- Business: docs first (README intro, glossary, feature headings), then
  `subjects` / `phrases` confirming the word lives in code. Both sections are
  owed: no business term found → say so in the report, never skip silently.
- Technical: `roles` first, then `phrases`, then `subjects`.
- Counts rank, they do not decide: a frequent word is often everyday.
- Drop: word used in its everyday or library sense (`file`, `result`, `option`,
  `promise`), language or framework name, one-off type name.
- Test for keeping: would a new developer name something wrong without it? No →
  drop.

## Step 3 — Meanings

Carriers of every kept code word, all in one call:
`node <same script> "<project>" --show "<example>" "<example>" …` →
`{ "<example>": "<declaration with its comment>" | null }`. Meaning still not
clear → `tea-rags call find_symbol - --format json` with
`{"project":"<alias>","path":"<project>","symbols":["<Type>"]}` on stdin, for
those few only. Business word without `examples` → meaning from the docs.

- `means` = what the word does in THIS project and what tells it from its
  neighbour. One line, ≤ 160 characters. Dictionary definition = wrong.
- Carriers differ → one meaning covering all, never the narrowest one.
- Written in English unless the project's docs and comments use another
  language; `term`, `aliases`, `avoid` are always Latin.
- Neither code nor docs show the meaning → drop the word.
- `avoid` = word the project replaced or its docs reject ("X, not Y", "renamed
  from Y"): old name goes under the term that took over. `renames`, first match
  wins: `from` is itself a kept term or names another thing → ignore (single
  names were renamed); `liveTypes: 0` → `avoid`; else → disputed. Never in
  `misc`.
- `paths` only beside `avoid`, when the word is wrong only there.
- `aliases` = other way people say the same thing, not rejected.

**Existing file:** declared entries stay byte-identical, comments too. New words
are added. Differences are disputed: `vanished` terms; declared `means` that its
carriers show to be wrong or too narrow (check `declared` candidates only).

## Step 4 — Ask once

Disputed only:

- two words, same job in code or docs → which one stays (other → `avoid`);
- rename with old word still alive → old word rejected / both stay;
- word with two meanings in docs or code → which one;
- declared `means` wrong or too narrow → new wording, printed in the option /
  keep;
- `vanished` → remove / keep.

ONE `AskUserQuestion`, ≤ 4 questions, most-used words first; each names the
word, where it is used, the recommended option first. No such tool → same
questions as a numbered list with lettered options, wait. Nothing disputed → no
question. The rest beyond 4 → report. No approval of the whole list: file is a
draft the user reviews in git.

## Step 5 — Write

`<project>/.tea-rags/terms.yml`; section with no term → omit it, empty optional
field → omit the line:

```yaml
# Draft — review before commit. Check with: tea-rags terms validate
business: # things of the domain the product serves
  - term: <domain word, 1–4 words>
    means: <one line, at most 160 characters>
    aliases: [<other way people say it>]
technical: # roles, mechanisms, data shapes
  - term: <role word>
    means: <job it does here, and how it differs from the neighbouring role>
    avoid: [<replaced or rejected word>]
    paths: ["<glob where the rejection applies>"]
misc: # abbreviations, product and tool names; never offered as names
  - term: <abbreviation>
    means: <what it stands for in this project>
```

Terms: Latin letters and digits. One phrase = `term` / alias of one entry only;
an `avoid` phrase is never any entry's `term`. Unanswered dispute: disputed word
stays out of a new file and unchanged in an existing one; words it does not
touch are written.

From `<project>`: `tea-rags terms validate --json`. Exit 1 → fix the reported
field of an entry YOU wrote, re-run. Field of an existing entry → leave it,
report.

## Step 6 — Report

```text
Terms — <alias>
Added:    <n> business, <n> technical, <n> misc
Changed:  <term>: <old → new> (by your answer) | none
Disputed: <word>: <recommended option> | <other options>; … | none
Check:    valid | <field>: <reason>
Notes:    <indexError> | no business term found | none
Next:     review .tea-rags/terms.yml and commit it; no reindex needed
```

## Do NOT

- Ask for free text, ask per term, ask what code or docs answer.
- Change or drop an existing entry without an answer.
- Write a meaning without reading a carrier or a doc.
- Commit the file, or reindex for it.
