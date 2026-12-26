---
when:
  - add one more request to the vector database
  - expose a database endpoint that the adapter does not call yet
  - a request fails with "fetch failed" after the local database restarted
  - list collection aliases through a new method of the vector database adapter
  - the embedded database moved to another port and one feature keeps failing
when_on_review:
  - the diff adds or changes a call of a Qdrant REST client method
  - the diff stores or passes on the client of a QdrantConnection
  - the diff adds statements to a callback of connection.call
what:
  Send every REST request through connection.call and read connection.client
  inside its callback, never call the client directly or keep a copy of it
triggers:
  - "connection.client."
check: "connection.call("
tags: [qdrant, error_handling]
paths:
  - "src/core/adapters/qdrant/**"
---

# Calling the Qdrant client

```ts
const result = await this.connection.call(async () =>
  this.connection.client.createPayloadIndex(collectionName, {
    field_name: fieldName,
    field_schema: fieldSchema,
    wait: true,
  }),
);
```

`QdrantConnection#call` (`src/core/adapters/qdrant/connection.ts`) does what a
direct call does not:

- retries once on a new client when a keep-alive socket was reset or hung;
- finds the embedded daemon again when it came back on another port;
- turns the raw failure into `QdrantStartingError`, `QdrantRecoveringError` or
  `QdrantUnavailableError`.

## Read the client inside the callback

`call` replaces `connection.client` before the retry. A client saved in a field
or in a variable outside the callback repeats the request on the dead socket.

The callback may run more than once, so keep only the request in it: no
counters, no buffer that is emptied on the way.

## Why

Before the guard each method handled connection errors on its own, and some did
not (`6dabdda87`). Later a live session could not follow a daemon that restarted
on another port (bd tea-rags-mcp-93ge).

## Verify

`npx vitest run tests/core/adapters/qdrant/connection-stale-socket.test.ts`
