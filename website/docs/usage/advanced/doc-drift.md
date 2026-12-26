---
title: Doc References & Doc Drift
sidebar_position: 6.2
---

# Doc References & Doc Drift

When [codegraph](./codegraph-enrichments.md) is enabled, TeaRAGs also reads your
markdown. Every doc section that cites a symbol or a file becomes a **doc
reference**, and the index remembers what the cited code looked like when the
section was written. When the code moves on and the prose does not, the section
is **drifted**. This page covers the tools that read that state.

## Doc references

A doc reference is an edge from one doc section (a heading and its text) to a
symbol or file it cites: a backticked identifier, a qualified name, or a
relative link to a source file. Two kinds of unresolved mention are kept as
**broken references**: a path-shaped link to a file that does not exist, and a
qualified name whose container resolves but whose member does not. A bare
identifier that matches nothing, an external URL or a bare file name is never
reported as broken.

A path written inline in prose (`lib/legacy/client.ts`, or an autolink like
`<lib/legacy/>`) has to clear a stricter bar than a markdown link, because
docs are full of illustrative paths. It is broken only when it looks like a
path (it has a `/` or a known file extension), carries no placeholder syntax
(`*`, `?`, `<`, `>`, `{`, `}`, `...`), and git history once tracked it. For a
directory, history must have tracked some file under it. A deleted or moved
file still shows up as broken. A placeholder nobody ever committed, such as the
layout of a tutorial's example app, or a dotted field path
(`workingTree.project`) does not. When git history cannot be read (no repository, a shallow clone),
every such path counts as broken, as it did before. A markdown link
(`[text](path)`) is judged without history: a missing target is always broken.

Extraction runs in the codegraph pass of the main collection. It also covers the
markdown of [docs sub-collections](./collections.md), which usually run without
codegraph of their own. Docs only exist in the graph after an index run with
codegraph enabled.

### `get_callers` with doc references

`get_callers` answers code-only by default. Pass `includeDocReferences: true` to
also receive `docReferences` (up to 5 doc sections citing the target) and
`docReferencesTotal`. It works for a `symbolId` target and for a `relativePath`
(file) target. The flag is off by default: with it unset the response carries no
doc field and no doc table is read.

```json
{ "project": "my-app", "symbolId": "PaymentService#charge", "includeDocReferences": true }
```

This is the right call for "which docs mention X".

### `review_changes` — `docReferences` section

