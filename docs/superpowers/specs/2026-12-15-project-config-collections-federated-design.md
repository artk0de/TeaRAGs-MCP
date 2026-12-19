# Project config dir, sub-collections, federated search — design

Date: 2026-12-15. Beads: `tea-rags-mcp-fl2q` (sub-collections),
`tea-rags-mcp-a9b3` (federated search + groups). Supersedes
`2026-04-20-sub-collections-design.md` and the groups / federated parts of
`2026-03-18-project-registry-design.md`. Depends on the llama-server pool
dispatcher (`2026-12-14-llama-server-pool-dispatcher-design.md`, epic lfs8e) for
automatic per-model pools. Follow-up: `tea-rags-mcp-7sxz6` (`boundaries.yml`).

## Why

A project is one collection today: every indexed file shares one embedding
model, one chunking shape and one search space. Users want to split a project —
backend / frontend, a documentation set, every `CLAUDE.md` scattered over the
tree — into separate collections, each with its own embedding model, and search
one, several or all of them. They also want project settings to live in the
repository, under version control, instead of only in the machine-local
registry.

The 2026-04 spec predates registry env replay (b91f5, o0qsw) and the managed
llama-server pool, and it merged cross-collection results by raw score. Cosine
scores from different models are not comparable (kv08a), so that merge is a
defect, not a simplification.

## Scope

In:

- `<project>/.tea-rags/` as the project config dir: `config.yml`,
  `collections.yml`, each with a `.local.yml` override; `.contextignore` /
  `.contextignore.local` relocated into it;
- one precedence rule for project config, env and registry, split by run mode
  (live vs rebuild) instead of ambient role;
- `tea-rags init` — writes the config dir from the registry stamp;
- sub-collections: glob-routed partitions of the project's files with
  multi-membership, each its own collection with its own env;
- federated search over several collections of one project, or over a group of
  projects, merged by client-side RRF;
- groups: `register_group` / `unregister_group`, `group` parameter.

Out (YAGNI):

- `boundaries.yml` and per-domain config files — `tea-rags-mcp-7sxz6`;
- global `~/.tea-rags/config.yml` — the existing loader reads it, nothing
  consumes the loader, and a fourth env source has no user;
- codegraph edges across collections — `tea-rags-mcp-fjfj7`;
- federated graph tools (`get_callers`, `trace_path`, `find_cycles`, …) and
  `rank_chunks`: codegraph is per collection;
- automatic deletion of a sub-collection removed from `collections.yml`.

## Decisions taken

