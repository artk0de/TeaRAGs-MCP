# Doc code bindings: `covers` and `sections` in frontmatter

Extends doc drift (`2026-12-19-doc-drift-design.md`, bd tea-rags-mcp-ltqx3).

## Problem

Drift targets are inferred from what a section's text mentions. That works for
navigators, which cite code by symbol. Reader-facing docs (`website/docs`)
describe behaviour and should not name symbols. On 2026-12-27, 17 of the 105
pages there had no code edge, among them `code-graph-edge-resolution` and
`signal-scoring-methods`, so nothing can report them as stale. Pages that do
mention a symbol are tracked against that symbol whether or not it is the
subject of the text.

## Decisions (owner, 2026-12-27)

- The target is external documentation that rests on code. The keys work in any
  markdown file, but navigators and `.claude/rules` stay on inference.
- A page declares its code in frontmatter, invisible to the reader.
- A declared binding replaces the inferred drift targets of the text it covers.
  Broken-reference checks still read the text.

## Syntax

```yaml
---
title: "Preset mapping"
covers:
  - src/core/domains/trajectory/git/rerank/presets/**
sections:
  "Hotspots":
    - HotspotsPreset
  "tuning-weights":
    - src/core/domains/explore/reranker.ts#Reranker
---
```

`covers` binds the page. `sections` binds one heading's text, up to the next
heading of the same or a higher level. A section key is the heading's text or
its explicit `{#id}`. A single string is accepted where a list is.

| Entry              | Tracks                                                    |
| ------------------ | --------------------------------------------------------- |
| `dir/`, `dir`      | the directory's direct membership (existing target)       |
| `dir/**`           | content of every file below, and membership at each level |
| `file.ts`          | the file's content                                        |
| `file.ts#L10-L20`  | the definitions covering those lines now                  |
| `Class`, `Class#m` | a type's member surface, or a member's body               |
| `file.ts#Class#m`  | the same, when the symbol id exists in several files      |
| `covers: []`       | nothing: the page describes no code and is not unlinked   |

Paths are project-relative and exact. Symbol ids are exact. There is no suffix
or short-name matching: a declaration that needs guessing is an error. Line
ranges follow the current code, so an insertion above moves them to other
definitions; prefer a symbol.

Rejected: reusing `paths:`. In `.claude/rules` it is a loader scope, and six
rules set it to `**/*`.

## Design

**Binding units.** `MarkdownDocSectionSplitter` emits one extra `DocSection` per
binding, carrying `codeBinding`. Its heading path is `["@covers"]` for the page
and `["@covers", <key>]` for a section, so it never shares an identity with a
chunker section. The splitter is the one port the index, `review_docs` and
`review_changes` all cut docs with, so all three see the same units. Units do
not depend on how the chunker merged small sections.

A unit's text is the raw body it covers and its line range excludes the
frontmatter. Adding a binding to an old page therefore dates the page by its
prose, and the historical baseline reports code that moved since.

**Replacement.** A chunker section under a binding carries `trackedText`: the
part of it that no binding covers (`""` under a page binding). References found
elsewhere in the section are still stored, so `get_callers` keeps "docs citing
X", but they are not stamped.

**`dir/**`** expands at extraction into existing target kinds: a `directory`key per level and a`file`key per file. No new key kind and no new hash. The listing is heard as a`tree`
resolution key, so an added file re-extracts the page.

**First stamps.** Every key new to an unchanged unit goes to the historical
baseline, not only directory keys. Extending a binding must not mark the new
target as already reviewed.

**`covers: []`** is heard as a `codeFree` resolution key, stored with the doc in
the same transaction. `review_docs` drops those docs from `unlinked`. No schema
change and no new daemon op.

**Errors** are rows of the `broken` kind: an unknown path or symbol, a symbol id
defined in several files, a glob other than `dir/**`, an entry that is not a
string, a heading that matches nothing or matches twice. A `sections` value that
is not a mapping belongs to someone else's schema and is ignored.

**Clearing drift.** As for any section: an edit to the unit's text, or
`acknowledge_doc_sections`.

`DOC_REFERENCE_REVISION` goes to 16.

## Known limits

- A page binding is cleared by any edit of the page body, a typo included. That
  is the existing "an edit is a review" rule at page size.
- Acknowledging in a tree that deleted a file under `dir/**` is refused until
  the next index, as for any deleted target.
- Docs in another repository are out of scope.
- Filling in `website/docs` is a separate change: the index must know the
  feature before its report can drive the work.
