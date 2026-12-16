# Sub-collections (fl2q part 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use dinopowers:executing-plans
> (wraps superpowers:subagent-driven-development / executing-plans) to implement
> this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `.tea-rags/collections.yml` carves the project's default index into
named sub-collections, each its own registry entry, Qdrant collection, model and
footprint, indexed incrementally in one project run and visible to agents in
`list_projects`, prime and `get_index_status`.

**Architecture:** A sub-collection is an ordinary `CollectionEntry` with
`parent`, `childName` and `scope`, path = the parent's root. One project index
run scans the tree once with the project's admission rules, then runs the
existing pipeline once per collection (main first) with a route filter applied
to that pre-scanned list and an explicit target collection. Every per-collection
artifact (snapshot, stats, codegraph DB, quarantine) is keyed by the child's own
collection name, so incremental diffs, deletes on glob moves and footprint sagas
reuse today's code.

**Tech Stack:** TypeScript (ESM), vitest, picomatch, yaml, Qdrant, DuckDB.

**Spec:**
`docs/superpowers/specs/2026-12-15-project-config-collections-federated-design.md`
§3, §4 (part 2 row of §10). Part 1 plan:
`docs/superpowers/plans/2026-12-15-project-config-dir.md`.

## Global Constraints

- Collection names: `[a-z0-9-]`, 1–32 chars; reserved `main`, `*`; `v\d+`
  rejected.
- `description` and `type` required; `type` ∈
  `code | tests | docs | config | other`.
- `include`: required non-empty list of picomatch globs, relative to the root;
  `exclude`: optional list. YAML block lists only in every example and template.
- `env`: canonical registry keys, same validation as `config.yml` (part 1).
- A `main` entry may carry `description` and `type` only (no globs, no env).
  Default main description: `everything not in a sub-collection`.
- Admission is the project rule (`FileScanner#accepts`); collections only
  partition the admitted set, never widen it. Membership is multi; main =
  admitted minus the union.
- Child collection name `code_<parentHash>__<name>` (the parent's logical alias
  - `__` + name), versioned `…__<name>_v1` like any collection.
- `CollectionRegistry#findByPath` and every path-based multi-entry scan skip
  entries with `parent`.
- Children carry no `autoUpdate` and no `worktreeOf`; the parent is the unit.
- Removing a child from `collections.yml` never deletes it: it is an orphan,
  reported with
  `orphan collection <name> — Run: tea-rags collections remove <alias> <name>`.
- Catalog caps: `list_projects` block ≤1,500 chars, descriptions cut at 100
  chars with `…`, rows sorted by files desc, tail
  `+<K> more — list_projects(project, collection: "<name>")`; prime ≤8 lines and
  ≤800 chars, same tail.
- Owner is the dominant author of every touched file (artk0de) → guard verdicts
  are SAFE ("owner silo"); high blast radius → coverage + corner cases, not a
  pause.
- Hubs (dedicated tests, no drive-by edits):
  `src/core/contracts/types/registry.ts` (fanIn 49),
  `src/core/api/internal/collection-resolver.ts` (fanIn 13).
- Existing tests are immutable except where a Task names the pin it changes.
- No reindex, link or push from agents. `npm run test:coverage` runs once on
  main after merge (orchestrator).
- Commit header ≤100 chars, scope from `commit-rules.md`, bead id in the subject
  `(fl2q.2.N)`.

## Spec deltas recorded by this plan

- §4 "six per-collection artifacts": the footprint factory builds 7–8
  (`IndexingLockArtifact`, optional `ResidualVerdictsArtifact`). The cascade
  reuses the factory, so the count does not matter to the code; T11 fixes the
  spec wording.
- §4 git caches are keyed by `sha256(git common dir)` (`resolveRepoIdentity`),
  not `repoRoot` — worktrees share them too. T11 fixes the wording.
- §5 step 7 (init registers declared children): children are registered by their
  first index run (§4 Lifecycle row 3); init only validates `collections.yml`
  and prints the declared names. T11 fixes §5.
- Routing fingerprint: every incremental run re-scans, so a glob edit is picked
  up without the fingerprint. The fingerprint's job is reporting: status and
  prime say `routing changed since last index` when the stamp differs from the
  current inputs. Auto-update freshness is unchanged (it never gated on
  content).

## Impact enrichment (rerank blastRadius, via `tea-rags call`)

