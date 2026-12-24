---
when:
  - send an HTTP request to an embedding server
  - check whether an embedding endpoint is up
  - ask an embedding server which model it runs
  - the server log cannot tell health checks from real load
  - add a client for another embedding provider
what:
  Send the header `x-tea-rags-purpose` with every request to an embedding
  server; its value is `probe` for a health or info check, `embed` for texts and
  `catalog` for a model list
triggers:
  - "/info`"
  - regex: '(fetch|fetchImpl|fetchFn)\('
check: "x-tea-rags-purpose"
tags: [embedding]
paths:
  - "src/core/adapters/embeddings/**"
---

# Say what a request is for

```ts
await fetchImpl(`${url}/v1/models`, {
  headers: { "x-tea-rags-purpose": "catalog" },
});
```

- One of the three values, in lower case. Do not invent a fourth.
- A retry keeps the value of the first attempt.
- Older clients do not send it yet; add it when you touch their request.

## Why

A shared server sits behind a proxy that limits requests. Health checks used up
the limit for texts, and the log showed only equal lines.

## Verify

Pass a fake `fetch` in the test and expect the header on every call.
