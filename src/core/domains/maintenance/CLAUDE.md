# domains/maintenance — lifecycle state OUTSIDE the index: registry, footprint clones, freshness, migrations, drift

## Invariants

- **The freshness verdict is computed against the REGISTERED project path, never
  the session cwd.** `IndexFreshnessCheck#check`
  (`freshness/freshness-check.ts`) reads live git state from `entry.path` and
  compares `state.branch` against that same entry's `autoUpdate.targetBranch`. A
  worktree session querying the main project's index therefore triggers an
  auto-update of the MAIN checkout, evaluated at the MAIN checkout's HEAD. Why:
  the caller's cwd never enters the decision, so "auto-update fired against the
  wrong branch" is almost always this — the index being refreshed belongs to the
  registered project, not to whoever asked.

## Mechanics

- **Auto-update debounce is two-layered but single-constant.**
  `AutoUpdateTrigger#maybeSpawn` (`src/bootstrap/auto-update/trigger.ts`, one
  instance per process) keeps an in-memory `collectionName → lastChecked` map
  and returns `in-memory-debounced` BEFORE `IndexFreshnessCheck#check` runs; the
  check then applies the CROSS-PROCESS layer by reading `autoUpdate.lastRun`
  (`IndexFreshnessCheck#check`), written by the detached updater at the end of
  its run. Both layers read the SAME exported `AUTO_UPDATE_RUN_TTL_MS`
  (`freshness/freshness-check.ts`) — the trigger imports it from the lean
  assembly entry `core/api/entry-points/auto-update/trigger.ts`, never from the
  eager `core/api/index` barrel. `AUTO_UPDATE_FAILURE_BACKOFF_MS` applies only
  to the cross-process failed-run branch. Why: changing the TTL moves BOTH
  layers at once; what is genuinely split is ownership, not tuning — the
  in-memory map lives in `bootstrap`, a layer this domain cannot import, so the
  in-process half cannot be tested or changed from here.

## Gotchas

- **Every SQL database migration ships twice, and only the `.ts` twin reaches
  production.** Each SQL migration under `migration/database/migrations/` exists
  as `NNN-name.ts` (SQL as an exported string) and a byte-twin `NNN-name.sql`. A
  procedural migration (`run` / `prepare`, bd tea-rags-mcp-bdnfu) has no SQL to
  mirror, so it ships as the `.ts` alone and its ledger key is that `.ts` name.
  Production loads ONLY the `.ts`, through the hand-maintained
  `DATABASE_MIGRATIONS` array in `migrations/index.ts` (registration points for
  all five pipelines: `.claude/rules/migrations.md`). The `.sql` exists solely
  because `runMigrations` (`migration/database/runner.ts`) also accepts a
  directory, a path only tests take; `tsc` does not copy `.sql` into `build/`
  (the `runner.ts` header docblock). Why: adding a migration is THREE edits
  (both files plus the array). A `.sql` that drifts from its `.ts` changes
  nothing at runtime and fails no build, which is why
  `tests/core/domains/maintenance/migration/database/sql-twins.test.ts` is the
  only thing that catches it — byte-for-byte, failing on the first divergence.
  The `.ts` template literal is the single source of truth and the `.sql`
  carries exactly its bytes, so a comment belongs inside the `.ts` string or
  nowhere. `npm run gen:migration-sql` rewrites every twin from its `.ts`, so
  repair a divergence by running it rather than by hand-editing the `.sql`. The
  ledger keys on the FILENAME string in `schema_migrations` (`runMigrations`),
  so renaming an already-applied file re-runs it.
- **A database migration whose effect depends on the catalog is PROCEDURAL, and
  has no twin.** `DatabaseMigration` (`migration/database/runner.ts`) is a union
  discriminated by which key an entry carries: `SqlDatabaseMigration`
  (`{ filename, sql }`, twinned as above) or `ProceduralDatabaseMigration`
  (`{ filename, run(client) }`) — narrow with `isSqlDatabaseMigration`, never by
  cast. `runMigrations` gives both one filename order, one BEGIN/COMMIT per
  migration and one ledger; a throwing `run` rolls back and stays unrecorded.
  The one exception to BEGIN is a procedural entry's optional `prepare(client)`:
  `runMigrations` calls it OUTSIDE any transaction, before the ledger is read,
  for EVERY procedural migration — recorded ones included — because a storage
  rewrite cannot run inside BEGIN and a restored snapshot may carry the ledger
  row over old physical storage, so `prepare` runs again on every such open. A
  procedural ledger key ends in `.ts` (its module is the migration), so the twin
  guard, `npm run gen:migration-sql` and the co-change revision guard all filter
  by `isSqlDatabaseMigration`. Why it matters: that last guard derives its
  `cg_temporal_*` set from SQL text, so a procedural migration that touches a
  `cg_temporal_*` table is invisible to it — its author owns the
  `COCHANGE_ALGORITHM_REVISION` bump (the guard's docblock in
  `algorithm-revision-guard.test.ts`). Migrations run only on the read-write
  graph open (`GraphDbClientPool`, via the injected `DatabaseMigrationApplier`);
  a read-only session never applies one.
- **Drift compares FEATURE-FLAG-dependent descriptors against index-time keys.**
  `SchemaDriftMonitor`'s `currentPayloadKeys` (`SchemaDriftMonitor#constructor`)
  is NOT read from Qdrant — it is the payload key set the CURRENT composition
  declares (`src/bootstrap/factory.ts`: the keys of
  `composition.registry.getPayloadKeyOwners()` + `"navigation"`), compared
  against the `payloadFieldKeys` the stats cache recorded at index time. The
  constructor's `disabledTrajectoryFamilies` resolver drops the families a
  collection's own effective env turns off, so a collection indexed without
  codegraph is not reported missing the codegraph keys. Codegraph descriptors
  are still flag-conditional (`api/internal/composition.ts`, deps supplied only
  when `CODEGRAPH_ENABLED`), so a process built WITHOUT the flag still reports
  drift on a codegraph collection with zero code changed. The `codegraphEnabled`
  field of `CollectionEntry` (`contracts/types/registry.ts`) is persisted purely
  so `prime` can re-apply the flag registry-first before building its
  composition (`src/cli/prime/run-prime.ts`). Why: a drift report is routinely
  read as "the payload schema changed, reindex" — when the actual fix is env
  parity in the process that ran the check. The `prime` SessionStart hook runs
  in a fresh shell and is the standing offender. Since the drift program,
  `SchemaDriftMonitor` is one of several `IndexDriftMonitor`s folded by
  `drift/report.ts`; the env-parity case it describes is reported as an `env`
  finding with an attribution note (`drift/env-drift-monitor.ts`), so read the
  `## Drift` block as a whole before reindexing. Boundary and how to add a
  monitor: `.claude/rules/index-drift.md`.

## See also

- `.claude/rules/migrations.md` — the five pipelines, where a new migration is
  registered, and the live end-to-end verification protocol.
- `.claude/rules/domain-boundaries.md` — why the registry and migration
  framework live here rather than in the foundation (`primitives/`,
  `adapters/`).
- `drift/CLAUDE.md`, `registry/CLAUDE.md`, `footprint/CLAUDE.md`,
  `worktree/CLAUDE.md` — sibling navigators.
