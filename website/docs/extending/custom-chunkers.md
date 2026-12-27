---
title: Custom Chunkers
sidebar_position: 3
---

# Custom Chunkers

How chunking works in TeaRAGs and how to extend it — either by adding a new language, tuning existing AST granularity, or implementing a wholly custom chunker for non-code content.

The default path is **tree-sitter + per-language hooks**. Markdown uses **remark** instead (tree-sitter-markdown has compatibility issues with newer tree-sitter versions). Everything unsupported falls back to **character chunker**.

## Chunker Selection

The chunker is picked per file: the extension maps to a language through `LANGUAGE_MAP`, and the language registry (`LanguageFactory`) supplies that language's provider. `TreeSitterChunker#supportsLanguage` answers from the same registry:

| Chunker | When used | Granularity |
|---------|-----------|-------------|
| `TreeSitterChunker` | Language has a provider whose `chunkerHooks` declare `chunkableTypes` | AST-aware — functions, classes, methods |
| Section splitter | Provider sets `isDocumentation` and a `sectionSplitter` (YAML) | Sections the splitter returns |
| `MarkdownChunker` | Provider sets `isDocumentation` without a splitter (remark-based) | Heading hierarchy |
| `RecipeChunker` | Markdown of a sub-collection declared with `type: recipes`, instead of `MarkdownChunker` | One chunk per file |
| `CharacterChunker` | Fallback for everything else | Fixed character windows |

Source: `LANGUAGE_MAP` in `src/core/domains/ingest/pipeline/chunker/language-config/config.ts`, the registry in `src/core/domains/language/provider-sources.ts`.

## The Language Provider Contract

Every language is a `LanguageProvider` (`src/core/contracts/types/language.ts`) under `src/core/domains/language/<lang>/`. The chunker reads two of its parts; the call graph uses the optional `walker` and `resolver`.

```ts
interface LanguageKernel {
  /** Lazy-load the tree-sitter grammar module */
  loadModule: () => Promise<TreeSitterLanguageModule | null>;
  /** npm package the grammar comes from; checked before the provider is used */
  grammarPackage?: string;
  /** Extract the language object from the module (some grammars are nested) */
  extractLanguage?: (mod: TreeSitterLanguageModule, extension?: string) => unknown;
  /** Intermediate scope containers (e.g. Ruby `module A; module B`) and the separator that joins their names into a leaf's `parentSymbolId` */
  scopeContainerTypes?: string[];
  scopeSeparator?: string;
  /** Suffix same-named overloads with `~N` */
  disambiguateOverloads?: boolean;
  /** Decides `Class#method` versus `Class.method` */
  isInstanceMethod: (node: AstNode) => boolean;
}

interface LanguageChunkerHooks {
  /** AST node types that should become chunks */
  chunkableTypes: string[];
  /** If a chunkable node exceeds maxChunkSize, recurse into these child types */
  childChunkTypes?: string[];
  /** Always extract children from containers regardless of size (Ruby-style) */
  alwaysExtractChildren?: boolean;
  /** Mark the language as documentation (filters out of "code" search) */
  isDocumentation?: boolean;
  /** Section cutter of a documentation language that is not markdown */
  sectionSplitter?: DocumentSectionSplitter;
  /** Per-language chunking hooks — composable logic attached to AST walk */
  hooks?: ChunkingHook[];
  /** Custom name extraction for unusual nodes (e.g. RSpec `describe` call expressions) */
  nameExtractor?: (node: AstNode, code: string) => string | undefined;
  /** Child types exempt from the 50-character minimum (signature-only declarations) */
  keepShortChildChunkTypes?: string[];
  // …plus optional per-language shaping hooks (chunk classifier, import-specifier reader, container header, leading-comment rows)
}
```

A language with its own chunking logic keeps it in the provider's `chunking/` folder. Shipping languages: TypeScript, JavaScript, Python, Go, Rust, Java, Ruby, Bash, Swift, Objective-C, PHP, Kotlin, Markdown, YAML. `LANGUAGE_MAP` also binds extensions of languages without a provider; their files go through the character chunker.

`LANGUAGE_DEFINITIONS` in `language-config/config.ts` is a second table: its rows decide which languages count as code or documentation for statistics and filters. The chunker does not read it.

## Adding a New Language

Minimum viable provider, chunks only, no call graph — add Haskell:

```ts
// src/core/domains/language/haskell/index.ts

