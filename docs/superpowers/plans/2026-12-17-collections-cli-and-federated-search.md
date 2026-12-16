# Collections CLI + skill (part 2b) and federated search + groups (part 3) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use dinopowers:executing-plans
> (wraps superpowers:executing-plans) to implement this plan task-by-task. Steps
> use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `tea-rags collections suggest|add|remove|list`, the
`tea-rags:collections` skill and the setup-wizard `Collections:` step (bd
ghdvs), then `collection` lists / `*` / `group` on search tools with client-side
RRF, dedup, type pruning, `skipped` / `degraded`, and project groups (bd a9b3).

**Architecture:** Part 2b is a deterministic CLI over two new units — a
comment-preserving `collections.yml` editor (adapter) and a pure suggester (api
ops) — plus prose (skill, wizard). Part 3 adds a target resolver beside
`resolveCollection`, a pure RRF/dedup merge and a pure type pruner in
`domains/explore/federation/`, and a `FederatedExploreOps` that runs the
existing single-collection pipeline once per target, SERIALLY (the `Reranker`
holds one collection's stats at a time — `ExploreOps#ensureStats`).

**Tech Stack:** TypeScript, vitest, zod, yargs, `yaml` ^2.8 (`parseDocument`).

**Spec:**
`docs/superpowers/specs/2026-12-15-project-config-collections-federated-design.md`
§6 Addressing, §7 Federated search, §8 Groups, §9 Collections skill and setup
wizard.

## Global Constraints

- Existing tests are immutable: only additions. The one owner-approved exception
  class is a pin whose OLD behaviour this plan changes, listed in the commit
  body with its hunk.
- `collection` WITHOUT `project` / `path` / `group` keeps its raw Qdrant-name
  meaning (spec §6, "Part 3 is additive").
- `group` excludes `project` and `path`.
- RRF: `score = Σ 1 / (60 + rank)`, rank 1-based by position, never by raw
  score.
- Graph tools, `rank_chunks`, `find_similar` accept ONE collection; a list or
  `*` is an `InvalidParameterError` naming the limitation.
- `collections.local.yml` is never written by `add` / `remove` (it may carry
  `env` only).
- Typed errors only (`.claude/rules/typed-errors.md`); MCP handlers hold no
  try/catch.
- Layering per `.claude/rules/domain-boundaries.md`: pure merge/prune in
  `core/domains/explore/federation/` (barrel), orchestration in
  `core/api/internal/ops/`, YAML file I/O in `core/adapters/filesystem/`.
- Every implementation subagent writes code through
  `/tea-rags:data-driven-generation` and quotes
  `GATE review_changes: introduced=0, partial=false` from its own build.
- No `npm link`, no reindex, no `npm run test:coverage` inside tasks.

## Shared contracts (committed by the orchestrator before Wave A)

`src/core/contracts/types/federated-search.ts`:

```ts
import type { CollectionContentType } from "./project-config.js";

/** `collection: "*"` next to a project / group: main + every sub-collection. */
export const ALL_COLLECTIONS_SELECTOR = "*";

/** A sub-collection selector: one name, a list, or `*`. */
export type CollectionSelector = string | readonly string[];

/** One resolved search target of a federated call. */
export interface FederatedSearchTarget {
  /** Project alias. */
  project: string;
  /** Declared name; `main` for the project's own collection. */
  collection: string;
  /** Raw Qdrant collection name the single-collection pipeline addresses. */
  collectionName: string;
  /** Registered project root. */
  path: string;
  type: CollectionContentType;
  /** Named by the caller (never pruned) vs reached through `*` / a group. */
  explicit: boolean;
}

/** A target that failed; the call still returns the others. */
export interface FederatedTargetDegradation {
  project: string;
  collection: string;
  error: { code: string; message: string };
}

/** A target pruned by type before searching. */
export interface FederatedTargetSkip {
  project: string;
  collection: string;
  type: CollectionContentType;
  reason: string;
}
```

`src/core/contracts/types/registry.ts` additions:

```ts
// RegistryFileV1
  /** Project groups: name → member project aliases (spec §8). Version stays 1. */
  groups?: Record<string, string[]>;

/** Read side of project groups. */
export interface ProjectGroupLookup {
  groupMembers: (name: string) => readonly string[] | null;
  groupNames: () => string[];
}
```

---

## Wave A (parallel): B1, B2, F1, F2, F3

### Task B1: comment-preserving `collections.yml` editor (ghdvs)

**Files:**

- Create: `src/core/adapters/filesystem/collections-yaml-editor.ts`
- Modify: `src/core/adapters/filesystem/index.ts` (barrel, if present) and
  `src/core/api/index.ts` (assembly export for the CLI)
- Test: `tests/core/adapters/filesystem/collections-yaml-editor.test.ts`

**Interfaces:**

- Consumes: `ProjectConfigDir` (`project-config-dir.ts`:
  `pathOf("collections")`, `readCollections()`), `ProjectConfigError`,
  `CollectionDeclaration`.
- Produces:
  ```ts
  export interface CollectionDeclarationInput {
    name: string;
    description: string;
    type: CollectionContentType;
    include: string[];
    exclude?: string[];
    env?: Record<string, string>;
  }
  export class CollectionsYamlEditor {
    constructor(root: string, fs?: ProjectConfigFs);
    /** Adds one collection; creates `.tea-rags/collections.yml` when absent. */
    add(decl: CollectionDeclarationInput): { path: string; created: boolean };
    /** Removes one; returns false when not declared. */
    remove(name: string): { path: string; removed: boolean };
  }
  ```

Behaviour:

- Edits through `yaml`'s `parseDocument` + `doc.setIn(["collections", name], …)`
  / `doc.deleteIn(...)`, so comments and key order survive. Writes
  `doc.toString()`.
- After editing, the text is validated by parsing it with the same rules
  `ProjectConfigDir#readCollections` applies (write to a temp sibling and read
  through a `ProjectConfigDir` over an in-memory fs, or factor the validator out
  of `ProjectConfigDir` and call it). Invalid → `ProjectConfigError`, file
  untouched.
- `add` of an existing name → `ProjectConfigError("<name>: already declared")`.
  `add`/`remove` of `main` → `ProjectConfigError` (main is not removable; its
  description/type are edited by hand).
- Never touches `collections.local.yml`.

Tests (RED first): a file with a header comment and an inline comment keeps both
after `add` and after `remove`; `add` to a missing file creates
`collections:\n  <name>: …` parseable by `readCollections`; duplicate name
throws and leaves bytes unchanged; invalid name (`V1`, `Main_x`) throws; remove
of an undeclared name returns `removed:false` and leaves bytes unchanged;
`collections.local.yml` bytes unchanged in every case.

- [ ] RED tests → run, fail for missing module
- [ ] implement → GREEN
- [ ] `npx tsc --noEmit`, eslint on touched files, review_changes gate
- [ ] commit `feat(config): comment-preserving collections.yml editor (ghdvs)`

### Task B2: collection suggester (ghdvs)

**Files:**

- Create: `src/core/api/internal/ops/collection-suggest-ops.ts`
- Modify: `src/core/api/index.ts` (assembly export)
- Test: `tests/core/api/internal/ops/collection-suggest-ops.test.ts`

**Interfaces:**

- Consumes: `selectEmbeddingModelForLanguages(shares)`
  (`core/adapters/embeddings/model-choice.ts`, via its existing barrel),
  `languageTestFileConventions()` (`domains/language/index.ts`),
  `detectLanguage` (ingest chunker language detector, already exported from
  `core/api/index.ts`), `compileGlobMatcher` (`primitives/paths`).
- Produces:
  ```ts
  export interface CollectionSuggestion {
    name: string;
    description: string;
    type: CollectionContentType;
    include: string[];
    exclude: string[];
    files: number;
    model: string;
    rule: string;
  }
  export interface SuggestInputFile {
    relativePath: string;
    lines: number;
  }
  export function suggestCollections(
    files: readonly SuggestInputFile[],
    declared: readonly CollectionDeclaration[],
  ): CollectionSuggestion[];
  ```

Rules (deterministic; thresholds are exported constants):

- `docs` (type `docs`): `**/*.md` files excluding agent files; proposed when ≥
  `SUGGEST_MIN_DOC_FILES = 10`. include `["**/*.md"]`, exclude
  `["**/CLAUDE.md","**/AGENTS.md"]`.
- `agent-docs` (type `docs`): `**/CLAUDE.md`, `**/AGENTS.md`; proposed when ≥
  `SUGGEST_MIN_AGENT_FILES = 2`.
- `tests` (type `tests`): include = union of the test globs of every language
  present among the files (`languageTestFileConventions()[lang].patterns`),
  matched with `compileGlobMatcher`; proposed when ≥
  `SUGGEST_MIN_TEST_FILES = 20`.
- backend/frontend split (type `code`): group code files by first path segment;
  take top-level dirs holding ≥ `SUGGEST_MIN_SPLIT_SHARE = 0.2` of code lines;
  when ≥2 such dirs have DIFFERENT majority languages (each majority ≥ 0.6 of
  that dir's code lines), propose one collection per dir named after the dir
  (sanitised to `/^[a-z0-9-]{1,32}$/`), include `["<dir>/**"]`.
- `model` / `rule` from `selectEmbeddingModelForLanguages` over the proposal's
  own code-line shares (markdown-only proposals pass `{ markdown: 1 }`).
- A proposal whose name is already declared, or whose include set equals a
  declared collection's include set, is dropped.
- Output sorted by files desc, ties by name.

Tests (RED first): fixture lists with exact expected proposals for each rule, a
just-below-threshold negative for each, declared-name and declared-glob
suppression, the split negative (two dirs, same majority language), and a model
assertion (ruby-majority dir → the CodeRankEmbed id the catalog returns for
`{ruby:1}` — read it from `selectEmbeddingModelForLanguages` in the test, do not
hard-code).

- [ ] RED → GREEN → tsc/eslint/gate → commit
      `feat(config): collection suggester over the admitted file set (ghdvs)`

### Task F1: project groups in the registry + tools (a9b3)

**Files:**

- Modify: `src/core/domains/maintenance/registry/registry-file.ts`
  (`mergeRegistryDelta` carries `groups`; a group write is part of the CAS
  delta), `src/core/domains/maintenance/registry/collection-registry.ts`
  (`setGroup`, `removeGroup`, `groupMembers`, `groupNames`; implements
  `ProjectGroupLookup`), `src/core/api/internal/ops/project-registry-ops.ts`
  (`registerGroup`, `unregisterGroup`; `listing` adds `groups`),
  `src/core/api/public/dto/registry.ts` (`ListProjectsResponse.groups?`),
  `src/core/api/public/app.ts` + `src/core/api/internal/app-factory.ts`,
  `src/core/api/tools/list-projects.ts` (render groups),
  `src/core/api/tools/index.ts`
- Create: `src/core/api/tools/register-group.ts`,
  `src/core/api/tools/unregister-group.ts`
- Test:
  `tests/core/domains/maintenance/registry/collection-registry-groups.test.ts`,
  `tests/core/api/internal/ops/project-registry-ops-groups.test.ts`,
  `tests/core/api/tools/register-group.test.ts`

**Interfaces:**

- Produces: `App.registerGroup({ name, projects }) → { name, projects }`,
  `App.unregisterGroup({ name }) → { name, removed: boolean }`,
  `CollectionRegistry implements ProjectGroupLookup`.

Behaviour:

- Group name matches `PROJECT_NAME_RE`; members are parent project aliases
  (`findByName` non-null and not a child entry). Unknown member →
  `ProjectNotRegisteredError` naming it; nothing written. Empty list →
  `InvalidParameterError`. Re-register overwrites.
- A group name equal to a registered project alias is allowed (different
  namespace) — not an error.
- Groups survive an unrelated entry flush and a concurrent writer's flush (CAS
  test the same way `recordEmbeddingThroughputOptima` is tested).
- `list_projects` (no `project`) appends `groups: { name: [members] }` and the
  text rendering shows `Groups: <name> → a, b`.
- Tools: `register_group(name, projects[])`, `unregister_group(name)`; zod in
  the tool files; descriptions ≤ 1 line each.

- [ ] RED → GREEN → tsc/eslint/gate → commit
      `feat(api): project groups — registry section, register_group / unregister_group, list_projects (a9b3)`

### Task F2: collection target resolution + schema (a9b3)

**Files:**

- Modify: `src/core/api/internal/collection-resolver.ts` (`resolveCollection`:
  project/path + a declared child NAME → that child's raw collectionName; new
  `resolveSearchTargets`), `src/core/api/tools/schemas.ts`
  (`collectionPathFields`: `collection` becomes
  `z.union([z.string(), z.array(z.string()).min(1)])`, new `group` field),
  `src/core/api/tools/codegraph.ts` (its `collectionPathFields` copy keeps
  `z.string()`), single-only guards for rank_chunks / find_similar,
  `src/core/api/public/errors.ts` (`UnknownSubCollectionError`,
  `CollectionListNotSupportedError` — both `InputValidationError`)
- Test: `tests/core/api/internal/collection-resolver-targets.test.ts`,
  `tests/core/api/tools/collection-selector-schema.test.ts`

**Interfaces:**

- Consumes: shared contracts above, `RegistryLookup`, `ProjectGroupLookup`.
- Produces:
  ```ts
  export interface SearchTargetInput {
    project?: string;
    path?: string;
    group?: string;
    collection?: CollectionSelector;
  }
  export type SearchTargetResolution =
    | { kind: "single"; input: ResolveInput } // pass to the existing pipeline
    | {
        kind: "federated";
        targets: FederatedSearchTarget[];
        degraded: FederatedTargetDegradation[];
      };
  export function resolveSearchTargets(
    registry: RegistryLookup,
    groups: ProjectGroupLookup,
    input: SearchTargetInput,
  ): SearchTargetResolution;
  ```

Rules:

- No `group`, `collection` a string (not `*`): `single`. With project/path the
  string is a sub-collection name: `main` → the parent; a declared child name →
  `{ collection: <child collectionName>, path }`; a raw collection name equal to
  the parent's or one of its children's `collectionName` is accepted unchanged
  (compatibility); anything else → `UnknownSubCollectionError` listing `main` +
  the registered child names. Without project/path: unchanged raw.
- Children are the registry entries with `parent === parent.collectionName`
  (derive from `list()`; `RegistryLookup` has no `childrenOf`).
- `collection` a list or `*`, or `group` given: `federated`. `*` = main + every
  registered child (`explicit:false`); a list = those names (`explicit:true`);
  `group` without `collection` = each member's `main` (`explicit:false`);
  `group` + names = those names per member, a member lacking a name is skipped
  silently (spec §6 example). A list/`*` without project/path/group →
  `InvalidParameterError("collection", "a list or * needs project, path or group")`.
  `group` with project/path → `InvalidParameterError`.
- A group member alias no longer registered → a `degraded` entry
  `{ project, collection: "main", error: { code: "PROJECT_NOT_REGISTERED", message } }`.
- `type` of a target = `entry.collectionType ?? (child ? "other" : "code")`.
- Extend the single-child rewrite to `resolveCollection` itself so every tool
  (graph tools included) addresses `project + collection: "<child>"`.

Tests (RED first): every rule above, one case each, plus the compatibility row
and the existing `resolveCollection` priority (collection alone = raw) still
holding. Schema tests: list accepted on semantic_search/hybrid_search/
find_symbol schemas; `group` present; rank_chunks/find_similar reject a list
with the limitation message; codegraph schema still a string.

- [ ] RED → GREEN → tsc/eslint/gate → commit
      `feat(api): sub-collection addressing — child names, lists, *, group targets (a9b3)`

### Task F3: RRF merge, dedup and type pruning (a9b3)

**Files:**

- Create: `src/core/domains/explore/federation/rrf-merge.ts`,
  `src/core/domains/explore/federation/type-pruning.ts`,
  `src/core/domains/explore/federation/index.ts`
- Modify: `src/core/domains/explore/index.ts` (barrel re-export)
- Test: `tests/core/domains/explore/federation/rrf-merge.test.ts`,
  `tests/core/domains/explore/federation/type-pruning.test.ts`

**Interfaces:**

- Produces:

  ```ts
  export const FEDERATED_RRF_K = 60;
  export interface FederatedRankedList<R> {
    target: { project: string; collection: string };
    rows: readonly R[];
  }
  export interface FederatedRow<R> {
    row: R;
    project: string;
    collection: string;
    collections: string[];
    fusedScore: number;
  }
  export function mergeFederatedLists<R>(
    lists: readonly FederatedRankedList<R>[],
    locate: (row: R) => {
      relativePath?: string;
      startLine?: number;
      endLine?: number;
    },
    limit: number,
  ): FederatedRow<R>[];

  export interface TypePruningRequest {
    testFile?: "only" | "exclude" | "include";
    documentation?: "only" | "exclude" | "include";
    impliesProduction: boolean;
  }
  export function pruneTargetsByType<
    T extends {
      type: CollectionContentType;
      explicit: boolean;
      project: string;
      collection: string;
    },
  >(
    targets: readonly T[],
    request: TypePruningRequest,
  ): { kept: T[]; skipped: FederatedTargetSkip[] };
  ```

Merge rules: per list, rank = index + 1; contribution `1 / (60 + rank)`; rows
with the same `relativePath` and overlapping `[startLine,endLine]` collapse into
one — the kept row is the one with the best (lowest) rank among the collapsed
(ties: the earlier list), `fusedScore` is the SUM of the collapsed
contributions, `collections` lists every source collection in first-seen order,
`project`/`collection` are the kept row's. Rows without `relativePath` never
collapse. Sort by `fusedScore` desc, ties by first appearance; cut to `limit`.

Pruning table (spec §7 step 1a): `testFile:"only"` keeps `tests`,`code`;
`documentation:"only"` keeps `docs`,`other`; `impliesProduction` keeps
`code`,`config`; first matching row wins in that order; none → all. `explicit`
targets are never pruned. Skip reason strings: `"testFile=only"`,
`"documentation=only"`, `"production filter"`.

Tests (RED first): RRF on synthetic ranks with hand-computed scores (e.g. a row
at rank 1 in A and rank 3 in B = 1/61 + 1/63), dedup on overlap vs adjacency
(lines 1-10 and 11-20 do NOT collapse), cross-collection `collections` list,
limit cut, each pruning row + explicit exemption + the none row.

- [ ] RED → GREEN → tsc/eslint/gate → commit
      `feat(explore): federated RRF merge, dedup and type pruning (a9b3)`

---

## Wave B: B3, F4 (after Wave A merges)

### Task B3: `tea-rags collections` CLI (ghdvs)

**Files:**

- Create: `src/cli/commands/collections.ts`,
  `src/cli/commands/footprint-purge-report.ts` (the purge helpers
  `purgeFootprint`, `purgeChildFootprint`, `purgeCollectionFootprint` MOVED
  verbatim from `projects.ts`, which imports them back)
- Modify: `src/cli/create-cli.ts`, `src/cli/commands/projects.ts` (imports
  only), `src/core/api/public/project-format.ts` (orphan line text unchanged —
  it already names `tea-rags collections remove <alias> <name>`)
- Test: `tests/cli/commands/collections.test.ts`

Subcommands (each with `--json`; run functions exported for tests):

- `collections list <alias>` — declared (from `readCollections`) joined with
  registered children (`ProjectCollectionsStatusOps#statusOf`): name, type,
  description, include, files, chunks, indexedAt,
  `state: indexed|declared|orphan`.
- `collections suggest <alias|path>` — scans the admitted file set through the
  project's main facade (`IngestFacade#scanProject`, same wiring as
  `ProjectCollectionsIndexOps`; obtain it from the bootstrap factory the
  `index-codebase` command uses), counts lines per file, calls
  `suggestCollections(files, declared)`. JSON: `{ suggestions: [...] }`.
