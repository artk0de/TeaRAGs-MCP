/**
 * The record file behind a cross-process lock: it names the holding process, and
 * its existence IS the lock. What a taken lock means is its owner's to decide.
 *
 * Two forms are on disk, and every reader here accepts both: the JSON record of
 * {@link tryCreateLockRecord}, and the bare pid that `DaemonLock` and
 * `withLlamaServerPoolLock` create themselves. Those two keep the bare pid
 * because older builds running beside this one parse nothing else.
 *
 * - **Create** is atomic with its content: a fully written temp file is
 *   hard-linked into place, which fails when the name exists, so no reader ever
 *   sees an empty record.
 * - **Reclaim** judges the lock and removes it under a `<lock>.reclaim` marker
 *   directory, so two reclaimers cannot both delete a file and each believe it
 *   owns the next one. This holds while a live holder's lock is never judged
 *   stale, and while a reclaimer finishes within {@link RECLAIM_MARKER_STALE_MS}.
 * - **A marker older than that** was left by a crashed reclaimer. It is passed by
 *   creating the next one (`<lock>.reclaim.2`, …), never by removing it first:
 *   removal by path cannot tell the old marker from a fresh one with its name.
 */

import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** A reclaim marker this old was left by a reclaimer that died mid-reclaim. */
const RECLAIM_MARKER_STALE_MS = 10_000;

export type LockRecordReading =
  | { kind: "missing" }
  | { kind: "unreadable"; raw: string }
  /** `acquiredAtMs` is NaN when the record carries no parsable time. */
  | { kind: "pid"; raw: string; pid: number; acquiredAtMs: number };

/** Atomically create the record naming this process; its unique content, or null when the name is taken. */
export function tryCreateLockRecord(lockPath: string): string | null {
  const token = randomUUID();
  const raw = `${JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString(), token })}\n`;
  const tempPath = join(dirname(lockPath), `.${basename(lockPath)}.${process.pid}.${token}.tmp`);
  try {
    writeFileSync(tempPath, raw);
    linkSync(tempPath, lockPath);
    return raw;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return null;
    throw err;
  } finally {
    unlinkQuietly(tempPath);
  }
}

export function readLockRecord(lockPath: string): LockRecordReading {
  let raw: string;
  try {
    raw = readFileSync(lockPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
    throw err;
  }
  if (/^\s*[1-9]\d*\s*$/.test(raw)) return { kind: "pid", raw, pid: Number(raw), acquiredAtMs: NaN };
  try {
    const { pid, acquiredAt } = JSON.parse(raw) as { pid?: unknown; acquiredAt?: unknown };
    if (typeof pid === "number" && Number.isInteger(pid) && pid > 0) {
      return { kind: "pid", raw, pid, acquiredAtMs: Date.parse(String(acquiredAt)) };
    }
  } catch {
    // Falls through: a record that does not parse names no holder.
  }
  return { kind: "unreadable", raw };
}

/**
 * Remove the stale record `seen` under the reclaim marker; false when another
 * reclaim is in progress (the lock then counts as held). For records whose
 * content is unique; a bare pid is not, see {@link reclaimAbandonedLock}.
 */
export function reclaimLockRecord(lockPath: string, seen: LockRecordReading): boolean {
  return reclaimAbandonedLock(lockPath, () => {
    const currentRecord = readLockRecord(lockPath);
    return currentRecord.kind !== "missing" && seen.kind !== "missing" && currentRecord.raw === seen.raw;
  });
}

/**
 * Remove the lock file if `isAbandoned` says so under the reclaim marker; false
 * when another reclaim is in progress (the lock then counts as held). The
 * judgement belongs inside: a bare pid reads the same after the lock changed
 * hands, so comparing content with an earlier reading proves nothing.
 */
export function reclaimAbandonedLock(lockPath: string, isAbandoned: () => boolean): boolean {
  const markers = enterReclaim(lockPath);
  if (markers === null) return false;
  try {
    if (isAbandoned()) rmSync(lockPath, { force: true });
    return true;
  } finally {
    // Oldest first: a waiter that saw them all checks the one before its own.
    markers.forEach(rmdirQuietly);
  }
}

export function removeLockRecord(lockPath: string): void {
  unlinkQuietly(lockPath);
}

/**
 * Create the first free marker after any that crashed reclaimers left behind;
 * null when a live reclaimer is inside. Answers the markers to remove on the way
 * out: the leftovers and this process's own, oldest first.
 */
function enterReclaim(lockPath: string): string[] | null {
  const markers: string[] = [];
  for (;;) {
    const marker = `${lockPath}.reclaim${markers.length === 0 ? "" : `.${markers.length + 1}`}`;
    const previousMarker = markers.at(-1);
    if (tryMakeMarker(marker)) {
      if (previousMarker === undefined || isLeftoverMarker(previousMarker)) return [...markers, marker];
      // Another reclaimer passed the leftovers and cleared them meanwhile.
      rmdirQuietly(marker);
      return null;
    }
    if (!isLeftoverMarker(marker)) return null;
    markers.push(marker);
  }
}

function tryMakeMarker(marker: string): boolean {
  try {
    mkdirSync(marker);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
}

function isLeftoverMarker(marker: string): boolean {
  const markerMtimeMs = statSync(marker, { throwIfNoEntry: false })?.mtimeMs;
  return markerMtimeMs !== undefined && Date.now() - markerMtimeMs >= RECLAIM_MARKER_STALE_MS;
}

function unlinkQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
}

function rmdirQuietly(path: string): void {
  try {
    rmdirSync(path);
  } catch {
    // Already gone.
  }
}
