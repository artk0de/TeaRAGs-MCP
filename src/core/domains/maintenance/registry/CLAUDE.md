# domains/maintenance/registry — the on-disk project registry: sticky fields, CAS flush, env replay

## Invariants

- **Only `name`, `autoUpdate`, `languageVersions`, `trajectoryVersions`,
  `operatorPinnedEnvKeys`, the worktree provenance pair and a sub-collection
  child's declaration (`STICKY_CHILD_FIELDS`: `parent`, `childName`, `scope`,
  `description`, `collectionType` — kept when the caller omits them) survive a
  pipeline `record()` — everything else is overwritten.** A child's
  `routingFingerprint` / `filesCount` are run stamps and overwrite. A child
  shares its parent's `path`, so every path-based lookup and same-repository
  scan skips it through the one predicate `isChildEntry` (`child-entry.ts`).
  `operatorPinnedEnvKeys` is kept only when the caller omits it: the env edit
  (`ProjectRegistryOps#editEnv`) passes the whole list, a pipeline run never
  does. `CollectionRegistry#record` replaces the entry with whatever the caller
  passed and re-attaches exactly those from the existing one. Every other
  CLI-managed field must be supplied by the caller or it is erased.
  `languageVersions` is sticky for a sharper reason than the others: it CLAIMS a
  language layer was rebuilt corpus-wide, so only the run that rebuilt it may
  advance it (`#stampLanguageVersions`, called from `IndexingOps` because that
  is the only layer that knows the run mode). Every run calls `record()`,
  incremental ones included — carrying the stamp there would have auto-update
  silently clearing the reindex hint it exists to raise. `worktreeOf` /
  `worktreeName` are kept only when the caller omits `worktreeOf` and the
  existing entry has it — the only writer is
  `CollectionRegistry#setWorktreeProvenance`, once per worktree index (at clone
  time, or after a seed's first run), and
  `BaseIndexingPipeline#recordRegistryEntry` (`domains/ingest/pipeline/base.ts`)
  never passes them. Why: the prescribed lifecycle indexes a clone right after
  `worktree create`; before the pair was sticky that first run wiped it,
  `CollectionRegistry#findWorktree` missed the clone,
  `tea-rags worktree remove <name>` threw `WorktreeNotFoundError`, and the
  plugin cleanup hook's sweep never saw it — silently (bd tea-rags-mcp-ghk1f).
  Any new field set outside the pipeline must be added to the sticky preserve
  list here. The entry's legacy `embeddingThroughputOptima` is the one field
  `record()` actively DROPS, below.

- **Embedding throughput optima are ONE registry-level section, not an entry
  field.** The `embeddingThroughputOptima` section of `RegistryFileV1`, keyed by
  embedding identity, is read by
  `CollectionRegistry#readEmbeddingThroughputOptimum` and written only by
  `CollectionRegistry#recordEmbeddingThroughputOptima` — per key, inside
  `flushWithCAS`, so `applyEmbeddingThroughputOptimumWrites`
  (`embedding-throughput-optima.ts`) reconciles each write against the record on
  disk AT COMMIT, not the instance's cache. The tuner already judged its write
  against the record it was seeded with
  (`EmbeddingThroughputTuner#optimumToPersist`) and hands that record along as
  `storedOptimum`: still on disk → its verdict stands (a slower re-measured seed
  lowers it); replaced meanwhile → only a comparable aggregate at least as fast
  wins. `mergeRegistryDelta` lifts every identity the section lacks from the
  disk entries' per-entry records (`liftEmbeddingThroughputOptima`: aggregate >
  per-batch, then chars/s, then `settledAt`; legacy `url|model` keys never)
  BEFORE the delta lands, and `record()` strips the per-entry field — so the
  entry it rewrites loses nothing and the field dies one entry at a time. Why:
  throughput is a property of the configuration; a small project never closes
  the concurrency window a large one measures on the same endpoints, and
  per-project records made each relearn it (bd tea-rags-mcp-auoxk). An older
  build reads the file but rebuilds the top level on flush and DROPS the
  section; the per-entry records it keeps writing are lifted back on the next
  read — degraded, never corrupt.