- `collections add <alias> <name> --type --description --include <g..> [--exclude <g..>] [--env K=V..]`
  — `CollectionsYamlEditor#add`; prints the next command
  (`tea-rags index-codebase --project <alias> --collection <name>`). Does not
  index.
- `collections remove <alias> <name> [--keep-data]` —
  `CollectionsYamlEditor#remove` (when declared), then, when a child entry is
  registered and `--keep-data` is absent, the child purge
  (`purgeChildFootprint`) and registry removal. Resolves an orphan (registered,
  not declared) the same way. Neither declared nor registered → exit 1 with the
  declared names.

Tests: run functions against a temp project dir and a temp `TEA_RAGS_DATA_DIR`
registry with fake Qdrant purger injection; `projects` tests stay green
unchanged (the move must not change their output).

- [ ] RED → GREEN → tsc/eslint/gate → commit
      `feat(cli): tea-rags collections suggest|add|remove|list (ghdvs)`

### Task F4: federated execution for semantic_search / hybrid_search / find_symbol (a9b3)

**Files:**

- Create: `src/core/api/internal/ops/federated-explore-ops.ts`
- Modify: `src/core/api/internal/facades/explore-facade.ts` (route
  `semanticSearch` / `hybridSearch` / `findSymbol` through
  `resolveSearchTargets`: `single` → unchanged path with the rewritten input,
  `federated` → `FederatedExploreOps`),
  `src/core/api/internal/ops/explore-ops.ts` (request-scoped query-vector cache
  keyed by embedding identity, so a federated call embeds once per identity),
  `src/bootstrap/registry-collection-embeddings-resolver.ts` (`forCollection`
  result gains `identityKey: string`),
  `src/core/api/internal/collection-embeddings.ts` (port type),
  `src/core/api/public/dto/explore.ts` (`ExploreResponse.skipped?`, `degraded?`;
  `SearchResult` gains optional `project?`, `collection?`, `collections?`),
  `src/core/contracts/types/search-result.ts`,
  `src/core/api/internal/app-factory.ts` (wire), MCP response formatter for the
  two new top-level fields
