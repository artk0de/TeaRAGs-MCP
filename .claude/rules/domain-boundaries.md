---
paths:
  - "src/core/**"
  - "src/bootstrap/**"
  - "src/mcp/**"
  - "src/cli/**"
  - ".tea-rags/boundaries.yml"
---

# Domain Boundaries (MANDATORY)

## Layer Dependency Rules

**`.tea-rags/boundaries.yml` is the layer matrix.** It lists every layer, the
paths it owns and the layers it may import; an import it does not permit is
forbidden. Read it before you add a cross-layer import. This file explains why
the layers exist and does not repeat their permissions.

- `tea-rags boundaries sync` renders the yml into
  `.tea-rags/generated/boundaries.eslint.mjs`, which `eslint.config.js` loads.
  Never edit the generated file. Pre-commit syncs when the yml is staged; CI
  runs `boundaries check --linters-only`.
- To change a permission, edit the yml and correct the reasoning here in the
  same commit. A new permission is an architecture decision: ask the owner.
- Every file under `src/` has an owning layer. The first matching layer wins, so
  a carve-out stands above the layer it is carved from.
- Package bans are not layer rules. The I/O packages forbidden in `primitives`
  stay in `eslint.config.js`.

```
   cli (entry) ── bootstrap (composition root) ── mcp (tool surface)
                       │
                       ▼
                  core/api  (core composition root)
                       │
                       ▼
   domains/{explore, trajectory, ingest, maintenance}, language   <- Domains
                       │
                       ▼
         contracts   primitives   adapters       <- Foundation (lowest level)
```

