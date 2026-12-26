---
when:
  - parse source files in parallel
  - the same file gives a different tree or call count from run to run
  - speed up chunking by adding workers
  - parse many files at the same time on all cores to chunk faster
  - node crashes with a segfault at random when we parse in threads
when_on_review:
  - the diff adds a worker pool or changes the transport of an existing one,
    such as ThreadTransport or ProcessTransport
  - the diff adds a tree-sitter parse to code that runs in a worker
  - the diff changes how many source files are parsed at the same time
what:
  Run tree-sitter parsing in forked processes through ProcessTransport, never in
  several worker_threads of one process
tags: [worker, tree_sitter, concurrency]
paths:
  - "src/core/domains/ingest/pipeline/**"
---

# Parallel parsing

`ChunkerPool#constructor` is the pattern:

```ts
this.pool = new WorkerDispatchPool<WorkerRequest, WorkerResponse>(
  poolSize,
  new ProcessTransport<WorkerRequest, WorkerResponse>(WORKER_PATH),
  { ...config, languageModulePath: LANGUAGE_MODULE_PATH, debug: isDebug() },
  "ChunkerPool",
);
```

Both transports live in
`src/core/domains/ingest/pipeline/infra/worker-dispatch/`. `ThreadTransport`
fits work whose main cost is not parsing; the enrichment executor uses it.

A separate `new Parser()` per thread does not help. The native addon is loaded
once per process, and its static state is shared by all threads. Concurrent
parses then give a different tree for the same file and crash under load.

Why: Ruby call counts moved by several percent between identical runs. Forked
processes removed the shared state; `materializeTree` right after the parse
removed the rest (bd tea-rags-mcp-rdv7d). Read the materialized tree, not the
native one.

Verify: the test setup pins `CHUNKER_POOL_SIZE=1`, which hides the defect. Index
the same tree twice with a larger pool and compare chunk ids and call counts.
