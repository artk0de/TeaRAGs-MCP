import { closeSync, existsSync, fstatSync, openSync, statSync, unlinkSync, writeFileSync } from "node:fs";

import { readLockRecord, reclaimAbandonedLock } from "../../filesystem/pid-lock-record.js";
import { isPidAlive } from "../../process-tree/pid-liveness.js";

/**
 * How long a lock whose holder cannot be identified is honoured before it is
 * treated as abandoned. Every holder writes its pid, so this window only
 * covers locks left by a pre-pid build and the sliver between `open` and the
 * pid `write`. A live holder keeps the lock for the length of one spawn —
 * milliseconds — so a minute is far past any legitimate hold.
 */
export const STALE_LOCK_GRACE_MS = 60_000;

/** Pause between attempts of a bounded wait; a refs update holds the lock for well under this. */
const LOCK_RETRY_INTERVAL_MS = 5;

/**
 * Failed attempts in a row with no lock file present that mean it cannot be
 * created here (read-only or missing directory). An attempt refused because the
 * file existed is not one of them: under contention the file changes hands at
 * every attempt, and is often gone by the time of the look.
 */
const UNCREATABLE_LOCK_ATTEMPTS = 3;

/**
 * Exclusive file lock for daemon lifecycle operations.
 * Uses O_CREAT | O_EXCL (wx) for atomic lock acquisition.
 *
 * The holder's pid is written into the lock file so a lock left behind by a
 * killed process can be told apart from one a live process is holding. Without
 * that distinction a single SIGKILL between `acquire` and `release` strands the
 * file forever, and every later `ensureCodegraphDaemon` takes its "another
 * process is spawning" branch — so nobody spawns the daemon and every codegraph
 * call fails with ENOENT on the socket until the file is removed by hand.
 *
 * The content stays a bare pid: an older build running beside this one parses
 * only that (it would steal any other content after the grace window), and
 * `claimDaemonOwnership` reads the owner's pid from the same file.
 */
export class DaemonLock {
  private readonly activeLocks = new Map<number, string>();
  /** The last failed create met an existing lock file, so the path is creatable. */
  private lastCreateFoundLock = false;

  /**
   * Try to acquire an exclusive lock.
   * Returns { fd } on success, null if held by a live process.
   *
   * A lock whose recorded holder is dead (or which predates the grace window
   * with no readable pid) is abandoned: it is removed and re-created under this
   * process. Two processes may reach that conclusion together, so the removal
   * judges the lock again under a reclaim marker (`reclaimAbandonedLock`). The
   * one that meets the other's marker or loses the re-create gets null, which is
   * the same answer it would have got from a legitimately held lock.
   */
  acquire(lockPath: string): { fd: number } | null {
    const fd = this.tryCreate(lockPath);
    if (fd !== null) return { fd };
    if (!isAbandoned(lockPath)) return null;
    try {
      if (!reclaimAbandonedLock(lockPath, () => isAbandoned(lockPath))) return null;
    } catch {
      return null; // the directory refuses the marker or the removal
    }
    const stolen = this.tryCreate(lockPath);
    return stolen === null ? null : { fd: stolen };
  }

  /**
   * `acquire`, retried for up to `waitMs` while another process holds the lock.
   * Blocks the thread: it serves refs updates, one of which runs in a process
   * exit hook. Null at once when waiting cannot help — this instance holds the
   * lock itself, or the lock file cannot be created.
   */
  acquireWithin(lockPath: string, waitMs: number): { fd: number } | null {
    const deadline = Date.now() + waitMs;
    let absentAttempts = 0;
    for (;;) {
      const lock = this.acquire(lockPath);
      if (lock || [...this.activeLocks.values()].includes(lockPath)) return lock;
      absentAttempts = this.isHeld(lockPath) || this.lastCreateFoundLock ? 0 : absentAttempts + 1;
      if (absentAttempts >= UNCREATABLE_LOCK_ATTEMPTS || Date.now() >= deadline) return null;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOCK_RETRY_INTERVAL_MS);
    }
  }

  /**
   * Atomically create the lock file and stamp it with this process's pid.
   * The pid is what makes a later `acquire` able to tell a live holder from a
   * corpse, so a failure to write it leaves no lock behind at all.
   */
  private tryCreate(lockPath: string): number | null {
    let fd: number;
    try {
      fd = openSync(lockPath, "wx");
    } catch (error) {
      this.lastCreateFoundLock = (error as NodeJS.ErrnoException).code === "EEXIST";
      return null;
    }
    try {
      writeFileSync(fd, String(process.pid), "utf-8");
    } catch {
      closeSync(fd);
      try {
        unlinkSync(lockPath);
      } catch {
        /* ignore */
      }
      return null;
    }
    this.activeLocks.set(fd, lockPath);
    return fd;
  }

  /** Release the lock: remove its file, unless that is another holder's by now, and close fd. */
  release(fd: number): void {
    const lockPath = this.activeLocks.get(fd);
    if (lockPath) {
      try {
        if (isOpenFileAt(lockPath, fd)) unlinkSync(lockPath);
      } catch {
        /* ignore */
      }
      this.activeLocks.delete(fd);
    }
    try {
      closeSync(fd);
    } catch {
      /* ignore */
    }
  }

  /** Check if lock file exists (non-authoritative -- file may be stale). */
  isHeld(lockPath: string): boolean {
    return existsSync(lockPath);
  }
}

/**
 * Whether `path` still names the file open as `fd`. The pid inside cannot tell:
 * several `DaemonLock`s live in one process. The inode can, because it is not
 * reused while the file is open.
 */
function isOpenFileAt(path: string, fd: number): boolean {
  const opened = fstatSync(fd);
  const current = statSync(path);
  return opened.ino === current.ino && opened.dev === current.dev;
}

/**
 * Whether an existing lock file belongs to nobody. Decided from the recorded
 * pid when there is one; otherwise from age, which is the only evidence left.
 * A file that vanished between the failed create and this read is NOT reported
 * abandoned — there is nothing to remove, and the caller's retry would race
 * whoever created it next.
 */
function isAbandoned(lockPath: string): boolean {
  try {
    const record = readLockRecord(lockPath);
    if (record.kind === "missing") return false;
    if (record.kind === "pid") return !isPidAlive(record.pid);
    return Date.now() - statSync(lockPath).mtimeMs > STALE_LOCK_GRACE_MS;
  } catch {
    return false;
  }
}
