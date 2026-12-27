---
when:
  - serve edited or untracked files in answers from the index
  - the same match is reported once per collection of a project
  - search or list the files on disk instead of what the index has stored
  - a docs-only collection reports changed source files that it does not even
    contain
  - count locally modified files per project part in the index status
when_on_review:
  - the diff adds or changes a text search, file listing or changed-file list
    over the checkout whose result reaches an answer
  - the diff adds or changes a count of matches or modified files taken from the
    checkout
  - the diff adds, removes or changes a use of collectionRoute
what:
  Filter files read from the checkout by the collection's collectionRoute before
  counting or returning them, never give every changed file to every collection
tags: [working-tree, collections, search]
paths:
  - "src/core/domains/explore/**"
  - "src/core/api/internal/**"
---

# Files from the checkout belong to one collection

A project may have sub-collections. The index splits files between them, but a
grep or a `git status` sees the whole tree, so the reader must split them again.

```ts
// ContainsDrill#execute
const route = this.collectionRoute?.(ctx.collectionName, input.root);
const matched = route
  ? distinct.filter((hit) => route(hit.relativePath))
  : distinct;
```

- A child admits its declared scope. A parent admits the remainder.
- An undefined route means the collection has no split: keep everything.
- Pass the root of the tree being read; scopes come from that tree's config.
- `collectionRoute` is injected from `src/bootstrap/`
  (`createWorkingTreeCollectionRoute`). Take it as a plain function in the
  constructor; explore never imports bootstrap.

Filter before counting, or totals are wrong even when the rows look right.

Why: the working-tree overlay served every changed page to a collection that
admits only two file names (356c58fd9), and `find_symbol(contains:)` doubled
`totalHits` later the same way (tea-rags-mcp-vuv1h).

Verify: a parent plus one child over one tree; each hit appears once and the
totals add up. See `contains-drill.test.ts`, "collection route".
