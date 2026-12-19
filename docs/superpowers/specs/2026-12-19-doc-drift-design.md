# Doc drift — design (bd tea-rags-mcp-ltqx3, MVP)

Owner-approved 2026-12-19. Builds on the doc-reference primitive
(`docs/superpowers/specs/2026-12-19-doc-references-design.md`, kv08a) and its
per-doc resolution keys (decision 11 there, bd 2ni6t).

## Problem

Doc references answer "which doc sections cite symbol or file X" and "which
citations point at nothing". They cannot answer "which doc sections describe
code that changed since the section was written". A section that cites
`EnrichmentCoordinator#completeRun` stays valid forever after the method's body
is rewritten, as long as the name survives. Agents also have no way to say "I
reviewed this section against the new code and it still holds", and no tool
lists the stored broken references: the prime line points at `review_changes`,
which reports only references a diff introduces (bd u7u5o).

## Scope

In:

1. Write-time duty. A `review_changes` `docReferences.referencing` row for a
   live (non-archive) doc is a task for the agent that made the change: edit the
   section in the same change, or acknowledge it.
2. Drift between runs. Each doc section stamps the hashes of the targets it
   cites. A section is dirty when a target's current hash differs from its
   stamp.
3. Audit. A read surface with no diff lists dirty sections with their cause,
   stored broken references grouped by doc, and docs with no code edge. A
   command acknowledges sections.

Out (stays open on ltqx3): regenerating a factual doc layer (module tables,
dependency directions), and binding sections to domains through frontmatter
`paths:` globs.

## Decisions

### 1. Archive

`docs/superpowers/plans/**`, `docs/superpowers/specs/**` and
`.claude-plugin/.benchmarks/**` are archive: dated records of past intent or
past measurements, not guidance. About 87% of stored broken references live
there. The audit excludes them by default (`includeArchive: true` brings them
back), `review_changes` drops them from `referencing` and reports only their
count, and the prime line counts live docs only. The archive set is a constant
in the doc-references module, not configuration, until a second project needs a
different one.

### 2. Section identity

A section is identified by `(docRelPath, headingPath, ordinal)`, where `ordinal`
separates sections with the same heading path in one doc. Line ranges are not
identity: an edit above a section would otherwise move every stamp below it.

### 3. Target hashes

- A symbol target hashes its body: the text of its file over the symbol's
  `startLine..endLine` from `cg_symbols`, trimmed. The codegraph keeps content
  hashes per file only, so the body hash is computed here. A pure line shift
  does not change it.
- A link to a code file hashes the file's content (the run's content hash).
- Links to directories and non-code files are not drift targets. They still
  produce edges and broken references as today.
- Target hashes are recomputed only for files whose content hash changed in the
  run, plus targets new to the table. A run with no code change touches no hash.

### 4. Stamps and implicit acknowledgement

When a doc is extracted, each section's stamp rows are written as follows:

- Section text hash unchanged from the stored stamp: keep the stored stamps. A
  re-extraction caused by a symbol delta (2ni6t) or by an edit elsewhere in the
  doc never clears drift.
- Section text changed: stamp every target with its current hash. Editing a
  section acknowledges it implicitly, and only that section.
- Section new, meaning it has no stored stamp row: take the first stamp from git
  history, so drift that existed before the section was first stamped still
  shows. A section written in March that cites `Foo#bar`, whose body changed in
  November, is dirty on its first build. For each cited target:
  - Section time is the newest commit over the section's lines in the doc
    (working-tree blame of its line range at extraction; an uncommitted line
    counts as now).
  - Target time is the file's newest commit for a file target, and the newest
    commit over the symbol's current line range for a symbol target. An
    uncommitted change counts as now.
  - Target newer than the section: the stamp is a sentinel,
    `historical:<target sha>:<target time>:<section time>`. Real hashes are hex,
    so it never equals one and the section is dirty under the ordinary rule.
    `review_docs` decodes it to show the cause. Otherwise, including a tie, the
    stamp is the current hash.
  - Cost: one `git log --name-only` pass gives every path's newest commit. A doc
    is blamed for its section times; a target file is blamed only when the file
    is newer than the citing section. Each file is blamed at most once per run.
  - No history (not a repository, git missing, a shallow clone, no commit): the
    current hash, as before, and the build outcome reports
    `historyBaseline: "unavailable"`.
