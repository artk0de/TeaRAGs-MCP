---
title: Collections
sidebar_position: 6
---

# Collections

A **collection** is a Qdrant storage unit holding vectors + payloads for one
codebase. TeaRAGs auto-creates one collection per indexed project, so you can
index multiple repositories on a single Qdrant instance without conflict.

## Auto-Derived Collection Names

The collection name is computed from the absolute path of the indexed directory:

```
code_<md5-of-absolute-path>[0..8]
```

Examples:

```
/Users/alice/projects/shop-backend   → code_8f42a1b3
/Users/alice/projects/shop-frontend  → code_d7e9c4f2
/home/bob/work/monorepo              → code_a3f8d2e1
```

This means:

- **Same path → same collection** — re-indexing updates in place, no duplicates
- **Different paths → different collections** — projects stay isolated
- **Moved projects → new collection** — if you rename a directory, TeaRAGs treats
  it as a new codebase (delete the old collection to reclaim space)
- **Symlinks are resolved** — `realpath` is used so `ln -s` doesn't create
  duplicates

## Multi-Project Workflow

You don't need to manage collections manually. Every tool accepts `path` and
resolves the collection internally:

```json
{ "path": "/Users/alice/projects/shop-backend", "query": "payment retry" }
{ "path": "/Users/alice/projects/shop-frontend", "query": "payment retry" }
```

Both work simultaneously against a single Qdrant instance. Your agent can switch
projects by changing the `path` argument.

To search several projects or sub-collections in one call, see
[Federated search](./federated-search).

### Example: split monorepo into sub-collections

