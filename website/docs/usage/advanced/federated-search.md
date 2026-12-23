---
title: Federated Search
sidebar_position: 6.1
---

# Federated Search

Federated search returns one ranked answer from several indexes. Three tools
federate: `semantic_search`, `hybrid_search` and `find_symbol`. You address the
indexes in one call, and TeaRAGs queries each of them and fuses the results.

There are four ways to address several indexes:

| Addressing | Parameter | Use when |
|------------|-----------|----------|
| Sub-collections of one project | `project` + `collection: [...]` or `"*"` | one repository split into `docs`, `tests`, ... |
| Several projects | `project: [...]` | a one-off question across repositories |
| Several working trees | `path: [...]` | compare or search checkouts, with uncommitted edits |
| A stored set of projects | `group: "<name>"` | the same set of projects is queried repeatedly |

## Sub-collections of one project

Sub-collections are declared in `.tea-rags/collections.yml` with the
`tea-rags collections` CLI (see [Collections](./collections) and
[Project config directory](/config/project-config-dir)). Name the ones you want,
or use `"*"` for the main collection plus every sub-collection. `"*"` skips
collections of type [`recipes`](./recipes); name one to search it:

```json
{ "project": "shop-backend", "collection": ["docs", "tests"], "query": "payment retry" }
{ "project": "shop-backend", "collection": "*", "query": "payment retry" }
```

## Several projects

```json
{ "project": ["shop-backend", "shop-frontend"], "query": "payment retry" }
```

Each project is read against its own registered checkout. An unregistered alias
is an error. `collection` controls what is read in each project:

- omitted: each project's main collection
- `"*"`: every collection of each project, except `recipes` collections
- names: only projects that declare those collections; the others are skipped

## Several working trees

```json
{ "path": ["/abs/tree-a", "/abs/tree-b"], "query": "payment retry" }
```

Each path is its own working tree: uncommitted edits are overlaid on the index.
A path resolves to its project, either a registered root or a linked git
worktree, which uses its repository's index.

## Groups

A group stores a reusable set of projects:

```json
{ "name": "shop", "projects": ["shop-backend", "shop-frontend"] }
```

Pass that to `register_group`, then search with the name:

```json
{ "group": "shop", "query": "payment retry" }
```

`unregister_group(name)` removes it. Groups are listed by `list_projects` and by
`tea-rags projects groups [--json]`. A member that is no longer registered is
reported in `degraded`; the other members still answer.

### List or group

Use `project: [...]` for a one-off set. Use a group when the same set recurs and
you want one name for it, shared across sessions. A group is only a stored
project list: the merge and pruning behave identically.

## Which tools federate

| Tool | Federates | Why |
|------|-----------|-----|
| `semantic_search` | yes | ranked retrieval fuses across indexes |
| `hybrid_search` | yes | same |
| `find_symbol` | yes | symbol lookup returns rows from every target |
| `search_code` | no | text output for one project; rejects a list |
| `rank_chunks` | no | rejects a list |
| `find_similar` | no | similarity is anchored to chunk ids of one index; rejects a list |
| `get_callers`, `get_callees`, `trace_path`, `find_cycles`, `find_co_changed` | no | each collection has its own graph, built from that collection's files only; there are no cross-collection or cross-project edges |
| `get_architecture_report`, `get_ontology_report`, `get_naming_lexicon`, `review_changes`, `get_index_metrics`, `get_index_status` | no | reports describe one index |

For the tools that do not federate, call once per collection. Without
`collection` a call reads the project's `main`; for a sub-collection pass
`project` + `collection: "<name>"`. Who calls a function defined in a
`frontend` sub-collection, for example, is
`get_callers({ project, symbolId, collection: "frontend" })`. A list or `*`
is rejected.

## How results merge

Results from every target are fused by Reciprocal Rank Fusion. RRF is
rank-based, so scores from different indexes are comparable without
normalisation.

- **Provenance.** Each row carries `project` and `collection`. When the same
  chunk was found in several collections, the row also carries `collections`.
- **Dedupe.** Identical locations collapse to one row.
- **`skipped`.** Targets reached implicitly (`"*"`, a group, a project list)
  whose collection type cannot match the query's filters are pruned and listed
  in `skipped`. Explicitly named collections are never pruned, and `main` is
  never pruned.
- **`degraded`.** A target that fails is listed in `degraded`; the rest still
  answer.

## Rules and errors

- A `project` list excludes `path`. A `path` list takes at most one `project`:
  then every path is a working tree of that project; without it each path
  resolves its own project.
- `group` excludes both `project` and `path`.
- A list of one is the same as the scalar.
- An unregistered project alias is an error.
- Single-project addressing is unchanged: `project` and `path` together mean
  `project` picks the index and `path` the working tree.

## See Also

- [Collections](./collections) — sub-collections and typed collections
- [Project Registry](./project-registry) — registering projects
- [MCP Tools Atlas](./mcp-tools) — all tools