| Decision                          | Chosen                                                                 | Rejected                                                                       |
| --------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Config location                   | `<project>/.tea-rags/` dir, one file per concern                       | single `.tea-rags` file (2026-04 spec)                                         |
| Local overrides                   | `<name>.local.yml` over `<name>.yml`, per file                         | env-only overrides                                                             |
| Precedence axis                   | run mode: live vs rebuild                                              | ambient role (`invocation` / `server`)                                         |
| Env vs registry                   | registry wins in live runs; env applies only on rebuild                | env always wins (today's invocation role)                                      |
| Embedding identity                | registry in live runs, even over project config; drift warning         | project config wins → guard error on every search after a model edit           |
| Sub-collection in registry        | own `CollectionEntry` with `parent`                                    | nested record inside the parent entry                                          |
| Collection membership             | include/exclude globs; a file joins EVERY matching collection          | most-specific-glob-wins (needs a fragile specificity rule)                     |
| Main collection                   | the remainder: files that match no sub-collection                      | `excludeFromProject` flag per collection                                       |
| Sub-collection enrichments        | inherited from the parent; switchable via `env`                        | always off (2026-04 spec — wrong once a collection can hold code)              |
| Addressing                        | `project` \| `path`, plus `collection` (name, list or `*`); `group`    | `project: "<alias>/<name>"` (needs a wider alias pattern on every tool schema) |
| Cross-collection merge            | client-side RRF over per-collection reranked lists                     | merge by score; z-score normalisation                                          |
| Auto-loading the collection model | existing `RegistryCollectionEmbeddingsResolver` + `ensurePool` (lfs8e) | a collection-aware dispatcher                                                  |

## 1. The project config dir

```text
<project>/.tea-rags/
  config.yml              # committed: how this project is indexed
  config.local.yml        # gitignored: this machine's backends
  collections.yml         # committed: sub-collection declarations
  collections.local.yml   # gitignored: per-machine overrides of a collection
  .contextignore          # committed
  .contextignore.local    # gitignored
```

The project root is the registry entry's `path`, never a walk up from cwd: an
MCP server started elsewhere must find the same files an index run does. For a
path with no registry entry yet (first index, `tea-rags init`), the root is the
indexed path.

`ProjectConfigDir` loads one named file and overlays its `.local.yml` sibling
key by key (a nested map merges, a scalar or list in the local file replaces).
`config` and `collections` are the two names today; `boundaries` (7sxz6) is a
third name, not new loading code. The existing `src/cli/config/loader.ts` is
replaced by it — the loader has no production caller.

### `config.yml`

```yaml
env:
  EMBEDDING_MODEL: unclemusclez/jina-embeddings-v2-base-code:latest
  INGEST_CHUNK_SIZE: "2000"
  CODEGRAPH_ENABLED: "true"
```

Keys are the canonical names of `REGISTRY_ENV_GROUPS` — one vocabulary with the
registry, no second schema to keep in sync. A deprecated alias is accepted and
read as its canonical key. Rejected with an error naming the key and the file:

- secrets (`*_API_KEY`) — never persisted anywhere;
- process knobs outside the registry vocabulary (`DEBUG`, `SERVER_TRANSPORT`,
  ports, timeouts);
- unknown keys.

### `.contextignore`

`FileScanner#loadIgnorePatterns` is the one reader of ignore files;
`CodegraphFileExtractor#discover` receives its matcher as `scannerIgnoreFilter`
(`FileSignalOptions.ignoreFilter`), so adding the new layer to the scanner keeps
the chunker and codegraph on the same file set. Order, lowest precedence first:

1. builtin patterns and language contributions (unchanged);
2. git global excludes and `$GIT_DIR/info/exclude` (unchanged);
3. root `.gitignore`, `.dockerignore`, `.npmignore`, `.contextignore`,
   `.contextignore.local` (unchanged);
4. **`.tea-rags/.contextignore`, `.tea-rags/.contextignore.local`** — new, so
   they can re-include with `!` what a root file excluded;
5. `config.ignorePatterns` / `customIgnorePatterns` (unchanged).

Git exclusions (layer 2, the root `.gitignore` and nested `.gitignore` files)
are a floor held apart from this order: no `!` in a contextignore lifts them.

Ignore applies to the whole project before collection routing (§3): an ignored
file is in no collection.

## 2. Precedence

The registry stamp records how an index was BUILT. Env states what the NEXT
rebuild should use. Project config is the project's truth.

| Mode                                                                     | Index-shaping groups                                                                              |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| **live** — search, incremental index, auto-update, `--force-enrichments` | `config.local.yml > config.yml > registry > code default`                                         |
| **rebuild** — first index of a collection, `--force` / `forceReindex`    | `config.local.yml > config.yml > env > registry > code default`; result stamped into the registry |

Env is not consulted for index-shaping groups in live runs — neither the CLI
invocation env nor the MCP server spawn env.

**Runtime groups** (`consequence: "runtime"` in `REGISTRY_ENV_GROUPS`:
concurrency, timeouts, tuning) describe the process, not the index:
`config.local.yml > config.yml > env > registry > code default` in every mode.

**Embedding identity** (`EMBEDDING_MODEL` and the endpoint keys of
`EMBEDDING_ENDPOINT_KEYS`) of a collection that has an index:

- live runs use the registry value, over project config and env;
- a declared value that differs prints a drift warning and the run continues on
  the indexed model. Declared means project config, or the shell env of a CLI
  index run; an MCP server's spawn env is the server's default for every
  project, so it is held back silently, as b91f5 does today:
  `declared model X (config.yml), index built with Y — Run: tea-rags index-codebase --project <alias> --force`;
- endpoints declared for a model the index does not use are dropped with it, as
  `outerEnvForRegistryStamp`'s `identityDiffers` branch does today for the
  server role;
- only a rebuild applies the declared model; the alias switch then rewrites the
  stamp.

`EmbeddingModelGuard` is unchanged: same error type, message and remedy; never
downgraded, never silenced, never answered by an automatic reindex (lfs8e §7).

### Code impact

`resolveRegistryEnv(entry, ambient, role)` becomes
`resolveProjectEnv(entry, ambient, mode, projectConfig)`.
`outerEnvForRegistryStamp` keeps the identity rule for every mode and drops the
role switch. The o0qsw case (a server spawn env must not reshape another
project) becomes a special case of live mode. Tests pinning "invocation env
beats the registry" change as an owner-named behaviour change; the b91f5
identity pins stay and gain invocation-mode cases. `resolveRegistryEnv` is a
hotspot (bugFixRate 58, single owner): the change lands with the precedence
matrix as its test table (§8).

## 3. `collections.yml`

```yaml
collections:
  backend:
    description: Rails backend — models, services, jobs
    type: code
    include:
      - "app/**/*.rb"
      - "lib/**/*.rb"
  frontend:
    description: Vue client
    type: code
    include:
      - "client/**/*.{ts,tsx,vue}"
  agent-docs:
    description: Agent instruction files (CLAUDE.md, AGENTS.md) across the tree
    type: docs
    include:
      - "**/CLAUDE.md"
      - "**/AGENTS.md"
    exclude:
      - "node_modules/**"
    env:
      EMBEDDING_MODEL: jinaai/jina-embeddings-v2-base-en
      CODEGRAPH_ENABLED: "false"
```

| Field         | Type                                               | Default | Meaning                                                                                          |
| ------------- | -------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------ |
| `description` | string                                             | —       | Required. One line saying what the collection holds; agents pick collections by it               |
| `type`        | `code` \| `tests` \| `docs` \| `config` \| `other` | —       | Required. What kind of content the collection holds; search presets prune collections by it (§7) |
| `include`     | list of glob                                       | —       | Required, non-empty. Picomatch, relative to the root                                             |
| `exclude`     | list of glob                                       | empty   | Removes files the `include` globs matched                                                        |
| `env`         | map                                                | empty   | Canonical registry keys, same validation as `config.yml`                                         |

Names: `[a-z0-9-]`, 1–32 chars. Reserved: `main` (the main collection), `*`. A
name matching `v\d+` is rejected — the `_vN` suffix belongs to versioned
collections.

### Routing

1. **Admission — the project's default indexing rules, one set for every
   collection.** A file is in the project only when `FileScanner#accepts` takes
   it: a supported extension, not a migration path, not ignored by any ignore
   layer (§1, `.contextignore*` included), no marker-pruned ancestor. A file
   `.contextignore` excludes is in NO collection, whatever a collection's
   `include` says. Collections never widen admission — a `**/*.yml` glob only
   picks `.yml` files when `.yml` is a supported extension of the project. The
   default rules are configured once, in `config.yml` (supported extensions,
   chunking), not per collection.
2. Membership = every sub-collection whose `include` matches and whose `exclude`
   does not, over the admitted set only. A file may belong to several: an "all
   markdown" collection and a "specs only" collection both hold
   `docs/specs/a.md`.
3. Empty membership → the main collection `code_<hash>`. Main is therefore the
   admitted set minus the union of all collections; collections partition the
   default index, they never add to it.

Changing a glob moves files: a file leaving collection A is deleted from A's
snapshot and points, a file entering B is chunked and embedded with B's model.
Each collection keeps its own Merkle snapshot, so the next incremental run of
each sees only its own delta.

### Env chain of a sub-collection

`collections.local.yml[<name>].env > collections.yml[<name>].env >` the parent's
`config.local.yml > config.yml`, then the child's own registry stamp, under the
live / rebuild rule of §2. A child whose model differs from the parent's does
not inherit the parent's endpoint keys (identity rule). With the managed
llama-server provider the child's model gets its pool from `ensurePool`; with an
external provider the child's endpoint belongs in `collections.local.yml`.

Enrichments (git, codegraph) are inherited from the parent. A code collection
(backend / frontend) wants them; a documentation collection switches codegraph
off through `env`.

## 4. Sub-collections in the registry

A sub-collection is its own `CollectionEntry`:

- `parent: <parent alias>`, `scope: { include, exclude }`;
- `path` = the parent's root (git enrichment runs against the repository);
- collection name `code_<parentHash>__<name>`, aliased and versioned like any
  code collection (`…__docs_v1`);
- its own env stamp, `embeddingModel`, snapshot, stats, codegraph DB — the
  per-collection artifacts of `maint-footprint` (the footprint factory builds
  them; the count is not part of this contract).

`CollectionRegistry#findByPath` skips entries with a `parent`; a cwd inside
`docs/` resolves to the project, not to a collection. `list_projects` lists
children under their parent.

Because the child is an ordinary entry, every path that addresses a collection
works unchanged: `RegistryCollectionEmbeddingsResolver#forCollection` replays
the child's env, builds or reuses a binding by embedding identity, and in
managed mode that binding's first embed calls `ensurePool(<child model>)`. No
dispatcher change.

### Lifecycle

| Event                                         | Behaviour                                                                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `index_codebase(project)`                     | main (remainder) first, then each declared collection; one status per collection                                                     |
| `index_codebase(project, collection: "docs")` | that collection only                                                                                                                 |
| collection added to `collections.yml`         | next index registers the child and runs its first index (rebuild mode)                                                               |
| collection removed from `collections.yml`     | child becomes orphan: status / prime report `orphan collection docs — Run: tea-rags collections remove <alias> docs`; no auto-delete |
| parent removed (`unregister_project`, purge)  | cascades to children                                                                                                                 |
| worktree clone / teardown                     | cascades to children: a clone seeds every child, a teardown removes every child                                                      |
| auto-update                                   | runs the parent and every child                                                                                                      |

The worktree and footprint sagas are the riskiest part: a clone that forgets a
child leaves a worktree whose federated search silently drops a collection.
`get_index_status` lists each child with its own freshness, so a missing child
is visible.

### Incremental runs and caches

- **One scan, then partition.** An index run of a project walks the tree once
  (`FileScanner#accepts`), routes every admitted file (§3), and hands each
  collection its own file list. Collections never re-walk the tree.
- **Merkle snapshots are per collection** (keyed by collection name), so each
  collection diffs only its own file set. Routing runs BEFORE the diff: a file
  that moves from main into `docs` (a new or edited glob) is a delete in main's
  diff and an add in `docs`'s — re-embedded once, with `docs`'s model.
- **Git history caches are per repository, already.** `GitCommitDiscoveryStore`
  and `FileChurnDiscoveryStore` key their snapshots by `sha256(git common dir)`
  (`resolveRepoIdentity`), so main, every child and every worktree of the
  repository share one cached history, topped up by delta; no per-collection
  rebuild, no N× `git log`.
- **Routing fingerprint.** Each collection's registry entry stamps a hash of the
  routing inputs that decide its file set: its own `include` / `exclude`, the
  globs of every OTHER collection (they decide what main keeps), and the
  project's admission rules (supported extensions, ignore files' content). Every
  incremental run re-scans, so a glob edit is picked up without the fingerprint;
  its job is reporting: status and prime say `routing changed since last index`
  when the stamp differs from the current inputs.