| File                                  | dominantAuthor | commitCount | ageDays | bugFixRate | taskIds                        |
| ------------------------------------- | -------------- | ----------- | ------- | ---------- | ------------------------------ |
| contracts/types/registry.ts           | artk0de (97%)  | 27          | 11      | —          | ng1ni.3.1, ng1ni.3.2, 0qaht.36 |
| api/internal/collection-resolver.ts   | artk0de (100%) | 23          | 11      | —          | ng1ni.3.1, ng1ni.3.2, 2wu2h    |
| primitives/ids/collection-identity.ts | artk0de (100%) | 13          | 33      | —          | 4p3sb.24, dxa9w                |
| ingest/pipeline/base.ts               | artk0de (95%)  | 84          | 0       | —          | z4eg7, 2wu2h, bu8iv            |
| api/tools/schemas.ts                  | artk0de (90%)  | 97          | 2       | —          | d0z7b.6, 9f0yn.11              |
| api/internal/ops/indexing-ops.ts      | artk0de (97%)  | 106         | 1       | —          | lfs8e.8, o4p5l, muj77          |
| ingest/operations/reindexing.ts       | artk0de (100%) | 80          | 0       | —          | vx81b, muj77, 2wu2h            |

Coordinated change: `ng1ni.3` (registry.ts + collection-resolver.ts → same Task
T3), `2wu2h` / `muj77` (base.ts + reindexing.ts + indexing-ops.ts → same Task
T4).

## Shared contracts (committed by the orchestrator before wave A)

`src/core/contracts/types/collection-route.ts` (`CollectionScope`,
`CollectionRouteSpec`) and, in `src/core/contracts/types/project-config.ts`,
`CollectionContentType`, `COLLECTION_CONTENT_TYPES`, `MAIN_COLLECTION_NAME`,
`DEFAULT_MAIN_COLLECTION_DESCRIPTION`. Tasks below import them; they do not
re-declare them.

## Waves

| Wave | Tasks (parallel inside a wave)                                   | Depends on |
| ---- | ---------------------------------------------------------------- | ---------- |
| A    | T1 config parse, T2 route primitive, T3 registry children        | part 1     |
| B    | T4 pipeline route seam, T5 child env, T6 catalog building blocks | A          |
| C    | T7 project run orchestrator, T8 lifecycle cascade                | B          |
| D    | T9 catalog surfaces, T10 `collection` param on index/status      | C          |
| E    | T11 docs + spec deltas, T12 gate (orchestrator)                  | D          |

## File structure

| File                                                                                                                                                                                                             | Responsibility                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `src/core/contracts/types/project-config.ts` (modify)                                                                                                                                                            | `CollectionDeclaration`, `CollectionsConfig`, `CollectionContentType`                           |
| `src/core/adapters/filesystem/project-config-dir.ts` (modify)                                                                                                                                                    | `ProjectConfigDir#readCollections` — parse + validate collections.yml ⊕ .local                  |
| `src/core/contracts/types/collection-route.ts` (new)                                                                                                                                                             | `CollectionRouteSpec` (serializable route of one collection)                                    |
| `src/core/primitives/paths/collection-route.ts` (new)                                                                                                                                                            | `compileCollectionRoute`, `collectionMembership`, `collectionRoutingFingerprint`                |
| `src/core/primitives/ids/collection-identity.ts` (modify)                                                                                                                                                        | `childCollectionName`                                                                           |
| `src/core/contracts/types/registry.ts` (modify)                                                                                                                                                                  | child fields on `CollectionEntry`                                                               |
| `src/core/domains/maintenance/registry/collection-registry.ts` (modify)                                                                                                                                          | sticky child fields, `childrenOf`, `findChild`, `findByPath` skip                               |
| `src/core/domains/maintenance/registry/env-resolution.ts` (modify)                                                                                                                                               | `entriesSharingRepo` skip children; `resolveChildCollectionEnv`                                 |
| `src/core/api/internal/collection-resolver.ts` (modify)                                                                                                                                                          | `selectSameRepositoryEntry` skip children                                                       |
| `src/core/domains/maintenance/worktree/worktree-seed-source.ts` (modify)                                                                                                                                         | parent/child-matched seed candidates                                                            |
| `src/core/domains/ingest/pipeline/base.ts`, `operations/{indexing,reindexing}.ts`, `api/internal/ops/indexing-ops.ts` (modify)                                                                                   | route filter, pre-scanned list, explicit target collection, registry extras                     |
| `src/core/api/public/dto/ingest.ts` (modify)                                                                                                                                                                     | internal run fields on `IndexOptions`; `IndexStats.collections`, `IndexStats.orphanCollections` |
| `src/bootstrap/project-ingest-factory.ts` (modify)                                                                                                                                                               | `ProjectIngestFactory#forCollection`                                                            |
| `src/core/api/internal/ops/project-collections-index-ops.ts` (new)                                                                                                                                               | `ProjectCollectionsIndexOps#run` — scan once, register, main then children                      |
| `src/core/api/internal/ops/project-registry-ops.ts`, `src/cli/commands/projects.ts`, `domains/maintenance/worktree/worktree-provisioner.ts` (modify)                                                             | cascade                                                                                         |
| `src/core/domains/trajectory/static/stats/top-dirs.ts` (new)                                                                                                                                                     | `TopDirCountsAccumulator` → `distributions.topDirs`                                             |
| `src/core/api/public/project-format.ts` (modify)                                                                                                                                                                 | `formatCappedLines`, collection catalog line renderers                                          |
| `src/core/api/tools/list-projects.ts`, `src/mcp/resources/project/digest.ts`, `src/core/api/tools/code/register-status-tools.ts`, `src/core/api/tools/schemas.ts`, `src/cli/commands/index-codebase.ts` (modify) | catalog + `collection` param                                                                    |

