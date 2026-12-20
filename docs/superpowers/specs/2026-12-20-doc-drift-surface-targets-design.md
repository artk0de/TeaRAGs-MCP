# Doc drift: surface targets, snapshots, line anchors, GC (bd tea-rags-mcp-bwilt.2)

Part 2 of bwilt. Part 1 (`2026-12-20-doc-drift-directory-targets-design.md`)
added directory targets judged by a direct-level membership hash. This part
covers the four items that spec left out of scope.

## Problem

1. A section that mentions a class or module (`DocTargetHashes`) is stamped
   against the class's whole body. Any method-body edit dirties every doc that
   names the class. The docs describe what the class offers, not how each method
   is written, so most of that drift is noise.
2. `review_docs` says a directory target changed, not what changed. The reader
   has to diff the directory by hand to decide between an edit and an ack.
3. A link `file.ts#L40-58` is stamped against the whole file, though it cites a
   few lines.
4. `cg_doc_target_hashes` rows outlive every section that cited them. Nothing
   removes a key once no stamp or edge names it.

## Decisions (owner, 2026-12-20)

- A class or module mention is judged by its **member surface**: the set of
  direct members and each member's declaration header. Member bodies do not
  count. A `Class#method` mention keeps tracking that method's body. Private
  members count: navigators describe internals.
- One content-addressed snapshot store serves the directory diff, the class diff
  and GC.
- Line-anchored links map to covering symbols as a separate small unit.

## Design

### 1. The surface target

New target kind, encoded like the others (`target-key.ts`):

    surface\u0000<relPath>\u0000<symbolId>

A mention that resolves to a definition of kind `class`, `interface`, `enum`,
`type_alias` or `module` produces a surface target, not a symbol target.
Methods, functions, fields and constants keep the symbol target.
`resolution-keys.ts` and `acceptance.ts` are unchanged. The edge still points at
the definition. Only the stamp's target kind is decided by the definition's
kind, in `docSectionTargets` (`section-stamps.ts`), which is where a resolved
edge becomes a target key today.

Surface lines of a definition D (new pure unit `member-surface.ts`,
`MemberSurfaceIndex`, `memberSurfaceHash`):

    m\u0000<memberName>\u0000<header>

- One line per **direct** member of D. A direct member is a symbol row whose
  scope ends in D's fqName and which is not nested inside another member (same
  nesting rule as `isDirectoryMembershipEntity`, which uses scope prefixes).
- `header` is the member's declaration text from its `startLine`, read through
  the existing `readFile` port. Lines are taken until parentheses, brackets and
  angle brackets balance and a body opener (`{`, `=>`, `:` at line end for
  Python, `do`/end of line for Ruby) or end of line is reached. At most 12 lines
  are taken. Whitespace runs collapse to one space, and the body opener and
  everything after it are dropped. This makes `hashOf(key): string` the header
  of `hashOf`, and a parameter rename or a return-type change moves it.
- Lines are sorted by UTF-16 code unit and hashed with sha256, the same as
  directory membership.
- A definition with no members hashes the empty list. Adding the first member
  moves the hash.
- Several definitions with the same id (TS declaration merging, Ruby reopened
  classes) union their members, matching how `symbolBodyHash` unions ranges.

`DocTargetHashes#compute` gains a `surface` branch that calls the index.

### 2. Snapshots

New table `cg_doc_target_snapshots(hash VARCHAR PRIMARY KEY, lines VARCHAR[])`,
created by migration 075. Rows are content-addressed: the key is the hash
itself, so a snapshot is written once and never updated.

- Written for `directory` and `surface` targets only. File and symbol targets
  hash raw text, and diffing raw text is git's job, not the stamp's.
- Written whenever `DocTargetHashes` computes a directory or surface hash that
  is not already stored. The writer is `DocTargetHashes#takeWrite`, which gains
  a `snapshots` list next to the hash writes.
- Historical first stamps (`DocHistoricalBaseline`) carry the sentinel, not a
  real hash, so they have no snapshot. Their diff reads "first stamp from
  history, no snapshot" and names the commit, as today.
- An ack (`acknowledgeDocSections`), including the tree path from bd 31pvm,
  writes the snapshot of each hash it stamps. A tree-side hash gets its lines
  from `treeDocTargetHashes`.

### 3. Diff in `review_docs`

For a dirty row whose changed target is a directory or surface target, both the
stamped hash and the current hash have snapshots. `review_docs` attaches:

    changedTargets[i].diff = { added: string[], removed: string[], changed: string[] }

- Directory: `added`/`removed` hold file names, `name.ts › Entity` and
  subdirectory names with a trailing `/`. `changed` stays empty, because a
  membership line is an identity.
- Surface: members are matched by name. A name present on one side only goes to
  `added` or `removed`. A name on both sides with a different header goes to
  `changed`, rendered `old → new`.