What each layer is for (the names are the yml's):

| Layer           | Where                       | Role                                                                    |
| --------------- | --------------------------- | ----------------------------------------------------------------------- |
| `process-entry` | `src/index.ts`              | starts the process, nothing else                                        |
| `cli`           | `src/cli/`                  | command line surface                                                    |
| `mcp`           | `src/mcp/`                  | tool surface                                                            |
| `bootstrap`     | `src/bootstrap/`            | application composition root                                            |
| `api-public`    | `core/api/public/`          | the contract `cli` and `mcp` consume                                    |
| `api-assembly`  | `core/api/index.ts`         | assembly barrel for composition actors                                  |
| `api-startup`   | `core/api/entry-points/`    | lean startup entries                                                    |
| `api`           | rest of `core/api/`         | core composition root                                                   |
| `language`      | `core/domains/language/`    | leaf domain without I/O; other domains get it through a factory         |
| `domains`       | `core/domains/explore/`     | query-time exploration                                                  |
| `domains`       | `core/domains/trajectory/`  | signal providers                                                        |
| `domains`       | `core/domains/ingest/`      | indexing pipeline                                                       |
| `domains`       | `core/domains/maintenance/` | registry, migrations, drift, freshness, collection footprint            |
| `adapters`      | `core/adapters/`            | external systems                                                        |
| `primitives`    | `core/primitives/`          | I/O-free shared code                                                    |
| `contracts`     | `core/contracts/`           | shared interfaces; also owns `core/types.ts` until its types move there |

**Foundation order.** Inside the foundation row the three layers are ordered
`contracts < primitives < adapters`, so no cycle can form. `primitives` reaches
`contracts` through `import type` only: a runtime edge means logic, not a type,
was placed wrong. Rationale and the type duplication a stricter rule caused:
`docs/superpowers/specs/2026-07-26-infra-tidy-design.md`.

**Consumer surface rule (MANDATORY).** `mcp` reaches `core` ONLY through
`core/api/public/` — the CONTRACT surface: the `App` interface, DTOs, the
input-error vocabulary (`api/public/errors.ts`), and pure render/predicate rules
re-exported from `contracts/`. `cli` additionally may import the api root barrel
`core/api/index.js` — the ASSEMBLY surface — for the runtime pieces its commands
construct directly (ops classes, the path-collection resolver, `createApp`); a
command that news up ops over bare clients is a composition actor, not a
contract consumer (bd tea-rags-mcp-89k7k.22). Deep paths stay forbidden for
both. A VALUE re-export of an internal runtime symbol through
`api/public/index.ts` is the defect this split removed — it put the stable
contract layer in a dependency cycle with the unstable api component (delta
0.87). Pin: `tests/core/api/public/sdp-runtime-import-direction.test.ts`.

**Lean startup assembly entries.** Bootstrap startup composition may use these
explicit assembly surfaces without importing the eager `core/api/index.ts`
barrel:

- `core/api/entry-points/prime/index.ts`: registry identity, working-tree
  binding and index-update eligibility policy. It must not load App/MCP,
  configuration schemas or engine/daemon bootstrap to emit known addresses.
- `core/api/entry-points/auto-update/trigger.ts`: update-trigger policy values
  and port types; no server or backend assembly.
- `core/api/entry-points/auto-update/index.ts`: index freshness and registry
  reads for the auto-update watcher.
- `core/api/entry-points/codegraph-worker/index.ts`: what the codegraph worker
  pool factory needs; it loads in every worker thread, so the barrel's cost
  would repeat per worker.
- `core/api/entry-points/indexed-file/index.ts`: the snapshot-membership query
  behind `tea-rags project indexed`, which a hook runs on every file read.

These are public **assembly** entries for `bootstrap/` consumers only. `cli/`
gets their composed behavior and required port types through bootstrap; `mcp/`
continues to use `core/api/public/` contracts, never these assembly entries.
This does not permit other internal API imports from CLI or MCP.

`bootstrap/config/paths.ts` is the explicit pure path-policy entry for bootstrap
composition. It must remain independent of schema/engine bootstrap. CLI obtains
startup path policy through `bootstrap/prime-agent.ts`, rather than reaching
into the config component.

`core/domains/explore/errors/index.ts` is the explicit public domain-error
surface for `core/api/` callers. It preserves the constructors also exported by
`core/domains/explore/index.ts`, including their superclass identity, codes and
messages, without loading the eager explore assembly. This is not an
API-public-to-domain runtime edge: CLI/MCP still reach errors through their
allowed consumer surfaces, and the vocabulary's implementation file stays
private behind this entry. Domain error unions and bases stay in the domain; the
contract layer must not import them.

**Composition roots.**

- **`api/`** = **core composition root** — assembles deps from every layer
  below, wires via DI.
- **`bootstrap/`** = **application composition root** above `api/`: parses
  config, builds AppContext, hands wired `App` + MCP server registration to
  `cli` / `mcp`.

**Strict import-direction model.** Forbidden edges apply equally to runtime
imports AND `import type` — no `allowTypeImports` escape hatch. Relocating a
type to layer-correct home always preferred over typed-only cross-layer reach.
See spec
`docs/superpowers/specs/2026-05-27-dependency-direction-guard-design.md`.

## Layer Responsibilities

**core/api/** — Composition root + unified App interface

- **public/**: the CONTRACT layer — the App interface, DTOs by domain, the
  input-error vocabulary (public/errors.ts)
  - App interface (public/app.ts): unified public contract for MCP/CLI
  - createApp() + the AppDeps interface: `internal/app-factory.ts` (assembly —
    bd tea-rags-mcp-89k7k.22; AppDeps names adapters and domain services, so it
    is assembly input, not contract — k7kmu C1), reached through the api root
    barrel
  - DTOs grouped by domain (`public/dto/<area>.ts`: explore, ingest, collection,
    document, …)
- **internal/**: orchestration + wiring (not exported to MCP consumers)
  - facades/: thin per-area facades (ExploreFacade, IngestFacade, …) — see
    `.claude/rules/facade-discipline.md`
  - ops/: the orchestration and CRUD classes facades delegate to (CollectionOps,
    DocumentOps, ExploreOps, IndexingOps, …)
  - infra/: SchemaBuilder (dynamic MCP schema generation via Reranker API)
  - composition.ts: trajectory registry assembly (which trajectories exist)
- **index.ts**: the ASSEMBLY barrel — createApp (from internal/app-factory),
  SchemaBuilder, createComposition, ops classes, the path-collection resolver;
  bootstrap imports it wholesale, cli commands import it for pieces they
  construct directly
- Imports from all layers (composition root assembles DI)

**core/domains/explore/** — Query-time exploration engine (domain module)

- Reranker (orchestrator: derived signals -> adaptive bounds -> scoring ->
  ranking overlay)
- SearchModule: vector search execution (dense/hybrid) with filter building
- RankModule: scroll-based chunk ranking without vector search
- post-process.ts: computeFetchLimit, postProcess, filterMetaOnly
- Receives descriptors + resolved presets via DI (constructor), never imports
  from trajectory/
- No signal definitions — all signals come from trajectory/ via registry
- Presets: 2-level hierarchy (registry -> composite), resolved at composition
  root

**core/domains/trajectory/** — Trajectory implementations (domain module)

- Static trajectory: base payload signals, structural derived signals, generic
  presets, static filters
- Git trajectory: git-enriched signals, derived signals, git-specific presets
  and filters
- StaticPayloadBuilder: builds base Qdrant payload (injected into pipeline via
  PayloadBuilder DIP)
- Provider implementations (EnrichmentProvider — optional, not all trajectories
  have ingest enrichment)
- **stats/** subdirectory (per trajectory): collection-stats accumulators the
  trajectory contributes to `computeCollectionStats`. Each accumulator reads
  only payload fields the trajectory owns (e.g. `git.file.dominantAuthor` lives
  in `git/stats/author-counts.ts`; `language` counts live in
  `static/stats/language-counts.ts`). Exported as
  `<domain>StatsAccumulators: readonly StatsAccumulatorDescriptor[]` and
  attached to the `Trajectory.statsAccumulators` field.

**core/domains/ingest/** — Indexing pipeline (domain module)

- Chunking, embedding, enrichment coordination
- Collection utilities (`computeCollectionStats` orchestrator)
- Depends on PayloadBuilder, EnrichmentProvider, and StatsAccumulatorDescriptor
  interfaces from contracts, NOT from trajectory
- Ingest MUST NOT reference trajectory-specific payload keys (e.g.
  `git.file.dominantAuthor`). Trajectory-owned aggregation lives in that
  trajectory's `stats/` subdirectory; ingest only orchestrates accumulators
  received via DI

**core/contracts/** — Shared interfaces, registries, utilities (foundation)

- All shared interfaces and types (Signal, FilterDescriptor, EnrichmentProvider,
  etc.)
- Signal utilities (normalize, p95, payload resolvers)
- Barrel exports via index.ts
- **Contracts exception.** Pure code whose only runtime dependency is other
  `contracts/` modules MAY live here (render/predicate rules over contract
  types). Code that needs a `primitives/`, `adapters/` or domain import does
  not.

**core/adapters/** — External system types (foundation)

- Qdrant types, client, embedded daemon (QdrantFilter, QdrantFilterCondition,
  etc.)
- Git client, embedding providers

**core/primitives/** — I/O-free shared code (lowest runtime layer)

Deterministic, side-effect-free code needed below the domains: shared by two
domains that may not import each other, by adapters, or by `api/`. Grouped by
category — `collections/`, `concurrency/`, `math/`, `graph/`, `ids/`, `paths/`,
`errors/`, `diagnostics/`. NO root barrel: consumers import
`primitives/<category>/index.js`. Allowed imports: relative within
`primitives/`, `import type` from `contracts/`, pure npm and `node:` modules
(`node:path`, `node:crypto`, `picomatch`, `ignore`). Pins:
`tests/core/primitives/no-io-guard.test.ts` (no I/O module, no runtime
`contracts` edge, no upward edge) and the `src/core/primitives/**` package ban
in `eslint.config.js`.

**Three-destination rule (MANDATORY).** There is no "foundation utilities"
bucket. A module below `api/` goes to exactly one of:

1. **I/O against a concrete external system** (Qdrant, DuckDB, git, embeddings,
   tree-sitter native API, local filesystem, child processes) →
   `adapters/<system>/`, behind a domain-owned port.
2. **I/O-free, deterministic code needed below the domains** →
   `primitives/<category>/`.
3. **Anything whose reason to change is one domain's product decision** → that
   domain, however many places import it.

"Effectful but not an adapter" is not a category. The contracts exception above
is the only other home: pure code that depends on `contracts/` alone.

**No `infra` layer exists.** `src/core/infra/` was retired (bd
tea-rags-mcp-2wu2h); the three-destination rule above is the whole decision
tree. A directory by that name would have no owner in
`.tea-rags/boundaries.yml`, so do not create one. Background:
`docs/superpowers/specs/2026-07-26-infra-tidy-design.md`.

## New Code Placement Rule (MANDATORY)

**All new code MUST go within existing layer structure.** Never create top-level
dirs under `src/` — all code goes into `core/`.

| New code type         | Correct location              | WRONG location       |
| --------------------- | ----------------------------- | -------------------- |
| Qdrant adapter/daemon | `core/adapters/qdrant/`       | `src/embedded/`      |
| Embedding adapter     | `core/adapters/embeddings/`   | `src/providers/`     |
| New domain module     | `core/domains/<module-name>/` | `src/<module-name>/` |
| Bootstrap/config      | `bootstrap/`                  | `src/config/`        |
| Pure shared helper    | `core/primitives/<category>/` | (no `infra` layer)   |
| Local-disk/process IO | `core/adapters/<system>/`     | (no `infra` layer)   |

Tests mirror source structure: `tests/core/adapters/qdrant/` for
`src/core/adapters/qdrant/`.

## Dependency Inversion Principle

Interfaces + registries live in `core/contracts/`. Implementations in domain
modules. api/ orchestrates domain modules through their public APIs — never
touches foundation.

**Registries in contracts/:** registries work ONLY through interfaces. Domain
modules use them internally. api/ interacts via domain module facades, not by
importing from contracts/ directly.

Example flow (enrichment provider):

- `EnrichmentProvider` interface -> `core/contracts/types/provider.ts`
- `GitEnrichmentProvider` implementation ->
  `core/domains/trajectory/git/provider.ts`
- `EnrichmentCoordinator` in `core/domains/ingest/` imports only the interface
  from `core/contracts/`
- `TrajectoryRegistry` in `domains/trajectory/` aggregates implementations
- `domains/trajectory/` exposes its query contract through public API
- `domains/explore/` receives resolved data via DI (constructor params), never
  imports trajectory/
- `api/` creates registry from domains/trajectory/, passes to domains/explore/

Example flow (stats accumulator):

- `StatsAccumulator<R>` / `StatsAccumulatorDescriptor` interfaces + well-known
  key constants (`STATS_ACCUMULATOR_KEYS`) ->
  `core/contracts/types/stats-accumulator.ts`
- `AuthorCountsAccumulator` (reads `git.file.dominantAuthor`) ->
  `core/domains/trajectory/git/stats/author-counts.ts`
- `LanguageCountsAccumulator` ->
  `core/domains/trajectory/static/stats/language-counts.ts`
- Each trajectory barrel (`stats/index.ts`) exports a
  `readonly StatsAccumulatorDescriptor[]` and the `Trajectory` instance attaches
  it as `statsAccumulators`
- `TrajectoryRegistry.getAllStatsAccumulators()` merges descriptors across
  registered trajectories; `createComposition()` pipes the merged list through
  `IngestFacadeDeps.statsAccumulators` → `IndexingOps.statsAccumulators` →
  `computeCollectionStats(points, signals, trajectoryAccumulators, ...)`
- `computeCollectionStats` in `domains/ingest/infra/collection-stats.ts` only
  orchestrates — derives a shared `PointContext` per point, calls `accept` on
  each accumulator instance, then collects results by key