- Test: `tests/core/api/internal/ops/federated-explore-ops.test.ts`,
  `tests/core/api/internal/ops/explore-ops-query-embedding-cache.test.ts`

Behaviour:

- Targets → `pruneTargetsByType` (`impliesProduction` = `request.filter` is a
  `{presets}` naming `production`, OR `request.filter === undefined` and the
  rerank preset's default filter is production and the caller's
  `testFile`/`documentation` did not drop it — reuse
  `presetDefaultExcludesCallerScope`).
- Kept targets run SERIALLY through `ExploreOps` with
  `{ ...request, collection: target.collectionName, path: <request.path when it belongs to the target's project, else target.path>, limit: request.limit }`.
- A target throwing → `degraded` with `error.code` / `error.message` of the
  ORIGINAL error (`EmbeddingModelMismatchError`, `CollectionNotFoundError`, …);
  all targets failing → rethrow the first error.
- Merge with `mergeFederatedLists`, `locate` from the projected payload
  (`relativePath`, `startLine`, `endLine`), `limit` = request limit (default
  10). Each row carries `project`, `collection`, `collections`; `score` becomes
  the fused score.
- `workingTree` of the response = the first target's; `empty` only when the
  merged list is empty (reason from the first target).
- The query embedding cache is scoped to one federated request (cleared after),
  keyed by `identityKey`; single-collection requests behave exactly as today.

