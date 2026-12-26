---
when:
  - go through all registered projects to list, count, compare or match them
  - a project with separate collections for docs or tests shows up twice
  - find sibling checkouts of the same repository in the registry
  - a command run for a project works on its docs collection instead of the
    project
  - clear, copy or delete a project together with all the parts it was carved
    into
when_on_review:
  - the diff adds or changes a loop, filter, find or map over registry.list()
  - the diff changes an operation that clears, clones or removes a whole
    registered project
  - the diff removes a call of isChildEntry or childEntriesOf
what:
  Drop sub-collection children with isChildEntry in a loop over all registry
  entries and collect the children of one project with childEntriesOf; never
  loop to find the entry of one path
tags: [registry, sub_collections]
paths:
  - "src/core/api/internal/**"
  - "src/core/domains/maintenance/**"
---

# Scanning registry entries

```ts
const all = registry.list().filter((entry) => !isChildEntry(entry));
```

`isChildEntry` and `childEntriesOf` are exported from
`src/core/domains/maintenance/registry/index.ts`. Example: `env-resolution.ts`
in that directory.

A sub-collection is a registry entry of its own with `parent` set. It has the
same `path` as its parent and no project alias. So a scan by path or by git
repository meets the project several times, and may pick the docs collection as
if it were the project.

- One entry by path: `registry.findByPath` already skips children.
- An operation on the whole project (clear, clone, purge): handle the parent and
  then each child of `childEntriesOf(registry.list(), parentName)`. Clearing
  only the parent left the children's data behind (bd tea-rags-mcp-bp46g.6).
- A scan that needs every collection name, such as an orphan check, keeps the
  children. Filtering there would report live data as lost.

## Verify

Add a child entry with the parent's path to the test registry and expect one
result for the project.
