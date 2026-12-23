---
when:
  - give every snapshot or cache file already on disk a field it lacks
  - rename or drop a payload key of existing points
  - change the shape of a snapshot, a cache file or a table
  - rename a field in what we save with each indexed chunk
  - after upgrading, people's old indexes break unless rebuilt from scratch
what:
  Ship a migration in the matching pipeline together with a change of the stored
  shape or key names, never a request to reindex; a corrected value under the
  same key needs a version bump instead
tags: [migration, storage]
strength: must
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

Full rule: `.claude/rules/migrations.md`.