Tests: two fake targets with the same identity → one embed call; different
identities → two; degraded on a guard-mismatch target with unchanged code and
message; pruning reported in `skipped`; RRF order of merged rows; explicit
target never pruned; `single` path untouched (existing explore tests green).

- [ ] RED → GREEN → tsc/eslint/gate → commit
      `feat(explore): federated search over sub-collections and groups (a9b3)`

---

## Wave C: B4, F5, F6 (after Wave B merges)

### Task B4: skill `tea-rags:collections`, setup wizard, evals (ghdvs)

**Files:**

- Create: `plugins/tea-rags/skills/collections/SKILL.md`,
  `.claude-plugin/.benchmarks/tea-rags-collections/{prompts.json,grading.json,benchmark.md}`
- Modify: `plugins/tea-rags-setup/skills/install/SKILL.md` (Step 4 plan block
  gains `Collections: <name [type] files> … | none proposed` from
  `tea-rags collections suggest <project> --json`; the ONE confirmation gains an
  `Accept collections` option (Install without collections stays `Install`);
  Step 5 runs `tea-rags collections add …` per accepted proposal before the
  index command),
  `.claude-plugin/.benchmarks/tea-rags-setup-install/{prompts.json,grading.json}`
  (two cases: proposes collections; control — no candidates prints
  `none proposed` and asks nothing extra),
  `plugins/tea-rags/.claude-plugin/plugin.json` and
  `plugins/tea-rags-setup/.claude-plugin/plugin.json` (minor bump per
  `.claude/rules/plugin-versioning.md`)
