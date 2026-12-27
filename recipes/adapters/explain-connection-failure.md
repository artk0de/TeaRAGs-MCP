---
when:
  - tell the user why a model server cannot be reached
  - a call to a model server reports only "fetch failed"
  - tell a server that is down from one that answered with an error
  - add a health check of a model server
  - a model server that is only busy is reported as down
when_on_review:
  - the diff adds or changes a catch around a request to an embedding or model
    server
  - the diff adds or changes a health check of a model server or the reason it
    reports
  - the diff adds or changes a condition that marks a model endpoint as down
what:
  Take the reason from describeConnectFailure and the class from
  isConnectClassFailure; never show error.message of fetch or test its text
triggers:
  - 'includes("fetch failed")'
  - 'message === "fetch failed"'
  - 'includes("ECONNREFUSED")'
check: "isConnectClassFailure("
tags: [error_handling, embedding]
paths:
  - "src/core/adapters/embeddings/**"
  - "src/core/adapters/llama-server/**"
---

# Why a server did not answer

```ts
import {
  describeConnectFailure,
  isConnectClassFailure,
} from "./utils/connect-failure.js";

try {
  const response = await fetchWithTimeout(
    `${url}/`,
    { method: "GET" },
    HEALTH_PROBE_TIMEOUT_MS,
  );
  return response.ok
    ? { ok: true }
    : { ok: false, reason: `${url} answered HTTP ${response.status}` };
} catch (error) {
  const aborted = error instanceof Error && error.name === "AbortError";
  const cause = aborted
    ? Object.assign(new Error("probe timed out"), { name: "TimeoutError" })
    : error;
  return { ok: false, reason: describeConnectFailure(cause) };
}
```

Node hides the socket error in `error.cause`, sometimes several levels deep. The
helper walks the chain and names the errno with advice.

- `isConnectClassFailure(error)` is true only when no connection was made. Only
  then mark the endpoint as down.
- `isTimeoutAbort(error)` means the request ran out of its own time. The server
  may be busy, so it is not proof that it is down.
- An `AbortController` of your own raises `AbortError`; rename it first, as the
  example (`probeOllamaEndpoint` in `ollama.ts`) does.
- An HTTP status is an answer. Name the URL and the status.

## Why

Status showed only "unavailable" while macOS denied local network access to a
background process, and the cause took long to find (bd tea-rags-mcp-fembu). The
first version read one level of `cause` and missed deeper ones (bd
tea-rags-mcp-k6qiw).

## Verify

`npx vitest run tests/core/adapters/embeddings/utils`
