# Import file edges — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: use
> superpowers:subagent-driven-development to execute this plan task by task.

**Goal:** every explicit include statement in six languages produces the right
file edge.

**Architecture:** each language answers
`LanguageSymbolResolver#resolveFileEdges` from its own resolver folder.
Languages that map one import to one file use the shared
`resolveImportFileEdges` with an `ImportFileMapper`. Languages where one
statement names several files return several edges built with `importFileEdge`,
as `GoImportFileEdgeResolver` does.

**Spec:** `docs/superpowers/specs/2026-12-27-import-file-edges-design.md`

## Global Constraints

- The five rules, the left-out list and the constraints of the spec are binding.
- Tests that exist on `main` may only gain cases. The one exception is
  `tests/core/domains/language/capability/version-pins.json`: refresh digests,
  never raise a version. List the changed pins in the report.
- Every form in the task's list has a positive test on the final file edge
  (source, target, import text) and a near-miss test that yields no edge.
- `src/core/domains/language/` performs no I/O. Project configuration arrives
  the way the TypeScript resolver already receives it.
- Files the extraction gains must survive the worker boundary and the persisted
  extraction, as Go's package-qualified names do.
- A language capability forwards `resolveFileEdges` from its facade
  (`<lang>/index.ts`); the derived test in
  `tests/navigator-enumerations.test.ts` and its neighbours must still pass.

## Impact signals

| File                                                   | fanIn | Note                                  |
| ------------------------------------------------------ | ----- | ------------------------------------- |
| `rust/resolver/strategies/shared.ts`                   | 26    | hub; extend beside it, do not reshape |
| `rust/resolver/workspace-crates.ts`                    | 5     | crate name to directory               |
| `java/walker/walker.ts`                                | 3     | reached by 57 files                   |
| `bash/walker/walker.ts`                                | 3     | reached by 57 files                   |
| `javascript/resolver/javascript-import-file-mapper.ts` | 2     | instability 0.5                       |
| `kotlin/resolver/kotlin-import-file-mapper.ts`         | 1     | instability 0.8                       |

## Task 1: Rust `use` declarations

**Files:** new edge resolver under `src/core/domains/language/rust/resolver/`,
`rust-resolver.ts`, `rust/index.ts`; tests under
`tests/core/domains/language/rust/`.

- [ ] Expand one `use` text into its leaf paths: groups, nested groups, `self`,
      `*`, `as`, leading `::`, `pub use`, raw identifiers.
- [ ] Map each leaf to the declaring file: struct, fn, trait, enum, enum
      variant, const, static, type alias, exported macro, module. A `*` goes to
      the file of the module it opens. If the module file is known but the name
      is not (a re-export, a generated item), the edge goes to the module file.
- [ ] Paths start at `crate`, `self`, `super` (repeated), a workspace crate
      name, or a child module of the current one (2018 style). `#[path]` is not
      followed.
- [ ] A `use` inside an inline `mod x { .. }` counts `super` from that inline
      module, so `use super::*` in `mod tests` stays in its own file and gives
      no edge.
- [ ] `std`, external crates and unknown paths give no edge.

## Task 2: JavaScript re-exports and non-relative specifiers

Covers bead `tea-rags-mcp-js2s9`.

**Files:** `javascript/walker/walker.ts`, `javascript/resolver/`, the source
that feeds project configuration; tests beside the existing ones.

- [ ] `export * from`, `export * as ns from`, `export { a as b } from`, recorded
      with the same export-name fields the TypeScript walker fills
      (`collectReexport`). Reuse it if the grammars allow, do not copy it.
- [ ] `jsconfig.json` `paths` and `baseUrl`, nearest file upwards, `extends`
      included, through the mechanism the TypeScript resolver uses for tsconfig.
- [ ] `#name` through the nearest `package.json` `imports`; string, conditional
      object and `*` pattern values.
- [ ] A workspace package named in the same repository, through its `exports`,
      then `module` / `main`, then `index`. A package that is not in the
      repository gives no edge.
- [ ] Extensionless and directory targets keep today's candidate order.

## Task 3: Java and Kotlin wildcard and top-level imports

**Files:** `java/walker/`, `java/resolver/`, `kotlin/walker/`,
`kotlin/resolver/`, their shared JVM helpers.

- [ ] Java `import a.b.*`: edges to the files that declare types of `a.b` whose
      simple names the importer uses. An explicit import or a type declared in
      the importer's own package wins over the wildcard. Same-package files that
      are reached by the wildcard only by coincidence get no edge.
- [ ] Java `import static a.b.X.*`: edge to the file of `X`.
- [ ] Java import of an annotation type (`@interface`).
- [ ] Kotlin `import a.b.*`: as in Java, and used top-level functions,
      properties and extensions count too.
- [ ] Kotlin `import a.b.name` for a top-level function, constant, property or
      extension, `as` included. Overloads in several files of one package: an
      edge to each declaring file, because the statement includes them all.
- [ ] Package membership comes from the file's `package` declaration, not from
      its directory, in both languages. A project whose directories mirror the
      package keeps every edge it has.
- [ ] Java and Kotlin reach each other's files.
- [ ] The same name declared in several source roots (Kotlin multiplatform
      `expect` / `actual`, copies in Gradle modules): the importer's own source
      root wins, then the common one. Otherwise no edge. A `commonMain` file
      never gets an edge to a platform source set.

## Task 4: Bash `source`

**Files:** `bash/resolver/`, `bash/walker/` when the text is not enough,
`bash/index.ts`.

- [ ] `source` and `.` with a relative path, resolved against the script's
      directory, then against the repository root.
- [ ] A leading part that means "this script's directory" is dropped:
      `$(dirname "$0")`, `$(dirname "${BASH_SOURCE[0]}")`, `${BASH_SOURCE%/*}`,
      `$(cd "$(dirname ..)" && pwd)`, and a variable assigned one of these in
      the same file.
- [ ] Another leading variable (`"$ROOT/lib/x.sh"`): an edge only when exactly
      one project file ends with the remaining path, and that path has a
      directory part.
- [ ] No other expansion is guessed. `/dev/stdin`, `/etc/profile` and process
      substitution give no edge.
- [ ] The false edge to a function named like the extension is gone.

## Task 5: Objective-C `#import`

**Files:** `objc/resolver/`, `objc/walker/`, the codegraph extension map in
`file-extractor.ts`.

- [ ] `.h` files are walked as Objective-C only when the project has a `.m` or
      `.mm` file. C and C++ projects are unchanged, proven by a test.
- [ ] `#import "x.h"`, `"dir/x.h"`, `"../x.h"`, `<Framework/x.h>`, `#include`:
      relative to the importer first, then the only project header whose path
      ends with the given path. Several equal candidates give no edge.
- [ ] System headers give no edge.
- [ ] A class declared in `.h` and implemented in `.m` keeps its method edges:
      the header's declarations must not make an existing target ambiguous.

## Task 6: Documentation and acceptance

**Files:** `website/docs/usage/advanced/boundaries.md`, navigators of the
changed languages, the epic.

- [ ] The page lists which include statements are seen per language and says
      that use without an include is not judged.
- [ ] The orchestrator runs the ten corpora on the merged branch and records the
      table, the reviewed samples and every lost edge in the epic.
- [ ] Live validation on real indexes after the owner's permission.