[`review_changes`](./codegraph-enrichments.md#reviewing-a-change) has a
`docReferences` section. For one working-tree change it lists:

- `referencing` — doc sections that cite a symbol or file the change edits or
  removes (removed targets first);
- `brokenIntroduced` — mentions that resolve in the index but break after the
  change (including a removed target, with its `cause`);
- `undocumentedEnv` — env variables the change adds without documenting them;
- `counts` — totals before the cap (each list shows at most 50), plus
  `changedSymbols`, `removedSymbols`, `reextractedDocs` and `archived`.

Changed markdown files are re-extracted from the working tree, so a doc edited
in the same change is judged by its new text.

## Env variables

An env variable name is a reference target too. A doc **mentions** one with a
backtick span holding exactly that name (`DATABASE_URL`, or
`DATABASE_URL=value`), or with an assignment line in a fenced block (`X=`,
`export X=`, `X:`). Changelogs yield no mentions.

**What counts as a read.** A name matching `^[A-Z][A-Z0-9_]{2,}$` is read when
it is a literal argument, index or property under a call or object with an env
word in its chain (`env`, `envs`, `environ`, `environment`, `getenv`,
`envvar`): `ENV.fetch("DATABASE_URL")` (Ruby), `process.env.DATABASE_URL` or
`const { DATABASE_URL } = process.env` (TypeScript, JavaScript),
`os.environ["DATABASE_URL"]` (Python), `os.Getenv("DATABASE_URL")` (Go),
`System.getenv("DATABASE_URL")` (Java, Kotlin), `env!("DATABASE_URL")` or
`std::env::var("DATABASE_URL")` (Rust), `getenv("DATABASE_URL")` (PHP, C-family)
and `ProcessInfo.processInfo.environment["DATABASE_URL"]` (Swift). In shell,
`$X` and `${X:-default}` count for names the script does not assign itself. In
`env("NEW", "OLD")`, `NEW` is the read and `OLD` an alias. A Rack or HTTP
`request.env` is not the process environment.

A documented name falls into one of four verdicts, in this order:

1. The code reads it (aliases included): the section gets an `env` reference.
2. Some tracked non-doc file, tests included, still spells it: ignored.
3. The code reads at least two names of its family (the first `_` segment):
   **broken**, with `kind: "env"`.
4. Otherwise ignored. Without git, step 3 never applies.

A read name is **undocumented** when no live doc mentions it and no env sample
file (`.env.example`, `.env.sample`, `.env.template`, `.env.*.sample`,
`*.env.example`) declares it. Operating system and toolchain names (`PATH`,
`HOME`, `CARGO_*` and the like) are left out. A section that cites a name is
dirty when the read expression changes, an inline default included; moving a
read to another file does not count.

Known limits:

- A name built at runtime (`ENV["#{prefix}_URL"]`) is not read.
- A documented name that survives only in a comment or a test is not reported
  stale.
- A variable of another program that shares a family with yours can read as
  stale.
- A mention in any live doc counts as documentation, agent files such as
  `CLAUDE.md` included.

## Doc drift

For every section and every target it cites, the index stores a **stamp**: the
hash of the symbol body, or of the file content, as it was when the section was
written or last acknowledged. A section is **dirty** when a cited target's
current hash differs from its stamp.

- A section is identified by its heading path plus an `ordinal` (the position
  among sections with the same heading path), not by line range, so an edit
  above a section does not disturb its stamps.
- Re-extraction caused by an edit elsewhere in the doc, or by a symbol delta,
  never clears drift. Only a change to the section's own text does.
- The **first stamp** of a new section comes from git history. If a cited
  target's newest commit is newer than the section's text, the section is dirty
  from the start, and its changed target carries `cause: "target changed after
  section was written"` with `targetCommit` (short sha, or `uncommitted`),
  `targetCommitDate` and `sectionDate` (`YYYY-MM-DD`, UTC). Otherwise the first
  stamp is the current hash.

A link to a directory (`[billing](../app/billing/)`) stamps a **directory
target**, hashed over the directory's direct level only: the files directly in
it, the type declarations in those files (class, interface, enum, type alias,
module), and the names of its immediate subdirectories. A file or type added,
removed or renamed at that level, or a subdirectory appearing or disappearing,
makes the citing section dirty, with `cause: "directory membership changed"`
and `kind: "directory"`. Body edits, members of a type, functions and
constants, and anything in a deeper subdirectory do not count. A directory
target's first stamp is dated by the newest commit that added or deleted a file
directly in the directory. Its hash is recomputed only when the run carries the
complete file map of the corpus, so a run limited to part of the project leaves
it unchanged instead of reading unseen files as deletions.

A mention of a class, interface, enum, type alias or module stamps a **surface
target** (`kind: "surface"`, with `symbolId`): the type's own text with each
direct member reduced to its header, and a member the language declares private
left out. A changed signature, an added or removed
member, a field or a property makes the section dirty with
`cause: "member surface changed"`; an edit inside a member's body does not. A
link to a file with a line anchor (`#L10-L20`, `#L10`) stamps a **lines target**
(`kind: "lines"`, with `startLine` and `endLine`), hashed over the innermost
definitions covering those lines, or over the whole file when none covers them.

### Declaring the code a page describes

Reader-facing docs usually explain behaviour without naming symbols, so there is
nothing to infer a target from. Declare it in the page's frontmatter instead.
Readers never see it:

```yaml
---
title: "Refunds"
covers:
  - app/services/refunds/**
sections:
  "Retry policy":
    - RefundRetryPolicy
  "limits":
    - config/limits.rb
---
```

`covers` binds the whole page. `sections` binds the text under one heading, its
subsections included; the key is the heading's text or its explicit `{#id}`.
Each takes a list or a single string.

| Entry | Dirty when |
| ----- | ---------- |
| `app/services/refunds/` | A file, type or subdirectory appears or disappears directly in the directory |
| `app/services/refunds/**` | Any file below changes, appears or disappears |
| `config/limits.rb` | The file changes |
| `config/limits.rb#L10-L20` | The definitions now covering those lines change |
| `Refund`, `Refund#issue` | The type's member surface, or the method's body, changes |
| `lib/a.rb#Refund#issue` | The same, for a symbol id that several files define |

A declaration **replaces** the targets inferred from the text it covers. That
text is still checked for broken references, and `get_callers` still lists it as
citing what it names.

- Paths start at the project root, and paths and symbol ids are exact. An entry
  that matches nothing, an ambiguous symbol id, another kind of glob or an
  unknown heading is reported as `broken`.
- Line ranges follow the current code: an insertion above the range moves it to
  other definitions. Prefer a symbol.
- `covers: []` says the page describes no code and takes it off the `unlinked`
  list.
- The rows appear in `review_docs` under the heading path `["@covers"]` or
  `["@covers", "<section key>"]`. Clear them like any other: edit the text, or
  acknowledge the row. For `covers`, any edit of the page body counts.
- A new entry is dated by git history, so code that changed after the prose was
  written is dirty right after the first index run.

### `review_docs`

Lists stored doc drift from the codegraph, one page per kind:

| Kind       | Meaning                                                           |
| ---------- | ----------------------------------------------------------------- |
| `dirty`    | A section whose cited code changed since it was written or acknowledged. Each row names the changed targets and the section's lines |
| `broken`   | Stored references that resolve to nothing, grouped by doc          |
| `unlinked` | Docs with no edge to any code, except pages declaring `covers: []` |
| `undocumentedEnv` | [Env variables](#env-variables) the code reads and no doc or env sample names |

| Parameter        | Effect                                                                     |
| ---------------- | -------------------------------------------------------------------------- |
| `kinds`          | Subset of `dirty`, `broken`, `unlinked`, `undocumentedEnv`; default all four |
| `pathPattern`    | Glob over the doc path; for `undocumentedEnv`, over the reading file       |
| `includeArchive` | Include archive docs; default `false`                                      |
| `limit`          | Rows per kind, 1–200; default 20                                           |
| `offset`         | Rows to skip                                                               |

Each kind returns `{ rows, total, truncated }`. When `truncated` is true,
`nextOffset` is the `offset` of the next page for that kind. Paging one kind
does not require re-reading the others: pass `kinds` to fetch just the one.

An `undocumentedEnv` row is `{ name, familyDocumented?, reads, readsTotal? }`,
with up to three `reads` of `{ relPath, line, symbolId? }`. Rows whose family
already has a documented member come first. `notBuilt: true` means the index
predates env reads, not that everything is documented: rebuild with
`tea-rags index-codebase --force-enrichments codegraph`. When coverage is
partial, the page adds `coveredFiles` and `trackedFiles`.

For env variables, a `broken` row has `kind: "env"`, and a `dirty` row's changed
target has `kind: "env"`, an `envName` and `cause: "env variable read changed"`.

A changed directory or surface target carries a `diff` of what moved since the
section was stamped: `added`, `removed` and `changed` lists (file and
declaration names for a directory; member headers and type lines for a
surface), each capped at 20 entries, with `truncated: true` when one was cut.
`diff` is absent when either side's snapshot is missing, and file, symbol and
lines targets never carry it.

**Archive docs** are plans, specs and benchmark records that describe a past
state on purpose. They are left out unless `includeArchive: true`. The built-in
archive globs are `docs/superpowers/plans/**`, `docs/superpowers/specs/**` and
`.claude-plugin/.benchmarks/**`.

Asked from a docs sub-collection that holds no graph of its own, `review_docs`
answers with an `empty` explanation naming the main collection where the drift
lives.

### `acknowledge_doc_sections`

After you check a dirty section against its cited code and decide the prose
still holds, mark it current:

```json
{
  "project": "my-app",
  "sections": [{ "docRelPath": "docs/payments.md", "headingPath": ["Payments", "Charging"], "ordinal": 0 }]
}
```

Pass `docRelPath`, `headingPath` and `ordinal` from a `review_docs` dirty row.
`ordinal` may be omitted only when the heading path names a single section; if
several sections share it, the whole call is refused with
`INPUT_AMBIGUOUS_DOC_SECTION`, and the error lists each candidate ordinal with
its line range so you can read the right one and retry. The call re-stamps each
section with the targets' current hashes and returns `{ sections, stamps }`. An
unknown section also refuses the whole call. A refused call writes nothing.

Editing a section also acknowledges it: when the section's own text changes on
the next index run, every target it cites is stamped with its current hash. Fix
the prose, reindex, and the section is clean; no separate call is needed.

### Where drift shows up

`tea-rags prime` prints a one-line summary when live docs have drift, for example
`doc drift: 3 dirty sections, 2 broken refs in 4 docs — review_docs`. It also
appends `N undocumented env variables`. The counts exclude archive docs, and the
line is absent when every count is zero.

## Ignoring docs

A project that does not want doc drift can ignore docs entirely: list globs
under `docDrift.ignore` in `.tea-rags/config.yml`, or set `docDrift.ignore:
true` on a sub-collection in `collections.yml`. See
[Project config dir](/config/project-config-dir) and
[Collections](/usage/advanced/collections).