- Author SKILL.md through `Skill(superpowers:writing-skills)`; then
  `npm run gen:plugins`.

Skill flow: `suggest --json` → present proposals (one `AskUserQuestion`,
multi-select) → `add` each chosen →
`index-codebase --project <alias> --collection <name>` per new collection →
`collections list`. Never writes `collections.yml` by hand; remove via
`collections remove`.

Evals: cases in the split format (`prompts.json` / `grading.json`). Claude runs
n=1 per case here; Codex ×3 is owed and recorded as such in `benchmark.md`.

- [ ] cases first → skill/wizard edits → `npm run gen:plugins` → Claude n=1 runs
      recorded → commit
      `feat(plugins): tea-rags:collections skill + wizard Collections step (ghdvs)`

### Task F5: `collection` lists on index_codebase / get_index_status (a9b3)

**Files:**

- Modify: `src/core/api/tools/schemas.ts` (`IndexCodebaseSchema.collection`
  accepts a list), `src/core/api/internal/ops/project-collections-index-ops.ts`
  (a list runs only those; `main` in the list runs main),
  `src/cli/commands/index-codebase.ts` (`--collection` repeatable),
  `src/core/api/tools/code/register-status-tools.ts`
  - `project-collections-status-ops.ts` (`collection` name/list scopes the
    `## Collections` block; unknown name → `UnknownSubCollectionError`)
