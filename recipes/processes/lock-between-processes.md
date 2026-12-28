---
when:
  - only one process on the machine may do this at a time
  - two servers start at once and both try to create the same thing
  - after a crash every later run believes that another one is still working
  - let only one of several CLI sessions download the model at a time
  - two terminals started together each spawn their own server
when_on_review:
  - the diff creates, takes over or removes a lock file
  - the diff adds code that starts a daemon shared by several processes
  - the diff adds a download into a directory shared by several processes
what:
  Take an exclusive lock file with the holder's pid in it, using DaemonLock, and
  take over a lock whose holder is dead; never use a plain existence check
tags: [process, concurrency, daemon]
paths:
  - "src/core/**"
---

# A lock between processes

```ts
import { DaemonLock } from "../../qdrant/embedded/daemon-lock.js";

const lock = daemonLock.acquire(paths.lockFile);
try {
  if (!lock) return; // a live process holds it
  // check again what the lock protects, then do the work
} finally {
  if (lock) daemonLock.release(lock.fd);
}
```

`DaemonLock` creates the file exclusively, writes the pid into it and takes over
a lock left by a dead process. `release` removes only its own file.

- After you get the lock, look again: the previous holder may have done the work
  while you waited.
- `null` is a normal answer. Wait for the result of the other process or stop.
- Release in `finally`, on every way out.
- Keep the lock for the start of the work, not for the life of a daemon, unless
  that is its purpose.

Work that should wait for its turn: see `withLlamaServerPoolLock`
(`src/core/adapters/llama-server/pools/pool-lock.ts`). It polls until a deadline
and releases only a lock that still carries its own pid.

A short synchronous read-change-write of a shared file: see
`acquireExclusiveFileLock`
(`src/core/adapters/filesystem/exclusive-file-lock.ts`) and its use in
`commitRegistryChange`
(`src/core/domains/maintenance/registry/registry-file.ts`).

Never judge a lock stale and then unlink it by path: another process may have
replaced it in between, and both then hold it. A lock of your own removes a
stale file through `reclaimAbandonedLock`
(`src/core/adapters/filesystem/pid-lock-record.ts`), which judges it again under
a marker. Keep the bare pid in the files of `DaemonLock` and
`withLlamaServerPoolLock`: older builds on the same machine parse only that.

An index run has its own lock with a heartbeat,
`src/core/domains/ingest/infra/collection-indexing-lock.ts`. Do not add another.

## Why

A process killed between taking and releasing the lock left the file forever.
Nobody started the daemon after that, and each graph call failed until the file
was deleted by hand (`7c5754fbf`). The first takeover removed the file by path,
and of two waiters that saw the same dead holder both got the lock (bd
tea-rags-mcp-k27er). Without the lock two daemons started and the second held
the database file; each run stalled for 60 s (bd tea-rags-mcp-imgjx).

## Verify

Create a lock file with the pid of a finished process and expect a takeover.
Then let a rival take the lock over right after the liveness check and expect
one holder.
