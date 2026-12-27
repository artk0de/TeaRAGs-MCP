---
title: Declared Architecture Boundaries
sidebar_position: 6.4
---

# Declared Architecture Boundaries

You write down which layers your project has and which may depend on which, in
`.tea-rags/boundaries.yml`. TeaRAGs then judges the code against that file:

- the [architecture report](./mcp-tools.md) lists every forbidden import;
- planned edges answer "may this file import that one?" before the code exists;
- `review_changes` reports the forbidden imports a diff introduces;
- for ESLint projects, a generated rule enforces the same file in your editor and
  CI.

Without the file, nothing changes. TeaRAGs never infers an architecture for this
feature. Removing the file later does not turn off the ESLint rule: delete
`.tea-rags/generated/boundaries.eslint.mjs` and its import in your config too.

## Getting started

1. Write `.tea-rags/boundaries.yml`. If your linter already restricts imports,
   run `tea-rags boundaries import`, review the draft and save it under that
   name. To see what a draft would break before you adopt it, index the project
   (step 4) and run `tea-rags boundaries check --draft`.
2. Run `tea-rags boundaries sync` to write the linter's rule file.
3. [Load that file](#eslint) from your linter config.
4. Index the project: `tea-rags index-codebase --wait-enrichments`. Without an
   index, `check` exits `2`.
5. Run `tea-rags boundaries check`.

Without a supported linter, skip steps 2 and 3. For step 1, start from the
example under [A first file](#a-first-file).

### Let an agent draft it

The `calibrate-boundaries` skill of the `tea-rags-setup` plugin does these steps
with you, once the project is indexed:

```
/tea-rags-setup:calibrate-boundaries
```

It drafts the layers from your ESLint rules or from the directories, counts the
imports between them, and asks about each import that looks wrong: forbid it,
allow it, or make an exception. It writes `boundaries.yml` only after you agree,
and it does not edit your source code. Run it again when the code has outgrown
the file.

## A first file

A layer is a name, the files it owns, and the layers it may depend on. An import
from one layer into another that is not listed is a violation. For a Python
service:

```yaml
# .tea-rags/boundaries.yml
version: 1
layers:
  domain:
    paths: ["app/domain/**"]
    mayDependOn: []
  infrastructure:
    paths: ["app/infrastructure/**"]
    mayDependOn: [domain]
  web:
    paths: ["app/web/**"]
    mayDependOn: [domain, infrastructure]
```

For a TypeScript project:

```yaml
version: 1
layers:
  auth-pages: # above the other pages: the first match owns a file
    paths: ['src/app/\(auth\)/**']
    mayDependOn: [features, domain]
  pages:
    paths: ["src/app/**"]
    mayDependOn: [features]
  features:
    paths: ["src/features/*/**"]
    isolated: true # features/billing may not import features/search
    mayDependOn: [domain]
  infrastructure:
    paths: ["src/infrastructure/**"]
    mayDependOn: [domain]
  domain:
    paths: ["src/domain/**"]
    mayDependOn: [{ layer: infrastructure, typeOnly: true }] # `import type` only
exceptions:
  - from: "src/domain/legacy-report.ts"
    to: "src/infrastructure/db.ts"
    reason: "moves behind a port in the next release"
```

## Format

| Key | Meaning |
| --- | --- |
| `version` | Required, `1`. |
| `layers.<name>` | Layers are tried in the order written. The first match owns a file. A name cannot be all digits. |
| `paths` | Required. Repo-relative [picomatch](https://github.com/micromatch/picomatch) globs. |
| `mayDependOn` | Required, `[]` for none. Layer names, or `{ layer, typeOnly: true }`. Not transitive, and a layer never lists itself. |
| `isolated` | Slices of the layer must not import each other. A slice is one value of the first `*` path segment, so every glob of the layer needs one. |
| `exceptions` | `from` and `to` globs plus a mandatory `reason`. An excepted import is listed with its reason; an exception no import needs is reported as stale. |

Imports inside one layer are allowed unless the layer is isolated. A file no
layer owns is not judged: the report counts such files and names their largest
directories, so you can adopt the file one layer at a time.

A mistake in the file (unknown key, unknown layer, a glob that cannot match) is
an error that names the file and the key, never a rule that silently does
nothing. There is no `boundaries.local.yml`: architecture is shared, and that
file is rejected.

A declaration that cannot be read (no permission, a directory in its place, a
dangling symlink) is invalid in the same way, not absent. The architecture
report, planned edges and `review_changes` then say why the boundaries were not
judged and still answer everything else.

### Two glob traps

**Carving files out of a layer.** A leading `!` is rejected. Declare a layer
with the narrower glob above the wider one, as `auth-pages` does.

**Parentheses and brackets.** In a glob, `( )` is a group and `[ ]` a character
class, so `src/app/(auth)/**` would match `src/app/auth/`. An unescaped `( )` or
`[ ]`, or a lone parenthesis, is rejected, and the error names the escaped
spelling. Escape them in an unquoted or single-quoted YAML string:
`'src/app/\(auth\)/**'`,
`'src/app/\[id\]/**'`. Extglobs such as `@(a|b)` stay valid; write other
alternatives with braces, `{a,b}`.

### Per-domain files

`.tea-rags/boundaries/<domain>.yml` adds rules for one directory. It has the same
format plus a `root`, and every glob and exception side must start with it:

```yaml
version: 1
root: src/features/billing
layers:
  model:
    paths: ["src/features/billing/model/**"]
    mayDependOn: []
  io:
    paths: ["src/features/billing/io/**"]
    mayDependOn: [model]
```

It judges only imports with both ends under `root`. An import must pass every
rule set that covers it, so a domain file can tighten `boundaries.yml` and never
loosen it; a project-level exception does not silence a domain rule. A domain
file without `boundaries.yml` is an error, and subdirectories of `boundaries/`
are rejected.

## Commands

Each takes an optional project path (default: the current directory) or
`--project <alias>`. All three run your linter's config, which is your project's
own code; only `check --draft` does not.

The project root is the nearest directory at or above that path that holds
`.tea-rags/boundaries.yml`, looking no higher than the git top level. Without
one, the root is the git top level, or the given directory outside git. For
`check --draft`, a directory that holds the draft counts as well.

| Command | Does | Exit codes |
| --- | --- | --- |
| `tea-rags boundaries import [--linter eslint] [--force]` | Writes `.tea-rags/boundaries.draft.yml` from the `no-restricted-imports` rules you already have. Never touches `boundaries.yml`. | `0` written; `1` refused (the draft exists) or failed |
| `tea-rags boundaries sync` | Writes the linter's rule file from `boundaries.yml`. Never edits the linter's own config. | `0` done or nothing declared; `1` failed |
| `tea-rags boundaries check [--linters-only] [--json]` | Checks the code (needs an [index](/usage/advanced/project-registry)) and the linter. | `0` checked and all agrees, or nothing declared; `1` a violation, or a linter not in sync; `2` a part could not be checked |
| `tea-rags boundaries check --draft [--json]` | Checks the code against `.tea-rags/boundaries.draft.yml` instead. Does not read `boundaries.yml` or the per-domain files, checks no linter and writes nothing. Not together with `--linters-only`. | `0` checked and all agrees; `1` a violation; `2` no draft, an invalid draft, or a part could not be checked |

A path that does not exist exits `2` from `check` and `1` from `import` and
`sync`. `check` exits `2`, even if it also found violations, when the
declaration is invalid, a linter check fails, or the code cannot be fully
judged. It prints the reason and what to do:

- there is no index, or its code graph has no files;
- codegraph enrichment is unfinished or failed (index with
  `--wait-enrichments`);
- a source file that a layer owns is not in the index, for example after an edit
  of `.tea-rags/collections.yml` or `.contextignore` (reindex);
- a [sub-collection](./collections.md) holds source files that a layer owns
  (only the main collection is judged);
- layers own no indexed file, or own files of which not one import was judged;
- an older version of tea-rags built the code graph of a language that layers
  own files of. This happens after an upgrade, to Go projects in this release;
  run the command `check` prints, `tea-rags index-codebase --project <alias>
  --force-enrichments codegraph --languages <lang>`;
- a changed file cannot be parsed, or the graph for your changed code is not
  ready;
- the working tree cannot be compared with the index;
- the project is not a git repository (only `--linters-only` can pass there).

A linter is "not in sync" when its generated file is stale, when the config does
not load it, when the config turns the rule off or down to a warning for some
files, or when the config is unsupported: a legacy format, or ESLint configured
only below the project root.

A draft from `import` is a starting point. A linter only says what is forbidden,
so each permission is commented with how many imports use it (when the project is
indexed). Rules with no counterpart are listed as comments, and restrictions
written for path aliases are only listed.

## ESLint

`sync` writes `.tea-rags/generated/boundaries.eslint.mjs`. Commit it: it is
self-contained, so ESLint does not need TeaRAGs. A flat config
(`eslint.config.js`) at the project root is required: `.eslintrc`,
`package.json#eslintConfig` and a monorepo that has configs only in its packages
are not supported. A config below the root counts only when a layer owns a
JavaScript or TypeScript file under its directory; configs in test, fixture and
example directories never count. Load the file once, last in that config:

```js
import boundaries from "./.tea-rags/generated/boundaries.eslint.mjs";

export default [/* existing entries */ ...boundaries];
```

In a CommonJS config this needs Node 20.19+ or 22.12+:

```js
module.exports = [/* existing entries */ ...require("./.tea-rags/generated/boundaries.eslint.mjs").default];
```

If a package has its own flat config beside the root one, load the file there
too, by a path relative to that config
(`../../.tea-rags/generated/boundaries.eslint.mjs` in `packages/web`). `sync`
prints the line for each config.

Then:

- Exclude `.tea-rags/generated/` from formatters. A reformatted file is stale.
- TypeScript files are checked only if another config entry (with a TypeScript
  parser) matches them.
- Path aliases are read from the root `tsconfig.json` when `sync` runs, so run it
  again after changing them. An alias the rule cannot follow is listed by `sync`.
  An alias declared only in a referenced config (`tsconfig.app.json`, the Vite
  layout) is neither followed nor listed, so ESLint passes imports written with
  it.
- An alias declared in a package's own `tsconfig.json`, a `baseUrl`-only import
  (`src/b/index`, the NestJS style) and a workspace package name (`@acme/b`) are
  not followed either, so ESLint passes them.
- `import { type A } from "./x"` counts as a runtime import. Against a
  `typeOnly` permission, write `import type { A } from "./x"`.

### Keeping it current

Pre-commit, so the generated file never lags the declaration:

```sh
if git diff --cached --name-only --no-renames | grep -qE '^(\.tea-rags/boundaries(\.yml|/)|tsconfig)'; then
  npx tea-rags boundaries sync || exit 1
  [ ! -d .tea-rags/generated ] || git add .tea-rags/generated
fi
```

CI, which needs the project's dependencies but no index:

```sh
npx tea-rags boundaries check --linters-only
```

It fails on a stale or unwired rule file and on an invalid declaration; your
ordinary ESLint step finds the violations. In a language without a linter adapter,
CI cannot enforce the boundaries without an index.

## Reviews and planned edges

The architecture report takes `detectors: ["declaredBoundaries"]` and groups
violations by layer pair: `forbidden`, `isolation` or `typeOnlyBreach`, with each
file import behind it.

`plannedEdges: [{ source, target }]` answers from the two paths alone, so it
works for files you have not created. It therefore says `forbidden` for a test
file too, though the report and the review leave tests out. Each edge gets a
`boundary.verdict`:

| Verdict | Meaning |
| --- | --- |
| `allowed` | Fine. |
| `allowedTypeOnly` | Fine as a type-only import, forbidden at runtime. |
| `forbidden` | With the breach, both layers and the yml that says so. |
| `excepted` | An exception covers it; its reason is given. |
| `unassigned` | A file no layer owns, so there is no rule. |

`review_changes` reports the violations a diff introduces: a new import, an
`import type` turned into a runtime import, a file moved to a layer where its old
import is forbidden. It also reports a generated linter file that exists and is
out of date, or one the diff deleted. A missing file that was never generated is
reported by `check` only.

An import that was there before, with its target still in the same layer, is not
new, even when the target moved or became a package or barrel. An import
rewritten to a newly created file, such as a barrel in front of a moved module,
counts as old only when git recognises the move and the new file imports or
re-exports the moved module. A module rewritten so much that git sees no rename
shows up as new.

Three breaches are silent in a review:

- a file moved into a forbidden layer, when the file importing it is not part of
  the diff (the report lists it);
- an import of a file that does not exist yet (the report judges it by its path);
- an existing import that the diff's own edit of the yml makes forbidden (the
  report lists it).

A diff that edits `tsconfig.json` `paths` resolves the imports of both sides by
the new aliases. A renamed alias can then list old breaches as new, and a
repointed one can hide a new breach.

## When there is a violation

Fix the import. Invert it (an interface in the layer that may be depended on),
move the file to the layer it belongs to, or, if only a type is needed, make the
import type-only (`import type`, or `if TYPE_CHECKING:` in Python). If the dependency is intended, change the declaration: add it to
`mayDependOn`, or add an exception with its reason. That is a decision for
whoever owns the architecture, not a way to get a check to pass. For a stale rule
file, run `tea-rags boundaries sync`; do not edit the file.

## Which languages are judged

Only an import written in the source is judged, so coverage follows how completely
TeaRAGs turns each language's imports into file edges. An import whose target is
missing or ambiguous gives no edge rather than a guess, so every result is a lower
bound.

Code that uses another file without importing it is not judged: a class of the same
Java or Kotlin package, a fully qualified name, a Rust path such as
`crate::a::run()` written in place.

| Language | Judged | What is missed |
| --- | --- | --- |
| TypeScript | Nearly fully within one package: relative `import`, re-exports, `require`, literal `import()`, the root `tsconfig` `paths`. `import type` is type-only. | Between monorepo packages: a workspace package (`@acme/b`), an alias in a package's own `tsconfig`, a `baseUrl`-only import (`src/b/index`). The generated rule misses them too. Also `import a = require()` (ESLint judges it, TeaRAGs does not) and computed specifiers. |
| Python | Fully for `import` and `from`. Imports under `if TYPE_CHECKING:` are type-only. | Dynamic imports (`importlib`). |
| Ruby | Fully for constant references and requires. | Constants built from strings. |
| Go | Fully for project package imports. An import points at the files declaring the names used. | Constants, package variables, blank and dot imports are not traced to a declaration: the import points at one file of the package. Test files. |
| JavaScript | Nearly fully: `import`, `export … from`, `require`, literal `import()`, `jsconfig` `paths` and `baseUrl`, `#imports`, workspace packages. | Computed specifiers. A workspace package whose `exports` give `import` and `require` different files. Packages more than four directories below the project root. |
| Java | Nearly fully: single-type, static and wildcard imports. A wildcard points at the files whose names the importer uses. | Same-package use and fully qualified names: neither has an import. A class kept in several modules when the source sets do not tell which one is meant. |
| Kotlin | Nearly fully: types, top-level functions, properties, type aliases and wildcards, whether or not directories mirror packages. In a multiplatform module, common code points at the `expect` file. | Same-package use and fully qualified names. A function or property used through a wildcard when any class of the project has a member of that name. Custom source sets that depend on each other in a way their names do not show. Names declared in a file the parser cannot read in full. |
| Rust | Nearly fully: every form of `use` (grouped, glob, renamed, `pub use`), for all items and modules, across workspace crates. | `mod a;` (it composes a crate, it does not import), paths written inline without a `use`, modules included with `#[path]`, `extern crate … as`, items a macro generates, crates more than four directories below the project root. |
| PHP | Partly, only when directory names equal the namespace. In a PSR-4 layout with `src/` or `app/`: not at all. | `require`, `use function`, `use const`, traits, inline names. |
| Bash | Partly: `source` and `.` with a relative path, or one built on the directory of the script. After any other variable (`$ROOT/lib/x.sh`) the rest of the path counts when it has a directory and exactly one project file ends with it. | Other paths from a variable, absolute paths, and scripts without a shell extension, which are not indexed. |
| Objective-C | Not at all. | |
| Swift | Not at all: Swift has no per-file imports, and edges derived from calls are not judged. | |
| C, C++, C# | Not at all: there is no code graph for them. | |

The file edges of Go, Rust, JavaScript, Java, Kotlin and Bash are new or much more
complete. In a project indexed before this release, rebuild them once, naming the
languages the project uses:
`tea-rags index-codebase --project <alias> --force-enrichments codegraph --languages rust,java`.
The file-level signals of such a project move with the new edges: fan-in, page
rank, cycles, layering and instability. Call edges do not change.

The report names unjudged languages in `languages.notJudged`: those with a file
some layer owns and no import leaving any of their files. A language can land
there only because none of its files imports anything. `check` is broader and
lists every language of the code graph that was not judged. Two cases are not
flagged: a "partly" language counts as judged as soon as one of its imports is,
and C, C++ and C# are never named.

## Limits

- Judging the code needs an index with [codegraph](./codegraph-enrichments.md),
  which is on by default.
- Calls are not judged, only imports. A call through an interface into another
  layer is dependency inversion, not a breach. Edges added by a residual model
  are not judged either.
- TeaRAGs leaves out tests, scripts, fixtures and other code whose path marks it
  as non-production. A file that merely looks like a test helper, because only
  tests reach it, is judged when a layer owns it and left out when none does.
  ESLint judges every file it lints, and an import of any existing file of the
  repository, whatever its extension (`.json`, styles).
- A Vite query import (`../b/x?raw`) is judged by TeaRAGs against a file that
  does not exist, and ESLint says nothing about it.
- Neither tool sees an `import("…").X` type or an `import()` of a template
  literal.
- Files the index drops (an uppercase extension, secrets) are not judged, and
  nothing names them.
- Imports of external packages are outside the format. Keep those bans in your
  linter.
- ESLint says nothing about an import whose target file does not exist. TeaRAGs
  judges it by its path and reports it.
- For JavaScript importers ESLint also follows aliases and maps `.js` to `.ts`,
  so it can report more than TeaRAGs.
- `check` does not see `eslint-disable` comments.
- Content of a git submodule changed since the last index is not noticed, so
  reindex after updating one.
- ESLint is the only linter adapter so far. See
  [Adding a linter adapter](/extending/adding-linter-adapters).
