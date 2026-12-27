---
when:
  - several statements must land in the graph database together or not at all
  - add a new write to the graph database
  - run a schema or maintenance statement while other clients write
  - random transaction already open errors when two graph stores write at once
  - a graph write hangs with no error when one save calls another midway
when_on_review:
  - the diff adds or changes an INSERT, UPDATE, DELETE or DDL statement sent to
    the graph database
  - the diff adds or changes a body of session.transaction or session.serialize
what:
  Put writes into session.transaction, and a single statement or DDL into
  session.serialize; never send BEGIN or a bare write through exec or run
triggers:
  - 'session.exec("BEGIN'
  - 'session.run("BEGIN'
check: "session.transaction("
tags: [duckdb, storage, concurrency]
paths:
  - "src/core/adapters/duckdb/**"
---

# Writing to the graph database

All clients of a collection share one connection, so an unqueued statement lands
inside a transaction that somebody else has open.

```ts
return this.session.transaction(async () => {
  await this.session.recreateEmptyTable("cg_t");
  await this.session.insertBatched("cg_t", columns, rows);
});
```

Rows of single files are written as a difference with `applyScopedRowDiff`,
never with DELETE and INSERT.

One statement without a transaction:

```ts
await this.session.serialize(async () => this.session.exec(sql));
```

## Do not nest

`transaction` and `serialize` share one queue. Inside a body call only `run`,
`exec`, `queryAll`, `insertBatched`, `applyScopedRowDiff` and similar. A second
`transaction` inside waits for the first, which waits for it: the write hangs
with no error. Before you call another store's method there, check that it does
not open its own transaction.

Values always go through `?` parameters. Table and column names are literals of
the adapter.

## Why

An index rebuild ran through `exec` and could be executed in the middle of
another client's transaction (bd tea-rags-mcp-du7xz, fixed in `86e3b792e`). In
one process it never showed, because the callers there wait for their writes.

## Verify

Hold a transaction open and start the new write, as
`tests/core/adapters/duckdb/edge-index-rebuild-serialized.test.ts` does.
