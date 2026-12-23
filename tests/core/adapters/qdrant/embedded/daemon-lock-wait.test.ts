import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DaemonLock } from "../../../../../src/core/adapters/qdrant/embedded/daemon-lock.js";

/** A live process that is not this one, standing in for the current holder. */
const OTHER_LIVE_PID = process.ppid;

describe("DaemonLock#acquireWithin", () => {
  let dir: string;
  let lockPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "lock-wait-"));
    lockPath = join(dir, "daemon.lock");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("takes a free lock at once", () => {
    const lock = new DaemonLock();

    const held = lock.acquireWithin(lockPath, 1000);

    expect(held).not.toBeNull();
    if (held) lock.release(held.fd);
  });

  it("takes the lock once its holder lets go", () => {
    const lock = new DaemonLock();
    writeFileSync(lockPath, String(OTHER_LIVE_PID));
    const attempts = vi.spyOn(lock, "acquire");
    attempts.mockImplementationOnce((path) => {
      unlinkSync(path);
      return null;
    });

    const held = lock.acquireWithin(lockPath, 1000);

    expect(held).not.toBeNull();
    if (held) lock.release(held.fd);
  });

  it("gives up when the holder keeps the lock past the wait", () => {
    writeFileSync(lockPath, String(OTHER_LIVE_PID));
    const startedAt = Date.now();

    expect(new DaemonLock().acquireWithin(lockPath, 60)).toBeNull();
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(60);
  });

  it("does not wait for a lock this instance already holds", () => {
    const lock = new DaemonLock();
    const held = lock.acquire(lockPath);
    const startedAt = Date.now();

    expect(lock.acquireWithin(lockPath, 5000)).toBeNull();
    expect(Date.now() - startedAt).toBeLessThan(2500);
    if (held) lock.release(held.fd);
  });

  it("does not wait where the lock file cannot be created", () => {
    const startedAt = Date.now();

    expect(new DaemonLock().acquireWithin(join(dir, "missing", "daemon.lock"), 5000)).toBeNull();
    expect(Date.now() - startedAt).toBeLessThan(2500);
  });
});