- Each list is capped at 20 entries, with `truncated: true` beyond that.
- If either snapshot is missing (a pre-075 stamp, or the historical sentinel),
  `diff` is absent. The row keeps today's shape, so this is additive output.
- `review_changes` docReferences rows stay as they are. Their `change` column
  already says what moved, and the diff belongs to the audit surface.

DTO: `DocTargetSnapshotDiff` in `api/public/dto/doc-drift.ts`.

### 4. GC of uncited keys

`collectUncitedDocTargets(graphDb)` runs at the end of
`DocReferenceBuilder#onCollectionComplete`, after the stamp writes and only on a
complete map (`fileContentHashesComplete || runCoversCorpus`), for the same
reason directory refresh is gated: a partial run cannot tell uncited from
unvisited. It:

- deletes `cg_doc_target_hashes` rows whose key no `cg_doc_section_stamps` row
  and no `cg_doc_edges` target names;
- deletes `cg_doc_target_snapshots` rows whose hash no stamp's `stamped_hash`
  and no target-hash row's `hash` names;
- returns the counts into the build outcome's timing line, so the run reports
  what it dropped.

It runs as two set-based DELETE statements in the store
(`DuckDbDocReferenceStore#deleteUncitedDocTargets`). Per the 074 lesson, the
tables get no new ART indexes. Primary keys only.

### 5. Line-anchored links → covering symbols

New pure unit `line-anchor.ts`:

- `parseLineAnchor(anchor)` accepts `L40`, `L40-58` and `L40-L58`.
- `coveringSymbolsOf(definitions, start, end)` returns the definitions whose
  `[startLine, endLine]` intersects the anchored range, keeping the innermost
  where definitions nest (a method rather than its class).

`resolveLinkTarget` (bugFixRate critical) is **not** touched. It already returns
`anchor`. The mapping happens where a resolved file link becomes a target, in
`docSectionTargets`: a file link with a parseable line anchor and at least one
covering symbol yields symbol targets for those symbols. Otherwise it yields the
file target, as today. A line anchor past the end of the file keeps the file
target, never a broken row: a stale anchor is drift, not a dead link.

Line numbers in the doc are frozen at write time, so as code shifts the covering
symbols are chosen against the CURRENT ranges. That is accepted: the symbol key
is stable, and the stamp then tracks a body the writer may not have meant. The
alternative, resolving against history at the doc's commit, costs a blame per
anchor, and the corpus has 4 such links in total, all in benchmark answers.

### 6. Revision and migration

- `DOC_REFERENCE_REVISION` 10 → 11. Every doc re-extracts once. Sections that
  cite a class move from `symbol\0…` to `surface\0…` keys. Those keys have no
  stored stamp, so they are first-stamped from git history (the existing
  `DocHistoricalBaseline` path). The section's other stamps and acks carry over
  (`stampDocSections` carries by section id plus text hash and target key).
- Migration 075 creates `cg_doc_target_snapshots`. It is additive, so no
  existing table changes.

## Measurement gate

On the tea-rags self-index, before and after, with `review_docs` dirty counts
taken after one `--force-enrichments codegraph` run on each build:

- Class-citing sections dirty over the last 20 commits: the number of sections
  whose only changed targets are class symbols, before versus after.
  Expectation: the count drops, because method-body edits no longer dirty them.
  Report both numbers and 5 sampled rows that stayed dirty, with their diffs.
- No section that is dirty before for a member add/remove/rename may be clean
  after. The noise gate's dual: no lost true positives.
- GC: rows dropped on the first complete run, then 0 on the next run.

## Testing

- `member-surface.test.ts`:
  - a body edit keeps the hash;
  - a header change, member add, member remove and rename each move it;
  - a multi-line parameter list;
  - a nested type's members not counted in the outer type;
  - declaration merging unions members;
  - Ruby `def`, Python `def`, a Rust impl — one fixture each, through the real
    walkers' symbol rows.
- `line-anchor.test.ts`:
  - parse forms;
  - innermost covering symbol;
  - a range spanning two methods;
  - no cover → file target;
  - past EOF → file target.
- Snapshots: written once per hash; ack writes the snapshot of the stamped hash;
  the tree ack path too.
- `review_docs` diff: directory and surface added/removed/changed; cap with
  `truncated`; a missing snapshot gives no `diff`.
- GC: uncited hash and snapshot dropped; a cited one kept; a partial map skips
  GC; idempotent.
- Migration 075 against a DB migrated through 074 (real DuckDB, ART-index check
  like 074's test).
- Existing tests stay unchanged. Revision-number pins move mechanically and are
  listed.

## Out of scope

- Public-only surfaces (rejected: navigators document internals).
- Diffs for file and symbol targets.
- Resolving line anchors against the doc's own commit.
