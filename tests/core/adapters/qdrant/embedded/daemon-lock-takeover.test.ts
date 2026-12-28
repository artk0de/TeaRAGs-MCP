/**
 * Two waiters and one dead holder (bd tea-rags-mcp-k27er): judging a lock stale
 * and removing it are two steps, and the lock can change hands between them.
 * `process.kill(pid, 0)` IS the judgement, so a rival is run from inside it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DaemonLock } from "../../../../../src/core/adapters/qdrant/embedded/daemon-lock.js";

/** A live process that is not this one. */
const OTHER_LIVE_PID = process.ppid;

describe("DaemonLock — takeover and release ownership", () => {
  let dir: string;
  let lockPath: string;
  let deadPid: number;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lock-takeover-"));
    lockPath = join(dir, "daemon.lock");
    deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Run `rival` once, after the liveness check number `nth` has seen a dead pid but before its caller acts on it. */
  function afterDeadVerdict(nth: number, rival: () => void): void {
    const realKill = process.kill.bind(process);
    let deadVerdicts = 0;
    vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      try {
        return realKill(pid, signal);
      } catch (error) {
        if (++deadVerdicts === nth) rival();
        throw error;
      }
    });
  }

  it.each([1, 2])(
    "two waiters that both saw a dead holder do not both get the lock (rival runs after verdict %i)",
    (nth) => {
      writeFileSync(lockPath, String(deadPid));
      const first = new DaemonLock();
      const second = new DaemonLock();
      let firstHeld: { fd: number } | null = null;
      afterDeadVerdict(nth, () => {
        firstHeld = first.acquire(lockPath);
      });

      const secondHeld = second.acquire(lockPath);

      expect([firstHeld, secondHeld].filter((held) => held !== null)).toHaveLength(1);
      expect(readFileSync(lockPath, "utf8")).toBe(String(process.pid));
      expect(first.acquire(lockPath)).toBeNull();
    },
  );

  it("keeps a lock whose pid was given to a new live holder after the dead verdict", () => {
    writeFileSync(lockPath, String(deadPid));
    let checks = 0;
    vi.spyOn(process, "kill").mockImplementation(() => {
      if (++checks === 1) throw Object.assign(new Error("no such process"), { code: "ESRCH" });
      return true;
    });

    expect(new DaemonLock().acquire(lockPath)).toBeNull();
    expect(readFileSync(lockPath, "utf8")).toBe(String(deadPid));
  });

  it("reports a stale lock as held while another process is reclaiming it", () => {
    writeFileSync(lockPath, String(deadPid));
    mkdirSync(`${lockPath}.reclaim`);

    expect(new DaemonLock().acquire(lockPath)).toBeNull();
    expect(readFileSync(lockPath, "utf8")).toBe(String(deadPid));
  });

  it("keeps waiting while rivals take the lock over at each attempt and the file is gone at each look", () => {
    const lock = new DaemonLock();
    const attempt = lock.acquire.bind(lock);
    let lostAttempts = 0;
    vi.spyOn(lock, "acquire").mockImplementation((path) => {
      if (lostAttempts === 5) return attempt(path);
      lostAttempts++;
      writeFileSync(path, String(OTHER_LIVE_PID));
      const held = attempt(path);
      unlinkSync(path);
      return held;
    });

    expect(lock.acquireWithin(lockPath, 10_000)).not.toBeNull();
  });

  it("leaves nothing beside the lock after a takeover", () => {
    writeFileSync(lockPath, String(deadPid));
    const lock = new DaemonLock();
    const held = lock.acquire(lockPath);
    expect(existsSync(`${lockPath}.reclaim`)).toBe(false);
    if (held) lock.release(held.fd);
    expect(existsSync(lockPath)).toBe(false);
  });

  it("release keeps the lock of a process that took it over", () => {
    const lock = new DaemonLock();
    const held = lock.acquire(lockPath);
    unlinkSync(lockPath);
    writeFileSync(lockPath, String(OTHER_LIVE_PID));

    if (held) lock.release(held.fd);

    expect(readFileSync(lockPath, "utf8")).toBe(String(OTHER_LIVE_PID));
  });

  it("release keeps a later lock of another instance in the same process", () => {
    const former = new DaemonLock();
    const formerHeld = former.acquire(lockPath);
    unlinkSync(lockPath);
    const current = new DaemonLock();
    const currentHeld = current.acquire(lockPath);
    const { ino } = statSync(lockPath);

    if (formerHeld) former.release(formerHeld.fd);

    expect(statSync(lockPath).ino).toBe(ino);
    if (currentHeld) current.release(currentHeld.fd);
    expect(existsSync(lockPath)).toBe(false);
  });

  describe("builds of different versions on one machine", () => {
    it("keeps the bare-pid lock of a live older build", () => {
      writeFileSync(lockPath, String(OTHER_LIVE_PID));
      expect(new DaemonLock().acquire(lockPath)).toBeNull();
      expect(readFileSync(lockPath, "utf8")).toBe(String(OTHER_LIVE_PID));
    });

    it("takes over the bare-pid lock of a dead older build", () => {
      writeFileSync(lockPath, String(deadPid));
      expect(new DaemonLock().acquire(lockPath)).not.toBeNull();
    });

    it("writes a lock an older build reads as held by this live process", () => {
      new DaemonLock().acquire(lockPath);
      // The rule of the releases before the guarded takeover.
      const pidReadByOlderBuild = parseInt(readFileSync(lockPath, "utf-8").trim(), 10);
      expect(pidReadByOlderBuild).toBe(process.pid);
    });

    it("judges a JSON record by its pid, not by its age", () => {
      writeFileSync(lockPath, JSON.stringify({ pid: OTHER_LIVE_PID }));
      expect(new DaemonLock().acquire(lockPath)).toBeNull();
      writeFileSync(lockPath, JSON.stringify({ pid: deadPid }));
      expect(new DaemonLock().acquire(lockPath)).not.toBeNull();
    });
  });
});
