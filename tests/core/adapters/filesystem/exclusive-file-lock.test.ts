import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { acquireExclusiveFileLock } from "../../../../src/core/adapters/filesystem/exclusive-file-lock.js";
import { readLockRecord, reclaimLockRecord } from "../../../../src/core/adapters/filesystem/pid-lock-record.js";

const TIMING = { waitMs: 60, maxHoldMs: 10_000 };
/** Alive for the whole test, and not this process. */
const LIVE_FOREIGN_PID = process.ppid;

describe("acquireExclusiveFileLock", () => {
  let dir: string;
  let lockPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "exclusive-lock-"));
    lockPath = join(dir, "state.lock");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function writeRecord(pid: number, ageMs = 0): string {
    const raw = `${JSON.stringify({ pid, acquiredAt: new Date(Date.now() - ageMs).toISOString() })}\n`;
    writeFileSync(lockPath, raw);
    return raw;
  }

  function deadPid(): number {
    return spawnSync(process.execPath, ["-e", ""]).pid;
  }

  it("holds the lock until release and leaves nothing behind", () => {
    const lock = acquireExclusiveFileLock(lockPath, TIMING);
    expect(lock?.isHeld()).toBe(true);
    expect(readLockRecord(lockPath)).toMatchObject({ kind: "pid", pid: process.pid });
    lock?.release();
    expect(lock?.isHeld()).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("is not reentrant: a second acquire in the same process waits, then gives up", () => {
    const lock = acquireExclusiveFileLock(lockPath, TIMING);
    const startedAt = Date.now();
    expect(acquireExclusiveFileLock(lockPath, TIMING)).toBeNull();
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(TIMING.waitMs);
    expect(lock?.isHeld()).toBe(true);
  });

  it("leaves the lock of a live process alone", () => {
    const raw = writeRecord(LIVE_FOREIGN_PID);
    expect(acquireExclusiveFileLock(lockPath, TIMING)).toBeNull();
    expect(readFileSync(lockPath, "utf8")).toBe(raw);
  });

  it("takes over the lock of a dead process", () => {
    writeRecord(deadPid());
    expect(acquireExclusiveFileLock(lockPath, TIMING)?.isHeld()).toBe(true);
  });

  it("takes over a lock older than the longest hold although its pid is alive (reused pid)", () => {
    writeRecord(LIVE_FOREIGN_PID, TIMING.maxHoldMs + 1_000);
    expect(acquireExclusiveFileLock(lockPath, TIMING)?.isHeld()).toBe(true);
  });

  it("takes over a lock file that names nobody", () => {
    writeFileSync(lockPath, "");
    expect(acquireExclusiveFileLock(lockPath, TIMING)?.isHeld()).toBe(true);
  });

  it("does not take over while another waiter is reclaiming", () => {
    const raw = writeRecord(deadPid());
    mkdirSync(`${lockPath}.reclaim`);
    expect(acquireExclusiveFileLock(lockPath, TIMING)).toBeNull();
    expect(readFileSync(lockPath, "utf8")).toBe(raw);
  });

  it("a waiter that judged the old record stale does not delete the fresh lock that replaced it", () => {
    writeRecord(deadPid());
    const seenByLateWaiter = readLockRecord(lockPath);
    const winner = acquireExclusiveFileLock(lockPath, TIMING);

    reclaimLockRecord(lockPath, seenByLateWaiter);

    expect(winner?.isHeld()).toBe(true);
  });

  it("a holder whose lock was taken over sees it, and its release keeps the new lock", () => {
    const lock = acquireExclusiveFileLock(lockPath, TIMING);
    const raw = writeRecord(LIVE_FOREIGN_PID);
    expect(lock?.isHeld()).toBe(false);
    lock?.release();
    expect(readFileSync(lockPath, "utf8")).toBe(raw);
  });

  it("throws when the lock file cannot be created", () => {
    expect(() => acquireExclusiveFileLock(join(dir, "missing", "state.lock"), TIMING)).toThrow(/ENOENT/);
    expect(existsSync(join(dir, "missing"))).toBe(false);
  });
});