- Test: additions to
  `tests/core/api/internal/ops/project-collections-index-ops.test.ts` (new
  `describe`), `tests/core/api/tools/code/status-collections.test.ts` (new
  `describe`)

- [ ] RED → GREEN → tsc/eslint/gate → commit
      `feat(mcp): collection lists on index_codebase and get_index_status (a9b3)`

### Task F6: docs + MCP guidance (a9b3, ghdvs)

**Files:**

- Modify: `website/docs/config/project-config-dir.md` (collections CLI),
  `website/docs/usage/advanced/project-registry.md` (groups, federated search,
  `skipped`/`degraded`), MCP tool hints for `collection` / `group` in
  `schemas.ts` (≤ 1 line each), the overview / addressing guide resource that
  documents `project` + `collection` (find it under `plugins/tea-rags/` or
  `src/mcp/resources/`), spec deltas in the spec file
- [ ] commit
      `docs(website): collections CLI, federated search, groups (a9b3, ghdvs)`

## Gate (orchestrator)

1. Merge wave branches; targeted suites + `tsc` after each merge.
2. Live validation on alias `tea-rags-worktree` (heavy lock):
   - `collections suggest tea-rags-worktree --json` lists `agent-docs`
     (CLAUDE.md files) and `docs`;
   - `collections add` agent-docs → `index-codebase --collection agent-docs`;
   - `call semantic_search {project, collection:"*", query}` returns rows tagged
     `collection` from both, `degraded: []`;
   - `collection:["main","agent-docs"]` RRF head contains a `CLAUDE.md` row;
   - `documentation:"only"` with `*` → main (type code) in `skipped`;
   - `register_group` with two aliases → `group` search tagged by project;
   - `collections remove` → child purged, orphan gone.
3. Merge to main, cleanup, `npm run test:coverage` once on main, beads closed.
