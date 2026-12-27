---
when:
  - give every snapshot or cache file already on disk a field it lacks
  - rename or drop a payload key of existing points
  - change the shape of a snapshot, a cache file, a table or the vector
    collection
  - a renamed value is empty in projects indexed before the release
  - after upgrading, people's old indexes break unless rebuilt from scratch
when_on_review:
  - the diff adds, renames or removes a key of the Qdrant payload
  - the diff changes the shape of a snapshot, stats or other cache file on disk
  - the diff adds, alters or drops a DuckDB table or column
  - the diff changes the Qdrant collection settings or the BM25 sparse vectors
  - the diff changes how a value already stored under a key is computed
what:
  Ship a migration in the matching pipeline together with a change of the stored
  shape or key names, never a request to reindex; a corrected value under the
  same key needs a version bump instead
tags: [migration, storage]
paths:
  - "src/core/domains/maintenance/**"
  - "src/core/domains/ingest/**"
  - "src/core/domains/trajectory/**"
  - "src/core/adapters/**"
---

# Changing a stored format

| Store                      | Pipeline   |
| -------------------------- | ---------- |
| Qdrant collection, payload | `schema`   |
| BM25 sparse vectors        | `sparse`   |
| File snapshot              | `snapshot` |
| Collection stats cache     | `stats`    |
| Codegraph DuckDB tables    | `database` |

1. Add the migration under `src/core/domains/maintenance/migration/`.
2. Test it on data in the old format.
3. Reindexing is acceptable only when the new value cannot be computed from what
   is stored: new embeddings or new chunk boundaries.

A field that appears only on newly indexed points needs no migration.

A new build changes the code that reads the payload, not the stored points, and
an incremental run rewrites changed files only. So new code may read `undefined`
on an old index with every test green. To see a new `git.*` or `codegraph.*`
value on your own index, rebuild that layer with `--force-enrichments <keys>`,
which embeds nothing. `--force` is for new chunk boundaries or embeddings. Both
rewrite a shared index: ask the owner first.

Full rule: `.claude/rules/migrations.md`.