---

### Task 1: `collections.yml` parsing (bd tea-rags-mcp-fl2q.2.1)

**Files:**

- Modify: `src/core/contracts/types/project-config.ts`
- Modify: `src/core/adapters/filesystem/project-config-dir.ts`
- Modify: `src/core/api/internal/ops/project-config-ops.ts` (`init` validates
  and lists declared names)
- Test: `tests/core/adapters/filesystem/project-config-collections.test.ts`
  (new)

**Interfaces — Produces:**

```ts
// contracts/types/project-config.ts
export type CollectionContentType =
  | "code"
  | "tests"
  | "docs"
  | "config"
  | "other";
export const COLLECTION_CONTENT_TYPES: readonly CollectionContentType[];
export interface CollectionDeclaration {
  name: string; // validated, not "main"
  description: string;
  type: CollectionContentType;
  include: string[]; // non-empty
  exclude: string[]; // [] when absent
  env: Record<string, string>; // canonical keys; collections.local.yml env wins per key
}
export interface CollectionsConfig {
  collections: CollectionDeclaration[]; // declaration order
  main: { description: string; type: CollectionContentType }; // defaults: "everything not in a sub-collection", "code"
}
export const MAIN_COLLECTION_NAME = "main";
export const DEFAULT_MAIN_COLLECTION_DESCRIPTION =
  "everything not in a sub-collection";
// adapters/filesystem/project-config-dir.ts
class ProjectConfigDir {
  readCollections(): CollectionsConfig;
} // throws ProjectConfigError(path, reason)
```

Parsing rules: `read("collections")` already merges `.local` key by key, so
`collections.local.yml` may override `env` (and only `env` — a local file
setting `include`/`description`/`type` is an error
`"<name>.<field>: only env may be set in collections.local.yml"`; read the two
files separately for this check). Env keys go through the same canonicalisation
and secret/unknown-key checks as `readEnv` — extract that loop into a private
`validateEnvMap(path, raw)` and use it from both (behaviour of `readEnv`
unchanged).

- [ ] **Step 1: Write failing tests** — one `it` per rule, fixture fs map as in
      `tests/core/adapters/filesystem/project-config-dir.test.ts`:
  1. absent file →
     `{ collections: [], main: {description: DEFAULT…, type: "code"} }`
  2. two collections parse in declaration order, `exclude` defaults to `[]`
  3. missing `description` → `ProjectConfigError` message contains
     `docs.description: required`
  4. missing / unknown `type` (`"doc"`) → error lists the five types
  5. `include` empty list, a non-list, or a list with a non-string → error
  6. names `Docs`, `a_b`, 33 chars, `v2`, `*` → each rejected; `main` with
     `include` → error `main may carry description and type only`
  7. `main: {description: X, type: docs}` → `config.main` carries them,
     `collections` excludes main
  8. env key alias spelling canonicalised; unknown key and secret key rejected
     (same messages as `readEnv`)
  9. `collections.local.yml` env overrides base per key; local `include` → error
  10. flow list `include: ["a"]` still parses (YAML is YAML) — no style rule in
      the parser
- [ ] **Step 2: Run**
      `npx vitest run tests/core/adapters/filesystem/project-config-collections.test.ts`
      → FAIL (`readCollections is not a function`)
- [ ] **Step 3: Implement** types + `readCollections` + `validateEnvMap`
      extraction.
- [ ] **Step 4: init** — `ProjectConfigOps#init` calls `readCollections()` when
      the file exists and adds `declaredCollections: string[]` to its result
      (CLI prints `collections: a, b`); a parse error surfaces as the init
      error. Test in `tests/core/api/internal/ops/project-config-ops.test.ts`
      (new `it`, existing ones untouched).
- [ ] **Step 5: Run** both test files + `npx tsc --noEmit` → PASS
- [ ] **Step 6: Commit**
      `feat(config): parse and validate .tea-rags/collections.yml (fl2q.2.1)`

### Task 2: Route primitive (bd tea-rags-mcp-fl2q.2.2)

**Files:**

- Create: `src/core/contracts/types/collection-route.ts`
- Create: `src/core/primitives/paths/collection-route.ts` (export from
  `primitives/paths/index.ts`)
- Test: `tests/core/primitives/paths/collection-route.test.ts`

**Interfaces — Produces:**