- A sentinel is a stamp like any other. An unchanged section carries it over and
  stays dirty until its text changes or it is acknowledged; both stamp current
  hashes.
- A target the section no longer cites loses its stamp row.

Dirty is computed at read time: a section is dirty when any of its stamp rows
differs from the target's current hash. A stamp whose target has no current
hash, because the target was removed, does not make the section dirty: removed
targets are already broken references, so the audit reports them under `broken`,
not twice.

### 5. Storage (migration 072)

- `cg_doc_section_stamps(doc_rel_path, heading_path, section_ordinal, section_text_hash, target_key, stamped_hash)`
- `cg_doc_target_hashes(target_key, target_hash)`

No primary keys and no secondary indexes, as for 070 and 071 (bd m7png). The
migration seeds nothing and does not touch `cg_doc_meta`. Stamps are written
only during extraction, so `DOC_REFERENCE_REVISION` moves from 4 to 5 and the
first completion after the upgrade re-extracts every doc once. That first
stamping originally used the current code, which made every existing doc start
clean and hid drift older than the feature. Migration 073 deletes every
`cg_doc_section_stamps` row and the revision moves to 7. Every doc re-extracts,
every section is new again, and each one is stamped from history (decision 4).
Target hashes stay, because they describe the current code. The doc-reference
store's replace and delete paths cover the stamp rows together with the doc's
edges, as they already do for resolution keys.

### 6. Read surface: `review_docs`

Query tool, read-only:

```
review_docs(project, path, kinds?: ("dirty" | "broken" | "unlinked")[],
            pathPattern?, includeArchive?: boolean, limit?, offset?)
```

- `dirty`: one row per section: doc, heading path, line range, and each changed
  target with its file. Sorted by doc path, then line. A target dirty from a
  historical first stamp carries
  `cause: "target changed after section was written"`, `targetCommit` (short
  sha, or `uncommitted`), `targetCommitDate` and `sectionDate`. A target without
  `cause` changed since its stamp.
- `broken`: stored broken references grouped by doc.
- `unlinked`: docs with no edge to code.
- Totals per kind, plus `truncated` when the page is short of the total.

The ops class lives in `api/internal/ops/`, the read queries in the
doc-reference store. The facade only validates and delegates
(`facade-discipline.md`). The CLI reaches it through `call`.

### 7. Command: `acknowledge_doc_sections`

```
acknowledge_doc_sections(project, path, sections: { docRelPath, headingPath, ordinal? }[])
```

It rewrites each named section's stamps with the current target hashes and
returns how many sections and stamps it acknowledged. It refuses a section that
does not exist. Reads and writes are separate tools (command–query separation).

### 8. Prime and `review_changes`

- The prime line becomes
  `doc drift: <D> dirty sections, <B> broken refs in <M> docs — review_docs`.
  The counts are live docs only. The line is omitted when all three are zero.
- `review_changes` `docReferences`: archive docs leave `referencing` and
  `brokenIntroduced`, counted under `counts.archived`.

### 9. Agent guidance

- `plugins/tea-rags/rules/core.md`: a routing row "doc drift / stale docs →
  `review_docs`", inside the Codex core budget.
- DDG Step 7 and `dinopowers:executing-plans`: a live `referencing` row means
  editing the section in the same change or calling `acknowledge_doc_sections`.
- New skill `tea-rags:doc-audit`: `review_docs` → section text via
  `find_symbol(doc:<hash>)` plus the changed target bodies in one batch → edit
  or acknowledge → next section.
- The doc-references eval suite gains D5 (audit after a body change) and D6
  (acknowledge after a code change). Claude runs them; Codex ×3 is run by Codex.

## Verification

- Differential test: for enumerated and random sequences of body edits, line
  shifts, edits to a neighbouring section, edits to the section itself,
  acknowledgements, renames and removals, the dirty set after incremental runs
  equals the dirty set computed from scratch.
- Live on the tea-rags index: editing the body of a symbol a navigator cites
  makes that section dirty, `acknowledge_doc_sections` clears it, and editing
  the section clears it without an acknowledgement. Archive docs are absent from
  `review_docs` by default.