- **Auto-update** treats the project as one unit: the watcher's freshness check
  is the parent's (HEAD on `targetBranch`), unchanged by collections, and one
  run updates main and every collection in turn. Children carry no own
  `autoUpdate` config.
- **Per-collection, not shared:** Qdrant collection, stats file, codegraph
  DuckDB, quarantine — the footprint artifacts. Codegraph runs per collection
  over that collection's files only.

### Collection catalog for agents

Agents learn which collections exist and what they hold without a new tool:

- **`list_projects(project:)`** gains a `collections` block, one row per
  collection including `main`: `name`, `type`, `description`, `model`, `files`,
  `chunks`, freshness. Rows are sorted by `files`, descriptions are cut at 100
  characters with `…`, and the whole block is capped at 1,500 characters. When
  rows do not fit, the block ends with
  `+<K> more — list_projects(project, collection: "<name>")`.
- **`list_projects(project:, collection: "<name>")`** returns one collection's
  full card: everything above plus `include` / `exclude`, language shares, and
  the five largest top-level directories by file count — the "what does it
  contain" answer, computed from index stats, not a scan.
- **prime digest** prints at most 8 collection lines
  (`<name> [<type>] — <description> · <files> files · <model>`), capped at 800
  characters, with the same `+<K> more` tail.