- **A registry `env` stamp records operator DECISIONS, and only its own project
  replays it whole.** A run pins the env families its env set explicitly —
  replayed pins included — never a bare code default
  (`buildPinnedRegistryEnvSnapshot`, `bootstrap/config/env-snapshot.ts`; the
  full resolved set stays `buildRegistryEnvSnapshot`, which the env drift axis
  compares). A new project seeded from an UNRELATED repository's entry takes
  only its backend (`pickRegistryEnvSeed`, `isBackendRegistryEnvKey`); the named
  project, its own path and a sibling worktree replay whole. Why: the 9vpnz
  snapshot materialized every default and rule 4 of `pickRegistryEntry` handed
  it on, so one repo's `TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES=777` became the next
  project's pin, and every entry froze the defaults of the release that first
  indexed it — the BREAKING default of 5000 reached none of 21 entries (bd
  tea-rags-mcp-h4l6k). Existing pins are rewritten exactly ONCE, by the one-time
  env-pin migration (`migrateRegistryEnvPins`, `env-pin-migration.ts`): it drops
  every pin equal to the current code default plus the frozen
  `TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES=10000`, stamps
  `REGISTRY_ENV_PIN_MIGRATION_REVISION`, and never runs again — a default-equal
  pin an operator sets afterwards is a decision and stays. Nothing else rewrites
  a pin.

- **A throughput-tuned key replays only when the operator pinned it.**
  `THROUGHPUT_TUNED_ENV_KEYS` (`env-groups.ts`) bound the embedding throughput
  tuner, and the config parser cannot tell a replayed value from an exported one
  — anything in the env is explicit, and explicit is the tuner's hard ceiling.
  So every replay reads the stamp through `replayableRegistryEnv`
  (`env-resolution.ts`), which drops such a key unless its canonical name is in
  `operatorPinnedEnvKeys` — written by `applyOperatorEnvPinEdit` (`env-edit.ts`)
  on `projects set-env` / `register --env`, removed on `unset-env`. A run's own
  stamp, a `tea-rags tune` write, and every entry written before the field
  existed stay on disk but are inert for these keys. A new replay site that
  reads `entry.env` directly brings the ratchet back. Why: taxdome's Ollama-era
  `INGEST_PIPELINE_CONCURRENCY=2` and 100 ms batch timeout were replayed into
  every later run and held a 16-slot llama-server cluster at ~10% of its
  capacity (bd tea-rags-mcp-y1ynz). What a run learnt about a backend travels in
  the registry-level `embeddingThroughputOptima` section, keyed by embedding
  identity (`embeddingThroughputOptimumKey`: provider + endpoint set + model).

- **Data migrations advance the `revision` of `RegistryFileV1`, never
  `version`.** `loadRegistryFile` in every release so far backs up and discards
  a file whose `version` is not exactly 1, so a bumped `version` makes any older
  binary still running — a parallel worktree build, a long-running MCP server —
  move the registry aside and start empty. `mergeRegistryDelta` carries the
  DISK's revision (a fresh file is born at the latest), so only the migration
  advances it. An older binary's flush drops the field; the next open re-runs
  the migration, which then only removes default-equal values.

- **A recorded `codegraphEnabled` is the project's codegraph decision, both
  values.** `CODEGRAPH_ENABLED` is on by default; replay (`registryStampOf`,
  `run-prime.ts`) carries a recorded `false` as well as `true`, and
  `SchemaDriftMonitor` drops the codegraph keys for a collection whose effective
  flag is off (`disabledTrajectoryFamiliesResolver`, `bootstrap/`). Entries with
  no recorded value were stamped ONCE by revision 3
  (`migrateRegistryCodegraphDefault`, `codegraph-default-migration.ts`) from
  what the collection holds — stats-cache `codegraph.*` payload keys, else a
  graph database on disk — so the flip changed no project's state. Why: under a
  plain default flip every project indexed while codegraph was beta would build
  a graph on its next run and report drift demanding
  `--force-enrichments codegraph` first (bd tea-rags-mcp-2m83f.15).

## Mechanics

- **Opening a registry can WRITE it.** A `CollectionRegistry` constructed with
  `envCodeDefaults` runs a due data migration on first load
  (`CollectionRegistry#loadMigrated`, through `migrateRegistryFileWithCAS` —
  same lock, CAS and temp+rename as a flush; an open with nothing due takes no
  lock). Every production construction site passes
  `resolveRegistryEnvCodeDefaults` (`bootstrap/config/`, fed the domain-owned
  defaults by `resolveDomainEnvCodeDefaults`) and
  `codegraphDataProbe: collectionHoldsCodegraphData`; the migrations run in
  revision order and one whose input is missing stops the chain. One without it
  loads as-is and leaves the migration to the next open, never marking it done.
  Why: a test that reaches the `~/.tea-rags` fallback of `resolveDataDir`
  (`TEA_RAGS_DATA_DIR` unset) migrates the developer's REAL registry — the
  pre-existing `tests/cli/registry-resolver.test.ts` fallback case did exactly
  that until it was pointed at a scratch home. A test that unsets the data dir
  must also redirect `homedir`.

