---
when:
  - write a test that proves something is fast or runs in batches
  - a performance test fails only when the machine is busy
  - assert how long an operation waited
  - add a regression test proving inserts are now batched
  - a test on elapsed seconds goes red on loaded CI runners
what:
  Assert a count of calls or an injected clock and keep throughput numbers in
  benchmarks/, never compare elapsed wall time in the test suite
triggers:
  - "Date.now() - started).toBeLessThan("
  - "Date.now() - startedAt).toBeLessThan("
  - "elapsed).toBeLessThan("
  - "elapsedMs).toBeLessThan("
check: "nowMs"
tags: [testing, performance]
strength: must
paths:
  - "tests/**/*.test.ts"
---

# Proving speed in a test

Count the operations that made it slow:

```ts
expect(statements).toBeLessThanOrEqual(
  fixedPerFileStatements + Math.ceil(N / EDGE_INSERT_CHUNK_ROWS),
);
```

From `tests/core/adapters/duckdb/client-batched-edge-writes.test.ts`. Import the
batch size from the source and check that the test turns red with a batch size
of one.

To check which wait is measured, inject the clock. `CodegraphPhaseTimings` reads
time through its `nowMs()`; the test advances a manual clock and expects an
exact number.

To order concurrent steps, use a promise the test resolves itself, not
`setTimeout` or `vi.waitFor` polling.

A throughput figure goes to a script in `benchmarks/`, run on a quiet machine.

## Why

The batching test had a limit of 15 s and took 16.8 s under load, with correct
code (bd tea-rags-mcp-ndr8u). The flush timing test failed the same way (bd
tea-rags-mcp-lffhl), and a polled wait hung when two promises settled in the
other order (bd tea-rags-mcp-2bx0c). Each blocked commits that had not touched
the area.

## Verify

Break the behaviour: undo the batching and see the test fail. Then run the file
while another suite is running.
