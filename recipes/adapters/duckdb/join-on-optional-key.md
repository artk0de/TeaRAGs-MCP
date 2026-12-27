---
when:
  - join two graph tables only for some rows of the left one
  - a graph query became slow once it attached optional details to its rows
  - look up a second graph table only for rows that lack a value of their own
  - attach target details to graph rows of one kind only, keeping the others
  - the plan of a graph outer join shows a nested loop on a large repository
when_on_review:
  - the diff adds a LEFT JOIN whose ON clause mentions a column of the left
    table in more than a plain equality
  - the diff changes the ON clause of an existing LEFT JOIN
what:
  Fold a condition on the left table into the join key with CASE WHEN; never put
  it into ON as a separate predicate
tags: [duckdb, performance]
paths:
  - "src/core/adapters/duckdb/**"
---

# A LEFT JOIN that applies to some rows

Right, from `src/core/adapters/duckdb/identifier-store.ts`:

```sql
LEFT JOIN call_targets t
  ON t.source_rel_path = CASE WHEN s.type_name IS NULL THEN s.rel_path END
 AND t.source_symbol_id = s.owner_symbol_id
```

Slow, with the same result:

```sql
LEFT JOIN call_targets t
  ON s.type_name IS NULL
 AND t.source_rel_path = s.rel_path
 AND t.source_symbol_id = s.owner_symbol_id
```

A row that fails the condition gets a NULL key and matches nothing, which is
what the false ON clause did.

Do not move the condition to WHERE: that drops the left rows instead of leaving
them unmatched.

## Why

DuckDB cannot push a predicate on the left side alone into either input of a
LEFT JOIN and plans a nested loop instead of a hash join. On a large project one
join went from 3.5 s to 0.1 s and another from 1.7 s to 0.35 s, with identical
rows (bd tea-rags-mcp-3x25d). Small fixtures do not show the difference.

## Verify

Pin the plan, not the time: run `EXPLAIN` in a test and expect a hash join, as
`tests/core/adapters/duckdb/left-join-equi-key-plans.test.ts` does. Pin the rows
as well, on data that has both kinds of left row.
