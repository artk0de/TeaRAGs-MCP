# Doc drift: surface targets, snapshots, line anchors, GC (bd tea-rags-mcp-bwilt.2)

Part 2 of bwilt. Part 1 (`2026-12-20-doc-drift-directory-targets-design.md`)
added directory targets judged by a direct-level membership hash. This part
covers the four items that spec left out of scope.

Revision 3, after two Fable review passes on 2026-12-20 (blockers B1–B7, then N1
plus clarifications C1–C2). That review raised seven blockers (B1–B7) and nine
should-fix items (S1–S9). Each is answered in place and tagged.

## Problem

1. A section that mentions a class or module (`DocTargetHashes`) is stamped
   against the class's whole body, so any method-body edit dirties every doc
   that names the class. The docs describe what the class offers, not how each
   method is written. Most of that drift is noise.
2. `review_docs` says that a directory target changed, not what changed. To
   decide between an edit and an ack, the reader has to diff the directory by
   hand.
3. A link `file.ts#L40-58` is stamped against the whole file, although it cites
   a few lines.
4. `cg_doc_target_hashes` rows outlive every section that cited them, and
   nothing removes a key once no stamp or edge names it.

## Decisions (owner, 2026-12-20)

- A class or module mention is judged by its **member surface**: everything the
  type declares except its members' bodies. A `Class#method` mention keeps
  tracking that method's body. Private members count, because navigators
  describe internals.
- One content-addressed snapshot store serves the directory diff, the surface
  diff and GC.
- Line-anchored links get their own small unit.

## Design

### 1. The surface target

**Key.** A new kind, `surface\u0000<relPath>\u0000<symbolId>` (`target-key.ts`).

**Which mentions.** A resolved symbol edge whose definition is of kind `class`,
`interface`, `enum`, `type_alias` or `module` produces a surface key. Any other
kind keeps the symbol key, and so does `symbolKind === undefined` (S6). This
includes the n2qwk owner-only resolution (`Owner.field` →
`matchedPart: "owner"`). The cited field is part of the owner's surface by the
definition below, so that mention still drifts when the field changes (B1).

**Surface text (B1).** The surface of a definition D is D's own text, from
`startLine` to `endLine`, with the range of each **direct member row** of D
replaced by that member's header. The symbol table has no row for an interface
or type-alias property, nor for a class field (`member-declaration.ts`). So for
those, the property and field lines stay in the text verbatim, and any add,
remove or retype moves the hash. An interface, a type alias or an enum has no
member rows, so its surface degenerates to its body, which is what those kinds
declare. Comments inside D stay in the text. That is accepted noise: a
doc-comment edit on a type is a reason to look at its doc.

**Direct member (S9).** A row M is a direct member of D when M is in the same
file and `M.scope.join(sep) === D.fqName` for one of the separators in
`SCOPE_SEPARATORS`. This is an exact equality test, not a prefix test. Members
of nested types belong to the nested type, so the outer surface keeps only the
nested type's header.

