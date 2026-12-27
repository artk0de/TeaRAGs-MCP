---
when:
  - give a worker thread or a child process something it needs
  - code works in the main thread and fails or behaves differently in the pool
  - a global flag or a registry set at startup is empty inside a worker
  - make the background parsing process respect a new user option
  - a debug flag set in the main thread has no effect in the pool
when_on_review:
  - the diff adds or changes a field of a worker's init payload, workerData or
    request message
  - the diff adds a module-level variable or an install function that worker
    code reads
  - the diff makes code that runs in a worker entry use a new option, flag,
    registry or injected object
what:
  Put plain cloneable data into the worker's init payload or request and rebuild
  live objects inside; module state set in the parent never reaches a worker
tags: [worker, concurrency, dependency_injection]
paths:
  - "src/core/domains/ingest/pipeline/**"
---

# Data for a worker

- Constant for the worker's life: the init payload. `ChunkerPool#constructor`
  sends `languageModulePath` and `debug: isDebug()`; the entry script adopts the
  flag with `applyWorkerDebug`.
- Different per call: the request. `buildCallRequest` in
  `enrichment/executor/worker-pool.ts` copies the installed state into it, and
  `enrichment/infra/worker.ts` installs it before the call:

```ts
const declaredTestFiles = installedDeclaredTestFiles(root);
if (declaredTestFiles.length > 0) base.declaredTestFiles = declaredTestFiles;
```

- An object with methods, such as a semaphore or an ignore filter: strip it and
  send the numbers or the explicit paths it stands for.
- A concrete class from another domain: send its module path.

Why: structured clone copies fields and drops methods. A cloned semaphore had no
`acquire`, and every git chunk batch failed, 12,549 chunks in all (commit
`4cf30a72`). State fails in silence instead: `DEBUG=1` printed nothing from the
chunker workers (bd tea-rags-mcp-372we).

Verify: test through the real pool. The inline executor shares memory with the
caller and hides the bug. Worker tests run the compiled entry, so build first.