```ts
// contracts/types/collection-route.ts
export interface CollectionScope {
  include: string[];
  exclude: string[];
}
/** Serializable: travels in IndexOptions to the pipeline. */
export type CollectionRouteSpec =
  | { kind: "child"; scope: CollectionScope }
  | { kind: "remainder"; childScopes: CollectionScope[] };
// primitives/paths/collection-route.ts
export type CollectionRouteMatcher = (relativePosixPath: string) => boolean;
export function compileCollectionScope(
  scope: CollectionScope,
): CollectionRouteMatcher;
export function compileCollectionRoute(
  spec: CollectionRouteSpec,
): CollectionRouteMatcher;
export function collectionMembership(
  relPath: string,
  scopes: ReadonlyArray<{ name: string; scope: CollectionScope }>,
): string[];
export function collectionRoutingFingerprint(input: {
  own: CollectionRouteSpec;
  admissionDigest: string;
}): string; // sha256 hex of a canonical JSON (globs sorted)
```

Matching: picomatch with `{ dot: true }`, same options as
`compilePathPatternMatcher` (`primitives/paths/path-pattern.ts`) — reuse its
compile helper if it exposes one, never a second picomatch configuration.
`include` OR'd, then `exclude` OR'd removes. Remainder = not matched by any
child scope.

- [ ] **Step 1: Failing tests:** `**/CLAUDE.md` matches `CLAUDE.md` and
      `a/b/CLAUDE.md`; `client/**/*.{ts,vue}` brace; exclude removes
      `node_modules/x/CLAUDE.md`; dot dir `.claude/x.md` matches `**/*.md`;
      multi-membership (`**/*.md` + `docs/specs/**`) returns both names in
      declaration order; remainder false for a routed file, true otherwise;
      remainder with zero children = everything; fingerprint stable under glob
      reordering, changes when another child's glob changes (remainder) or
      admissionDigest changes.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run +
      `npx vitest run tests/core/primitives/no-io-guard.test.ts` → PASS.
- [ ] **Step 5: Commit**
      `feat(ingest): collection route matcher and routing fingerprint (fl2q.2.2)`

### Task 3: Registry children (bd tea-rags-mcp-fl2q.2.3) — hub files

**Files:**

- Modify: `src/core/contracts/types/registry.ts` (`CollectionEntry`,
  `PROJECT_LISTING_COMPACT_FIELDS` += `parent`)
- Modify: `src/core/primitives/ids/collection-identity.ts`
- Modify: `src/core/domains/maintenance/registry/collection-registry.ts`
- Modify: `src/core/domains/maintenance/registry/env-resolution.ts`
  (`entriesSharingRepo`)
- Modify: `src/core/api/internal/collection-resolver.ts`
  (`selectSameRepositoryEntry`)
- Modify: `src/core/domains/maintenance/worktree/worktree-seed-source.ts`,
  `worktree-provisioner.ts` (`listWorktrees` / `findWorktree` callers unaffected
  — they filter `worktreeOf`, children never carry it; add an assertion test
  only)
- Modify: `src/core/domains/maintenance/registry/CLAUDE.md` (sticky list line)
- Test:
  `tests/core/domains/maintenance/registry/collection-registry-children.test.ts`
  (new), `tests/core/api/internal/collection-resolver-children.test.ts` (new),
  `tests/core/domains/maintenance/worktree/worktree-seed-source-children.test.ts`
  (new)

**Interfaces — Produces:**

```ts
// CollectionEntry additions (all optional; absent on a top-level project)
parent?: string;            // parent's collectionName (logical alias)
childName?: string;         // declared name in collections.yml
scope?: CollectionScope;    // from contracts/types/collection-route.ts
description?: string;
collectionType?: CollectionContentType;
routingFingerprint?: string;
filesCount?: number;        // last run's routed file count (catalog without stats)
// collection-identity.ts
export function childCollectionName(parentAlias: CollectionAlias, childName: string): CollectionAlias; // `${parent}__${child}`
// CollectionRegistry
childrenOf(parentCollectionName: string): CollectionEntry[];                 // sorted by childName
findChild(parentCollectionName: string, childName: string): CollectionEntry | undefined;
```

Sticky in `record()` (preserved from the existing entry when the caller omits
them, like `worktreeOf`): `parent`, `childName`, `scope`, `description`,
`collectionType`. `routingFingerprint` and `filesCount` are run-stamped
(overwrite).

- [ ] **Step 1: Failing tests:**
  - `findByPath(root)` returns the parent when a child shares `path`, in both
    insertion orders.
  - `childrenOf` / `findChild`; a record() without child fields keeps them
    (sticky); a record() with new `routingFingerprint` replaces it.
  - `remove(child)` leaves parent; CAS merge from a second registry instance
    keeps child fields (copy the two-instance pattern from the existing CAS
    tests).
  - `childCollectionName("code_ab12cd34","docs") === "code_ab12cd34__docs"`;
    `versionedPhysicalCollectionName` of it ends `__docs_v1`; existing
    generation regexes (`isGenerationOf(parent, child)`) say false — assert,
    don't change.
  - resolver: `resolveWorkingTree({path: root})` with parent+child registered
    resolves the parent, no "indexed under several projects" error.
  - `entriesSharingRepo` excludes children; `findWorktreeSeedCandidates` for a
    top-level target excludes children; for a child target
    (`{path, collectionName, childName}`) returns sibling worktrees' children
    with the same `childName` only.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement (one `isChildEntry(e)`
      predicate exported from the registry barrel, used by every skip). **Step
      4:** run new files +
      `npx vitest run tests/core/domains/maintenance/ tests/core/api/internal/`
      → PASS, `npx tsc --noEmit`.
