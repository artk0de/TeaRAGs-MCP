# Import statements produce file edges — design

Epic: `tea-rags-mcp-d9z2r`. Approved by the owner on 2026-12-27.

## Problem

A file edge records that one file includes another. Fan-in, cycles, PageRank,
the architecture report and declared boundaries all read these edges. A survey
of every import form (comments on the epic) found that Rust, JavaScript, Java
and Kotlin lose many forms, and that Bash and Objective-C produce no edge at
all. `tea-rags boundaries check` therefore passes code that breaks a rule.

Rust, Bash and Objective-C still use `defaultImportFileEdges`
(`resolution-runner.ts`). It invents a call from the last segment of the import
text and asks the call resolver for a target. That answers a different question:
a Bash `source x.sh` can land on an unrelated function named `sh`.

## Rule for every language

1. Only an explicit include statement creates a file edge.
2. The edge goes to the project file that declares the included name. When the
   statement names a module or a file, the edge goes to that file.
3. When a statement includes a whole package or a type's members by wildcard,
   the edges go to the files whose names the importer uses. Without a used name
   there is no edge.
4. When the target is not found, or two files fit equally well, there is no
   edge. A miss is better than a false edge.
5. A file never gets an edge to itself.

Go already follows this rule (`GoImportFileEdgeResolver`), apart from its
representative file for a package with no used name. That exception stays in Go.

## Scope

| Language    | Forms that gain an edge                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Rust        | `use` with `{..}`, nested groups, `self`, `*`, `as`; modules, traits, enums, consts, statics, type aliases, macros by path; `pub use` |
| JavaScript  | `export * from`, `export {x} from`; `jsconfig.json` `paths` / `baseUrl`; `#imports`; workspace packages of the same repository        |
| Java        | `import a.b.*`, `import static a.b.X.*`, annotation types                                                                             |
| Kotlin      | `import a.b.*`; top-level functions, constants, properties and extensions; directories that do not mirror the package                 |
| Bash        | `source` and `.` with a path that can be read from the text                                                                           |
| Objective-C | `#import` and `#include` of project headers; `.h` joins the graph only in a project that has `.m` or `.mm` files                      |

Left out on purpose:

- Rust `mod a;`. It is composition: a crate root would depend on every module
  and each module that uses the root would close a cycle.
- Objective-C `@class`. It is a forward declaration.
- Use without an include: same package, inline qualified names, inline Rust
  paths. The boundaries page says so, and a separate bead tracks it.
- PHP. It is contributor-only (owner, 2026-10-04) and has its own bead.

## Constraints

- Method edges do not move. New file edges are computed beside the imports the
  call resolver reads, so a changed method edge is a finding to explain. The
  JavaScript re-export is the one form that adds an import record.
- No file edge that exists today and is right may disappear.
- Walker versions stay as they are: every language here was already raised after
  v1.54.0, so users recompute once. Only the digest pins move.
- Objective-C shares `.h` with C and C++. If its measurement shows false edges
  that cannot be removed, it leaves this release.

## Measurement

`scripts/codegraph-chain-tally.ts --dump-edges --dump-file-edges` runs on ten
open projects before and after. The two method-edge dumps are compared line by
line. New file edges are checked against the source: all of them when a corpus
gains up to 100, otherwise a random sample of 100. Every lost edge is examined.