- `main`'s description defaults to `everything not in a sub-collection`; a
  `collections.yml` entry named `main` may carry `description` and `type` only
  (no globs).

## 5. `tea-rags init`

```text
tea-rags init [--project <alias> | <path>] [--force]
```

1. Resolve the project's env: the registry stamp when the project is registered,
   else the current env.
2. Write `config.yml` with index-shaping and identity keys (model, chunking, git
   windows, codegraph policy).
3. Write `config.local.yml` with backend keys: `EMBEDDING_BASE_URL`,
   `EMBEDDING_FALLBACK_URL`, `OLLAMA_*`, `QDRANT_*`. `EMBEDDING_MODEL` stays in
   `config.yml` even though `isBackendRegistryEnvKey` matches it: the model
   defines the vector space, and the whole team must share it.
4. Write `collections.yml` with a commented example.
5. Move root `.contextignore` / `.contextignore.local` into `.tea-rags/`
   (`git mv` when tracked).
6. Add `.tea-rags/*.local.yml` and `.tea-rags/.contextignore.local` to
   `.gitignore`.
7. Re-run: validate `collections.yml` and print the declared collection names.
   Children are registered by their first index run (§4 Lifecycle), not by
   `init`.

Existing files are never overwritten without `--force`. Output lists every file
written, moved or skipped.

