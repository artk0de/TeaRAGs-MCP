---
when:
  - find out if the process whose pid is in a file still runs
  - decide whether a background server must be started again
  - a second copy of a server starts although the first has run for hours
  - stop a background server and wait until its process is gone
  - inside a sandbox a running daemon is taken for dead
when_on_review:
  - the diff decides from a pid whether a process is still running
  - the diff sends a signal to a process by its pid
  - the diff deletes the pid file or port file of a daemon
what:
  Ask isPidAlive from adapters/process-tree, never treat every error of
  process.kill(pid, 0) as a dead process
triggers:
  - "process.kill(pid, 0)"
check: "isPidAlive("
tags: [daemon, process]
paths:
  - "src/core/**"
---

# Is this process alive

```ts
import { isPidAlive } from "../../process-tree/pid-liveness.js";

if (!isPidAlive(pid)) cleanupDaemonFiles(paths);
```

`process.kill(pid, 0)` sends nothing and reports two different failures:

- `ESRCH`: there is no such process;
- `EPERM`: the process exists, but you may not signal it. This is the normal
  answer inside a sandbox and for a process of another user.

The helper reads `EPERM` as alive. When a real signal fails, ask
`isSignalDenied(error)` before you decide that the process is gone.

A live pid does not prove that it is the same program: the system reuses
numbers. Before you kill or replace a process, check something more, such as its
port or its socket.

Delete the pid file of a daemon only after a "dead" answer. Without the file a
live daemon becomes unreachable.

## Why

A client in a sandbox got `EPERM`, took the machine's Qdrant for dead, deleted
its pid and port files and started a second one on the same storage (bd
tea-rags-mcp-hdl65). The lock code next to it already read `EPERM` correctly;
there were two copies of the check.

## Verify

Stub `process.kill` to throw an error with `code: "EPERM"` and expect no
cleanup: `tests/core/adapters/process-tree/pid-liveness.test.ts`.