- [ ] **Step 5: Commit**
      `feat(config): registry child entries for sub-collections (fl2q.2.3)` with
      `Why:` line (deep-silo files).

### Task 4: Pipeline route seam (bd tea-rags-mcp-fl2q.2.4) — coordinated files

**Files:**

- Modify: `src/core/api/public/dto/ingest.ts`
- Modify: `src/core/domains/ingest/pipeline/base.ts` (`scanFiles`,
  `resolveContext`, `recordRegistryEntry`)
- Modify: `src/core/domains/ingest/pipeline/scanner.ts`
  (`FileScanner#admissionDigest`)
- Modify: `src/core/domains/ingest/operations/indexing.ts`,
  `operations/reindexing.ts` (pass options through; quarantine retry ∩ current
  files)
- Modify: `src/core/api/internal/ops/indexing-ops.ts`
  (`claimCollectionForIndexing`, `tryIncrementalIndex`, `refreshStats`,
  `trySeedFromWorktree` take the run target)
- Test: `tests/core/domains/ingest/pipeline/collection-route-scan.test.ts`
  (new), `tests/core/api/internal/ops/indexing-ops-collection-target.test.ts`
  (new)

**Interfaces — Consumes:** T2 `compileCollectionRoute`, `CollectionRouteSpec`.
**Produces:**

```ts
// IndexOptions — internal run fields (not in any MCP/CLI schema)
collectionRun?: {
  targetCollection: CollectionAlias;           // logical alias of THIS collection
  route: CollectionRouteSpec;
  preScannedFiles?: string[];                  // absolute, project-admitted; skips the walk
  registryExtras?: Pick<CollectionEntry, "parent"|"childName"|"scope"|"description"|"collectionType"|"routingFingerprint">;
};
// IndexStats additions
filesRouted?: number;                          // files of this collection after routing
// FileScanner
admissionDigest(): string;                     // sha256 of supported extensions + ignore pattern list; after loadIgnorePatterns
```

Behaviour:

- `scanFiles(root, options)`: `loadIgnorePatterns` always runs (enrichment needs
  the filter); the walk is skipped when `preScannedFiles` is given; then the
  route matcher filters by repo-relative POSIX path. No `collectionRun` →
  today's behaviour, byte for byte.
- Every path→collection resolution inside a run uses `targetCollection` when
  set: `resolveContext`, claim lock, model guard, recovery, stats refresh,
  codegraph DB naming (physical name from `resolvePhysicalCollection(target)`),
  seed. Thread an explicit `IndexRunTarget { path; collectionName }` value from
  `IndexingOps#run` down rather than re-resolving.
- `recordRegistryEntry` spreads `registryExtras` and stamps `filesCount`.
- `computeQuarantineRetry` keeps only paths in the run's current (routed) file
  set — a routed-out file is no longer retried.
- Declared test files: computed over the pre-scanned (project) list, then
  restricted — never per collection (see `installRunDeclaredTestFiles`).

- [ ] **Step 1: Failing tests** (real tmp dir + scanner, mocked Qdrant as in the
      nearest existing `tests/core/domains/ingest/pipeline/*scan*` test):
      remainder route drops `CLAUDE.md` files; child route keeps only them;
      `preScannedFiles` given → walker not called (spy `scanDirectory`) and
      result equals the filtered list; a file that leaves the route on the
      second incremental run lands in `deleted`/`newlyIgnored` and its points
      are deleted; a quarantined routed-out file is not retried; no
      `collectionRun` → identical scan result to today (golden list);
      `targetCollection` reaches the claim, the synchronizer snapshot key and
      `recordRegistryEntry` (registry extras present).
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** run new files +
      `npx vitest run tests/core/domains/ingest/ tests/core/api/internal/ops/` →
      PASS (`npm run build` once first: workers fork the compiled chunker).
- [ ] **Step 5: Commit**
      `feat(ingest): index runs take a collection route and target (fl2q.2.4)`
      with `Why:`.

### Task 5: Child collection env (bd tea-rags-mcp-fl2q.2.5)

**Files:**

- Modify: `src/core/domains/maintenance/registry/env-resolution.ts`
- Modify: `src/bootstrap/project-ingest-factory.ts`
- Modify: `src/bootstrap/factory.ts` (wire `ingestForCollection` into app deps)
- Modify: `src/core/api/internal/app-factory.ts`
  (`AppDeps.ingestForCollection?`)
- Test: `tests/core/domains/maintenance/registry/child-collection-env.test.ts`,
  `tests/bootstrap/project-ingest-factory-children.test.ts`

**Interfaces — Produces:**