A monorepo stays one registered project. Declare its parts as sub-collections in
`.tea-rags/collections.yml` at the repository root (see
[`collections.yml`](/config/project-config-dir#collectionsyml-sub-collections)):

```yaml
collections:
  auth:
    description: Auth service
    type: code
    include:
      - "services/auth/**"
  payments:
    description: Payments service
    type: code
    include:
      - "services/payments/**"
  notifications:
    description: Notifications service
    type: code
    include:
      - "services/notifications/**"
```

Or let the CLI write the file: `tea-rags collections suggest <alias>` proposes
splits, and `tea-rags collections add <alias> <name> --type code --description
"…" --include "services/auth/**"` declares one. `tea-rags collections update <alias> <name> --include "…"` replaces fields of
an existing declaration (`--include`, `--exclude` and `--env` replace the whole
list or map). Both commands take `--doc-drift-ignore` (see
[Keeping a collection out of doc drift](#keeping-a-collection-out-of-doc-drift)).
Re-run `tea-rags index-codebase --project <alias>` afterwards.

One `index_codebase` run on the project indexes `main` and every declared
sub-collection; `collection: "<name>"` scopes a run to one. Files no `include`
matches stay in `main`. Each sub-collection is its own Qdrant collection, with
its own snapshot, enrichments and code graph, and may set its own embedding
model under `env`.

A project-wide `--force-enrichments` run recomputes, in each collection, only
the providers that collection has. A collection whose env turns the selected
providers off (a docs sub-collection, where codegraph is off by default, under
`--force-enrichments codegraph`) is reported `skipped` with its reason, and the
run does not fail. With `git,codegraph` that collection still recomputes `git`.
A selector no collection of the project matches is rejected
(`INPUT_INVALID_PARAMETER`), and so is a selection the sub-collection named by
`--collection` cannot run.

Sub-collections are useful when:

- Teams want isolated trajectory signals (churn in `payments` doesn't leak into
  `auth` rankings)
- Different subtrees use different languages and you want language-aligned stats
- A subtree needs a different embedding model

Address one part with `project` + `collection: "payments"`, or search all of
them at once with `collection: "*"` (see [Federated search](./federated-search)).

### Recipes collections

A sub-collection of type `recipes` holds short project rules that the agent asks
for with `find_recipe`. It is chunked one file per point, and `collection: "*"`
does not reach it. See [Recipes](./recipes).

### Keeping a collection out of doc drift

A sub-collection that holds dated records rather than guidance (research notes,
plans, meeting logs) can be taken out of the doc drift audit:

```yaml
collections:
  superpowers:
    description: Plans and specs
    type: docs
    include:
      - "docs/superpowers/**"
    docDrift:
      ignore: true
```

`docDrift.ignore` takes `true` or `false` and defaults to `false`. A doc is
ignored when it routes to such a collection: it matches the collection's
`include` and none of its `exclude`. A file that belongs to several collections
is ignored when any one of them sets the flag. Ignored docs never show up in
`review_docs`, are not counted in the doc drift line of `prime` and
`get_index_status`, and are not listed in the `docReferences` section of
`review_changes`. `includeArchive: true` does not bring them back. The doc
references themselves stay stored, so `get_callers` with
`includeDocReferences` still finds them. The flag is read at query time, so
changing it needs no reindex. The CLI sets it: `collections add ...
--doc-drift-ignore` writes `docDrift: { ignore: true }` into the new declaration,
and `collections update <alias> <name> --doc-drift-ignore true|false` sets it or,
with `false`, removes the `docDrift` block. The same ignore can be declared as globs in
`config.yml`; see [Doc drift](/usage/advanced/doc-drift).

## Inspecting Collections

### List all collections

```
/mcp__tea-rags__list_collections
```

Returns the names of all collections on the Qdrant instance, not just ones
created by TeaRAGs. Use this to see what's stored.

### Inspect one collection

```json
{ "name": "code_8f42a1b3" }
```

Returns:

- `vectorSize` — embedding dimensions (768, 1024, 1536, or 3072)
- `pointsCount` — total chunks stored
- `distance` — similarity metric (usually `Cosine`)
- `hybridEnabled` — whether BM25 sparse vectors are configured

Use this to verify a collection exists and check its size before querying.

### Get indexing metadata for a path

`get_index_status` returns richer info than `get_collection_info` — it includes
indexing state, enrichment progress, and infrastructure health:

```json
{ "path": "/Users/alice/projects/shop-backend" }
```

Use `list_collections` to find orphaned collections; use `get_index_status` to
see the state of a specific project.

## Deleting Collections

Three ways to delete, in order of preference:

| Command | When to use |
|---------|-------------|
| `clear_index` (by path) | Normal case — you indexed a project and want to drop it |
| `delete_collection` (by name) | You know the collection name (from `list_collections`) but the path is gone/moved |
| Direct Qdrant HTTP | Only if TeaRAGs is unavailable and you need manual cleanup |

```json
// Preferred
{ "path": "/Users/alice/projects/shop-backend" }

// Fallback when path is gone
{ "name": "code_8f42a1b3" }
```

All three operations are irreversible and destroy the full index. You'll need to
re-run `index_codebase` to restore.

## Creating Collections Manually

Rare — `index_codebase` creates collections automatically. Manual creation is
only needed when:

- Building a custom pipeline that bypasses `index_codebase`
- Testing with a specific vector configuration

```json
{
  "name": "custom_collection",
  "distance": "Cosine",
  "enableHybrid": true
}
```

`enableHybrid: true` provisions BM25 sparse vectors for `hybrid_search`. If you
forget this, `hybrid_search` will error on the collection.

### Typed collections

Pass `schema` to make a document collection typed: every `add_documents` call
then validates each document's `metadata` against it before anything is
embedded.

```json
{
  "name": "memory",
  "schema": {
    "type": "object",
    "properties": {
      "domain": { "type": "string" },
      "type": { "enum": ["failure_mode", "decision", "anti_pattern", "migration", "domain_map"] },
      "helpful": { "type": "number", "default": 0 },
      "harmful": { "type": "number", "default": 0 },
      "resolved_symbols": { "type": "array", "items": { "type": "string" }, "default": [] }
    },
    "required": ["domain", "type"],
    "additionalProperties": false
  }
}
```

- `schema` is a JSON Schema whose top level must be `"type": "object"`. It is
  compiled when the collection is created, so a schema that does not compile
  fails `create_collection` and no collection is created.
- The schema is stored in the Qdrant collection's own metadata and read back
  on every `add_documents`; `get_collection_info` shows it as `schema`.
- Validation is all-or-nothing per batch. One bad document rejects the whole
  call with `INPUT_DOCUMENT_METADATA_SCHEMA_VIOLATION`, and the error lists each
  violation as document index, id, field, what was expected and the value
  received.
- `default` values are written into the stored payload for fields a document
  leaves out. A document with no `metadata` is validated as `{}`, so `required`
  fields still apply.
- Without `schema`, metadata stays free-form JSON, same as before.

The schema is fixed at creation. To change it, delete the collection and create
it again.

## Collection Lifecycle

```
index_codebase          → creates `code_<hash>` if missing
index_codebase (again)  → incremental update on the same collection
index_codebase --forceReindex → atomic swap via versioned alias (zero-downtime)
clear_index             → deletes the collection
```

### Zero-downtime re-index

`index_codebase` with `forceReindex: true` does not delete the current collection
immediately. It builds a new versioned collection (`code_<hash>_v2`) in
background while queries continue against the old one, then atomically switches
an alias. See [`/tea-rags:force-reindex`](/usage/skills/) for the skill-driven
workflow.

## Name Collisions Across Qdrant Instances

If you share a Qdrant instance across multiple developers, collection names are
derived from **absolute paths on the indexing machine**. Two devs with different
home directories will get different collections for the same repo — which is
usually what you want (private git signals per dev).

If you need a **shared collection** across a team, pass an explicit `collection`
parameter to all tools:

```json
{
  "collection": "team_shop_backend",
  "path": "/Users/alice/projects/shop-backend",
  "query": "..."
}
```

The `collection` param overrides the auto-derived name.

## See Also

- [MCP Tools Atlas](./mcp-tools) — `list_collections`, `get_collection_info`,
  `create_collection`, `delete_collection`
- [Indexing Repositories](/usage/indexing-repositories) — indexing workflow
- [`/tea-rags:force-reindex`](/usage/skills/) — zero-downtime full re-index
