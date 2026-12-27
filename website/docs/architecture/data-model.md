---
title: Data Model
sidebar_position: 3
---

# Data Model

TeaRAGs stores an indexed codebase in one Qdrant collection, plus one more per [sub-collection](/config/project-config-dir) the project declares. Every indexed point is a **chunk** — a function, class, markdown section, or block — with a dense vector (and optionally a sparse vector for hybrid search) plus a rich payload of structural, git-derived and call-graph signals.

This page is the authoritative field catalog. Source of truth: `src/core/domains/trajectory/static/payload-signals.ts` (base), `src/core/domains/trajectory/git/payload-signals.ts` (git), `src/core/domains/trajectory/codegraph/symbols/payload-signals.ts` (codegraph), and `StaticPayloadBuilder#buildPayload()`.

## Collection Structure

A Qdrant collection contains:

1. **Chunk points** — one per indexed chunk, carrying vector(s) + payload (all fields below).
2. **Schema metadata point** — a reserved point with `_type: "schema_metadata"` holding collection-level bookkeeping (see [Schema Versioning](#schema-versioning) below).

Collection naming is derived from the codebase absolute path hash — see `src/core/primitives/ids/collection-identity.ts` (`resolveCollectionName`).

## Chunk Payload

Organized by namespace: base (structural), `git.file.*` (file-level git signals), `git.chunk.*` (chunk-level git signals), `codegraph.symbols.file.*` and `codegraph.symbols.chunk.*` (call-graph signals).

### Base — Always Present

Written by `StaticPayloadBuilder` on every chunk:

| Field | Type | Description |
|-------|------|-------------|
| `content` | string | The actual code or documentation text |
| `contentSize` | number | Character count of `content` |
| `relativePath` | string | Path relative to the codebase root (text-indexed, for glob and substring filters) |
| `relativePathExact` | string | Same value under a keyword index, for exact path-membership filters. Stripped from search responses |
| `fileExtension` | string | Extension with dot (e.g. `".ts"`) |
| `language` | string | Programming language (e.g. `"typescript"`, `"ruby"`, `"markdown"`) |
| `codebasePath` | string | Absolute path of the codebase root (used for resolution) |
| `startLine` | number | First line of the chunk in its file |
| `endLine` | number | Last line of the chunk in its file |
| `chunkIndex` | number | Chunk position within the file (0-based) |

### Base — Conditional

Written only when relevant — absent for chunks where they don't apply:

| Field | Type | When written | Description |
|-------|------|--------------|-------------|
| `name` | string | Code chunks with an identifier | Class/function/symbol name |
| `chunkType` | string | Chunks emitted by AST chunker | `"function"`, `"class"`, `"interface"`, `"block"` (also a file's top-level module remainder), `"test"` (test examples), `"test_setup"` (per-scope test setup) |
| `symbolId` | string | Named code chunks | Unique ID: `Class#method` (instance), `Class.method` (static), `functionName` (top-level), `doc:<hash>` (docs) |
| `parentSymbolId` | string | Methods inside a class | Parent class/module name |
| `parentType` | string | Methods inside a class | Parent AST node type (`"class_declaration"`, etc.) |
| `isDocumentation` | boolean | Markdown / doc chunks | `true` for doc sections |
| `isTest` | boolean | Test code | `true` when the file matches test naming for the language, or the chunk itself is a test inside a production file (Rust `#[cfg(test)]`, Vitest in-source). Absent, not `false`, otherwise |
| `imports` | string[] | Code chunks with file-level imports | File-level imports inherited by every chunk of the file |
| `headingPath` | `{depth, text}[]` | Doc chunks | Ancestor headings of the section that opened this chunk, that heading, then every sibling section merged into the chunk (used by `documentationRelevance` preset and the doc TOC) |
| `navigation` | `{prevSymbolId?, nextSymbolId?}` | Chunks with adjacent symbols | Enables chunk-to-chunk navigation without re-reading the file |
| `recipe` | `{when, what, triggers, check?, tags, mode?, paths}` | The one chunk of a file in a sub-collection of type `recipes` | The parsed recipe; an entry of `triggers` is a string, or `{regex}` for a pattern. `content` holds the `when` lines and `what`, the body stays in the file |
| `memberSymbolIds` | string[] | Packed test chunks with more than one member | The ids the chunk answers `find_symbol` for, in source order: grouped examples of one scope, or the scopes whose setup shares a `test_setup` chunk. The chunk's own `symbolId` is the first member's. Text-indexed |
| `memberLineRanges` | `{start, end}[]` | Packed example chunks | Each member example's own line range, aligned with `memberSymbolIds` |
| `scopeLineRanges` | `{start, end}[]` | `test_setup` chunks | The whole line span of each member scope. An example inherits every setup member whose span contains its start line — read at hydration, never filtered on |
| `memberRowCounts` | number[] | `test_setup` and packed example chunks | Rows of `content` each member takes, so a single member can be cut out of the pack |
| `methodLines` | number | Function and test chunks | Original method line count before chunk splitting (used by `decomposition` preset) |
| `methodDensity` | number | Chunks spanning more than one line | Characters per line, dampened for small chunks — a code density heuristic |
| `memberCount` | number | One chunk per class/container | Distinct direct members (methods, nested classes) the container declares; the chunk elected to represent the container carries it |
| `moduleLines` | number | Code chunks | Physical line count of the file, stamped on every code chunk of it |
| `moduleMethodCount` | number | Code chunks | Distinct callables — functions, methods, tests — declared in the file, stamped on every code chunk of it |

### `git.file.*` — File-Level Git Signals

Written by the git enrichment pipeline (phase 1) on **every chunk of the file**. All chunks of the same file share identical `git.file.*` values. See [Git Enrichment Pipeline](/architecture/git-enrichment-pipeline) for computation details.

#### Primary signals (used by reranker)

| Field | Type | Label thresholds | Description |
|-------|------|------------------|-------------|
| `git.file.commitCount` | number | low / typical / high / extreme | Total commits modifying this file |
| `git.file.ageDays` | number | recent / typical / old / legacy | Days since last modification |
| `git.file.recentDominantAuthor` | string | — | Author with most commits in the recent commit window |
| `git.file.recentAuthors` | string[] | — | All contributing authors in the recent commit window |
| `git.file.recentDominantAuthorPct` | number | solo / shared / mixed / concentrated / silo | % of recent-window commits by the recent dominant author (0–100). A file with one recent contributor reads `solo` and is left out of the percentile ladder, which is cut over multi-contributor files only |
| `git.file.recentContributorCount` | number | solo / team / crowd | Distinct contributors in the recent commit window |
| `git.file.blameDominantAuthor` | string | — | Author owning the most live lines according to `git blame HEAD` |
| `git.file.blameAuthors` | string[] | — | All authors with at least one live line according to `git blame HEAD` |
| `git.file.blameDominantAuthorPct` | number | shared / concentrated / silo / deep-silo | % of live lines owned by the blame dominant author (0–100) |
| `git.file.blameContributorCount` | number | solo / pair / team / crowd | Distinct authors of currently-live lines |
| `git.file.fileChurnCount` | number | minimal / moderate / significant / massive | Total lines churned (added + deleted) |
| `git.file.relativeChurn` | number | normal / high | `(linesAdded + linesDeleted) / currentLines` |
| `git.file.recencyWeightedFreq` | number | normal / burst | Recency-weighted commit frequency |
| `git.file.changeDensity` | number | calm / active / intense | Commits per month |
| `git.file.churnVolatility` | number | stable / erratic | Standard deviation of commit-interval days |
| `git.file.bugFixRate` | number | healthy / concerning / critical | % of commits classified as bug fixes (0–100) |
| `git.file.taskIds` | string[] | — | Task/ticket IDs extracted from commit messages (JIRA, GitHub, AzDO) |

:::note Two ownership families: `recent*` vs `blame*`
Ownership is captured by **two parallel signal families** with different semantics:

- **`recent*`** (commit-based, from a configurable recent commit window) — answers _"who has been actively committing here lately?"_ Useful for code-review routing, activity hotspots, and detecting feature-in-progress by a sole recent committer.
- **`blame*`** (live-line ownership from `git blame HEAD`) — answers _"who actually owns the code that is in the file right now?"_ Useful for authority ("who must approve this change"), knowledge silo / bus-factor analysis, and style copy when generating code (the owner's lines are still there).

When a long-time owner stops contributing, `blame*` still says they own (their lines remain), but `recent*` highlights newer committers. This divergence is itself information — it indicates a knowledge handoff in progress.
:::

#### Provenance fields (not used by rerank, kept for debugging)

| Field | Type | Description |
|-------|------|-------------|
| `git.file.recentDominantAuthorEmail` | string | Email of the recent dominant author (commit-window) |
| `git.file.blameDominantAuthorEmail` | string | Email of the blame dominant author (live-line owner) |
| `git.file.lastModifiedAt` | number | Unix timestamp of last commit |
| `git.file.firstCreatedAt` | number | Unix timestamp of first commit |
| `git.file.lastCommitHash` | string | SHA of the last commit touching the file |
| `git.file.linesAdded` | number | Cumulative lines added across all commits |
| `git.file.linesDeleted` | number | Cumulative lines deleted across all commits |
| `git.file.enrichedAt` | ISO string | When this payload was enriched |

### `git.chunk.*` — Chunk-Level Git Signals

Written by the git enrichment pipeline (phase 2) for every code chunk, from the commits within `TRAJECTORY_GIT_CHUNK_MAX_AGE_MONTHS`. A chunk no commit touched in that window has `commitCount: 0` and no `ageDays`. Documentation, generated files and files longer than `TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES` get no chunk signals; their chunks carry `git.chunk.skippedAs` with the reason (`documentation`, `generated`, `oversized`). Merged into the existing `git.*` payload via dot-notation to avoid clobbering file-level data.

| Field | Type | Label thresholds | Description |
|-------|------|------------------|-------------|
| `git.chunk.churnRatio` | number | normal / concentrated | Chunk's share of file churn (0–1) |
| `git.chunk.commitCount` | number | low / typical / high / extreme | Commits touching this specific chunk |
| `git.chunk.ageDays` | number | recent / typical / old / legacy | Days since last modification to the chunk |
| `git.chunk.recentContributorCount` | number | solo / crowd | Distinct recent-window contributors to the chunk |
| `git.chunk.blameContributorCount` | number | solo / pair / team / crowd | Distinct authors of currently-live lines in the chunk |
| `git.chunk.blameDominantAuthor` | string | — | Author owning the largest share of live lines inside the chunk's range |
| `git.chunk.blameDominantAuthorPct` | number | shared / concentrated / silo / deep-silo | % of the chunk's live lines owned by the chunk's blame dominant author (0–100) |
| `git.chunk.blameAuthors` | string[] | — | Top contributors to the chunk's live lines, sorted by share |
| `git.chunk.bugFixRate` | number | healthy / concerning / critical | Chunk-level bug-fix rate (0–100) |
| `git.chunk.relativeChurn` | number | normal / high | Churn relative to chunk size |
| `git.chunk.recencyWeightedFreq` | number | normal / burst | Chunk-level recency-weighted frequency |
| `git.chunk.changeDensity` | number | active / intense | Chunk commits per month |
| `git.chunk.churnVolatility` | number | stable / erratic | Standard deviation of chunk commit intervals |
| `git.chunk.taskIds` | string[] | — | Task IDs from commits touching this chunk |
| `git.chunk.lastModifiedAt` | number | — | Unix timestamp of the last chunk-touching commit |
| `git.chunk.enrichedAt` | ISO string | — | When the chunk overlay was enriched |

:::note Chunk vs file alpha-blending
The reranker blends chunk and file signals via confidence-weighted alpha — see [Signal Scoring Methods](/knowledge-base/signal-scoring-methods). When a chunk has no commits in the window or no chunk data, file-level signals carry 100% of the weight automatically.
:::

### `codegraph.symbols.*` — Call-Graph Signals

Written by the codegraph enrichment when `CODEGRAPH_ENABLED` is on (the default), after the whole graph is resolved. File-level values repeat on every chunk of the file; chunk-level values belong to the symbol.

| Field | Type | Label thresholds | Description |
|-------|------|------------------|-------------|
| `codegraph.symbols.file.fanIn` | number | isolated / typical / popular / hub | Files importing this file |
| `codegraph.symbols.file.fanOut` | number | minimal / typical / heavy / exhaustive | Files this file imports |
| `codegraph.symbols.file.instability` | number | stable / mixed / unstable | `fanOut / (fanIn + fanOut)`, 0–1 |
| `codegraph.symbols.file.connectionCount` | number | sparse / typical / busy / highly-connected | `fanIn + fanOut` |
| `codegraph.symbols.file.transitiveImpact` | number | local / regional / systemic | Files that import this one directly or transitively (depth-capped) |
| `codegraph.symbols.file.isHub` | boolean | — | `fanIn` exceeds the collection p95 |
| `codegraph.symbols.file.isLeaf` | boolean | — | Imported by others, imports nothing |
| `codegraph.symbols.chunk.fanIn` | number | unused / typical / frequent / central | Call sites invoking this symbol, weighted by resolution confidence (may be fractional) |
| `codegraph.symbols.chunk.fanOut` | number | leaf / typical / orchestrator / god-method | Outgoing calls, weighted the same way |
| `codegraph.symbols.chunk.pageRank` | number | peripheral / important / critical | PageRank over the method call graph, 0–1 |

Tests and generated files are outside the graph: they carry `skippedAs` instead of these values.

## Vectors

Each chunk point stores:

- **Dense vector** — embedding of `content`, dimension depends on provider (ONNX default 768, OpenAI `text-embedding-3-small` 1536, etc.). Used for semantic similarity.
- **Sparse vector** (optional) — BM25-style term frequencies. Enabled when `enableHybrid=true` (default). Powers `hybrid_search`.

Collections created before hybrid became the default still work dense-only — re-run `index_codebase` to migrate (it auto-enables hybrid).

## Labels and Percentile Stats

Numeric signals declare `stats.labels` mapping percentiles to human-readable names (e.g. `p75 → "high"`). The indexer computes per-codebase percentile thresholds and stores them in the [`StatsCache`](/architecture/overview), scoped by `(language, signal, source|test)`.

The reranker uses these thresholds to attach labels to ranking overlays:

```json
{
  "commitCount": { "value": 12, "label": "high" }
}
```

Thresholds differ per codebase — a TypeScript file with 8 commits is "high" in one project and "typical" in another. Retrieve the full threshold table via `get_index_metrics` or the `tea-rags://schema/signal-labels` resource.

## Schema Versioning

Every collection contains one reserved point (ID `SCHEMA_METADATA_POINT_ID`) with payload, for example:

```json
{
  "_type": "schema_metadata",
  "schemaVersion": 20,
  "sparseVersion": 1,
  "migratedAt": "2026-04-20T14:58:39.612Z",
  "indexes": ["language", "relativePath", "git.file.commitCount", "..."]
}
```

The server bumps `schemaVersion` when the Qdrant payload **indexes** change (adding a new indexed field). The next indexing run compares the stored version with the latest and applies the missing migrations (`SchemaMigrator`); a new collection gets every index upfront from `SchemaManager`.

**New payload fields** (without new indexes) are handled by the separate [`SchemaDriftMonitor`](/architecture/overview): it detects that code defines a field the stored points lack, warns the agent which command repopulates them — the narrowest one that covers the drifted keys' owning trajectories, escalating to a full reindex only when a key cannot be attributed — and lets the user pick when to run it. See [Schema Drift vs Migrations](/architecture/overview) for the philosophy.

## Where Code Lives

| Concern | Source |
|---------|--------|
| Base payload builder | `src/core/domains/trajectory/static/provider.ts` (`StaticPayloadBuilder`) |
| Base signal catalog | `src/core/domains/trajectory/static/payload-signals.ts` (`BASE_PAYLOAD_SIGNALS`) |
| Git signal catalog | `src/core/domains/trajectory/git/payload-signals.ts` (`gitPayloadSignalDescriptors`) |
| Codegraph signal catalog | `src/core/domains/trajectory/codegraph/symbols/payload-signals.ts` |
| Git enrichment pipeline | `src/core/domains/trajectory/git/` + `src/core/domains/ingest/pipeline/enrichment/` |
| Schema versioning | `src/core/adapters/qdrant/schema-manager.ts` (`SchemaManager`) |
| Percentile thresholds | `src/core/adapters/filesystem/stats-cache.ts` (`StatsCache`) |

## Related

- [Git Enrichment Pipeline](/architecture/git-enrichment-pipeline) — how `git.*` signals are computed
- [Overview](/architecture/overview) — component map and data flow
- [Reranking](/introduction/core-concepts/reranking) — how payload fields become scoring inputs
- [Filters (advanced)](/usage/advanced/filters) — how to query these fields in search
