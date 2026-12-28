/**
 * tea-rags-owned cross-process advisory lock on a read-write codegraph database
 * open (bd tea-rags-mcp-rmbl9).
 *
 * DuckDB's own file lock is what `openRetry` and the foreign-build arbiter were
 * built on, and it is not taken on every host: a second process can open the
 * same file read-write, and two writers corrupt it. This lock makes contention
 * independent of the driver. `<db>.tea-rags-lock` beside the database names the
 * holding process; how the record is created and reclaimed without a race is
 * `adapters/filesystem/pid-lock-record.ts`.
 *
 * - **Contention** throws {@link DatabaseFileAdvisoryLockHeldError}, whose
 *   message has the shape of DuckDB's own lock error. `DuckDbOpenFailedError`
 *   classifies its cause by that message, so the held lock is retryable, names
 *   its holder pid, and survives the daemon wire, all on the existing path.
 * - **Stale**: a record whose pid is dead, or that does not parse, is reclaimed.
 * - **Same process**: opens in one process share the lock (the pool may hold a
 *   retiring client and its replacement at once; DuckDB allowed that too). A
 *   record naming this pid that this module did not write is adopted, never
 *   reclaimed: another thread of this process wrote it. Only the writer removes
 *   it, and only while the record still names this pid.
 *
 * Read-only opens do not take it: they never write the file.
 */

import { InfraError } from "../errors.js";
import {
  readLockRecord,
  reclaimLockRecord,
  removeLockRecord,
  tryCreateLockRecord,
} from "../filesystem/pid-lock-record.js";
import { isPidAlive } from "../process-tree/pid-liveness.js";

/** Suffix of the lock record beside a database file. */
export const DATABASE_FILE_ADVISORY_LOCK_SUFFIX = ".tea-rags-lock";

/** Acquire attempts before a lock that keeps changing hands is reported held. */
const MAX_ACQUIRE_ATTEMPTS = 4;

export function databaseFileAdvisoryLockPath(dbPath: string): string {
  return `${dbPath}${DATABASE_FILE_ADVISORY_LOCK_SUFFIX}`;
}

/**
 * Another process holds the database read-write. Raised as the CAUSE of
 * `DuckDbOpenFailedError`; its message deliberately carries DuckDB's
 * `Could not set lock on file … Conflicting lock is held in … (PID <n>)` shape,
 * which is what that error (and its wire reconstruction) classifies.
 */
export class DatabaseFileAdvisoryLockHeldError extends InfraError {
  constructor(
    readonly dbPath: string,
    readonly lockPath: string,
    readonly holderPid: number | undefined,
  ) {
    super({
      code: "INFRA_CODEGRAPH_DATABASE_ADVISORY_LOCK_HELD",
      message: `Could not set lock on file "${dbPath}": Conflicting lock is held in tea-rags advisory lock ${lockPath}${
        holderPid !== undefined ? ` (PID ${holderPid})` : ""
      }`,
      hint:
        "Another tea-rags process has this codegraph database open read-write. Wait for it to idle out " +
        "or stop it; a lock left by a crashed process is reclaimed automatically.",
      httpStatus: 503,
    });
  }
}

/** One acquisition; `release` is idempotent. */
export interface DatabaseFileAdvisoryLockHandle {
  release: () => void;
}

interface HeldDatabaseFileLock {
  holders: number;
  /** This module wrote the record (as opposed to adopting another thread's). */
  wroteRecord: boolean;
}

/** Locks this module holds, by lock path. Per isolate: a worker thread has its own. */
const heldLocks = new Map<string, HeldDatabaseFileLock>();

/**
 * Take the advisory lock on `dbPath`'s read-write open.
 *
 * @throws DatabaseFileAdvisoryLockHeldError when a live process other than this one holds it.
 */
export function acquireDatabaseFileAdvisoryLock(dbPath: string): DatabaseFileAdvisoryLockHandle {
  const lockPath = databaseFileAdvisoryLockPath(dbPath);
  const held = heldLocks.get(lockPath);
  if (held) {
    held.holders++;
    return handleFor(lockPath, held);
  }
  let holderPid: number | undefined;
  for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt++) {
    if (tryCreateLockRecord(lockPath) !== null) return register(lockPath, true);
    const record = readLockRecord(lockPath);
    if (record.kind === "missing") continue;
    if (record.kind === "pid" && record.pid === process.pid) return register(lockPath, false);
    if (record.kind === "pid" && isPidAlive(record.pid)) {
      holderPid = record.pid;
      break;
    }
    holderPid = record.kind === "pid" ? record.pid : undefined;
    if (!reclaimLockRecord(lockPath, record)) break;
  }
  throw new DatabaseFileAdvisoryLockHeldError(dbPath, lockPath, holderPid);
}

function register(lockPath: string, wroteRecord: boolean): DatabaseFileAdvisoryLockHandle {
  const held: HeldDatabaseFileLock = { holders: 1, wroteRecord };
  heldLocks.set(lockPath, held);
  return handleFor(lockPath, held);
}

function handleFor(lockPath: string, held: HeldDatabaseFileLock): DatabaseFileAdvisoryLockHandle {
  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      if (--held.holders > 0) return;
      if (heldLocks.get(lockPath) === held) heldLocks.delete(lockPath);
      if (!held.wroteRecord) return;
      const record = readLockRecord(lockPath);
      // Never remove a record another process wrote since.
      if (record.kind === "pid" && record.pid === process.pid) removeLockRecord(lockPath);
    },
  };
}
