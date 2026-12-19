---
paths:
  - "src/core/domains/ingest/pipeline/chunker/**"
  - "src/core/domains/trajectory/codegraph/**"
---

# symbolId Convention (MANDATORY)

Single project-wide convention defines how chunks + graph rows label method
identity. Chunker (writes Qdrant payload `symbolId`) + codegraph provider
(writes `cg_symbols.symbol_id` in DuckDB) MUST agree on output for same physical
AST node. Mismatch → silent ghost rows: `get_callers`/`get_callees` look up by
codegraph form but user copies chunker form from search result, and vice versa.

## The rule (cross-language, no exceptions)

| symbolId form  | Meaning                                                              |
| -------------- | -------------------------------------------------------------------- |
| `name`         | Top-level function, top-level class, or unscoped symbol.             |
| `Class#method` | **Instance method**. Invoked on an instance (`obj.method()`).        |
| `Class.method` | **Class / static / abstract method**. Invoked on the class itself.   |
| `Outer::Inner` | Ruby `::` and Rust `::` — namespace separator. NOT an instance hint. |
| `Outer.Nested` | Nested class declaration in TS/JS/Python. NOT an instance hint.      |

Reading the form:

- `#` between class and member → instance method (binds `this`/`self`).
- `.` between class and member → class-level (static / classmethod / abstract /
  associated function).
- `::` only in languages whose namespace separator is `::` (Ruby
  modules/classes, Rust modules/types). Methods STILL use `#` / `.` —
  `Acme::User#save` for instance method on `Acme::User`.

## Per-language detection

One detection function powers BOTH chunker + codegraph: `classifyMethod(node)`
in `primitives/ids/symbolid/classify.ts`, read by the chunker
(`TreeSitterChunker#buildSymbolId`) and by each `<lang>NameOf`
(`<lang>/walker/name-of.ts`, returning `methodKind`). Keep lockstep when adding
language.

| Language        | Instance method                                                              | Class / static method                                               |
| --------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **TypeScript**  | `method_definition` without `static` keyword                                 | `method_definition` with `static` keyword                           |
| **JavaScript**  | Same as TypeScript (shared `method_definition` shape)                        | Same as TypeScript                                                  |
| **Python**      | `function_definition` inside class, no decorator                             | `function_definition` decorated with `@classmethod`/`@staticmethod` |
| **Ruby**        | `method` (`def foo`)                                                         | `singleton_method` (`def self.foo`)                                 |
| **Go**          | `method_declaration` (has a receiver)                                        | `function_declaration` (top-level — gets `name` form, no parent)    |
| **Java**        | `method_declaration` without `static` in modifiers                           | `method_declaration` with `static` in modifiers                     |
| **Rust**        | `function_item` with a `self` / `&self` parameter                            | `function_item` without `self` (associated function)                |
| **Swift**       | `function_declaration` without `static`/`class` modifier; `init_declaration` | `function_declaration` with a `static`/`class` modifier             |
| **Bash**        | n/a (no class concept — only top-level functions)                            | n/a                                                                 |
| **PHP**         | `method_declaration` without a `static_modifier` child                       | `method_declaration` with a `static_modifier` child                 |
| **Kotlin**      | `fun` in a class or object body, outside a companion object                  | `fun` in a companion object                                         |
| **Objective-C** | Method declaration or definition with the `-` keyword                        | Method declaration or definition with the `+` keyword               |

A TypeScript class member can also be declared as a FIELD bound to a function
(`class F { request = async () => {} }`) — a `public_field_definition`, not a
`method_definition`. It takes the same two forms by the same rule: `F#request`
without the `static` keyword, `F.request` with it. Only the codegraph side names
it (bd tea-rags-mcp-5ldqu); the chunker carries the field inside the class
chunk, which is the codegraph-only-id direction the invariant permits — see
"Where the convention is implemented" below.

An OBJECT-LITERAL method (TypeScript and JavaScript) takes `#` only when the
literal is the value a NAMED function returns — `return { … }` or an arrow's
expression body, from a `function_declaration`, a `method_definition`, or a
declarator-bound function expression:
`function createDeletionOutcome() { return { isFullSuccess() {} } }` →
`createDeletionOutcome#isFullSuccess`. It is invoked on the function's result
with `this` = the literal, the instance a constructor would produce (bd
tea-rags-mcp-39xca.19). Every other literal keeps the namespace `.`: a named
literal (`const X = { m() {} }` → `X.m`, also when a function returns `X`), a
call argument, an anonymous callback's value. A helper declared inside a
function is a nested scope, not a member: `parse.close`.

