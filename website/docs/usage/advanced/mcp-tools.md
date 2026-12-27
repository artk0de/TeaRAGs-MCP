---
title: MCP Tools Atlas
sidebar_position: 1
---

# MCP Tools Atlas

TeaRAGs exposes its MCP tools in the categories below. Most user workflows
run through [Skills](/usage/skills/) which compose these tools automatically.
Use this page when you want to build a custom workflow or understand what each
tool does.

All project-aware tools accept three project resolvers, applied in strict order:

| Parameter    | When to use                                              |
| ------------ | -------------------------------------------------------- |
| `collection` | You already know the collection name (highest priority) |
| `project`    | A registered alias from the [Project Registry](./project-registry) |
| `path`       | Absolute project path (auto-resolves the collection)    |

At least one must be supplied — the MCP server does not fall back to its own
`cwd`. See [Collections](./collections) for multi-codebase scenarios.

## Search

Vector-based retrieval. All three tools share filters, rerank, and pathPattern —
they differ in output format and retrieval method.

| Tool | Input | Output | When to use |
|------|-------|--------|-------------|
| `search_code` | natural-language query | human-readable text | day-to-day development, pasting results into conversation |
| `semantic_search` | natural-language query | structured JSON with full metadata | analytics, reports, downstream processing |
| `hybrid_search` | query with identifiers/symbols | structured JSON | queries mixing NL with exact function/type names (BM25 + vector fused via RRF) |

See [Query Modes](./query-modes) for full parameter reference.

`semantic_search`, `hybrid_search` and `find_symbol` can also query several
indexes at once; see [Federated search](./federated-search).

## Rank & Lookup

Tools that do NOT use vector similarity — direct lookup by metadata or structural
filter.

### `rank_chunks`

**Rank all chunks by rerank signals, no query.** Returns top-N by preset score
(e.g., highest `bugFixRate` + `churnVolatility` for `hotspots`). Powers the
`risk-assessment` skill.

```json
{
  "path": "/project",
  "rerank": "hotspots",
  "pathPattern": "**/api/**",
  "limit": 20
}
```

**When to use:** analytics queries that don't have a semantic target
("show me the riskiest 20 chunks"). Faster than `semantic_search` — no embedding
call.

### `find_similar`

**Find code similar to a given snippet or chunk ID.** Paste code into
`positiveCode`, or reference a chunk from previous search via `chunkId`. Supports
negative examples (`negativeCode`) to exclude patterns.

```json
{
  "path": "/project",
  "positiveCode": "async function retry(fn, attempts) { ... }",
  "limit": 10
}
```

**When to use:** deduplication, finding all implementations of a pattern you
already have one example of.

### `find_symbol`

**Direct lookup by symbol name or file path** — no embedding. Partial match
supported: `Reranker` returns the class outline. `symbolId` convention:
`Class#method` (instance), `Class.method` (static).

Three modes:

- `symbol: "BugHuntPreset"` → merged full body for functions and methods; for a
  class or module, an outline of member symbolIds with no bodies (test chunks
  are excluded); for `doc:<hash>`, the full section content
- `relativePath: "src/core/domains/explore/reranker.ts"` → file-level outline (symbols or doc TOC)
- `contains: ["retryBudget", "backoffCeiling"]` → the members enclosing every
  line that holds any of the literals — grep and read in one call (see below)

**Literal lookup — `contains:`.** Up to 5 fixed strings (each at least 3
characters, never regex), OR'd; `ignoreCase` and `pathPattern` narrow the
match. The working tree is searched as it is on disk: tracked files with their
uncommitted edits, plus new files the index does not hold yet; ignored and
binary files never match. Each returned member carries `payload.hitLines`, the
matched lines it encloses. The answer also carries a `contains` summary:

| Field          | Meaning                                                                   |
| -------------- | ------------------------------------------------------------------------- |
| `totalHits`    | matched lines, counted before paging                                      |
| `totalMembers` | members enclosing a hit, counted before `limit` / `offset`                |
| `truncated`    | the 2000-hit cap was reached — narrow `pathPattern`                       |
| `uncovered`    | matched lines no chunk encloses (config, DSL, unindexed files), per file  |

Each `uncovered` entry holds `lines` and `lineTexts` — `lineTexts[i]` is the
text of `lines[i]`, cut at 200 characters, at most 40 lines per answer. A
config hit is answered from `lineTexts`; read the file only for lines past
them or for surrounding context. `limit` defaults to 10 members, at most 20.

```json
{
  "path": "/project",
  "contains": ["PAYMENT_TIMEOUT_MS"],
  "pathPattern": "src/**"
}
```

Every line of an outline or TOC is an address: pass it back as
`symbol: "Reranker#rerank"` or `symbol: "doc:<hash>"` to read that one member or
section.

