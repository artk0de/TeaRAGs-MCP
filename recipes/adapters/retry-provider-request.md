---
when:
  - add a cloud embedding provider
  - repeat an embedding request that the API answered with a temporary error
  - indexing stops at the first "too many requests" answer
  - respect the waiting time the embedding API sends back
  - one answer without vectors is not asked for a second time
when_on_review:
  - the diff adds an embedding provider class or a method of one that sends an
    API request
  - the diff changes when or how often a failed embedding request is sent again,
    or how long it waits before that
  - the diff changes which embedding API errors or answers count as temporary
what:
  Retry through withRateLimitRetry with your own isRetryable, then turn what is
  left into the provider's typed error; never write another retry loop
tags: [embedding, error_handling]
paths:
  - "src/core/adapters/embeddings/**"
---

# Retrying an embedding request

```ts
try {
  return await withRateLimitRetry(fn, {
    maxAttempts: this.retryAttempts,
    baseDelayMs: this.retryDelayMs,
    isRetryable: isOpenAIRateLimit,
    getRetryAfterMs: getOpenAIRetryAfterMs,
  });
} catch (error) {
  if (isOpenAIRateLimit(error)) throw new OpenAIRateLimitError(/* cause */);
  throw error; // openai.ts types a rejected key here as well
}
```

From `src/core/adapters/embeddings/openai.ts`; the helper is in `retry.ts`
beside it.

- `isRetryable` names the failures another attempt can cure: a rate limit, a
  malformed 200. A wrong key or a rejected input is not one of them.
- The delay doubles per attempt; `getRetryAfterMs` wins over it.
- `maxAttempts` counts the retries, so the request is sent once more than that.
- For anything but a rate limit pass `describeRetry`, or the log blames the
  limit.
- A host that cannot be reached is another case: `OllamaEmbeddings` waits for it
  or moves to the fallback outside this helper.

## Why

Four providers had copies of this loop (commit de2d2388a). A malformed answer
once took the path for an unreachable host and waited up to 240 s (commit
df4a247b9).

## Verify

With fake timers: a retryable error is sent `maxAttempts + 1` times, another
error once.
