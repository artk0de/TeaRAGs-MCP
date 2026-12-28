/**
 * A synchronous cross-process lock for a SHORT critical section: read a shared
 * file, change it, write it back. Waiting blocks the thread, so a caller keeps
 * the section to milliseconds and the wait bounded.
 *
 * Not reentrant: a second acquire in the same process waits like any other.
 *
 * A record is stale when its process is dead, when it does not parse, or when it
 * is older than `maxHoldMs`. The age rule frees a lock whose crashed holder's pid
 * was reused by a live process. It can also take the lock from a holder that was
 * suspended mid-section, so a holder asks `isHeld` right before it publishes.
 */

import { isPidAlive } from "../process-tree/pid-liveness.js";
import {
  readLockRecord,
  reclaimLockRecord,
  removeLockRecord,
  tryCreateLockRecord,
  type LockRecordReading,
} from "./pid-lock-record.js";

/** Pause between attempts of a bounded wait. */
const LOCK_RETRY_INTERVAL_MS = 2;

export interface ExclusiveFileLockHandle {
  /** Whether the lock file still carries this acquisition. */
  isHeld: () => boolean;
  /** Remove the lock file, unless another process has taken the lock over. */
  release: () => void;
}

export interface ExclusiveFileLockTiming {
  /** How long to wait for a live holder. */
  waitMs: number;
  /** A record older than this was left behind; far above any real hold. */
  maxHoldMs: number;
}

/**
 * Take the lock at `lockPath`, waiting up to `waitMs`; null when it is still
 * held then. Filesystem errors (missing or read-only directory) are thrown.
 */
export function acquireExclusiveFileLock(
  lockPath: string,
  { waitMs, maxHoldMs }: ExclusiveFileLockTiming,
): ExclusiveFileLockHandle | null {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const ownRecord = tryCreateLockRecord(lockPath);
    if (ownRecord !== null) return handleFor(lockPath, ownRecord);
    const holder = readLockRecord(lockPath);
    if (isStale(holder, maxHoldMs)) reclaimLockRecord(lockPath, holder);
    if (Date.now() >= deadline) return null;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_RETRY_INTERVAL_MS);
  }
}

function handleFor(lockPath: string, ownRecord: string): ExclusiveFileLockHandle {
  const isHeld = (): boolean => {
    const record = readLockRecord(lockPath);
    return record.kind === "pid" && record.raw === ownRecord;
  };
  return {
    isHeld,
    release: () => {
      if (isHeld()) removeLockRecord(lockPath);
    },
  };
}

function isStale(record: LockRecordReading, maxHoldMs: number): boolean {
  if (record.kind === "missing") return false;
  if (record.kind === "unreadable") return true;
  // Absolute: a record from the future means the clock was set back since.
  return !isPidAlive(record.pid) || Math.abs(Date.now() - record.acquiredAtMs) > maxHoldMs;
}