**Test examples.** A test example comes back with the setup of its enclosing
scopes (`let`, `before`, `beforeEach`, …) prepended, outermost first — the index
stores that setup once per scope and adds it back on read. The same happens for
test hits from the search tools; `metaOnly` answers skip it. Small adjacent
examples of one scope share a chunk, but each keeps its own id: `find_symbol`
on any of them returns that example alone with its own line range, and a scope
id returns the outline of its examples together with the chunk holding its
setup. See [How Chunking Works](/usage/indexing-repositories#how-chunking-works).

```json
{
  "path": "/project",
  "symbol": "Reranker.rerank",
  "rerank": "techDebt"
}
```

**When to use:** you already know the symbol name. Instant (scroll, not vector).
Still applies rerank overlay with git signals.

**Recipe tags.** In a project with a [recipes collection](./recipes), a read also
carries `recipes: { tags, tool: "find_recipe" }`: the concepts the project has
rules for in the files read, at most 12.

## Recipes

| Tool | Purpose |
| ---- | ------- |
| `find_recipe` | The project's rules for the change in front of the agent: `intent`, optional `relativePath` or `tag`. With `relativePath` also the rules every such component must follow, new or changed. Answers `confident`, `possible` or `none`. With `mode: "review"` it takes a list of files and returns the rules a reviewer must check |

```json
{
  "project": "tea-rags",
  "intent": "retry a request that timed out",
  "relativePath": "src/core/adapters"
}
```

**When to use:** before writing code for a task the project may have rules for,
and with `mode: "review"` when reviewing a change whose code is not in your
working tree. For a local change `review_changes` lists the same rules in its
section `recipeReview`.
See [Recipes](./recipes) for the file format and the response. The CLI command
`tea-rags recipes validate <path>` checks recipe files, and
`tea-rags recipes misses` lists the lookups that found no sure rule.

## Index Operations

Lifecycle of an index: create, update, inspect, clear.

### `index_codebase`

**Primary indexing command.** First call on a path → full index. Subsequent calls
→ incremental (only changed files). Set `forceReindex: true` to rebuild from
scratch.

```json
{
  "path": "/project",
  "extensions": [".ts", ".tsx"],
  "forceReindex": false
}
```

`forceReindex: true` combined with `testFile` (`only` / `exclude`),
`pathPattern`, `languages`, `fileExtension` or `files` is a **scoped force**: only
the matching indexed files are re-chunked and re-embedded, in place on the live
collection; every other point is untouched. The response reports
`Re-chunked in place (scoped force): N`. See
[Scoped force](/operations/recovery-reindexing#scoped-force--re-chunk-a-file-set-in-place).

```json
{
  "project": "myapp",
  "forceReindex": true,
  "testFile": "only",
  "languages": ["ruby"]
}
```

The first call on a git worktree whose repository has another indexed working
tree with the same model and settings is **seeded** from it: the sibling's index
is cloned and only differing files are embedded. The response then opens with a
`Worktree seed:` block naming the sibling and the copied / embedded file counts.
Pass `seedFromWorktree: false` to index from scratch instead. See
[Automatic Seeding on First Index](/usage/advanced/worktree-indexes#automatic-seeding-on-first-index).

See [Indexing Repositories](/usage/indexing-repositories) for full workflow.

### `get_index_status`

Returns current state: `not_indexed` / `indexing` / `stale_indexing` /
`completed` / `unavailable`. Includes infra health (Qdrant/Ollama reachability)
and per-trajectory enrichment progress.

**When to use:** before querying, to verify index is ready. Also surfaces schema
drift warnings if the payload version changed.

### `get_index_metrics`

Returns collection stats and **percentile-based thresholds** for every git
signal, scoped by `source` / `test` and by language:

```json
{
  "signals": {
    "typescript": {
      "git.file.commitCount": {
        "source": { "labelMap": { "low": 1, "typical": 4, "high": 12, "extreme": 34 } }
      }
    }
  }
}
```

**When to use:** discover "what counts as a hotspot _in my codebase_" before
building custom filters. The labels (`low`, `typical`, `high`, `extreme`) map to
p25/p50/p75/p95 of your project's distribution.

**Sub-collections:** a project carved into
[sub-collections](/config/project-config-dir#collectionsyml-sub-collections) keeps separate stats per collection. Pass
`collection: "<name>"` next to `project` / `path` to read one sub-collection's
thresholds; `main` (the default) is the project's own index. An undeclared name
fails with `INPUT_UNKNOWN_SUB_COLLECTION`. A list or `*` is refused — metrics
describe one collection, so call once per collection. The project metrics
resource takes the same selector:
`tea-rags://project/<alias>/metrics?collection=<name>`.

### `clear_index`

Deletes the entire collection. Irreversible. Use before changing embedding
model/dimensions, or to free space on an abandoned project.

Refuses with `INGEST_INDEXING_IN_PROGRESS`, and deletes nothing, while the project
or one of its sub-collections is being indexed or enriched.

## Doc Drift

Available when codegraph is enabled. See
[Doc References & Doc Drift](./doc-drift.md).

| Tool | Purpose |
| ---- | ------- |
| `review_docs` | Doc sections whose cited code changed (`dirty`), `broken` references, `unlinked` docs and [undocumented env variables](./doc-drift.md#env-variables) (`undocumentedEnv`), paged per kind |
| `acknowledge_doc_sections` | Mark sections from a `review_docs` dirty row as current |

## Collection Management

For multi-codebase setups — see [Collections](./collections) for the full guide.

| Tool | Purpose |
|------|---------|
| `create_collection` | Create a new vector collection manually (rare — `index_codebase` creates them). Optional `schema` makes it [typed](./collections#typed-collections) |
| `list_collections` | List all Qdrant collections on the server |
| `get_collection_info` | Inspect one collection: vector size, point count, distance metric, and `schema` for a typed collection |
| `delete_collection` | Delete a collection by name (alternative to `clear_index`) |

## Document Operations

Manual insertion of single documents — unusual in code RAG workflows, useful for
ad-hoc experiments or augmenting an existing index.

| Tool | Purpose |
|------|---------|
| `add_documents` | Add documents to a collection. Auto-embedded via the configured provider. On a typed collection, metadata is validated first and one violation rejects the whole batch |
| `delete_documents` | Delete specific documents by ID |

Under normal usage, documents flow through `index_codebase` (chunking + embedding
+ enrichment). These tools are for cases where you want to inject a single
artifact without re-indexing.

## Project Registry

Manage the per-machine registry at `~/.tea-rags/registry.json` that maps short
aliases to indexed projects.

| Tool                 | Purpose                                                                       |
| -------------------- | ----------------------------------------------------------------------------- |
| `register_project`   | Bind a short name to a project path. Lets later calls use `project: "<name>"` |
| `list_projects`      | List all registered projects with collection metadata                         |
| `unregister_project` | Remove by name or path (idempotent; does NOT delete the Qdrant collection)    |

The registered alias resolves to the project's path and collection name across
every search and indexing tool — see [Project Registry](./project-registry)
for the full guide, file format, and CLI equivalents.

## Calling a Tool from the Shell — `tea-rags call`

`tea-rags call <tool> [params]` runs one tool without an MCP client. It builds
the same server `tea-rags server` builds — same config, same tool set, same
input validation, error handling and response formatting — and talks to it over
an in-process MCP connection. What comes back is what an agent would receive.

Main use: checking a change to the tool surface against a local build, with no
server reconnect. `node build/cli/index.js call …` runs the checkout you just
built instead of the globally installed package.

```bash
tea-rags call find_symbol '{"project":"my-app","symbol":"Reranker#rerank"}'
echo '{"project":"my-app"}' | tea-rags call get_index_status -   # params from stdin
tea-rags call hybrid_search '{"project":"my-app","query":"retry"}' --json | jq .structuredContent
tea-rags call --list                                             # what this config registers
```

| Flag / exit code | Meaning |
| ---------------- | ------- |
| `--json` | Print the whole `CallToolResult` (`content`, `structuredContent`, `isError`) as one JSON document. Nothing else goes to stdout, even under `DEBUG=1`; diagnostics go to stderr |
| `--list` | Tools this server registers, one per line with a short description |
| exit `0` | Success |
| exit `1` | The tool returned an error, the input failed schema validation, or `params` is not a JSON object |
| exit `2` | Unknown tool (close matches are suggested), or a tool with its own CLI command |

The server's environment is your shell's, plus the settings the target project
was indexed with: `call` finds the project from the `project`, `collection` or
`path` argument (else the current directory) and fills every variable your shell
leaves unset from its registry entry, the same way `index-codebase` does. A
project indexed without codegraph therefore stays without it even though the
flag is on by default, and one indexed with it keeps its codegraph tools
(`get_callers`, `trace_path`, …) whatever your shell exports. For a project that
is not registered nothing is filled in; to reproduce what your MCP client sees,
export the same variables its server config sets.

Two differences from a long-running server:

- Search tools never start a [background auto-update](../../operations/auto-update).
  A check made from a development build must not reindex the project it
  queries.
- `index_codebase`, `list_projects`, `register_project` and `unregister_project`
  are refused with a pointer to `tea-rags index-codebase` / `tea-rags projects`,
  which already cover them from the shell.

## Tool → Skill Quick Reference

| Task | Skill | Tools invoked |
|------|-------|---------------|
| Index a project | `/tea-rags:index` | `index_codebase` |
| Full background reindex | `/tea-rags:force-reindex` | `index_codebase --forceReindex` (via subagent) |
| Investigate code | `/tea-rags:explore` | `semantic_search` / `hybrid_search` / `find_symbol` / `find_similar` |
| Scan for risks | `/tea-rags:risk-assessment` | `rank_chunks` (4 presets) |
| Debug a bug | `/tea-rags:bug-hunt` | `semantic_search` + `rank_chunks` (bugHunt preset) |
| Generate new code | `/tea-rags:data-driven-generation` | (reads overlay from prior `explore`) |
| Review a branch or MR | `/tea-rags:mr-review` | `review_changes` (codegraph) + `get_callers` / `find_similar` / `find_cycles` |

## See Also

- [Query Modes](./query-modes) — detailed parameter reference for search tools
- [Filters](./filters) — Qdrant filter syntax
- [Rerank Presets](./rerank-presets) — 15 presets catalog
- [Collections](./collections) — multi-codebase workflow
- [Git Enrichments](./git-enrichments) — signal definitions
