---
name: doc-audit
description: >-
  Audit docs against the code they cite — sections whose cited code changed
  since last check, broken references, undocumented or stale env variables.
  Triggers on "audit docs", "are the docs up to date", "stale docs", "doc
  drift", "drop a doc from drift", "which env variables are undocumented",
  "document the new env vars", "bind this page to its code", "проверь
  документацию на актуальность", "устарела ли документация", "привяжи доку к
  коду". NOT "which docs cite X" (→ get_callers includeDocReferences), NOT a
  diff review (→ review_changes).
codex-description: >-
  Audit docs against cited code and env variables. Triggers on "stale docs",
  "doc drift", "drop a doc from drift", "undocumented env variables", "document
  new env vars", "bind page to code", "проверь документацию на актуальность",
  "устарела ли документация", "привяжи доку к коду". NOT "which docs cite X" (→
  get_callers), NOT a diff review (→ review_changes).
argument-hint: "[pathPattern]"
---

# Doc audit

Doc section = stamped against bodies of code it cites. Cited body changed after
stamp → section **dirty**. Mention resolving to nothing → **broken**. Env
variable read by code, named by no doc → **undocumentedEnv**. Audit closes all
three.

## Iron Rule

**Every dirty section ends EDITED or ACKNOWLEDGED — never skipped, never
acknowledged unread.** Acknowledge only after reading section text AND changed
target bodies; it claims "section still holds".

## Loop

1. **List** — ONE call, default kinds (`dirty`, `broken`, `unlinked`,
   `undocumentedEnv`); env-only ask →
   `kinds: ["undocumentedEnv", "broken", "dirty"]`:

   ```
   review_docs(project, path, pathPattern?, limit: 20, offset: 0)
   ```

   Archive (`docs/superpowers/plans|specs/**`, `.claude-plugin/.benchmarks/**`)
   excluded by default; never pass `includeArchive` unless user asks for
   archive. Ignored docs never appear: user wants a doc out of drift → add its
   glob to `docDrift.ignore` in `.tea-rags/config.yml` (read at query time, no
   reindex), or for a whole collection
   `tea-rags collections update <alias> <name> --doc-drift-ignore true` (website
   `/usage/advanced/doc-drift`) — never ack it away. Zero rows every kind →
   report "docs current", stop. `undocumentedEnv.notBuilt` ≠ zero: the index
   predates env reads → say so and offer the user-gated
   `tea-rags index-codebase --force-enrichments codegraph`. `coveredFiles` <
   `trackedFiles` → report the gap.

2. **Read** — per dirty row, ONE batch: doc + every `changedTargets` entry
   (`symbolId`, else `relPath`):

   ```
   find_symbol(project, path, symbols: [<docRelPath>, <changedTargets[].symbolId | relPath>])
   ```

   Small doc → full text; large doc → TOC with `doc:<hash>` per heading → ONE
   `find_symbol(symbol: "doc:<hash>")` of row's `headingPath`. Never Read/grep
   the doc. Target returns no body (removed) → section must drop or retarget the
   mention. `headingPath` starting `@covers` = binding declared in the page's
   frontmatter, absent from the TOC: `["@covers"]` → prose = the whole page,
   `["@covers", "<key>"]` → the section whose heading (or `{#id}`) is `<key>`.
   Its `kind: "directory"` target → `diff.added` / `diff.removed` files are the
   change; read the added ones. `kind: "env"` target (read expression or inline
   default changed) → `find_symbol(contains: [<envName>])`, check the documented
   default against it.

