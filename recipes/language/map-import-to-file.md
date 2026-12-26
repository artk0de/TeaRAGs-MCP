---
when:
  - find the file that an import statement refers to
  - the graph has edges to files that do not exist in the project
  - a package import is taken for a project file or the other way round
  - support path aliases or package imports so file dependencies point to the
    right source
  - an import with a file extension or an alias has no dependency on the file it
    names
when_on_review:
  - the diff adds or changes code that turns an import specifier, a package name
    or a path alias into a file path
  - the diff changes the project, external or unknown answer for an import
  - the diff adds or changes a test in a resolver that a candidate file exists
what:
  Answer through the language's ImportFileMapper with project, external or
  unknown, and check files in the symbol table instead of on disk
tags: [language, imports, call_graph]
paths:
  - "src/core/domains/language/*/resolver/**"
  - "src/core/domains/language/kernel/**"
---

# From an import to a file

`ImportFileMapper` in `src/core/contracts/types/language.ts` is the one place
per language that knows its module rules. `kernel/import-file-edges.ts` turns
the answers into edges.

| Answer     | Meaning                                    | Consumer                   |
| ---------- | ------------------------------------------ | -------------------------- |
| `project`  | an indexed file                            | file edge                  |
| `external` | library or standard library                | no edge, call is external  |
| `unknown`  | not decidable, such as a namespace package | no edge, keep the fallback |

1. Build candidate paths, then keep the one the table holds, as
   `src/core/domains/language/javascript/resolver/javascript-import-file-mapper.ts`
   does with `ctx.symbolTable`.
2. Never return a path only because the rules produce it.
3. Never treat `unknown` as `external`: it removes first-party calls from the
   resolve rate.
4. One mapper instance per resolver; every strategy asks that one.
5. Cover specifiers that already carry an extension, in tests too.

Java returned the path built from the package name as the target. In a Maven
layout, and for each JDK import, that file did not exist (vfmfg). An import of
`./x.ts` was mapped to `x.ts.js` and lost its edge (x9qsh).

The mapper runs per import and per unresolved call, so a disk check there costs
tens of thousands of system calls, and the disk may already differ from the
indexed state. TypeScript's `ts-path-mapper` still probes the disk; that is the
known exception, not a pattern to copy.