Constructors instance-bound (`Class#constructor`) per convention — initialize an
instance even though invoked via `new Class()`.

## Where the convention is implemented

- `src/core/primitives/ids/symbolid/classify.ts`
  - `classifyMethod(node)` — the per-language `instance` / `static` detection
    BOTH producers consult, dispatched by node type
  - `class-property-function.ts` beside it — the TypeScript class-FIELD gate,
    reading `classifyMethod` for the kind
  - `factory-returned-literal.ts` beside it — the factory-returned literal gate
    `classifyMethod` reads for an object-literal method, plus
    `enclosingFactoryScopeNames`, the declarator-bound factory segment the
    chunker adds because that factory is never a chunk container
- `src/core/domains/ingest/pipeline/chunker/tree-sitter.ts`
  - `TreeSitterChunker#buildSymbolId(name, parentName, methodKind, scopeSeparator)`
    — passes `classifyMethod(node)` to the `SymbolIdComposer`, which picks `#`
    vs `.`
- `src/core/domains/language/kernel/collect-symbols.ts`
  - `joinSymbol(composer, composed, child, scopeSeparator)` — composes fqName
    via the same `SymbolIdComposer` from `child.methodKind` (`"instance"` → `#`,
    `"static"` → `.`), otherwise the language's `scopeSeparator`
- `src/core/domains/language/<lang>/walker/name-of.ts`
  - `<lang>NameOf(node)` — returns `NamedSymbol` with `methodKind` from
    `classifyMethod`
- `src/core/domains/language/<lang>/resolver/<lang>-resolver.ts`
  - For `this.X()` / `super.X()` calls, target id is
    `${enclosingClass}#${call.member}` (instance form). Static dispatch via
    `this.staticHelper` falls through to the `.` form lookup.

## When you add a new language

1. Add `<lang>NameOf` in `<lang>/walker/name-of.ts` returning
   `{ name, descendsInto, methodKind }`, taking `methodKind` from
   `classifyMethod(node)`.
2. Extend `classifyMethod(node)` in `primitives/ids/symbolid/classify.ts` with
   the matching per-language branch — the chunker reads the same function and
   writes Qdrant payload symbolId, which MUST agree with codegraph DB.
3. Update `<lang>-resolver.ts` to use `#`/`.` forms when constructing
   intra-class fqNames (mirror `ts-resolver.ts`).
4. Add row to "Per-language detection" table above.
5. Cover convention in tests:
   - `tests/core/domains/ingest/pipeline/chunker/tree-sitter-chunker.test.ts` —
     instance + class method emit different separators
   - `tests/core/domains/trajectory/codegraph/symbols/provider.test.ts` — both
     forms reach cg_symbols with the right separator
   - `tests/core/domains/language/<lang>/resolver/` — `this.X()` resolves to
     `Class#X`, `Class.staticX()` resolves to `Class.staticX`

## Anti-patterns

- **Don't use `.` as catch-all separator.** Method calls between class and
  member need `#`/`.` distinction or `get_callers` returns wrong row.
- **Don't "fix" symbolIds at query time.** Chunker + codegraph both PERSIST the
  symbolId — fixing after the fact means rewriting both Qdrant payload +
  cg_symbols rows. Get persistence right.
- **Don't introduce third separator** (e.g. `::` for static methods to "make
  more readable"). One project, two separators between class and member: `#` and
  `.`. Anything else = bug.
- **Don't hardcode per-language separator outside the two files listed above.**
  Writing `join("#")` or `join(".")` in a resolver, derived signal, explore
  strategy, or stats accumulator — back out, add helper consulting canonical
  detection logic.

## Verification checklist

Before merging change touching symbolId composition:

1. `npx vitest run tests/core/domains/ingest/pipeline/chunker` — chunker
   produces expected separator per language.
2. `npx vitest run tests/core/domains/trajectory/codegraph` — codegraph produces
   same separator for same physical AST node.
3. Live MCP check on tea-rags self-test (see
   `.claude/skills/test-self-reindex/SKILL.md`): pick instance method, confirm
   appears as `Class#method` in BOTH `find_symbol(symbol: "Class#method")`
   payload AND `get_callers(symbolId: "Class#method")` returns non-empty when
   called by at least one other symbol in same file.
