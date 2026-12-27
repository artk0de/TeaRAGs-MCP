---
when:
  - print a command the user should run for a project or one of its collections
  - a suggested command fails because the project name is unknown
  - build a hint that names the project and its collection
  - put the exact command for refreshing this project into an error message
    outside the staleness report
  - a copied command fails with unknown project and shows a code_ hash as name
when_on_review:
  - the diff adds or changes a message that contains a tea-rags command with
    --project or --collection
  - the diff adds or changes code that turns a collection name into a project
    alias
  - the diff adds a hint or an error that tells the user to reindex a project
what:
  Build the project and collection arguments with registryEntryAddressOf, never
  put collectionName into --project; a drift monitor returns a remedy and builds
  no command
triggers:
  - "--project ${collectionName"
check: "registryEntryAddressOf("
tags: [registry, sub_collections, cli_output]
paths:
  - "src/bootstrap/**"
  - "src/core/domains/maintenance/drift/**"
  - "src/core/domains/explore/working-tree/**"
  - "src/core/api/internal/ops/**"
---

# Naming a project in a suggested command

```ts
const entry = collectionRegistry.get(collectionName);
return entry
  ? registryEntryAddressOf(entry, (name) => collectionRegistry.get(name))
  : undefined;
```

This is the `resolveAlias` callback in `src/bootstrap/factory.ts`. The function
is in `src/core/contracts/types/registry.ts` and answers
`{ project?, collection? }`:

- a project with an alias: `project`;
- a sub-collection: the alias of its parent as `project` and its own name as
  `collection`, to be printed as `--collection`;
- no alias: no `project`; address the command by path.

Inside `maintenance/drift/`, do not build the text at all: return a remedy and
let `renderIndexDriftRemedy` print it.

## Why

`collectionName` is an internal id such as `code_ab12__docs`. The CLI looks up
`--project` among aliases, so the advice printed for a sub-collection could not
be run as written (bd tea-rags-mcp-glhrl).

## Verify

Test the message for a child entry: it holds the parent's alias and
`--collection <child>`, and no `code_` id.
