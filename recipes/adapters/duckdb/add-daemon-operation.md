---
when:
  - a new graph database method must work when the database lives in another
    process
  - read or save something in the graph database that it has no query for yet
  - an index run fails with "unknown daemon op"
  - let other processes ask the graph process for a new list of symbols
  - a new graph query works in tests, but the running daemon returns an empty
    result
when_on_review:
  - the diff adds a member to GraphDbClient or one of the interfaces it extends
  - the diff adds, removes or renames a name in DAEMON_OPS or
    LEGACY_TOLERATED_OPS
  - the diff changes the parameters or the returned type of an existing daemon
    operation
what:
  Add the operation to DAEMON_OPS, its params, its command and its store proxy
  together, and keep it required unless an older daemon without it still leaves
  the answer correct
tags: [duckdb, codegraph]
paths:
  - "src/core/adapters/duckdb/**"
---

# Adding a daemon operation

In daemon mode the daemon owns the only connection, so each member of
`GraphDbClient` crosses a socket.

1. `src/core/contracts/types/codegraph-storage.ts`: the member.
2. `daemon/protocol.ts`: the name in `DAEMON_OPS`, params in
   `DaemonOpParamsMap`.
3. `daemon/op-commands.ts`: the command, built with `read(...)` or `write(...)`.
   A write marked as a read escapes the memory governor.
4. `daemon/store-proxies/`: the proxy, then a one-line delegation in
   `daemon/client.ts`.

The compiler reports a missing op or command. It does not report the two below.

## An older daemon may answer

A daemon of a previous build may still run. An operation is required by default,
and such a daemon is replaced or refused. Add it to `LEGACY_TOLERATED_OPS`
(`daemon/connection-lifecycle.ts`) only when its absence gives a correct result
or the behaviour before the op existed, and write that fallback in the comment
there. If the fallback is wrong data, leave it required.

## The answer is JSON

Return plain objects and arrays. A `Map` or a `Set` arrives as `{}`, `undefined`
in an array as `null`, and a `BigInt` fails the request. Encode on one side and
decode in the proxy.

## Why

A tolerated read of a new table failed on an old daemon; the run went on with
partial data and finished as successful (bd tea-rags-mcp-weno4). An answer that
JSON could not encode killed the daemon (bd tea-rags-mcp-2pu78).

## Verify

`npx vitest run tests/core/adapters/duckdb/daemon/daemon-op-surface.test.ts` and
a call through a real socket: a test on the in-process client proves neither.
