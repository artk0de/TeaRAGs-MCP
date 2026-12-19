---
name: add-language-hook
description:
  Add chunker hook splitting a language's source files into searchable chunks
  (classes, functions, comments) in ingest pipeline. Triggers on "add Kotlin
  support", "improve TypeScript class chunking", "fix Ruby comment extraction",
  "add language X". NOT for tweaking generic chunker behavior — edit chunker
  base directly for language-agnostic changes.
---

# Add Language Hook

Add chunking hook for new/existing language in ingest pipeline.

Hooks live in `src/core/domains/language/<language>/chunking/`.

## Step 1: Check if the language directory exists

Look in `domains/language/<language>/` for an existing `chunking/` directory.

- **Exists** — adding new hook to existing language. Read
  `<language>/chunking/index.ts` for current hook chain.
- **Doesn't exist** — adding hooks for new language. Create
  `<language>/chunking/` directory.

## Step 2: Understand the hook interface

Read `ChunkingHook` / `HookContext` in `contracts/types/chunker.ts` (re-exported
by `chunker/hooks/types.ts`, which also holds the runtime `createHookContext`).
Every hook implements:

```typescript
interface ChunkingHook {
  name: string;
  process: (ctx: HookContext) => void;
  filterNode?: (
    node: AstNode,
    code: string,
    filePath: string,
  ) => boolean | undefined;
}
```

`HookContext` provides:

- **Read-only**: `containerNode`, `validChildren`, `code`, `codeLines`,
  `config`, `filePath`
- **Mutable**: `excludedRows`, `methodPrefixes`, `methodStartLines`,
  `methodChunkTypes`, `containerChunkType`, `bodyChunks`, `skipChildren`

Hooks mutate context in order. Earlier hooks populate state later hooks read
(e.g. comment-capture populates `excludedRows`, body-chunker reads it).

## Step 3: Create the hook file

Create `<language>/chunking/<hook-name>.ts`. Follow existing patterns:

- `comment-capture.ts` — extracts doc comments, marks rows excluded
- `class-body-chunker.ts` — splits large class bodies into method-level chunks

Name exported hook: `<language><Purpose>Hook` (e.g. `rubyCommentCaptureHook`,
`typescriptBodyChunkingHook`).

## Step 4: Create or update the barrel

`<language>/chunking/index.ts` exports ordered hook array:

```typescript
import type { ChunkingHook } from "../../../../contracts/types/chunker.js";
import { myCommentCaptureHook } from "./comment-capture.js";
import { myBodyChunkingHook } from "./class-body-chunker.js";

export const <language>Hooks: ChunkingHook[] = [
  myCommentCaptureHook,   // Order matters: comment-capture first
  myBodyChunkingHook,     // Body chunker reads excludedRows
];
```

## Step 5: Register on the language provider

Edit `domains/language/<language>/index.ts`. Add the barrel's array as the
`hooks` property of the language's `LanguageChunkerHooks` object (contract in
`contracts/types/language.ts`), which the provider exposes as `chunkerHooks`:

```typescript
import { <language>Hooks } from "./chunking/index.js";

const <language>ChunkerHooks: LanguageChunkerHooks = {
  // ... existing config ...
  hooks: <language>Hooks,
};
```

`LANGUAGE_DEFINITIONS` in `chunker/language-config/config.ts` carries no hooks:
a language with a native provider takes them from the provider. No provider yet
→ add the `domains/language/<language>/` vertical first (see
`.claude/rules/domains-language.md`).

## Step 6: Write tests

Tests go in `tests/core/domains/language/<language>/chunking/`. Follow existing
test patterns in `typescript/` or `ruby/` directories.

Each hook gets own test file testing `process()` with real `HookContext` (use
`createHookContext()` from `chunker/hooks/types.ts`).

## Step 7: Verify

```bash
npx tsc --noEmit
npx vitest run tests/core/domains/language/<language>/chunking/
```
