---
name: calibrate-boundaries
description: >-
  Set up or re-check .tea-rags/boundaries.yml — layers of a project and which
  layer may import which: drafted from ESLint rules or directories, imports per
  layer pair counted, user picks answers for disputed pairs. Triggers on "set up
  layer boundaries", "declare layers", "generate boundaries.yml", "move ESLint
  layer rules to tea-rags", "update the boundaries", "настрой границы слоёв",
  "обнови границы", "откалибруй границы". NOT for finding or fixing violations
  (review_changes, tea-rags:architecture-diagnostics), NOT for one import's
  verdict.
argument-hint: "[project alias]"
---

# Calibrate layer boundaries

Order fixed: draft → count → decide what is disputed → ask → write → sync →
check → report. **Until the user answers Step 4, the only file written is
`.tea-rags/boundaries.draft.yml`.** Source files are never edited here: an
import that breaks a rule is reported, its fix is a separate task.

`<project>` = cwd root; `<alias>` = argument, else the `tea-rags projects list`
row whose path = `<project>`. No row → run the install skill first, stop. All
commands run from `<project>`.

## Format

Complete; no need to look it up:

```yaml
version: 1
layers: # tried in order, the first match owns the file
  <name>:
    paths: ["<repo-relative glob>"] # narrower layer above the wider one; no leading "!"
    mayDependOn: [<layer>, { layer: <layer>, typeOnly: true }] # [] = nothing; not transitive; never the layer itself
    isolated: true # optional: slices src/features/*/** may not import each other
exceptions: # optional
  - from: "<glob>"
    to: "<glob>"
    reason: "<required>"
```

Not listed in `mayDependOn` = forbidden. File in no layer = not judged. `( )`
and `[ ]` of a directory name are escaped, in single quotes:
`'src/app/\(auth\)/**'`.

## Step 1 — Draft

First match:

1. `.tea-rags/boundaries.draft.yml` exists → go on from it, never overwrite it;
   `boundaries.yml` beside it → each difference is a change to name in Step 4.
2. `.tea-rags/boundaries.yml` exists → `cp` it to the draft. It stays untouched;
   its rules are decisions already made, comments included.
3. `tea-rags boundaries import` exits 0 → the draft holds the linter's rules.
4. Else → write the draft from directories.

Before 4, and to judge any draft: read what the project says about its layers —
README, `CLAUDE.md`, `AGENTS.md`, architecture docs, directory READMEs. Keep the
sentence and its file: it is the evidence for Step 3.

Layers from directories: siblings under the source root that hold different
jobs, 3–10 of them, named after the directory. Many siblings of one kind
(`features/*`, `packages/*`) = one layer with `isolated: true`. Tests, scripts
and tools → no layer. In 4 every `mayDependOn` is `[]` for now.

## Step 2 — Count

```bash
tea-rags boundaries check --draft --json 2>/dev/null | node -e '
const r = JSON.parse(require("fs").readFileSync(0, "utf8")), c = r.code ?? {};
for (const v of c.violations ?? []) {
  const edges = v.evidence.fileEdges;
  console.log(`${v.kind} ${v.sourceLayer} -> ${v.targetLayer}: ${edges.length}`);
  for (const e of edges.slice(0, 5)) console.log(`  ${e.sourceRelPath} -> ${e.targetRelPath}${e.typeOnly ? " [type]" : ""}`);
}
console.log(JSON.stringify({ ...c, violations: undefined, failure: r.failure, exitCode: r.exitCode }));'
```

It judges the draft and writes nothing. Every number told to the user comes from
this output, never from a text search.

- Draft from directories → this run lists every import between layers: the whole
  picture. Then set `mayDependOn` by Step 3 and run it again.
- Draft from the linter → imports breaking its rules; `# used by N edges` in the
  draft = imports per permission.
- Draft from an existing file → what breaks it today, `staleExceptions`, and
  `unassigned.topDirectories` = code that grew outside it. Add a layer with
  `mayDependOn: []` per such production directory, run again. Then count its
  permissions: every `mayDependOn` in the draft set to `[]`, one run, the lists
  put back as they were. A permission missing from that run = no import uses it.
- `exitCode` 2 → `failure` / `incomplete` name the reason and a remedy. Remedy
  without `--force` → run it, count again. With `--force…` → print it, ask, go
  on with a note in the report.
- `languages.notJudged` holds the project's main language → no import can be
  counted: say so first, before any question.

## Step 3 — Allowed or disputed

Per layer pair with imports, first match:

| Pair                                                                        | Verdict                                                                      |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| existing file or linter rule forbids it                                     | disputed, recommend: stays forbidden                                         |
| existing file or linter draft allows it                                     | allowed: decided before, never offered as a prohibition                      |
| a project text forbids it (quote it)                                        | disputed, recommend: forbid                                                  |
| both directions have imports                                                | fewer imports side: disputed, recommend: forbid; other side: allowed         |
| closes a cycle of three or more layers                                      | its thinnest pair: disputed, recommend: forbid                               |
| skips a layer: A → C, while A → B and B → C exist and B stands between them | disputed; recommend: forbid, or allow when A → C has more imports than A → B |
| anything else                                                               | allowed                                                                      |

- Imports all `[type]` → the permission offered is `typeOnly`.
- Permission no import uses → not in a new draft. In a linter draft
  (`# not forbidden, unused`) or an existing file → one disputed item naming all
  of them, recommend: drop. A comment or doc plans the import → recommend: keep.
  Step 2 gave exit 2 → counts may be low: check each by a text search for the
  import before offering it.
- Pairs without imports are forbidden by the format. No question; the table
  shows it.
- A text or comment names who decides ("ask X before …") → repeat it beside the
  question it touches.

Write the recommended answers into the draft, run Step 2 again: what it lists
now is what the prohibitions break.

## Step 4 — Ask

Print first, for all layers:

```text
Boundaries draft — <alias> (.tea-rags/boundaries.draft.yml)
| Layer | Files | May import (imports today) | Breaks today |
| ----- | ----- | -------------------------- | ------------ |
| <layer> | <glob> | <layer> (<n>), … / nothing | <layer> (<n>): <file> → <file>, … / — |
In no layer: <directory> (<n> files), … | none
```

Then ONE `AskUserQuestion` round, ≤ 4 questions; more disputed pairs → next
round, most imports first, ≤ 3 rounds. Question 1 is always the consent:

1. "Save these layers as `.tea-rags/boundaries.yml`?" — save (recommended) /
   keep the draft only. Existing file → "Apply these changes to …", each change
   named.
2. Unused permissions, one question: drop all (such imports become forbidden,
   nothing breaks today) / drop some, named / keep.
3. Per disputed pair: `<A> → <B>, <n> imports: <files>. <evidence, one clause>`.
   Options, recommended first:
   - forbid — the <n> imports stay and `check` reports them until fixed; with a
     linter wired, lint fails too;
   - allow — `<B>` goes into `mayDependOn` of `<A>`;
   - exception for these files — only they pass, new ones fail. The reason is
     quoted from a comment or doc at the import; none there → the user types it.
4. Linter found and not yet loading `.tea-rags/generated/`: edit its config —
   load the generated rules and drop the entries the yml now covers
   (recommended) / load only / leave it, print the lines.

No such tool → the same questions as a numbered list with lettered options, end
the turn there, wait. Exception recommended = only when the code or a doc
already gives its reason.

Rounds spent, pairs left → they stay forbidden, listed in the report.

## Step 5 — Write

Only what was answered. No consent in question 1 → stop at the draft, report.

1. Put the answers into the draft; comments and entries nobody asked about stay
   byte-identical. Exception without a reason from the user or the repository →
   the pair stays forbidden.
2. Linter draft → delete the header lines about the draft and the `# used by …`
   / `# not forbidden, unused` comments: counts go stale.
3. Step 2 once more, then
   `mv .tea-rags/boundaries.draft.yml .tea-rags/boundaries.yml`.
4. Linter present → `tea-rags boundaries sync`; it prints the lines each config
   needs. Edit the config only as answered: entries that ban packages or
   anything but layers stay.
5. `tea-rags boundaries check`. Exit 1 with exactly the forbidden imports the
   user knows about = done, not a failure to repair.

## Step 6 — Report

```text
Boundaries — <alias>
Layers:     <n> (<names>)
Changed:    <new file | rule: old → new, by your answer>
Exceptions: <from> → <to>: <reason> | none
To fix:     <A> → <B> <n> imports: <files> | none
Linter:     in sync | <lines still to add to <config>> | none supported
Not judged: <directories in no layer>, <languages> | none
Next:       commit .tea-rags/; <fix the listed imports as a separate change |
            nothing>
```

## Do NOT

- Write `boundaries.yml`, sync, or touch a linter config before the answers.
- Permit an import just because the code has it: a disputed pair is the user's.
- Loosen an existing rule without its own question.
- Invent an exception's reason.
- Edit source files, commit, or hand-edit `.tea-rags/generated/`.
