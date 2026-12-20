---
name: doc-audit
description: >-
  Audit docs against the code they cite — sections whose cited code changed
  since last check, broken references. Triggers on "audit docs", "check
  documentation is up to date", "are the docs still accurate", "stale docs",
  "doc drift", "drop a doc from drift", "проверь документацию на актуальность",
  "устарела ли документация". NOT "which docs cite / mention X" (→ get_callers
  includeDocReferences), NOT a diff review (→ review_changes).
argument-hint: "[pathPattern]"
---

# Doc audit

Doc section = stamped against bodies of code it cites. Cited body changed after
stamp → section **dirty**. Mention resolving to nothing → **broken**. Audit
closes both, one section at a time.

## Iron Rule

**Every dirty section ends EDITED or ACKNOWLEDGED — never skipped, never
acknowledged unread.** Acknowledge only after reading section text AND changed
target bodies; it claims "section still holds".

## Loop

1. **List** — ONE call, default kinds (`dirty`, `broken`, `unlinked`):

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
   report "docs current", stop.

2. **Read** — per dirty row, ONE batch: doc + every `changedTargets` entry
   (`symbolId`, else `relPath`):

   ```
   find_symbol(project, path, symbols: [<docRelPath>, <changedTargets[].symbolId | relPath>])
   ```

   Small doc → full text; large doc → TOC with `doc:<hash>` per heading → ONE
   `find_symbol(symbol: "doc:<hash>")` of row's `headingPath`. Never Read/grep
   the doc. Target returns no body (removed) → section must drop or retarget the
   mention.

3. **Decide** per section:
   - Section claim now false/incomplete vs new body → **edit section** (Edit
     tool). Edit = implicit ack; no `acknowledge_doc_sections` for it. Seen at
     once in working-tree `review_docs` (row gone, kind's `pendingEdited` counts
     it); elsewhere after next index.
   - Section still true → batch into ONE call per page:

     ```
     acknowledge_doc_sections(project, path, sections: [{docRelPath, headingPath, ordinal}])
     ```

     `headingPath` + `ordinal` copied verbatim from the `review_docs` row (or a
     `review_changes` `docReferences.referencing` row — both carry `ordinal`).
     Error (unknown section) → nothing written; re-list, never guess a heading.
     Error (ambiguous: ordinal omitted, heading shared) → nothing written; it
     lists candidate ordinals + lines — read each, resend with `ordinal`.

4. **Broken refs** — `broken` row: fix citation to the current symbol/path
   (`find_symbol(metaOnly: true)` confirms it exists) or remove the mention.
   `unlinked` = report-only.

5. **Next page** — per kind with `truncated: true`: same `review_docs` call,
   `kinds: [<that kind>]`, `offset: <that kind's nextOffset>` — never
   `offset += limit`: a budget-trimmed page keeps fewer than `limit` rows, so
   `+= limit` skips the withheld ones. Back to step 2. Stop when no kind
   truncated.

## Output

```
DOC-AUDIT <dirty total> dirty, <broken total> broken
EDITED <docRelPath> › <headingPath> — <what changed, citing target>
ACKED <docRelPath> › <headingPath> — still holds: <one-line why>
FIXED-REF <docRelPath> › <headingPath> — <old mention> → <new | removed>
UNLINKED <docRelPath> › <headingPath> (report-only)
```

## Red Flags — STOP

- Acknowledge without reading changed target body → redo step 2
- Grep / Read over docs to find stale text → `review_docs` owns the list
- "Docs citing X" asked → not this skill:
  `get_callers(includeDocReferences: true)`
- Mid-change commit gate → `review_changes` `docReferences`, not this skill
- Stopped at page 1 while `truncated` → step 5
- Paged by `offset += limit` → withheld rows skipped; use the kind's
  `nextOffset`