```ts
export function resolveChildCollectionEnv(input: {
  child: CollectionEntry | undefined;           // undefined → first index (rebuild)
  declarationEnv: Record<string, string>;       // CollectionDeclaration.env (local applied)
  parentProjectConfig: ProjectConfigEnv | undefined;
  parentStamp: CollectionEntry;                 // inherits enrichment flags
  ambient: Record<string, string | undefined>;
  mode: ProjectEnvMode;
}): { overlay: Record<string, string>; env: Record<string, string>; identityDrift: EmbeddingIdentityDrift[] };
ProjectIngestFactory#forCollection(child: { entry?: CollectionEntry; parent: CollectionEntry; declarationEnv: Record<string,string> }, runOptions?: { mode?: ProjectEnvMode }): Promise<IngestFacade>;
```

Chain (spec §3 "Env chain"): declaration env > parent `config.local.yml` >
parent `config.yml` > child stamp (or, with no child stamp, the parent stamp) >
default, under the part-1 live/rebuild rule. Identity rule: when the child's
resolved `EMBEDDING_MODEL` differs from the parent's, the parent's endpoint keys
(`EMBEDDING_BASE_URL`, `EMBEDDING_FALLBACK_URL`, `OLLAMA_*`) are not inherited.
Reuse `resolveProjectEnv`/`applyProjectConfigEnv` from part 1 — compose, do not
copy.

- [ ] **Step 1: Failing tests:** child model from declaration overrides parent
      config model; parent endpoint dropped when models differ, kept when equal;
      live child with a stamp ignores ambient model; first index (no child) uses
      rebuild; `CODEGRAPH_ENABLED: "false"` in declaration reaches the env;
      identity drift reported when the declaration's model ≠ child stamp;
      `forCollection` memoises by overlay fingerprint (same env → same facade as
      `forPath`).
- [ ] **Step 2–4:** FAIL → implement → PASS (+ `tests/bootstrap/`, `tsc`).
- [ ] **Step 5: Commit**
      `feat(config): sub-collection env chain and ingest facade (fl2q.2.5)`

### Task 6: Catalog building blocks (bd tea-rags-mcp-fl2q.2.6)

**Files:**

- Create: `src/core/domains/trajectory/static/stats/top-dirs.ts` (+ register in
  `static/stats/index.ts`, key in `contracts/types/stats-accumulator.ts`)
- Modify: `src/core/contracts/types/trajectory.ts` (`Distributions.topDirs?`),
  `src/core/domains/ingest/infra/collection-stats.ts` (collect result)
- Modify: `src/core/api/public/project-format.ts`
- Test: `tests/core/domains/trajectory/static/stats/top-dirs.test.ts`,
  `tests/core/api/public/project-format-collections.test.ts`

**Interfaces — Produces:**

```ts
Distributions.topDirs?: Array<{ dir: string; files: number }>; // top-level dir ("." for root files), desc by files, max 5
export function formatCappedLines(lines: string[], cap: { maxLines?: number; maxChars: number; more: (k: number) => string }): string;
export interface CollectionCatalogRow { name: string; type: CollectionContentType; description: string; model: string; files?: number; chunks?: number; freshness?: string }
export function formatCollectionCatalogLine(row: CollectionCatalogRow, maxDescription?: number): string; // "<name> [<type>] — <desc…> · <files> files · <model>"
export function truncateCollectionDescription(text: string, max = 100): string; // cut + "…"
```

Stats format: `topDirs` is optional, so stats files written before this change
stay readable. Check `index-format-versions.md`: bump `CURRENT_VERSION` only if
the loader rejects unknown or missing fields; otherwise no bump and no migration
— state which in the commit body.

- [ ] **Step 1: Failing tests:** accumulator counts distinct files per top dir
      (two chunks of one file count once), root files under `"."`, keeps 5;
      `formatCappedLines` stops before exceeding `maxChars` including the tail
      line, honours `maxLines`, no tail when all fit; description truncation at
      exactly 100 / 101 chars.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit**
      `feat(signals): top-dir stats and collection catalog formatters (fl2q.2.6)`

### Task 7: Project run orchestrator (bd tea-rags-mcp-fl2q.2.7)

**Files:**

- Create: `src/core/api/internal/ops/project-collections-index-ops.ts`
- Modify: `src/core/api/internal/app-factory.ts` (`runIndexCodebase` delegates
  when the project declares collections or has children)
- Modify: `src/core/api/public/dto/ingest.ts` (`IndexStats.collections`,
  `orphanCollections`; `IndexOptions.collection?: string`)
- Modify: `src/cli/index-progress/report-printer.ts` (one line per collection)
- Test: `tests/core/api/internal/ops/project-collections-index-ops.test.ts`

**Interfaces — Consumes:** T1 `readCollections`, T2 route + fingerprint, T3
`childrenOf`/`childCollectionName`, T4 `collectionRun`, T5 `forCollection`.
**Produces:**

