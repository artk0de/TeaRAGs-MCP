---
when:
  - start a background process that other processes talk to on this machine
  - choose where a daemon puts its socket
  - listen fails with EINVAL when the home directory path is long
  - let a new helper process accept requests from local programs without TCP
  - the background daemon never starts under a deeply nested data directory
what:
  Derive the socket path with boundedUnixSocketPath and create its directory
  with ensureUnixSocketDir, never join a directory and a .sock name yourself
triggers:
  - '.sock")'
check: "boundedUnixSocketPath("
tags: [daemon, paths]
strength: must
paths:
  - "src/core/adapters/**"
  - "src/bootstrap/**"
---

# The socket of a local daemon

```ts
import {
  boundedUnixSocketPath,
  ensureUnixSocketDir,
} from "../../filesystem/unix-socket-path.js";

const socketPath = boundedUnixSocketPath(homeDir, "onnx.sock");
ensureUnixSocketDir(homeDir, socketPath); // the daemon, before listen
```

A socket path may have at most 103 bytes on macOS and 107 on Linux. A longer one
moves into a short per-user directory under the temporary directory, which is a
link to the home directory of the daemon.

- The daemon and every client call the same function with the same `homeDir`. Do
  not pass the path in one place and compute it in another.
- Put other files of the daemon (pid, lock, log) into `homeDir`, not next to the
  socket by name.
- When the daemon's directory is removed for good, call `removeUnixSocketAlias`.

## Why

With a long data directory the codegraph daemon never started, and git
enrichment failed with it (bd tea-rags-mcp-js1ie). The first fix used a name
under `/tmp` that another user could create first (bd tea-rags-mcp-8tbaa), and
the ONNX daemon had the same defect later (bd tea-rags-mcp-64j9p).

## Verify

Run the daemon from a home directory longer than 110 characters, as
`tests/core/adapters/duckdb/daemon/socket-path-limit.test.ts` does. Tests in a
short temporary directory never see the limit.