**Out-of-range members.** Some direct members lie outside D's range: Rust `impl`
blocks and Ruby reopens in the same file. Their headers are appended as extra
lines. Same-file only (S2): `DocTargetHashes#definitionsOf` keys by
`(relPath, symbolId)`, and `refreshChangedFiles` watches only the key's own
file. A member in another file (a Ruby reopen elsewhere, a Go receiver in a
sibling file, a C# partial) is not part of the surface. This is a stated
limitation. Matching by fqName across files would merge unrelated types that
share a name.

**Header of a member (S1).** No walker records where a body starts, and adding
`bodyStartLine` to `cg_symbols` would touch every walker. So the header is lexed
from the member's text, starting at `startLine`:

- Depth for `(`, `[` and `{` is tracked, outside string and char literals and
  comments. `<`/`>` is not tracked, because `=>` and comparison operators break
  it.
- **Brace-bodied languages** (C family, TS/JS, Java, Rust, Go, Swift, Kotlin,
  PHP): the body is the LAST top-level `{…}` group of the member text, the one
  whose `}` is the member's final closing brace. The header is everything before
  that group's `{`. So `): Promise<{ write: …; sections?: … }> {`,
  `foo<T extends { id: string }>(x: T) {` and `foo(): { a: number } {` all keep
  their full signature (rev 3, N1).
- A member with no trailing top-level brace group (an overload signature, an
  abstract member, an interface method, a declared field) is hashed as its whole
  text.
- `=` / `=>` open a body only after the parameter list's closing `)` at depth 0
  (a TS arrow-field initializer, an expression-bodied member). Never inside the
  parameter list, which covers defaults such as `foo<T = string>(a: T)`.
- **Indentation languages and `end`-delimited languages** (Python, Ruby,
  Elixir): the header runs up to the line end where depth is 0, or to the
  closing `:` in Python. A Ruby method name (`def x=(v)`, `def ==(other)`,
  `def []=(k, v)`) is taken from the `def` token through the parameter list, so
  its `=` is never an opener (rev 3, N1).
- Lines that are only decorators or attributes (`@x`, `#[x]`, `[X]`) above the
  declaration line belong to the header. When a walker's `startLine` sits on
  such a line, lexing continues to the declaration line.
- The cap is 40 lines. If a header runs past the cap, the whole member text is
  used instead. This fails toward a body hash, so drift can only increase.
- Whitespace runs collapse to one space.

Every language gets fixtures through the real walkers' symbol rows:

- decorator and attribute;
- overloads;
- getter/setter pair;
- return-type object literal;
- arrow-typed parameter;
- a signature longer than 12 lines;
- a Rust `impl` member;
- a Go receiver;
- a Python nested class;
- a Ruby `def self.x`;
- a generic return type holding an object literal
  (`): Promise<{ a: A; b?: B }> {`);
- a generic constraint with an object literal (`foo<T extends { id: string }>`);
- a generic default (`foo<T = string>(a: T)`);
- Ruby `def x=(v)`, `def ==(other)` and `def []=(k, v)`.

The offline harness (Measurement gate) also runs over every type-kind definition
of one non-TypeScript checkout (a Ruby or Python corpus), with no stored stamps
needed. That way the lexer's recall is measured outside the self-index's
language.

**Snapshot lines.** Lines are built in two forms and sorted by UTF-16 code unit.
The hash is sha256 over them.

    m\u0000<memberKey>\u0000<header>         each direct member
    r\u0000<n>\u0000<normalized line>        each residual surface line, n = its order

`memberKey` is the symbolId tail after D's fqName, including its separator
(`#foo`, `.foo`, `#x=`) (S8). Overload rows sharing an id get `#foo`, `#foo~2`
and so on, in source order. Residual lines keep their order through `n` because
a type body is ordered. The diff matches them as a sequence (§3).

**Kind changes (S6).** The key kind is decided when the edge becomes a key.
`DocTargetHashes#compute`'s surface branch recomputes from the current
definitions. If no definition of that id is still a type kind, it falls back to
`symbolBodyHash`, so the key keeps producing a meaningful hash until the doc
next re-extracts and gets a symbol key.

### 2. Where an edge becomes a key (B4)

There are two places, and both change:

- `docSectionTargets` (`section-stamps.ts`), the stamp side, emits the surface
  key for a type-kind symbol edge. It emits the lines key (§5) for an anchored
  file link.
- `edgeTargetKeys` / `sectionRange` / `placeDirtySections` / `goneTargetsError`
  (`doc-drift-ops.ts`), the read side:
  - `edgeTargetKeys` emits both the symbol and the surface key for a symbol
    edge. This follows its existing superset approach for file plus directory. A
    stored link edge has no line range, because the range rides in memory only.
    So `sectionRange` matches a changed `lines\0P\0…` key to a link edge by
    `targetRelPath === P`, and lines rows keep their `startLine`/`endLine` (rev
    3, C1).
  - `placeDirtySections` renders `kind: "surface"` with
    `cause: "member surface changed"`, and `kind: "lines"` with its range.
  - `DocDriftChangedTarget` and the MCP output schema gain both kinds.

The kind decision needs each edge's definition kind. `DocReferenceEdgeRow` does
not carry it, so `docSectionTargets` receives the symbol-kind lookup from the
builder (the symbol rows are already loaded there). The read side looks the kind
up from the stored stamp keys of the section, never from the edge.

### 3. Snapshots and the `review_docs` diff

**Table.** Migration 075 creates
`cg_doc_target_snapshots(hash VARCHAR PRIMARY KEY, lines VARCHAR[])`. Snapshots
are content-addressed and insert-once. The primary key is an ART index, which is
acceptable here: it is unique and never updated, like `cg_doc_files.rel_path`
in 070. This is unlike the non-unique, churned indexes that 074 dropped. No
other index is created (S7). Inserts use an anti-join, so a hash that the
builder and an ack both write never conflicts (S7).

**When they are written (B6).** Writes are keyed on absence from the snapshot
table, not on the hash being new:

- The builder loads the stored snapshot hash set (the hash column only). On a
  complete map, after `refreshDirectories`, it writes lines for every current
  directory or surface hash that is missing from the set. This includes hashes
  that did not move, so the first build after 075 backfills them.
- On an incremental run, it writes lines for every directory or surface key it
  recomputed whose hash is missing.
- Order: snapshots first, then target hashes, then stamps. A crash then leaves a
  collectable orphan, never a stamp without a snapshot.
- An ack writes the snapshot of every hash it stamps, the tree side included.
  `treeDocTargetHashes` returns lines next to each hash (`TreeDocTargetHash`
  gains `lines`), and `treeTargetHashOverrides` passes them through (B5).

**Diff.** For a dirty row on a directory or surface target where both the
stamped and the current hash have snapshots, `review_docs` attaches
`changedTargets[i].diff = { added, removed, changed, truncated? }`:

- Directory: names are added or removed. `changed` is empty.
- Surface: `m` lines are matched by `memberKey`. A key on one side only is added
  or removed. Present on both sides with another header, it goes to `changed`,
  rendered `old → new`. `r` lines are diffed as a sequence (LCS): inserts are
  added, deletes removed, and an aligned replace goes to changed.
- Each list is capped at 20, with `truncated: true` past that.
- A missing snapshot (a historical sentinel, or a hash stamped before its
  snapshot existed) means no `diff`. The row keeps today's shape.
- Snapshots are fetched for the returned page's hashes only, not for every dirty
  row (`reviewDocs` reads dirty rows unbounded, then pages).

DTO: `DocTargetSnapshotDiff` in `api/public/dto/doc-drift.ts`.

**`review_changes` (S5).** `readReferencing` adds the citers of the enclosing
type when the diff touches a member's header lines or adds or removes a member,
with `via: "member surface"`. This mirrors `via: "directory membership"`. A
body-only edit no longer lists the type's citers. It still lists the citers of
`Class#method`.

### 4. GC of uncited keys

`collectUncitedDocTargets(graphDb)` runs at the end of
`DocReferenceBuilder#onCollectionComplete`, only on a complete map
(`fileContentHashesComplete || runCoversCorpus`). The fresh early return runs it
too, under the same gate, so snapshots orphaned by acks do not wait for the next
build (S4). It runs one store op, `deleteUncitedDocTargets`, as two set-based
DELETEs:

- **Target hashes.** A row is retained if a stamp's `target_key` names it, or if
  it is reconstructed from an edge (`cg_doc_edges.target_symbol_id` +
  `target_rel_path` → `symbol\0…` and `surface\0…`; `target_rel_path` alone →
  both `file\0P` and `directory\0P` for every link edge with a non-empty path,
  because `cg_doc_edges` stores no dir flag. This is the same superset that
  `edgeTargetKeys` builds). It is also retained if it is `file\0P` and any
  retained symbol, surface or lines key has relPath P. That last rule keeps the
  `refreshChangedFiles` baselines (S3). Lines keys are retained by stamps alone.
  That is enough, because a cited key with a hash always has a stamp. The SQL is
  written against those columns, not against keys, and the NUL separator is a
  bound parameter, never `chr(0)` (rev 3, C2).
- **Snapshots.** A row is retained if a stamp's `stamped_hash` or a retained
  target-hash row's `hash` equals it.
- The counts go into the outcome's timing line. A second run drops 0 rows and
  recomputes 0 keys.

**Race (B5).** A tree ack's snapshot is not in `cg_doc_target_hashes`. The ack
writes the snapshot and the stamp in **one transaction**, so GC sees either both
or neither.

### 5. Line-anchored links: the lines target (B3)

A key is **not** chosen at extraction. That would freeze the covering set at the
last extraction, and a full rebuild and an incremental run would then stamp the
same tree differently. A line-anchored link instead gets its own key:

    lines\u0000<relPath>\u0000<start>-<end>

- `parseLineAnchor` (new `line-anchor.ts`) reads `LinkResolution.anchor` (`L40`,
  `L40-58`, `L40-L58`). The parsed range rides on the in-memory
  `DocSectionReferenceEdge`, as `targetKind?: "dir"` does today. No
  `cg_doc_edges` column is added.
- The hash is computed in `DocTargetHashes#compute` **at hash time**. It is
  `symbolBodyHash` over the innermost definitions whose range intersects the
  anchored range (`coveringSymbolsOf`). When nothing covers the range, or it
  runs past EOF, it is the file's content hash. `refreshChangedFiles` recomputes
  per-file keys on content change, so a range shift after a code edit recomputes
  without doc re-extraction. The result is deterministic and needs no
  fingerprint change.
- The `target-key.ts` line "never of a line range" is amended. A lines key names
  the doc's literal range, which stays stable while the doc text is unchanged.
- Accepted: the covering set follows current code ranges, not the range the
  author saw. Choosing the cheapest correct design here is deliberate. The
  corpus has 4 such links, all in benchmark answers.

### 6. Store and daemon contract (B5)

Each store change crosses `CodegraphDocReferenceStore`, `DuckDbGraphClient`,
`DaemonGraphDbClient`, `DaemonDocReferenceStoreProxy` and the `op-commands.ts` /
`DaemonOpParamsMap`. Lesson from 31pvm: the build handshake
(`assessDaemonCapability`) matches op names only, so a new param under an old
name lands unnoticed. Every change is therefore a **new op**, which joins
`REQUIRED_DAEMON_OPS` automatically:

- `writeDocTargetSnapshots(snapshots)`
- `readDocTargetSnapshots(hashes)`
- `listDocTargetSnapshotHashes()`
- `deleteUncitedDocTargets()`
- `acknowledgeDocSectionsWithSnapshots(sections, overrides, snapshots)` is the
  transactional ack. The old `acknowledgeDocSections` op stays for older clients
  and delegates with empty snapshots.

Each op gets one round-trip test through `DaemonDocReferenceStoreProxy` into the
real DuckDB store.

### 7. Revision 10 → 11 and the stamp migration (B2)

`DOC_REFERENCE_REVISION` 10 → 11 re-extracts every doc once. A section that
cites a type now names a `surface\0…` key it has no stamp for. The current
`stampDocSections` rule would stamp that key with the current hash, silently
acknowledging all pre-existing class drift. Sending it to the historical
baseline instead would date the surface by the file's newest commit and wipe
real acks. Both are wrong. `stampDocSections` gets a three-way migration rule
for a surface key with no stored stamp on a carried section, deciding from the
prior `symbol\0relPath\0id` stamp of the same section:

- **(a) Clean:** the prior symbol stamp equals the current symbol body hash. The
  section was clean, possibly acknowledged, so it is stamped with the current
  surface hash. The ack survives.
- **(b) Dirty:** the prior symbol stamp differs, or is a historical sentinel. It
  goes to the historical baseline.
- **(c) None:** there is no prior symbol stamp. It goes to the historical
  baseline.

For the baseline, `DocSectionStamper#candidate` passes the surface's lines as
`symbolRanges`: the definition header, the residual lines and the member header
lines. Blame then dates the surface, not the bodies.
`DocTargetHashes#definitionRanges` gains a surface branch that returns those
ranges. Accepted miss: a removed member leaves no blamed line, so a section
older than a member removal that took rule (b) or (c) dates only by the lines
that remain.

The lines kind uses the same rule against the prior `file\0P` stamp: clean means
stamp current, otherwise the baseline over the covering ranges.

The navigator bullet "Doc drift stamps …" in
`src/core/domains/trajectory/codegraph/CLAUDE.md` names directory as the only
first-stamp exception. It is updated to describe the migration rule.

Migration 075 is additive and creates the snapshot table only.

## Measurement gate (B7)

**Offline replay, no index run.** A harness script under `scripts/` handles each
type-kind key cited by stored stamps on the tea-rags self-index, over the last
50 commits that touched its file:

- At `HEAD~k` and `HEAD~k+1` it extracts the file with `extractFileInMemory`
  from `git show` text, the path `workingTreeDocTargetTree` uses. From that it
  computes `symbolBodyHash` (today) and the surface hash (new).
- The oracle is an independent outline diff: the direct-member key set, each
  member's header text, and the type's residual lines (properties, fields, class
  header), computed by a separate code path. That path takes the AST node text
  from tree-sitter directly and does not reuse the header lexer.
- It reports a confusion matrix per kind (class, interface, type_alias, enum,
  module).
  - **Required:** zero cases where the oracle saw a change and the surface hash
    did not (recall = 1).
  - **Reported:** body-only changes that the old body hash flagged and the
    surface hash does not. This is the removed noise. Also reported: surface
    moves the oracle did not see, which are comment edits (accepted noise).
- Interface and type-alias keys are included explicitly. They are where B1 would
  have shown.

**Live run (migration behaviour only).** One incremental index of the self-index
on the 11 build reports:

- sections that took rule (a), (b) and (c);
- `review_docs` dirty count before and after;
- the 5 rule-(b) rows with their causes;
- `emitTiming.totalMs` and the blame count of the run;
- GC rows dropped on the first run, and 0 dropped and 0 recomputed on the
  second;
- snapshot backfill count on the first run.

## Testing

- `member-surface.test.ts`:
  - **Bodies and headers:** a member body edit keeps the hash; a member header
    change, add, remove and rename each move it.
  - **Fields and types:** a class field add, remove and retype; interface,
    type-alias and enum property changes.
  - **Nesting:** a nested type's members are not in the outer surface, but its
    header is.
  - **Members outside the type body:** an out-of-range same-file member is
    appended; a different-file member is not.
  - **Kind change:** a kind change falls back to the body hash.
  - **Per-language header fixtures** from §1.
- `stampDocSections` migration matrix:
  - a clean prior symbol stamp → (a), with the ack preserved;
  - a dirty prior stamp → (b);
  - a sentinel prior stamp → (b);
  - no prior stamp → (c);
  - an edited section stamps current (existing rule).
- Read side: `sectionRange` / `placeDirtySections` / `goneTargetsError` for
  surface and lines rows; DTO kinds; `cause`.
- Snapshots:
  - backfill of an unchanged current hash;
  - an ack against an index-side hash yields a diff on the next change;
  - the tree ack's snapshot and stamp are written atomically;
  - an anti-join insert on a duplicate hash.
- Diff:
  - directory and surface added/removed/changed;
  - the residual sequence;
  - the cap, with `truncated`;
  - a missing snapshot gives no diff;
  - only page hashes are fetched.
- GC:
  - an uncited hash and an uncited snapshot are dropped, cited ones kept;
  - file baselines are kept;
  - a partial map skips GC;
  - the fresh path runs GC;
  - it is idempotent (the second run drops 0 and recomputes 0);
  - GC interleaved with a tree ack keeps both writes.
- Lines target:
  - parse forms;
  - innermost cover;
  - a range spanning two methods;
  - no cover → file hash;
  - past EOF → file hash;
  - a range shift after a code edit recomputes without doc re-extraction;
  - a full rebuild equals an incremental run.
- `review_changes`: `via: "member surface"` on a header change; no type citers
  on a body-only edit.
- Daemon: one proxy round-trip per new op into the real store.
- Migration 075 runs against a DB migrated through 074 (real DuckDB), including
  the index check from 074's test.
- Existing tests stay unchanged. Revision-number pins move mechanically and are
  listed.

## Out of scope

- Public-only surfaces. Rejected, because navigators document internals.
- Diffs for file and symbol targets.
- Members defined in another file than the type.
- A walker-recorded body start (`bodyStartLine`). It would replace the header
  lexer if the fixtures show the lexer failing in practice.
