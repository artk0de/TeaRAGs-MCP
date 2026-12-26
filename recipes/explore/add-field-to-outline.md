---
when:
  - a payload field is missing from a class, file or document outline
  - a stored value shows up in search results but not when the symbol is opened
  - show one more stored value in the outline of a class, a file or a document
  - store a new group of values with each chunk and show it for a whole class or
    file too
  - a value on every single chunk hit disappears from the whole file summary
when_on_review:
  - the diff adds a top-level key or a new block of signals to the payload
    stored with each chunk
  - the diff adds, removes or renames a field in a payload literal of
    CodeChunkGrouper or DocChunkGrouper
  - the diff adds a grouping method that builds one result from many chunks
what:
  Add the field by hand to every payload literal in CodeChunkGrouper and
  DocChunkGrouper; merged answers never copy the chunk payload as a whole
tags: [search, payload]
mode: edit
paths:
  - "src/core/domains/explore/**"
  - "src/core/domains/trajectory/**"
---

# A payload field on an outline

An outline is one synthetic result built from many chunks. Its payload is listed
field by field, so an unlisted field disappears with no type error and no
failing test.

```ts
// chunk-grouping/code.ts, CodeChunkGrouper.group
git: fileGit(classChunk),
codegraph: fileCodegraph(classChunk),
chunkCount: allChunks.length,
```

Literals to visit: `CodeChunkGrouper.group`, `.groupMembers` and `.groupFile` in
`src/core/domains/explore/chunk-grouping/code.ts`, and `DocChunkGrouper.group`
in `doc.ts`.

Copy only the part that describes the whole answer: `fileGit` and
`fileCodegraph` take the `file` level, because the first chunk's `chunk` level
says nothing about the class.

Why: the codegraph block was stored and searchable, yet `find_symbol` lost it
until it was listed (tea-rags-mcp-0am0).

Verify: assert the field in `tests/core/domains/explore/chunk-grouping/`, in
`code.test.ts` for all three shapes and in `doc.test.ts`.
