---
when:
  - write a new query against the graph database
  - read totals or rows from a cg_ table
  - add a function that sends SQL to DuckDB
  - a slow statement shows up in the profile and nobody knows who sent it
  - count edges or symbols with SQL
what: >-
  Begin every SQL statement with the comment `/* owner: <function> */`, where
  <function> is the name of the function or method that sends it
triggers:
  - "queryAll<"
  - "queryAll("
check: "/* owner: "
tags: [duckdb, performance]
paths:
  - "src/core/adapters/duckdb/**"
---

# Name the owner of a statement

```ts
await session.queryAll(
  `/* owner: listOrphanFiles */
   SELECT rel_path FROM cg_symbols_files WHERE content_hash IS NULL`,
);
```

- The comment is the first thing in the text, before `WITH` or `SELECT`.
- For a method write its bare name, without the class.
- Statements from before this rule get the comment when they are changed.

## Why

The profile of DuckDB lists statements by their text. Several stores send nearly
the same `SELECT`, and finding the sender of a slow one took hours.

## Verify

Wrap the session in the test, record the statements and match each with the
comment.