- **Every read-merge-write of `registry.json` runs under one cross-process lock,
  through `commitRegistryChange` (`registry-file.ts`).** The lock is
  `registry.json.lock` (`acquireExclusiveFileLock`,
  `adapters/filesystem/exclusive-file-lock.ts`), taken per attempt.
  `saveRegistryFile` takes none, so a new writer that reads the file and then
  calls it directly is unprotected. The lock is NOT reentrant: code under it
  reads through `loadRegistryFileLocked`, never `loadRegistryFile`, which takes
  the lock itself to replace an outdated file or move a corrupt one aside. The
  stat pair stays as the only guard against an older build that ignores the
  lock. Why: the stat check left a window up to the rename; two
  `index-codebase --name` runs started together both exited 0 and one alias was
  gone for good, since the loser's snapshot already held the name and never
  reported it as a change again (bd tea-rags-mcp-pm2qw).

- **Every mutator does a synchronous whole-file round trip, and waiting blocks
  the thread.** `CollectionRegistry#record`, `#updatePath`, `#setName`,
  `#setAutoUpdate`, `#recordAutoUpdateRun`, `#remove` and
  `#setWorktreeProvenance` each call `flush()` immediately, and `flush()` is
  `flushWithCAS` (`CollectionRegistry#flush`): take the lock, read all of
  `registry.json`, merge, write temp, rename. A held lock is waited for up to
  `REGISTRY_LOCK_WAIT_MS` (2 s); a CAS miss retries through `sleepSync`, a
  `while (Date.now() < end)` spin and NOT a timer, 10+20+40+80 ms over four
  backoffs. Either budget ends in `RegistryConcurrencyError`. Why: the API looks
  like cheap in-memory setters, so it invites being called per file or per
  chunk; in the MCP server that blocks the event loop for the whole wait and
  stalls every concurrent request. Batch first, write once.
- **A flush writes back only the fields THIS instance changed since it loaded.**
  `CollectionRegistry` keeps a `loadedSnapshot` of every entry taken at load and
  refreshed after each successful flush (`CollectionRegistry#ensureLoaded`,
  `CollectionRegistry#flush`), and `mergeRegistryDelta` (`registry-file.ts`)
  merges three-way per entry: result = the DISK entry with only the top-level
  fields whose in-memory value differs from the snapshot (`mergeChangedFields`),
  a field dropped from memory since load dropped, and an entry unchanged since
  load that another process deleted NOT resurrected. An entry absent from the
  snapshot (this process created it, or the file did not exist at load) is
  written whole through `mergeRegistryEntries`. The invariant the scheme rests
  on: after every flush the cache ADOPTS the merged entries that were written,
  so the snapshot equals the cache field-for-field for every held key (it holds
  `structuredClone` copies, never the same objects) and the next flush diffs
  only what this instance changes afterwards. Why: each process caches
  `registry.json` once and never re-reads it, so writing the whole cache back
  rolls every field another process wrote since load — the `indexedAt` / `git` /
  `chunksCount` a pipeline instance stamped, on the entry being mutated AND on
  every other cached one.
- **Deletes need a tombstone because the flush merges disk back in.**
  `mergeRegistryDelta` seeds the result from the on-disk file and only then
  applies the in-memory delta — merge-on-write, so a concurrent writer's entries
  are never clobbered. `CollectionRegistry#remove` therefore adds the name to
  `this.tombstones` before flushing, `mergeRegistryDelta` deletes tombstoned
  keys from the merged result, and `record` clears the tombstone on
  re-registration (`CollectionRegistry#record`). Why: a plain `map.delete()` is
  resurrected from disk on the very next flush. Any future removal-shaped
  operation that forgets the tombstone silently no-ops.

## Boundaries