## 6. Addressing

```text
semantic_search(project: "tea-rags", query)                                → main only (unchanged)
semantic_search(project: "tea-rags", collection: "docs", query)            → one collection
semantic_search(project: "tea-rags", collection: ["main", "docs"], query)  → federated
semantic_search(path: "/…/tea-rags-mcp", collection: "*", query)          → main + every collection
semantic_search(group: "stack", collection: "docs", query)                 → `docs` of every group member that declares it
```

- The project is `project` or `path`. `path` next to `project` keeps its
  working-tree overlay meaning.
- `collection` next to a project or group names sub-collections: a name, a list,
  or `*`. An unknown name is an error listing the declared ones.
- `collection` alone keeps its raw Qdrant-name meaning (custom collections,
  `add_documents`).
- `group` excludes `project` / `path`.
- The `project` alias pattern is unchanged.
- Exact-address reads are not searches: `find_symbol` with a project and no
  `collection` reads a `relativePath` file from the collection whose route owns
  it, lists a directory across main and the children, and looks a `symbol`,
  `symbols` batch or `contains` up in every collection, a failing child becoming
  a `degraded` entry. Searches stay on main.

Tools that take `collection` this way: `semantic_search`, `hybrid_search`,
`find_symbol`, `index_codebase`, `get_index_status`. Graph tools and
`rank_chunks` accept one collection only; a list is an error naming the
limitation.

