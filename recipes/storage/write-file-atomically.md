---
when:
  - save a cache, a snapshot, a state file or a download to disk
  - a file is read by one process while another one writes it
  - a saved file is empty or cut off after the process was killed
  - persist the list of known projects while other sessions may be reading it
  - two sessions save the same file at once and its content is mixed up
when_on_review:
  - the diff adds or changes a write of a cache, snapshot or state file
  - the diff saves a downloaded or copied file to its final path
  - the diff changes the name or the rename step of a temporary file
what:
  Write to a uniquely named temporary file in the same directory and rename it
  over the target, never write the target in place
triggers:
  - "${target}.tmp`"
  - "${path}.tmp`"
  - "${file}.tmp`"
  - "Path}.tmp`"
check: "writeFileAtomicSync("
tags: [storage, concurrency]
paths:
  - "src/core/**"
---

# Saving a state file

For a small file written synchronously there is a helper:

```ts
import { writeFileAtomicSync } from "../adapters/filesystem/atomic-file-write.js";

writeFileAtomicSync(target, JSON.stringify(state));
```

It keeps the permissions, writes through a symlink and refuses a read-only
target. For an asynchronous write follow
`src/core/domains/explore/working-tree/file-writer.ts`:

```ts
const temp = `${target}.${String(process.pid)}.${randomBytes(4).toString("hex")}.tmp`;
try {
  await fs.writeFile(temp, data);
  await fs.rename(temp, target);
} catch (error) {
  await fs.rm(temp, { force: true }).catch(() => undefined);
  throw error;
}
```

- Put the temporary file next to the target. A rename across file systems fails.
- Make the name unique. With a fixed `.tmp` two processes write into one file.
- A rename protects the reader, not a concurrent update. When two processes
  read, change and write the same file, take a lock around all three steps.
- A set of files needs an order: rename the file that makes the set valid last.
  `cloneDatabase` in `src/core/adapters/duckdb/codegraph-db-files.ts` publishes
  the log first and the database last.
- A directory works the same way: fill a staging directory, check it, rename it.

Inside `explore/working-tree` use `createWorkingTreeFileWriter`.

## Why

A copy killed halfway left a torn database that every later run took for a
complete one (bd tea-rags-mcp-i5kiu). Caches of git history, the project
registry and the snapshots all use the rename for this reason.

## Verify

Make the write fail and check two things: the old content is intact and no
temporary file is left.
