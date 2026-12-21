# domains/maintenance/worktree — provisions and tears down a worktree's collection clone

## Invariants

- **`create` is clone + register only — the reindex was deliberately removed and
  must not come back.** `WorktreeProvisioner#create` is artifact clone (the
  source's sub-collection children included) + `registry.record` + `setName` +
  `setWorktreeProvenance`, then copying the source's `languageVersions` /
  `trajectoryVersions` stamps and recording the child clones — registry writes
  only, no indexing. The removed call was never in the saga: it was
  `await ctx.app.indexCodebase(res.worktreePath, {})` in the CLI handler,
  deleted in `ccdf57d8` after live validation. The rationale is an nine-line
  comment at the call site in `runWorktreeCreate`
  (`src/cli/commands/worktree.ts`); the CLI now prints
  `nextStep: tea-rags index-codebase --project <alias>` (same function) —
  `--project`, not `--name`, because `create` already registered the alias with
  provenance. Why: a synchronous in-process reindex blocks the command on a
  large diff and auto-triggers a heavy reindex against the user-gating rule. A
  fresh clone is INTENTIONALLY stale by the branch diff plus uncommitted edits
  until someone runs that explicit incremental index. Read
  `cli/commands/worktree.ts`, not this file, when you want to see what was
  removed.
- **`registry.record` is the saga commit point; `worktreeOf` is the only guard
  protecting real projects.** The try/catch wraps ONLY the footprint clones —
  the parent's, then each sub-collection child's, all before the first
  `registry.record`, and a failure removes the finished ones newest first — so
  rollback covers everything before `registry.record`; `setName` and
  `setWorktreeProvenance` run after it unguarded. Which is why `create` asks
  TWICE whether the target is taken, both before any side effect: by path
  (`registry.findByPath`) and by the name that path hashes to (`registry.get`).
  They catch opposite halves of the same relocation — an entry that moved AWAY
  from this directory is invisible to `findByPath`, and its collection is
  exactly what the directory still hashes to, so a single guard let the saga run
  against a live project and stamp it a clone (bd tea-rags-mcp-dxa9w). On
  teardown the SOLE safety check is `registry.findWorktree(input.name)`
  (`WorktreeProvisioner#remove`), which matches only entries with `worktreeOf`
  set and otherwise throws `WorktreeNotFoundError` (`../errors.ts`, "is not a
  worktree clone (refusing to remove)"). `remove` resolves the target's physical
  collection through the live alias with a `_v1` fallback, never assuming `_v1`,
  and removes each sub-collection child's footprint and entry before the
  parent's, so the parent never goes while a child still points at it. Why: a
  crash in the post-commit window leaves a registered collection that
  `worktree list` does not show and `worktree remove` refuses to touch. That one
  provenance field — not the CLI, which holds no check — is what makes
  destroying a real project impossible through this path; and a force reindex
  bumps the version, so an assumed `_v1` would sweep the wrong physical
  collection.

- **A worktree index is the same kind of thing however it was born — clone or
  seed — and a child always follows its parent.** `WorktreeSeedOps`
  (`api/internal/ops/worktree-seed-ops.ts`, bd tea-rags-mcp-k8gac) runs the same
  `cloneCollectionFootprint` as `create` but writes no registry entry: the
  incremental run `IndexingOps#trySeedFromWorktree` starts over the clone
  records it. The stamp itself does not depend on how a run started: after EVERY
  completed parent run — seeded or ordinary first index, forced reindex,
  incremental — `IndexingOps#recordWorktreeProvenance` asks
  `WorktreeSeedOps#recordWorktreeProvenance` to stamp an unstamped linked
  worktree `worktreeOf` + `worktreeName` = `linkedWorktreeName`
  (`worktree-seed-source.ts`), so an entry that leaked unstamped is backfilled
  by its next run (bd tea-rags-mcp-npjz5). `worktreeOf` is the seed's source
  when one seeded the run, else `findWorktreeProvenanceSource` — the main
  checkout's parent entry, else the newest same-repository one; a repository
  with no registered sibling stays unstamped. An `--force-enrichments` recompute
  or a scoped rechunk asks for no stamp. Children stay unnamed, as clone
  children do, and `remove` reaches them through `childrenOf`. No stamp when the
  target is no LINKED worktree — the main checkout seeded from a sibling
  worktree is the case that matters, `worktree remove` must never reach it — nor
  when another worktree index already holds the name, since `findWorktree`
  answers the first match. A `create` clone likewise inherits its source's run
  stamps (`routingFingerprint`, `filesCount`, `git`), parent and children alike:
  the points are the source's at its `indexedCommit`. Why: an unstamped seeded
  alias, its children and their artifacts outlived `git worktree remove`,
  because `worktree list` / `worktree remove` and the cleanup hook see only
  `worktreeOf` (bd tea-rags-mcp-qc6y6); a clone without the run stamps read
  `routingChanged` and a degraded working-tree overlay until its first reindex
  (bd tea-rags-mcp-wusnw). A sub-collection child target (`targetChildName` of
  `WorktreeSeedRequest`) seeds only from the siblings' child of that declared
  name, never from their parent. Which sibling may seed is
  `checkWorktreeSeedCompatibility` (`worktree-seed-source.ts`) — a pure compare
  of the stamps the drift monitors read. Why: a seed that differs from a fresh
  index on any of those stamps reports drift a fresh index would not; adding a
  drift axis without adding it to that gate reopens exactly that.
- **What a seed still owes lives on the collection's indexing marker, not in the
  registry, and the CLONE records it.** `IndexingOps#trySeedFromWorktree` hands
  `worktreeSeedPending` (`WorktreeSeedPending`, `indexing-marker-codec.ts`: the
  SEEDING build's language-version stamp) to the seed as the `pending` field of
  `WorktreeSeedRequest`; `WorktreeSeedOps` passes it to
  `cloneCollectionFootprint` as the target marker patch, and
  `QdrantArtifact#clone` writes it after the recover and BEFORE `createAlias`
  makes the clone addressable. It is cleared only once that stamp is written AND
  the git rebuild finished (`IndexingOps#refreshSeededGitLayer`), and any later
  incremental run that finds it settles both
  (`IndexingOps#resumePendingWorktreeSeed`). Why: the debts outlive the seeding
  process — a kill during the seeded incremental left an unstamped clone that
  reports version drift and steers to `--force`, and a restart during the
  rebuild left the sibling's git signals behind an `enrichedAt` recovery never
  revisits. Written after the saga instead, a kill anywhere between the alias
  and that write — the rest of the saga's artifact copies included — left a
  visible clone with no marker. The registry cannot hold it: a seeded collection
  has no entry until its first incremental records one, which is exactly the
  window a kill must survive — the marker is cloned and dropped with the
  collection itself, and a failed write rolls back with the Qdrant artifact like
  any other clone failure.
- **A `--force-enrichments` run that finds a pending seed pays its stamp
  FIRST.** After its sync leg, `IndexingOps#recomputeEnrichments` stamps the
  seed's versions and rewrites the marker with `languageVersions` emptied
  (`IndexingOps#payPendingSeedStamp`) before it stamps its own edge axes; it
  clears the marker only when it rebuilt git for every point
  (`IndexingOps#dischargesSeedGitDebt` — no `languages` narrowing, and git
  selected or no git provider in the composition, which is how
  `IndexingOps#startSeedGitRefresh` settles it too). An empty `languageVersions`
  therefore means "stamp paid, git rebuild still owed", and the incremental
  resume stamps nothing for it. Why: the registry keeps no per-axis provenance,
  so the resume cannot tell a newer stamp from the seed's — settling the seed's
  full-axis stamp after a codegraph recompute rolled the fresh `walker` /
  `codegraphSchema` back to the seeding build's, and drift demanded the re-walk
  that had just been done.
- **A failed marker read fails the recompute; the resume defers on it.** The
  recompute reads through `readWorktreeSeedPendingOrThrow` and throws
  `WorktreeSeedMarkerUnreadableError` before its rebuild and before any stamp;
  the incremental resume reads through `readWorktreeSeedPending`, which answers
  `undefined` and leaves the seed to the next run. The strict read must stay on
  `QdrantManager#getPointOrThrow`: `QdrantManager#getPoint` answers `null` for
  every failure but a refused connection — a 5xx, a timeout, a daemon still
  starting or recovering — and `null` is "no seed". Why: read as "no seed", a
  transient Qdrant failure let the recompute stamp its axes over a marker still
  carrying the full seed stamp — the rollback above by another route.

## Boundaries

- **The command surface is consumed by a shell hook and by plugin skills outside
  the TypeScript build.** `plugins/tea-rags/scripts/cleanup-worktree-clone.sh`
  (a PostToolUse(Bash) backstop) reads `.path` and `.worktreeName` off
  `tea-rags worktree list --json` — `WorktreeInfo`
  (`contracts/types/worktree.ts`, built by `toWorktreeInfo` in
  `api/internal/ops/worktree-ops.ts`) — and calls
  `tea-rags worktree remove <worktreeName>` for every clone whose `path` is gone
  from disk. The dinopowers skills address the clone by the alias template
  `<src-alias>-worktree-<name>` composed in `WorktreeProvisioner#create`. Why:
  no compiler links the hook to `WorktreeInfo`; the hook once read a `path` the
  CLI never emitted, skipped every row, and the "guaranteed" teardown silently
  removed nothing (bd tea-rags-mcp-ghk1f). The only guard is the contract test
  in `tests/cli/commands/worktree.test.ts` that pipes the CLI's real JSON into
  the real hook — renaming `path`, `worktreeName`, the alias template, or
  `remove`'s argument must keep that test green.

## See also

- `../footprint/CLAUDE.md` — the artifact saga this class drives: clone order,
  rollback contract, logical-vs-physical naming.
- `../registry/CLAUDE.md` — why a pipeline reindex erases the provenance this
  file writes.
- `.claude/rules/worktree-beads-lifecycle.md` — the bead obligations of a
  worktree teardown.