## 7. Federated search

1. Resolve targets: (project | group members) × collections. 1a. **Prune by
   `type`** when targets came from `*` or a group (an explicitly named
   collection is always searched). A chunk-kind preset keeps only the collection
   types that can hold matching chunks:

   | Search parameter                                                        | Collection types kept |
   | ----------------------------------------------------------------------- | --------------------- |
   | `testFile: "only"`                                                      | `tests`, `code`       |
   | `documentation: "only"`                                                 | `docs`, `other`       |
   | `filter: { presets: "production" }` (and preset defaults that imply it) | `code`, `config`      |
   | none of the above                                                       | all                   |

   `code` stays in the `testFile: "only"` row because a code collection may
   still hold tests; the per-chunk payload filters (`isTest`, `isDocumentation`)
   keep applying inside every searched collection. Pruned collections are
   reported, not hidden: `skipped: [{ collection, type, reason }]`. A dedicated
   test collection (`type: tests`) is what lets `production` searches skip tests
   without paying for them.

2. Per target, the full single-collection pipeline: strategy, rerank with THAT
   collection's stats (adaptive bounds, labels, confidence), overlay. The query
   is embedded once per distinct embedding identity.
3. Merge: RRF, `score = Σ 1 / (60 + rank)`, by position, never by raw score.
4. Dedup: rows with the same `relativePath` and overlapping line ranges collapse
   into one, keeping the best fused rank and listing every source:
   `collections: ["md-all", "specs"]`.
5. Every row carries `project` and `collection`.
6. A target that fails (pool provisioning, guard mismatch, no index) does not
   fail the call: the rest return, and the failure goes into
   `degraded: [{ project, collection, error }]` with the original error type and
   message.
