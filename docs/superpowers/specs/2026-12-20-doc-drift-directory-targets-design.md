# Doc drift: directory targets (bd tea-rags-mcp-bwilt, part 1)

**Status:** revised after a Fable review (2026-12-20, verdict "approve with
changes"). All nine findings are folded in below. **Builds on:** ltqx3 doc drift
(section target stamps, `cg_doc_target_hashes`), 46ffb4939 (first stamp from git
history), 6369c1ae6 (`docDrift.ignore`).

## Problem

A doc section that describes a module cites its directory —
`` `src/core/domains/ingest/` ``, `[ingest](../ingest/)`, or the abbreviated
`domains/ingest/`. The resolver already turns these into doc reference edges
(`resolveLinkTarget` answers `targetKind: "dir"`). But
`extractSectionReferences` drops that kind at `addEdge`, and `docSectionTargets`
keeps only symbol and file targets, so a directory edge carries no drift stamp.
A new file or a new class in the module never makes the section dirty, and a
navigator that lists the module's parts goes stale silently.

## Decision (owner, 2026-12-20)

A directory target is judged on its **direct level**: the directory's own files,
the types those files declare, and the names of its immediate subdirectories.
Deeper additions belong to the subdirectory's own docs. A section citing
`src/core/` does not go dirty on every file added anywhere in the tree.

## Design

### 1. Target key

`target-key.ts` gains a third kind:

```ts
type DocDriftTarget =
  | { kind: "symbol"; relPath: string; symbolId: string }
  | { kind: "file"; relPath: string }
  | { kind: "directory"; relPath: string };
```

The key is `directory\u0000<relPath>`. `relPath` has no trailing slash and is
never empty. Encoding rejects a trailing slash; decoding returns `null` for an
empty path.

### 2. Directory edges keep their kind

`extractSectionReferences` carries `verdict.targetKind` into the in-memory edge
it hands to stamping, as a new optional field `targetKind` on that shape. No
schema change: `cg_doc_references` does not store it. `docSectionTargets` emits
a directory key for `targetKind === "dir"` instead of guessing from path
prefixes. That avoids the `src/core` vs `src/core-utils/` boundary bug, and it
uses the resolver's own file set rather than `fileContentHashes.has`.

### 3. Membership set and hash

A new pure unit, `directory-membership.ts` in `doc-references/`. It is not added
to `builder.ts`. `DOC_FILE` is shared, not copied a third time.

**File set.** The membership file set is the run's `fileContentHashes` keys ∪
the docs sub-collection files the builder already lists
(`subCollectionDocFiles`) ∪ the `relPath`s of `listAllSymbols()`. Ignored and
unsupported files are not indexed, so they are invisible to membership. Files of
a non-docs sub-collection (tests, config) are not in the parent's map; they are
excluded and the doc says so.

**Index.** One pass per completion builds `dir → { files, subdirs }` and
`file → entities` for the cited directories only. The cost is O(files +
symbols), never one scan per directory.

**Entities.** An entity is a type declaration: a definition whose `symbolKind`
is `class`, `interface`, `enum`, `type_alias` or `module`, and which is not
nested inside another class, interface, enum or type alias of the same file.
Nesting inside a `module` or namespace is transparent, so in Ruby
`module A; class B` contributes both `A` and `B`, and compact `class A::B`
counts as well. The rules:

- Functions, methods, constants and macros are not entities. A new private
  helper in a TS utility file does not dirty the module's doc; a new file still
  does.
- Rows without a `symbolKind` (written before migration 035) are not entities.
- `isSchemaColumn` rows are excluded.
- Entities are keyed by `fqName` and deduplicated per file.
- Doc files contribute an `f` line only, never entities.

**Hash.** A sha256 over the lines below, sorted by UTF-16 code unit (`<`
comparison, not `localeCompare`):

```
f\u0000<name>                   each file directly in dir
e\u0000<name>\u0000<fqName>     each entity of such a file
d\u0000<name>                   each immediate subdirectory
```

A subdirectory is the next path segment of a known file below `dir`.

**What makes the section dirty:**

- a file added, removed or renamed at the direct level;
- a type added, removed or renamed in such a file;
- a subdirectory appearing or disappearing.

**What does not:**

- body edits;
- member-level changes, which are the symbol target's job;
- functions and constants;
- anything below the direct level.

### 4. Refresh in `DocTargetHashes`

Directory keys are recomputed only on a **complete** file map
(`fileContentHashesComplete` / `runCoversCorpus`). A recompute or a
`--languages` run with a partial or synthetic map keeps the stored directory
hash as it is. Without this rule every cited directory would flap between
partial and full runs, and an ack taken in between would leave the section dirty
forever.

- **First citation on an incomplete map.** The key gets no hash and no stamp
  (`hashOf → undefined`). The next complete run stamps it through the
  newly-cited branch of `stampDocSections`.
- **`refreshChangedFiles` skips directory keys.** It groups by `relPath`, and
  `isGone(dir)` would delete the key on every pass.
- **`compute` takes the directory branch before the `isGone` check.**
- **`hashOf` writes no `file\0<dir>` companion key** for a directory.
- **The recompute runs next to `refreshChangedFiles()`, before the
  `status: "fresh"` early return in `onCollectionComplete`.** A run that changed
  no doc but added a code file still moves the hash. `writeTargetHashes` already
  runs on that path, and `DocTargetHashes#set` suppresses an unchanged hash, so
  a fresh run stays write-free.
- **A gone directory emits a removal.** Gone means no known file at any depth,
  on a complete map. The section then reports a broken link, as a deleted file
  does today. A directory that holds only subdirectories is not gone.
- **Uncited keys are not collected.** Directory keys no section cites any longer
  stay stored, the same as the existing kinds. Collecting them is out of scope.

### 5. First stamp from history

`stampDocSections` calls `firstStampOf` only when a section has no stored stamp
row. After the revision bump every existing section has rows and unchanged text,
so a new directory key would be stamped clean. The navigators that are stale
today, which motivated this work, would read as clean.

**Rule change (option b):** a directory key with no stored stamp goes through
`firstStampOf` even when the section has prior stamps. Other keys of the section
keep their stamps, and acks survive. Migration 073's wipe is not repeated.

**History port.** `DocHistory` gains
`lastMembershipChangeByDirectory(): Promise<ReadonlyMap<string, DocCommit>>`.
The git adapter computes it in the same single `git log` pass as
`lastCommitByPath`. That pass moves from `--name-only` to `--name-status` (it
already runs `--no-renames`) and folds `A` and `D` paths into
`dirname → newest commit`. There is no per-directory process and no pathspec, so
a directory name with glob metacharacters (`app/[id]/`) is safe.

- **Uncommitted state.** Only untracked, added and deleted files count. A
  modified file does not change membership. The working-tree listing goes
  through `execWorktreeDiffOnScratchIndex` (bd s5kpv) with `--name-status`, and
  adds the untracked files.
- **Not reconstructed from history:** entity-level changes and subdirectory
  appearance or disappearance. The first stamp is dated by file adds and
  deletes; everything later is tracked from the first stamp onward.

**Baseline wiring.** `FirstStampCandidate` gains
`targetKind: "symbol" | "file" | "directory"`.
`DocHistoricalBaseline#firstStamp` looks up a directory in the membership map
instead of `lastCommits`.

### 6. Surfaces

- **DTO.** `DocDriftChangedTarget.kind` becomes
  `"symbol" | "file" | "directory"`. A directory target carries
  `cause: "directory membership changed"`; the other kinds keep "target changed
  after section was written".
- **`placeDirtySections`** (`doc-drift-ops.ts`) gains a third branch for
  `directory`. Today it would report a directory as `kind: "file"`.
- **`review_changes` docReferences (`readReferencing`).** For every file the
  diff adds or deletes, the lookup also queries edges whose target is
  `dirname(file)`. Those rows say `via: "directory membership"`. Without this,
  `review_changes` stays silent in the headline scenario.
- Check the `review_docs` text formatter and the generated agent-context
  resource that describe `changedTargets`, and update them where they enumerate
  kinds.
- `get_callers includeDocReferences` on a directory path is out of scope.

### 7. Revision

`DOC_REFERENCE_REVISION` goes from 7 to 8. Existing docs are re-extracted once
and gain directory targets through the rule in section 5. No table wipe and no
migration: acks survive because stamps carry over on an unchanged
`sectionTextHash`, and `onCollectionComplete` reads `storedDocSectionStamps`
before `replaceDocReferenceFiles`.

## Measurement gate (before the entity rule is final)

Replay the last 200 commits of the tea-rags self-index offline. Use a script
that computes the membership hash per commit for every directory a doc cites
today, and report the number of hash moves per directory and per 100 commits.
Accept the entity rule if the median cited directory moves at most about once
per 20 commits and the moves match real additions on manual inspection of 10. If
the measurement fails that bar, tighten the rule to classes, interfaces and
enums only, and re-measure.

## Testing

TDD, additive only.

- **Codec:**
  - a directory key round-trips;
  - an empty path, a trailing slash and a malformed key are rejected.
- **`directory-membership.ts`:**
  - a direct-level file added, removed or renamed moves the hash;
  - a type added, removed or renamed moves the hash;
  - a subdirectory appearing or disappearing moves the hash;
  - near-miss cases that do NOT move it: a body edit, a method added to a class,
    a private helper function added, a constant added, a file added two levels
    down;
  - Ruby `module A; class B` adds `B`, and compact `class A::B` counts;
  - a class nested in a class does not count;
  - order is independent; sorting is by code unit;
  - a docs sub-collection README counts as an `f` line;
  - rows without `symbolKind` are ignored.
- **`docSectionTargets`:**
  - a `dir` edge yields a directory key;
  - `src/core` never matches `src/core-utils/`, since the kind is carried, not
    inferred;
  - file and symbol behaviour is unchanged.
- **`DocTargetHashes`:**
  - a complete map with a file added under a cited directory moves the hash;
  - an incomplete map keeps the stored hash (no flap);
  - a first citation on an incomplete map gets no hash, and the next complete
    run stamps it;
  - a gone directory is removed, and a directory with only subdirectories is
    kept;
  - no `file\0<dir>` companion key is written.
- **Builder:**
  - a fresh run (no doc changed) with a code file added turns the section dirty;
  - a section citing `pkg/` goes dirty on `pkg/new.ts` and stays clean on
    `pkg/sub/deep.ts`.
- **Stamping:**
  - an unchanged section that gains a directory key on the revision rebuild goes
    through `firstStampOf`;
  - acks survive the 7→8 rebuild.
- **History adapter:**
  - `--name-status` folding puts the newest A/D under the right directory;
  - an uncommitted add counts and an uncommitted modify does not;
  - the scratch index is used and the user's index is untouched;
  - a directory name with glob metacharacters works.
- **Surfaces:**
  - `placeDirtySections` emits `kind: "directory"` with the membership cause;
  - the `review_changes` section reports a doc citing `pkg/` for a diff that
    adds `pkg/new.ts`.

**Live validation:**

1. Build and run `index-codebase --force-enrichments codegraph` on tea-rags.
2. Report the count of directory targets stamped and the count of dirty sections
   they produce, with 10 sampled and judged by hand.
3. In a scratch worktree, add a file to a cited directory and confirm the
   section turns dirty and `review_changes` names it.

## Out of scope (bwilt part 2)

- Line-anchored links mapped to the covering symbol.
- A class mention judged by member signatures instead of the whole body.
- A diff of what changed in a directory, shown in `review_docs`.
- Collecting uncited target keys.
