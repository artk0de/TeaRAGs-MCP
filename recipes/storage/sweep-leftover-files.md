---
when:
  - clean a directory of temporary files at startup
  - remove what a crashed run left on disk
  - files of a running job disappear when a second process starts
  - write temporary files that a crash may leave behind in a shared directory
  - a second indexer deletes the temp data of the one already running
when_on_review:
  - the diff deletes files that it finds by listing a directory
  - the diff adds a cleanup that runs in a constructor or at process start
  - the diff writes a temporary or spill file to a directory processes share
  - the diff changes the test that decides which leftover files are deleted
what:
  Delete a leftover only after its recorded owner process is dead; never empty a
  shared directory when an object is constructed or a process starts
tags: [storage, process, concurrency]
paths:
  - "src/core/**"
---

# Removing leftovers

The writer names its owner before it writes. Pass 1 of the codegraph puts a
marker with its pid next to the file:

```ts
await writeFile(spillLiveMarkerPath(this.spillPath), `${process.pid}`, "utf8");
```

The sweep asks one question per file, as `purgeStaleSpills`
(`src/core/adapters/duckdb/spill-files.ts`) does:

```ts
const pid = readMarkerPid(spillLiveMarkerPath(spillPath));
if (pid !== undefined && isPidAlive(pid)) continue;
doomed.push(spillPath, markerPath);
```

- Write the marker before the file. A file without a marker counts as abandoned.
- The pid may also be part of the file name, as in `<target>.<pid>.<hex>.tmp`.
- Files with no owner to name (temporary files of a library) go only when no
  owner in the directory is alive.
- A failed sweep must not stop the work.
- "Only the main process sweeps" is not enough: two runs on two projects are
  both main processes and share the data directory.

## Why

Creating a connection pool emptied the shared directory. A pool is created in
each worker, in the daemon and in a second CLI run, so it deleted the file that
a running index was writing. The run ended with `ENOENT` after 0 files (bd
tea-rags-mcp-v6gxr, and live in bd tea-rags-mcp-13x85).

## Verify

Create two files, one with your own pid and one with a dead pid. Only the second
may go: `tests/core/adapters/duckdb/spill-files.test.ts`.