```ts
export interface CollectionIndexOutcome {
  collection: string;                 // "main" | childName
  collectionName: string;             // logical alias
  status: IndexStats["status"] | "failed";
  filesRouted: number;
  chunksCount?: number;
  error?: { code: string; message: string };
}
IndexStats.collections?: CollectionIndexOutcome[];  // main first, then declaration order
IndexStats.orphanCollections?: string[];             // registered children not declared
IndexOptions.collection?: string;                    // "main" or a declared name → that one only
class ProjectCollectionsIndexOps {
  constructor(deps: {
    registry: CollectionRegistry;
    readCollections: (root: string) => CollectionsConfig;
    scanProject: (root: string) => Promise<{ files: string[]; admissionDigest: string }>; // FileScanner over the project rules
    ingestForMain: (path: string, run?: { mode?: ProjectEnvMode }) => Promise<IngestFacade>;
    ingestForCollection: ProjectIngestFactory["forCollection"];
  });
  run(path: string, options?: IndexOptions, progress?: ProgressCallback, enrichmentProgress?: EnrichmentProgressCallback): Promise<IndexStats>;
}
```

Run order: resolve the project entry (top-level only) → `readCollections` → one
`scanProject` → main with `{kind:"remainder"}` route → each declared child with
`{kind:"child"}` route, `targetCollection = childCollectionName(main, name)`,
mode `rebuild` when the child is not registered or `forceReindex`, else `live`;
`registryExtras` carry parent/childName/scope/description/type/fingerprint. A
child failure becomes `status: "failed"` with the typed error's code and message
and the run continues; main failing fails the run (unchanged behaviour). The
returned `IndexStats` is main's, plus `collections` and `orphanCollections`.
`options.collection` unknown →
`InvalidParameterError("collection", "unknown collection 'x' — declared: a, b")`.
A project with no `collections.yml` entries and no children never enters this
class (today's path, untouched).

- [ ] **Step 1: Failing tests** (all deps faked): order main→children; one scan
      for N collections; remainder route excludes every child scope; new child
      runs rebuild, registered child live, `forceReindex` → rebuild for all;
      child failure isolated, main failure throws; orphan reported;
      `collection: "docs"` runs docs only, `"main"` main only, unknown → error
      listing names; fingerprint passed in `registryExtras`; no collections →
      delegate not called.
- [ ] **Step 2–4:** FAIL → implement → PASS (+ `tests/core/api/`, `tsc`).
- [ ] **Step 5: Commit**
      `feat(ingest): one project run indexes main and every sub-collection (fl2q.2.7)`

### Task 8: Lifecycle cascade (bd tea-rags-mcp-fl2q.2.8)

**Files:**

- Modify: `src/core/api/internal/ops/project-registry-ops.ts` (`unregister`,
  `pruneStale`)
- Modify: `src/cli/commands/projects.ts` (`unregister --purge`, `prune --purge`:
  capture children before unregister, purge each)
- Modify: `src/core/domains/maintenance/worktree/worktree-provisioner.ts`
  (`create`, `remove`)
- Modify: `src/core/api/internal/ops/indexing-ops.ts` (`trySeedFromWorktree` for
  a child target uses T3's child-matched candidates)
- Test: `tests/core/api/internal/ops/project-registry-ops-children.test.ts`,
  `tests/core/domains/maintenance/worktree/worktree-provisioner-children.test.ts`,
  `tests/cli/commands/projects-unregister-children.test.ts`

Behaviour:

- `unregister(parent)` removes every child entry first, then the parent;
  `unregister(child)` (addressed by collection name) removes the child only.
- `--purge` purges each child's footprint (`purgeCollectionFootprint`) with the
  children captured before the registry entries go.
- Worktree `create`: clone every child footprint BEFORE any `registry.record`
  (all-or-nothing: a child clone failure rolls back the parent clone and the
  children already cloned, then rethrows); then record the parent, then each
  child with `parent = <new parent alias>`, same `childName`/`scope`/meta, name
  `childCollectionName(newParentAlias, childName)`, no `worktreeOf`.
- Worktree `remove`: remove each child's footprint and entry, then the parent.
- `pruneStale`: a child is stale exactly when its parent is; it goes with it.

- [ ] **Step 1: Failing tests:** each bullet, plus: `listWorktrees` still lists
      one row per worktree after a create with two children; a failed child
      clone leaves no new registry entry and no target artifact (fake footprint
      records calls).
- [ ] **Step 2–4:** FAIL → implement → PASS (+
      `tests/core/domains/maintenance/`, `tests/cli/commands/`).
- [ ] **Step 5: Commit**
      `feat(config): unregister, purge and worktree sagas cascade to sub-collections (fl2q.2.8)`

### Task 9: Catalog surfaces (bd tea-rags-mcp-fl2q.2.9)

**Files:**

- Modify: `src/core/api/public/dto/registry.ts`
  (`ListProjectsRequest.collection?`, response `collections?`, `collection?`
  card)
- Modify: `src/core/api/internal/ops/project-registry-ops.ts` (`listing` builds
  rows; StatsCache reader injected as `readStats(collectionName)`)
- Modify: `src/core/api/tools/list-projects.ts` (`collection` param; schema hint
  ≤20 words — follow `mcp-schema-authoring` skill)
- Modify: `src/mcp/resources/project/digest.ts` + `types.ts` (collections lines
  from registry: name/type/description/model/`filesCount`)
- Modify: `src/core/api/tools/code/register-status-tools.ts` (children block:
  one line per child with indexedAt + files + routing-changed flag; orphan
  lines)
- Modify: `src/cli/commands/projects.ts` table (children indented under parent)
- Test: `tests/core/api/internal/ops/project-registry-ops-catalog.test.ts`,
  `tests/mcp/resources/project/digest-collections.test.ts`,
  `tests/core/api/tools/code/status-collections.test.ts`

Behaviour (spec §4 "Collection catalog for agents"): rows include `main`; sorted
by files desc; block capped with `formatCappedLines` (1,500 / tail
`+<K> more — list_projects(project, collection: "<name>")`); the card carries
include/exclude, language shares (from `distributions.language`, percent of
chunks, top 5), `topDirs`, model, files, chunks, indexedAt. Prime: ≤8 lines,
≤800 chars, same tail. Status:
`orphan collection <name> — Run: tea-rags collections remove <alias> <name>` and
`routing changed since last index — Run: tea-rags index-codebase --project <alias>`
when the current fingerprint (recomputed from `readCollections` + scanner
digest) ≠ the stamp. A project without children prints none of these (pin).

- [ ] **Step 1: Failing tests** for each line/cap/sort/card field and the
      no-children control.
- [ ] **Step 2–4:** FAIL → implement → PASS; measure `tools/list` size
      before/after (`mcp-tool-schemas.md` invariant 7) and put both numbers in
      the commit body.
- [ ] **Step 5: Commit**
      `feat(mcp): collection catalog in list_projects, prime and get_index_status (fl2q.2.9)`

### Task 10: `collection` on index_codebase / CLI (bd tea-rags-mcp-fl2q.2.10)

**Files:**

- Modify: `src/core/api/tools/schemas.ts`
  (`IndexCodebaseSchema.collection?: string` — a sub-collection name, meaning
  distinct from the raw-name `collection` of search tools; hint ≤20 words)
- Modify: `src/core/api/tools/code/register-index-tools.ts`,
  `src/cli/commands/index-codebase.ts` (`--collection <name>`)
- Test: `tests/core/api/tools/code/register-index-tools.test.ts` (new `it`s),
  `tests/cli/commands/index-codebase.test.ts` (new `it`s)

- [ ] **Step 1: Failing tests:** MCP
      `index_codebase({project, collection:"docs"})` passes
      `options.collection`; CLI `--collection docs` likewise; output lists the
      per-collection outcomes and orphan lines.
- [ ] **Step 2–4:** FAIL → implement → PASS; `tools/list` size delta in the
      commit body.
- [ ] **Step 5: Commit**
      `feat(mcp): index_codebase and index-codebase take a sub-collection name (fl2q.2.10)`

### Task 11: Docs + spec deltas (bd tea-rags-mcp-fl2q.2.11)

- [ ] `website/docs/config/project-config-dir.md`: replace "collections.yml is
      reserved" with the schema table, routing rules, env chain, lifecycle,
      catalog; examples with block lists only.
- [ ] Spec: apply the four deltas listed at the top of this plan.
- [ ] Commit
      `docs(config): sub-collections — schema, routing, lifecycle, catalog (fl2q.2.11)`

### Task 12: Gate (orchestrator, not agent work) (bd tea-rags-mcp-fl2q.2.12)

- [ ] Merge waves into the branch; `npm run build`; targeted suites;
      `review_changes` gate.
- [ ] Live validation on a worktree alias (never the shared `tea-rags` alias;
      heavy lock):
  1. `init`, declare `agent-docs` (`**/CLAUDE.md`, `type: docs`, a model other
     than the project's).
  2. `DEBUG=1 node build/cli/index.js index-codebase --project <alias> --wait-enrichments --json`
     → `collections[]` has main + agent-docs, both indexed; a second managed
     pool runs for the child model (`llama-server status`).
  3. `find_symbol(relativePath: "CLAUDE.md")` on main → absent; the child
     collection holds it
     (`semantic_search(collection: "<child physical alias>")` raw-name read).
  4. Edit the glob (drop `**/`) → incremental moves the nested CLAUDE.md files
     back to main (deleted in child, added in main), `routing changed` line
     before the run, gone after.
  5. `list_projects(project)` shows the block; prime shows the lines; remove the
     child from `collections.yml` → orphan line.
  6. Revert, restore the worktree tree; release the lock.
- [ ] Merge to main (`--no-ff`), `npm run test:coverage` once on main, beads
      closed with evidence, worktree removed.
