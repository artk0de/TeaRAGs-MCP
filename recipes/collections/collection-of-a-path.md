---
when:
  - work out which index belongs to a directory the caller passed
  - a project that was moved or opened through a symlink looks unindexed
  - let an existing operation accept a project folder instead of a project name
  - indexing a project after its folder was moved starts again from zero
  - a new command takes a directory argument and must find the index for it
when_on_review:
  - the diff adds a parameter or command argument that takes a project directory
  - the diff adds or changes a call that turns a path into a collection name
what:
  Resolve the path through the registry with resolveCollection or an injected
  PathCollectionResolver, never hash the path yourself with
  resolveCollectionName
triggers:
  - "resolveCollectionName(await validatePath("
  - "resolveCollectionName(request.path"
  - "resolveCollectionName(path)"
  - "resolveCollectionName(absolutePath)"
check: "resolveCollection("
tags: [registry, addressing]
paths:
  - "src/core/api/**"
  - "src/bootstrap/**"
  - "src/cli/**"
  - "src/core/domains/ingest/pipeline/**"
  - "src/core/domains/maintenance/**"
---

# From a path to its collection

In `api/`, call the resolver from
`src/core/api/internal/collection-resolver.ts`:

```ts
const { collectionName, path } = resolveCollection(this.deps.registry, {
  path: request.path,
});
```

A domain cannot import `api/`. It takes a `PathCollectionResolver`
(`src/core/contracts/types/registry.ts`) through its constructor; the
composition root passes `createPathCollectionResolver(registry)`, as
`src/bootstrap/factory.ts` does for the drift reporter.

## Why

The registry entry keeps its original collection name when a project is moved. A
hash of the new path names a different, empty collection, so searches answer
nothing and an index run starts from zero. The ingest pipeline and prime both
did this after search had already been fixed (bd tea-rags-mcp-dxa9w).
`resolveCollection` also tries the canonical path, so a trailing slash or a
symlink still finds the entry.

`resolveCollectionName` is right only where a new name is being minted: the
fallback inside the resolver, registration of a new project, a worktree clone.

## Verify

Register a project, point its entry at another directory in the test, and expect
the old collection name for the new path.