7. `limit` applies to the merged list; each target is fetched with `limit` (the
   RRF head needs every target's top `limit`).

## 8. Groups

Registry: `groups: { <name>: [<project alias>, …] }`. A member is a project
alias; collections are chosen per call through `collection`. MCP tools
`register_group(name, projects)`, `unregister_group(name)`; `list_projects`
shows groups. A group with an unknown member is an error at registration, and an
alias unregistered later is reported in `degraded` at search time.

## 9. Collections skill and setup wizard

Plugin sources live in `plugins/<name>/` (`plugin-sources.md`); the packages
under `.claude-plugin/` are generated.

- **Deterministic core — CLI.**
  `tea-rags collections suggest|add|remove|list --json`. `suggest` proposes
  collections from the scanned file set (after ignore): a markdown documentation
  set, agent instruction files (`**/CLAUDE.md`, `**/AGENTS.md`), a test
  collection (`type: tests`, from the languages' test globs), and a backend /
  frontend split when top-level directories hold disjoint language majorities.
  Each proposal carries `description`, `type`, `include` globs, the file count,
  and a model from `llama-server choose-model --shares` over that collection's
  language shares. `add` / `remove` edit `collections.yml` preserving comments;
  `remove` also offers the orphan cleanup (§4).
- **Skill `tea-rags:collections`** (`plugins/tea-rags/skills/collections/`):
  carve out collections on request — runs `suggest`, presents the proposals,
  applies the chosen ones with `add`, then indexes the new collections. Never
  writes `collections.yml` by hand.
- **Setup wizard** (`plugins/tea-rags-setup/skills/install/`): Step 4's plan
  block gains a `Collections:` line with `suggest`'s proposals (or
  `none proposed`); the one confirmation gains an `Accept collections` choice;
  Step 5 applies them with `add` before the index command. Step 2's
  `scripts/contextignore.mjs` writes `.tea-rags/.contextignore.local` instead of
  the root file (part 1).
- **Behavioral evals** (`AGENTS.md` gate) in `.claude-plugin/.benchmarks/`: the
  skill on a project with docs + agent files; the wizard proposing collections;
  control — the wizard on a project with no candidates prints `none proposed`
  and asks nothing extra.

## 10. Delivery

| Part | Content                                                                                                                                                  | Bead               |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------ | ------------------------------------------------------------------ | ----- |
| 1    | Config dir loader, `.tea-rags/.contextignore` layer (scanner + wizard script), live / rebuild precedence, identity rule + drift warning, `tea-rags init` | new, child of fl2q |
| 2    | `collections.yml`, routing, child entries, per-collection index, footprint / worktree cascade, orphan report                                             | fl2q               |
| 2b   | `tea-rags collections suggest                                                                                                                            | add                | remove | list`, skill `tea-rags:collections`, setup wizard step, evals (§9) | ghdvs |
| 3    | `collection` lists / `*`, federated RRF + dedup + `degraded`, groups                                                                                     | a9b3               |

Parts are sequential: 2 needs 1's loader and precedence; 2b needs 2's
collections; 3 needs 2's children.

## BREAKING

Part 1 carries one `BREAKING CHANGE:` footer:

- env (CLI invocation or MCP server spawn) no longer overrides the registry
  stamp for index-shaping groups outside a rebuild;
- `.tea-rags/.contextignore` outranks the root `.contextignore`.

Part 3 is additive: `collection` without a project keeps its meaning.

## Testing

- **Precedence matrix** (part 1): mode (live, rebuild) × source (`config.local`,
  `config`, env, registry, default) × group kind (index-shaping, runtime,
  identity). One row per cell, both roles.
- **Ignore**: `.tea-rags/.contextignore` re-includes with `!`; scanner and
  codegraph discovery return the same set.
- **Init**: split between `config.yml` and `config.local.yml`, no overwrite
  without `--force`, `git mv` of a tracked `.contextignore`.
- **Routing**: overlapping globs (multi-membership), `exclude`, remainder in
  `main`, a glob edit moving a file between collections, reserved names.
- **Registry**: `findByPath` skips children; purge and worktree clone cascade.
- **Federated**: RRF order on synthetic ranks, dedup across collections, a guard
  mismatch in `degraded` with the unchanged error, per-identity query embedding.
- Existing tests stay unchanged except the owner-named precedence pins (o0qsw,
  invocation role).

## Live validation (gate, user-authorized)

On the `tea-rags` self-index, managed llama-server:

1. `tea-rags init`, then declare `agent-docs` (`**/CLAUDE.md`) with a model
   other than the project's.
2. `DEBUG=1 tea-rags index-codebase --project tea-rags --wait-enrichments --json`.
3. Check: a second pool runs for the child model; `CLAUDE.md` files are gone
   from `main`; `semantic_search(collection: ["main", "agent-docs"])` returns
   both, tagged; `get_index_status` is clean for both collections.
4. Edit `config.yml`'s model: live search keeps working and prints the drift
   warning; no guard error.

## Delivery deltas (part 2b/3)

Where the delivery plan
(`docs/superpowers/plans/2026-12-17-collections-cli-and-federated-search.md`)
refines this spec:

- `tea-rags collections suggest` thresholds are fixed constants: `docs` needs 10
  Markdown files, `agent-docs` 2 `CLAUDE.md` / `AGENTS.md` files, `tests` 20
  test files; the backend / frontend split takes top-level directories holding
  at least 20% of the code lines whose majority languages differ (each majority
  at least 60% of the directory's code lines).
- `tea-rags collections remove` purges the child's index data and registry entry
  by default; `--keep-data` keeps both. It also resolves orphans.
- Child-name compatibility: next to a project, a raw `collectionName` of the
  parent or of one of its children is accepted unchanged alongside the declared
  child names.
- Type pruning never skips `main`: it is the remainder, so its `type` labels it
  in the catalog but cannot promise what it holds (live validation 2026-12-17:
  `*` + `documentation: "only"` otherwise dropped every Markdown file outside
  the sub-collections).
