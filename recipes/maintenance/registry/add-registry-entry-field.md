---
when:
  - store one more value per project in the registry
  - a note or link a command stored for a project is gone after the next index
    run
  - keep something a command wrote about a project between runs
  - add a setting to the declaration of a docs or tests collection of a project
  - a value set from the CLI disappears from the project list after reindexing
when_on_review:
  - the diff adds a field to CollectionEntry or to a type nested in it
  - the diff adds a setter of CollectionRegistry or another write of a registry
    entry outside an index run
  - the diff changes which fields CollectionRegistry#record or
    STICKY_CHILD_FIELDS keeps
what:
  Add a field written outside the index pipeline to the values
  CollectionRegistry#record carries over from the existing entry, never rely on
  the pipeline to pass it
tags: [registry, stored_format]
mode: edit
paths:
  - "src/core/domains/maintenance/registry/**"
---

# A new field of a registry entry

`CollectionRegistry#record` replaces the whole entry with what the caller
passed. Every index run calls it, incremental ones too.

1. Declare the field in `CollectionEntry`
   (`src/core/contracts/types/registry.ts`).
2. Decide who writes it.
   - The run itself measures it: pass it in
     `BaseIndexingPipeline#recordRegistryEntry`; it is overwritten each run.
   - A command, a clone or a rebuild writes it: re-attach it in `record`:

```ts
...(entry.worktreeOf === undefined && existing?.worktreeOf !== undefined
  ? { worktreeOf: existing.worktreeOf, worktreeName: existing.worktreeName }
  : {}),
```

3. Fields of a sub-collection declaration go to `STICKY_CHILD_FIELDS`.
4. A stamp that claims "this layer was rebuilt" is written by its own setter
   after the rebuild, never by `record`: an incremental run would clear a
   reindex hint it did not earn.

Never write `registry.json` directly. A second process may hold an older copy;
the flush merges only the fields this instance changed (bd tea-rags-mcp-s14pg).

## Why

The worktree provenance pair was not carried over. The first index run of a
clone erased it, `worktree remove` no longer found the clone, and its index
leaked with no error (bd tea-rags-mcp-ghk1f).

## Verify

In a test, set the field, call `record` without it, reopen the registry and
expect the value. Model: `collection-registry.worktree.test.ts`.
