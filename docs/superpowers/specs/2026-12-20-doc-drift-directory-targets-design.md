# Doc drift: directory targets (bd tea-rags-mcp-bwilt, part 1)

**Status:** draft for owner review, 2026-12-20. **Builds on:** ltqx3 doc drift
(section target stamps, `cg_doc_target_hashes`), 46ffb4939 (first stamp from git
history), 6369c1ae6 (`docDrift.ignore`).

## Problem

A doc section that describes a module cites its directory —
`` `src/core/domains/ingest/` ``, `[ingest](../ingest/)`, the abbreviated
`domains/ingest/`. The resolver already turns these into doc reference edges
(`resolveLinkTarget` answers `targetKind: "dir"`), but `docSectionTargets` keeps
only symbol and file targets, so a directory edge carries no drift stamp. A new
file or a new top-level class in the module never makes the section dirty, and a
navigator that lists the module's parts goes stale silently.

## Decision (owner, 2026-12-20)

A directory target is judged on its **direct level**: the directory's own files,
the top-level entities those files declare, and the names of its immediate
subdirectories. Deeper additions belong to the subdirectory's own docs. A
section citing `src/core/` does not go dirty on every file added anywhere in the
tree.

## Design

### Target key

`target-key.ts` gains a third kind:

```ts
type DocDriftTarget =
  | { kind: "symbol"; relPath: string; symbolId: string }
  | { kind: "file"; relPath: string }
  | { kind: "directory"; relPath: string }; // relPath without trailing slash
```

Key: `directory\u0000<relPath>`. Codec round-trip as for the other two kinds.

### Membership hash

A new unit, `directory-membership.ts` in `doc-references/`. It is pure and is
not added to `builder.ts` (fanOut 14, instability 0.93).

```
directoryMembershipHash(dir, filePaths, symbols) =
  sha256 over, in sorted order:
    "f\u0000<name>"             for each file directly in dir
    "e\u0000<name>\u0000<entity>" for each top-level symbol of that file
                                 (scope.length === 0, not a schema column)
    "d\u0000<name>"             for each immediate subdirectory
```

- `filePaths` is the set of known project files: the keys of the run's
  `fileContentHashes` ∪ the `relPath`s of `listAllSymbols()`. A subdirectory is
  a name that is the next path segment of some known file below `dir`.
- Doc files (`DOC_FILE`) count as files, because a README added to a module is
  part of its membership.
- **What makes the section dirty:** a file added, removed or renamed at the
  direct level, a top-level entity added, removed or renamed in such a file, and
  a subdirectory appearing or disappearing.
- **What does not:** body edits, member-level changes (a new method in a class —
  that is the symbol target's job), and anything deeper than the direct level.
- A directory with no known file left is gone: the target has no hash, and the
  section reports it the way a deleted file reports today.

### Stamping and refresh

- `docSectionTargets` emits a directory key for an edge whose `targetRelPath` is
  a directory: neither a file nor a doc, and a path prefix of a known file. It
  takes a predicate `isDirectoryTarget`, injected next to `isFileTarget`.
- `DocTargetHashes` computes directory keys through the new unit. Directory keys
  are recomputed on every completion pass from the in-memory file set and
  symbols, not per changed file: membership can change without any stored file
  key moving, for example when a file is added. The cost is one pass over the
  symbol list per run, bounded by the number of distinct cited directories.
- `refreshChangedFiles` skips directory keys. They are not grouped by file.

### First stamp from history

46ffb4939 dates a first stamp from git. For a directory, the historical change
is the newest commit that added, deleted or renamed a file **directly** in the
directory. The lookup uses the `DocHistory` port with a non-recursive pathspec,
`:(glob)<dir>/*`, and `--diff-filter=ADR`. If that commit is newer than the
section's last commit, the first stamp is dirty with
`cause: "target changed after section was written"`. Entity-level history is not
reconstructed; it is too expensive per directory and is covered from the first
stamp onward.

### Surfaces

- `DocDriftChangedTarget.kind` becomes `"symbol" | "file" | "directory"`.
  `review_docs`, the prime line and the `review_changes` docReferences section
  need no other change.
- `get_callers includeDocReferences` on a directory path is out of scope.

### Revision

`DOC_REFERENCE_REVISION` 7 → 8, so existing docs are re-stamped once and gain
their directory targets. This needs no migration: the existing revision path
re-extracts.

## Testing

TDD, additive only:

- **Codec:** directory key round-trip; malformed keys decode to `null`.
- **`directoryMembershipHash`:**
  - a file added, removed or renamed at the direct level changes the hash;
  - a top-level entity added, removed or renamed changes the hash;
  - a subdirectory added or removed changes the hash;
  - a body edit, a member added to a class, and a file added two levels down do
    NOT change the hash (near-miss cases);
  - file order does not matter.
- **`docSectionTargets`:** a directory edge yields a directory key; file and
  symbol behaviour is unchanged.
- **`DocTargetHashes`:** after a file is added under a cited directory, the
  stored directory hash moves; directory keys recompute when no file key moved;
  a gone directory removes its key.
- **History:** a directory whose newest direct-level add is newer than the
  section stamps the section dirty with `targetCommit`.
- **End-to-end on the builder fixture:** a section citing `pkg/` goes dirty when
  `pkg/new.ts` appears, and stays clean when `pkg/sub/deep.ts` appears.

Live validation:

1. On the tea-rags self-index, run a `--force-enrichments codegraph` recompute
   and confirm directory targets are stamped.
2. Count the dirty sections that cite directories.
3. Add a scratch file to a cited directory in a worktree and confirm the section
   turns dirty.

## Out of scope (bwilt part 2)

- Line-anchored links to the covering symbol.
- A class mention judged by member signatures instead of the whole body.
- A diff of what changed in a directory, shown in `review_docs`.
