/**
 * The reclaim marker itself (bd tea-rags-mcp-k27er): a reclaimer that dies
 * leaves it behind, and clearing it must not let two later reclaimers in.
 */
import type * as NodeFs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readLockRecord, reclaimAbandonedLock } from "../../../../src/core/adapters/filesystem/pid-lock-record.js";

const hooks = vi.hoisted(() => ({
  afterStat: undefined as (() => void) | undefined,
  /** A process stopped inside its reclaim has not removed its marker yet. */
  keepMarkers: false,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();
  return {
    ...actual,
    statSync: (path: string, options?: NodeFs.StatSyncOptions) => {
      const stat = actual.statSync(path, options);
      const hook = hooks.afterStat;
      hooks.afterStat = undefined;
      hook?.();
      return stat;
    },
    rmdirSync: (path: string) => {
      if (!hooks.keepMarkers) actual.rmdirSync(path);
    },
  };
});

describe("reclaimAbandonedLock", () => {
  let dir: string;
  let lockPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "reclaim-marker-"));
    lockPath = join(dir, "state.lock");
    writeFileSync(lockPath, "777");
  });

  afterEach(() => {
    hooks.afterStat = undefined;
    hooks.keepMarkers = false;
    rmSync(dir, { recursive: true, force: true });
  });

  function leaveMarker(name: string, ageMs: number): void {
    mkdirSync(join(dir, name));
    const at = new Date(Date.now() - ageMs);
    utimesSync(join(dir, name), at, at);
  }

  it("removes a lock judged abandoned under the marker, and keeps one that is not", () => {
    expect(reclaimAbandonedLock(lockPath, () => false)).toBe(true);
    expect(existsSync(lockPath)).toBe(true);
    expect(reclaimAbandonedLock(lockPath, () => true)).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses a second reclaimer while one is inside", () => {
    let nested: boolean | undefined;
    reclaimAbandonedLock(lockPath, () => {
      nested = reclaimAbandonedLock(lockPath, () => true);
      return false;
    });
    expect(nested).toBe(false);
    expect(existsSync(lockPath)).toBe(true);
  });

  it("gets past the marker of a crashed reclaimer and clears it", () => {
    leaveMarker("state.lock.reclaim", 60_000);
    expect(reclaimAbandonedLock(lockPath, () => true)).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("gets past the markers of several crashed reclaimers", () => {
    leaveMarker("state.lock.reclaim", 60_000);
    hooks.keepMarkers = true;
    reclaimAbandonedLock(lockPath, () => false);
    hooks.keepMarkers = false;
    for (const name of readdirSync(dir)) utimesSync(join(dir, name), new Date(0), new Date(0));

    expect(reclaimAbandonedLock(lockPath, () => true)).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("lets one of two waiters past a leftover marker they both saw", () => {
    leaveMarker("state.lock.reclaim", 60_000);
    const entered: string[] = [];
    // The late waiter has seen the old marker; now the other one goes in and stays there.
    hooks.afterStat = () => {
      reclaimAbandonedLock(lockPath, () => {
        entered.push("first");
        hooks.keepMarkers = true;
        return false;
      });
      hooks.keepMarkers = false;
    };

    reclaimAbandonedLock(lockPath, () => {
      entered.push("late");
      return false;
    });

    expect(entered).toEqual(["first"]);
  });

  it("a waiter that saw a leftover marker does not enter once that marker was cleared", () => {
    leaveMarker("state.lock.reclaim", 60_000);
    let lateEntered = false;
    hooks.afterStat = () => {
      reclaimAbandonedLock(lockPath, () => false);
    };

    const late = reclaimAbandonedLock(lockPath, () => {
      lateEntered = true;
      return false;
    });

    expect({ late, lateEntered }).toEqual({ late: false, lateEntered: false });
    expect(readdirSync(dir)).toEqual(["state.lock"]);
  });
});

describe("readLockRecord", () => {
  it("reads a bare pid, the form of the daemon and pool locks, as a pid without a time", () => {
    const dir = mkdtempSync(join(tmpdir(), "bare-pid-"));
    const lockPath = join(dir, "state.lock");
    writeFileSync(lockPath, "4242\n");
    expect(readLockRecord(lockPath)).toEqual({ kind: "pid", raw: "4242\n", pid: 4242, acquiredAtMs: NaN });
    writeFileSync(lockPath, "0");
    expect(readLockRecord(lockPath)).toEqual({ kind: "unreadable", raw: "0" });
    rmSync(dir, { recursive: true, force: true });
  });
});
