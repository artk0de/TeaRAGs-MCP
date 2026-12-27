---
when:
  - check at startup that an external program or server works
  - choose between two candidates by trying the first one
  - a healthy service is reported as unavailable while the machine is busy
  - detect whether an installed binary is usable, else go without it
  - on a loaded machine we drop to the slow fallback until restart
when_on_review:
  - the diff adds or changes a health check of a server or a probe of a binary
  - the diff chooses between two servers or binaries by trying one of them
  - the diff changes the timeout, the retries or the cached answer of a probe
what:
  Treat a probe timeout as "no answer yet" and retry it with a longer window;
  switch to the fallback only after an explicit failure
tags: [error_handling, performance]
paths:
  - "src/core/adapters/**"
  - "src/core/api/internal/**"
---

# Probing a tool or a server

Give the probe three answers, not two. From
`src/core/adapters/vcs/git/git-executable.ts`:

```ts
for (const timeoutMs of GIT_PROBE_ATTEMPT_TIMEOUTS_MS) {
  const verdict = probeGitExecutableOnce(candidate, timeoutMs, spawnSyncImpl);
  if (verdict !== "timed-out") return verdict === "usable";
}
return true;
```

- Explicit failure (not found, non-zero exit, refused connection, wrong output):
  stop and use the fallback.
- Timeout: try again with a longer window. Under load the program is slow, and
  the event loop of this process may be blocked, so its own timer fires late.
- Between attempts wait with a timer, so that pending work can finish.
- State what happens when every window times out, and why. For git the candidate
  is kept, because the calls themselves have a stall guard.
- Be careful with a remembered answer: a wrong one then lasts until the process
  ends.

## Why

Under load 9 of 60 probes of the system git passed 3 seconds, and the process
moved to a much slower git for its whole life (bd tea-rags-mcp-0qaht.67). A
blocked event loop made the Ollama health check abort an index run (bd
tea-rags-mcp-z6uc). One missed probe sent embedding to the fallback server
(`381bccddb`).

## Verify

Inject the probe and return a timeout first, then success. The first candidate
must win.