- **An entry's Qdrant backend is read ONLY through
  `resolveRegistryQdrantBackend` and written ONLY through
  `registryQdrantBackendFields` (`qdrant-backend-resolution.ts`).** Never
  compare `entry.qdrantUrl` against the sentinel or trust `qdrantEmbedded`
  inline. Why: entries written before the sentinel still store the embedded
  daemon's frozen ephemeral port, and only the resolver knows which writer
  versions to distrust. `prime` and `applyProjectDefaults` each read the URL
  inline, pinged or handed out the dead port, and prime then bailed before the
  auto-update run that would have rewritten the entry — the stale value
  perpetuated itself (bd tea-rags-mcp-lzynm). The ingest pipeline writer
  (`BaseIndexingPipeline#recordRegistryEntry`) restates the write rule inline
  because ingest may not import this domain.

- **`REGISTRY_ENV_GROUPS` is one leg of a three-file contract with `bootstrap`,
  and the table lives in `contracts/registry-env-groups.ts`.** This module
  re-exports it. `bootstrap/config/env-snapshot.ts` types every key it emits as
  `RegistryEnvCanonicalKey`, so a key no family declares does not compile (bd
  tea-rags-mcp-umixb). `bootstrap/config/parse.ts` has no such link: it restates
  the alias order literally (`env("EMBEDDING_BASE_URL", "OLLAMA_URL")`) through
  the reader `createEnvReader` hands it (`bootstrap/config/utils.ts`; its
  `readEnv` core is shared with the `envWithFallback` spelling the source
  comments still name), and the snapshot must still emit each family's canonical
  key at its parsed effective value. The guard on that half is
  `tests/core/domains/maintenance/registry/env-groups.test.ts`, which pins the
  families against hardcoded literals rather than reading `parse.ts`. Why: miss
  a group and the failure is silent — `replayRegistryEnv` (`env-replay.ts`)
  writes a snapshot key unless some MEMBER OF ITS GROUP is already set, so a key
  in no group is checked only against itself: the stored canonical value lands
  and shadows an externally-passed deprecated spelling (`OLLAMA_URL`,
  `EMBEDDING_CONCURRENCY`), so an explicit operator override LOSES and the run
  goes to the wrong backend without an error.
- **The env mode is a property of the RUN, never of the process.**
  `resolveProjectEnv` takes a `ProjectEnvMode`: `rebuild` (first index,
  `--force`) lets the ambient env beat a project's stamp in every group; `live`
  (incremental runs and every read path — the query-time embedding binding, the
  env drift axis) narrows it to the `runtime` groups through
  `outerEnvForProjectStamp` (`env-replay.ts`) — minus the embedding ENDPOINT
  groups whenever the stamp names another embedding provider or model than the
  ambient env (bd tea-rags-mcp-b91f5): an endpoint serves one model, so the
  ambient one would send the project's texts to the wrong one. The same holds
  for the managed llama-server binding: a stamp carrying the explicit
  `LLAMA_SERVER_MANAGED` marker drops every ambient endpoint spelling and any
  ambient provider other than `llama-server`, and a stamp that records a binding
  owns the marker against an ambient one (bd tea-rags-mcp-t1f10,
  tea-rags-mcp-irq65). A server spawn env and a shell export are treated alike
  (bd tea-rags-mcp-fl2q.1.5). A detached process that replays the stamp itself
  must be handed the already-narrowed env: `buildMcpAutoUpdateTrigger`
  (`bootstrap/auto-update/mcp-hint.ts`) spawns the updater with
  `outerEnvForRegistryEntry(entry, process.env, "live")`. Why: a new non-rebuild
  caller that passes `rebuild`, or a new server-side spawn that lets the child
  inherit `process.env`, compiles, passes every test, and brings back
  tea-rags-mcp-o0qsw — a server spawned with one project's `CODE_CHUNK_SIZE`
  re-chunks every other registered project on its next index run, and the env
  drift axis reports a finding its own `--force` remedy can never clear.
- **`ADAPTIVE_DEFAULT_ENV_KEYS` (`env-groups.ts`) is a fourth coupling.** Those
  four keys are materialized into the snapshot only when the config layer's
  `userSet*` flags say the user set them explicitly. Why: pinning a
  GPU-calibrated or per-language-adaptive default freezes behavior the default
  is supposed to recompute per run.

## See also

- `.claude/rules/domain-boundaries.md` — why the registry lives here, not in the
  foundation.
- `../worktree/CLAUDE.md` — who writes `worktreeOf` / `worktreeName`: the
  provisioner for a clone, the seed for a seeded index.
