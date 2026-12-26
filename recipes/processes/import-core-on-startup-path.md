---
when:
  - use a core class from a hook or a command that must start fast
  - the session start hook takes longer than it did in the last version
  - add a worker process or an update check that uses a part of the core
  - print one more fact about the project at session start or on each prompt
  - a short CLI command takes seconds just to load modules
when_on_review:
  - the diff adds or changes an import from src/core in src/bootstrap/
  - the diff adds or changes an import from src/core in src/cli/prime/
  - the diff changes an import or export in src/core/api/entry-points/
what:
  Import it through a narrow entry point in src/core/api/entry-points/, never
  through the core/api barrel or from api/internal
triggers:
  - "core/api/internal/"
check: "core/api/entry-points/"
tags: [startup, layering]
paths:
  - "src/bootstrap/**"
  - "src/cli/prime/**"
  - "src/core/api/entry-points/**"
---

# Imports on a short-lived path

```ts
// src/core/api/entry-points/prime/index.ts
export { CollectionRegistry } from "../../../domains/maintenance/registry/index.js";
export { resolveWorkingTree } from "../../internal/collection-resolver.js";
export type { CollectionEntry } from "../../../contracts/types/registry.js";
```

1. Reuse an entry point of the same use case: `prime`, `auto-update`,
   `codegraph-worker`, `indexed-file`.
2. Otherwise add `entry-points/<use-case>/index.ts` that re-exports only what
   this path needs.
3. Import types with `import type`; they load nothing.
4. The modules behind it stay lean too. `collection-resolver.ts` imports its
   errors from `api/public/errors.js`, not from the `api/public` barrel, because
   the barrel loads the embedded database daemon.

The full server and commands that build the App use the `core/api` barrel as
usual.

## Why

Evaluating the barrel costs about 350 ms, on every hook call. The direct import
from `api/internal` avoids that and breaks the layer guard (bd
tea-rags-mcp-ueplg). A tidy-up that moved one import to the public barrel put
the daemon back on the prime path (commit 57bca264c).

## Verify

`npx vitest run tests/cli/prime-agent-imports.test.ts tests/bootstrap/bootstrap-import-direction.test.ts`