export const haskellKernel: LanguageKernel = {
  loadModule: async () => import("tree-sitter-haskell"),
  grammarPackage: "tree-sitter-haskell",
  extractLanguage: (mod) => mod.default ?? mod,
  isInstanceMethod: (node) => classifyMethod(node) === "instance",
};

const haskellChunkerHooks: LanguageChunkerHooks = {
  chunkableTypes: ["signature", "function", "data_type", "newtype", "class_declaration"],
};

export class HaskellLanguage implements LanguageProvider {
  readonly kernel = haskellKernel;
  readonly chunkerHooks = haskellChunkerHooks;
}
```

Steps:

1. `npm install tree-sitter-haskell` (or use an existing grammar)
2. Write the provider — pick `chunkableTypes` by inspecting the grammar's node names (tree-sitter playground or `npx tree-sitter parse`)
3. Describe the language in `haskell/capability.ts` and list it in `nativeLanguageCapabilities` (`src/core/domains/language/capability/native.ts`)
4. Register it in `src/core/domains/language/provider-sources.ts`: the name in `NATIVE_LANGUAGES`, the lazy import in `providerSources`
5. In `language-config/config.ts`, add a `LANGUAGE_DEFINITIONS` row so the language counts as code, and map its extensions in `LANGUAGE_MAP` (`.hs` is already there)
6. Add tests under `tests/core/domains/language/haskell/`
7. Run `npm run build && npm test`

Without step 4 the files are still indexed, but by the character chunker. The language inherits all default behaviour: chunks by node type, falls back to character chunking for content outside chunkable nodes.

## When You Need More: Hooks

Some languages have chunking problems that can't be solved by picking node types. Two built-in examples:

### TypeScript hooks — the core pair

Located in `src/core/domains/language/typescript/chunking/`. The core pair:

- `comment-capture.ts` — marks comment row ranges as `excludedRows` in the hook context, so they don't get double-counted by subsequent chunkers.
- `class-body-chunker.ts` — reads `excludedRows` (set by comment-capture) and chunks method bodies.

Order matters: comment-capture runs first, body-chunker second; the chunker applies the language's hooks in array order. The same folder also holds the test-DSL filter and scope chunker that turn Vitest/Jest `describe`/`it` blocks into test chunks.

### Ruby hooks — the core four

Located in `src/core/domains/language/ruby/chunking/` (which also carries the Rake hooks and the migration chunker). The core four:

- `comment-capture.ts` — same role as TypeScript's
- `class-body-chunker.ts` — handles class bodies that aren't pure method definitions (Rails DSL: `belongs_to`, `validates`, `has_many`)
- `rspec-filter.ts` — filters `call` nodes to only include RSpec DSL (`describe`, `context`, `it`)
- `rspec-scope-chunker.ts` — groups `describe` blocks as first-class chunks with the matcher string in the name

Together with `alwaysExtractChildren: true` (methods ALWAYS extracted from class containers, even small ones), these hooks adapt tree-sitter-ruby output to the actual structure of Rails codebases.

### The `ChunkingHook` interface

```ts
interface ChunkingHook {
  name: string;
  process: (ctx: HookContext) => void;
  /** Filter candidate nodes during chunkable/child node discovery */
  filterNode?: (
    node: AstNode,
    code: string,
    filePath: string,
  ) => boolean | undefined;
}
```

Two extension points:

- **`process(ctx)`** — mutates the hook context: append body chunks, mark row ranges, adjust metadata. Runs once per container node (a class, a module) whose children are extracted. The chain stops at the first hook that fills `ctx.bodyChunks`.
- **`filterNode(node, code, filePath)`** — called per candidate node during AST traversal. Return `true` to include, `false` to exclude, `undefined` to defer.

Keep hooks **narrow and named** (`rspec-filter`, not `rubyExtras`). One hook, one concern. Compose via the `hooks: ChunkingHook[]` array in the provider's `chunkerHooks`.

## Adding a Hook to an Existing Language

Say Python codebases need pytest fixture chunks elevated:

1. Create `src/core/domains/language/python/chunking/pytest-fixtures.ts` implementing `ChunkingHook`
2. Barrel-export from `src/core/domains/language/python/chunking/index.ts` as `pythonHooks: ChunkingHook[]` (Ruby's `rubyHooks` is the model)
3. Wire the array into the language's `LanguageChunkerHooks` in `src/core/domains/language/python/index.ts` — today Python uses generic chunking, so this adds its first hook:

```ts
const pythonChunkerHooks: LanguageChunkerHooks = {
  chunkableTypes: ["function_definition", "class_definition", "decorated_definition"],
  childChunkTypes: ["function_definition", "decorated_definition"],
  alwaysExtractChildren: true,
  hooks: pythonHooks, // ← new
};
```

Hooks should be **additive**. If your hook breaks existing chunking for a common pattern, rethink — there's likely a narrower extension point.

## Custom Chunker (Not via Tree-sitter)

If you need a non-AST chunker — e.g. a document format or a DSL with a dedicated parser — you do not replace the engine. `TreeSitterChunker#chunkWithTree` skips tree-sitter for any language whose `chunkerHooks.isDocumentation` is set, and then:

- if the language also declares `chunkerHooks.sectionSplitter` (a `DocumentSectionSplitter` from `src/core/contracts/types/chunker.ts`), the engine maps the sections it returns onto documentation `block` chunks — YAML (`src/core/domains/language/yaml/`) is the model;
- otherwise the file goes to the remark-based `MarkdownChunker`, or to `RecipeChunker` in a sub-collection of type `recipes`.

So a new document format is a section splitter on its language provider:

```ts
// src/core/domains/language/myformat/chunking/section-splitter.ts
export const myFormatSectionSplitter: DocumentSectionSplitter = {
  split(code, { maxChunkSize }) {
    const sections = myParser(code); // never throw: cut an unparseable file into windows
    return sections.map((s) => ({
      content: s.text,
      startLine: s.startLine, // 1-based, inclusive
      endLine: s.endLine,
      headingPath: s.headingPath,
    }));
  },
};
```

Set `isDocumentation` + `sectionSplitter` on the provider's `chunkerHooks`, let its kernel's `loadModule` resolve to `null`, and register the provider as in [Adding a New Language](#adding-a-new-language). A whole new top-level chunker implements `CodeChunker` (`src/core/domains/ingest/pipeline/chunker/base.ts`: `chunk(code, filePath, language)`, `supportsLanguage`, `getStrategyName`); `CharacterChunker` is the smallest implementation.

## Naming Conventions

Match what's in the codebase — future contributors (including the grep they'll run) will be happier:

- Hook file = concern name (`rspec-filter.ts`, not `rubyFilters.ts`)
- One class/function per file
- Barrel re-export from `src/core/domains/language/{language}/chunking/index.ts`
- Arrays named `{language}Hooks` (e.g. `rubyHooks`)

## Testing

Chunker tests use vitest. Mock tree-sitter in tests that don't exercise real parsing; use real grammars for integration tests.

Place tests next to existing patterns:

- Unit tests per hook: `tests/core/domains/language/{language}/chunking/`
- Engine behaviour across languages: `tests/core/domains/ingest/pipeline/chunker/`, one file per behaviour (`module-remainder.test.ts`, `oversized-symbol-split.test.ts`)

See `tests/vitest.setup.ts` for required env vars (`MAX_TOTAL_CHUNKS`, `CHUNKER_POOL_SIZE`).

## Don't Break the Contract

Every chunk must carry:

- Non-empty `content`
- Valid `startLine` / `endLine` (inclusive, matching what's inside `content`)
- Metadata propagated through (language, chunkType, symbolId if nameable)

[`StaticPayloadBuilder`](/architecture/data-model#base--always-present) consumes these to build the base payload. Breaking the contract at chunking time means broken payloads, broken searches, broken git enrichment.

## Where Code Lives

| Concern | Source |
|---------|--------|
| Language registry | `src/core/domains/language/provider-sources.ts` |
| Extension map, code/documentation table | `src/core/domains/ingest/pipeline/chunker/language-config/config.ts` |
| Tree-sitter chunker (default) | `src/core/domains/ingest/pipeline/chunker/tree-sitter.ts` |
| Markdown chunker (remark-based) | `src/core/domains/ingest/pipeline/chunker/markdown-chunker.ts` |
| Character chunker (fallback) | `src/core/domains/ingest/pipeline/chunker/character.ts` |
| Hook interface | `src/core/contracts/types/chunker.ts` (`ChunkingHook`, `HookContext`) |
| TypeScript hooks | `src/core/domains/language/typescript/chunking/` |
| Ruby hooks | `src/core/domains/language/ruby/chunking/` |

## Related

- [Data Model](/architecture/data-model) — what chunking produces as payload
- [Indexing Pipeline](/architecture/indexing-pipeline) — where chunking sits in the pipeline
- [Code Vectorization](/introduction/core-concepts/code-vectorization) — user-facing explanation of chunk granularity choices
- [RFC 0005: Trajectory Enrichment Evolution](/rfc/0005-trajectory-enrichment-evolution) — Ruby DSL chunking problems solved via hooks