3. **Decide** per section:
   - Section claim now false vs new body, or misleading by what it omits →
     **edit section** (Edit tool). Edit = implicit ack; no
     `acknowledge_doc_sections` for it. Seen at once in working-tree
     `review_docs` (row gone, kind's `pendingEdited` counts it); elsewhere after
     next index.
   - `@covers` row → edit the PROSE it binds, never only the frontmatter; a
     frontmatter edit does not say the prose was checked.
   - Section still true → text stays word for word, ack it. Less detail than the
     code ≠ incomplete: never add its formula, constant or signature to make
     true prose "more precise". Batch into ONE call per page:

     ```
     acknowledge_doc_sections(project, path, sections: [{docRelPath, headingPath, ordinal}])
     ```

     `headingPath` + `ordinal` copied verbatim from the `review_docs` row (or a
     `review_changes` `docReferences.referencing` row — both carry `ordinal`).
     Error (unknown section) → nothing written; re-list, never guess a heading.
     Error (ambiguous: ordinal omitted, heading shared) → nothing written; it
     lists candidate ordinals + lines — read each, resend with `ordinal`.

4. **Broken refs** — `broken` row: fix citation to the current symbol/path
   (`find_symbol(metaOnly: true)` confirms it exists) or remove the mention. Row
   under `@covers` → fix that frontmatter entry (exact root path or symbol id,
   no guessing). `unlinked` → step 5. `kind: "env"` = documented name no code or
   other non-doc file spells: find the replacement
   (`find_symbol(contains: [<family prefix>])`; alias list `env("NEW", "OLD")`)
   and rename; nothing replaced it → remove the row. Another program's variable
   (`OLLAMA_HOST`) → leave it, say so.

5. **Unlinked docs** — the page names no code, so its drift is invisible.
   Reader-facing page → read it, find the code it describes (`semantic_search`
   over its claims, `metaOnly: true`), then a frontmatter binding:

   ```yaml
   covers: # whole page
     - app/refunds/** # any file below; `app/refunds/` = membership only
   sections: # one heading and its subsections
     "Retry policy": [RefundRetryPolicy]
   ```

   - Narrowest entry that carries the claim: symbol > file > directory. One
     section describes code → `sections`, not `covers`.
   - Every entry confirmed to exist (`find_symbol(metaOnly: true)`).
   - Page describes no code (opinion, history, process) → `covers: []`.
   - User asked to fix or bind → write it. Audit only → `BIND?` line, no edit.
   - Compare the page with that code now: false claim → edit, same as step 3.

6. **Undocumented env** — `familyDocumented` rows first:
   - Where: the doc already documenting the family
     (`find_symbol(contains: ["<FAMILY>_"], pathPattern: "**/*.md")`), a row in
     that table's own columns and order.
   - What: description and default from the read site body — ONE
     `find_symbol(symbols: [<reads[].symbolId | relPath>])`. No default in code
     → say none; never invent one.
   - No doc documents any env → propose ONE location, ask once.
   - Internal / debug-only knobs and secrets → list to the user, don't write.
     Never copy a secret VALUE.

7. **Next page** — per kind with `truncated: true`: same `review_docs` call,
   `kinds: [<that kind>]`, `offset: <that kind's nextOffset>` — never
   `offset += limit`: a budget-trimmed page keeps fewer than `limit` rows, so
   `+= limit` skips the withheld ones. Back to that kind's step. Stop when no
   kind truncated.

## Output

```
DOC-AUDIT <dirty total> dirty, <broken total> broken, <env total | not built> undocumented env
EDITED <docRelPath> › <headingPath> — <what changed, citing target>
ACKED <docRelPath> › <headingPath> — still holds: <one-line why>
FIXED-REF <docRelPath> › <headingPath> — <old mention> → <new | removed>
BOUND <docRelPath> › <covers | section> — <entries | [] no code>
BIND? <docRelPath> › <covers | section> — <proposed entries>
ENV-ADDED <docRelPath> › <headingPath> — <NAME>, default <value | none> from <relPath:line>
ENV-LEFT <NAME> — <other program | internal | secret | location not chosen>
```

## Red Flags — STOP

- Acknowledge without reading changed target body → redo step 2
- True section rewritten to be "more precise" → revert, acknowledge it (step 3)
- Grep / Read over docs to find stale text → `review_docs` owns the list
- "Docs citing X" asked → not this skill:
  `get_callers(includeDocReferences: true)`
- Mid-change commit gate → `review_changes` `docReferences`, not this skill
- `@covers` row acknowledged after reading only the frontmatter → step 2
- Binding a whole tree when one section or file carries the claim → step 5
- Stopped at page 1 while `truncated` → step 7
- Default or description written without reading the read site → step 6
- Paged by `offset += limit` → withheld rows skipped; use the kind's
  `nextOffset`
