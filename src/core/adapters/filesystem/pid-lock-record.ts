/**
 * The record file behind a cross-process lock: it names the holding process, and
 * its existence IS the lock. Shared by the codegraph database lock
 * (`adapters/duckdb/database-file-advisory-lock.ts`) and the short exclusive
 * lock (`exclusive-file-lock.ts`); what a taken lock means is theirs to decide.
 *
 * - **Create** is atomic with its content: a fully written temp file is
 *   hard-linked into place, which fails when the name exists, so no reader ever
 *   sees an empty record.
 * - **Reclaim** runs under a `<lock>.reclaim` marker directory and re-reads the
 *   record there, so two reclaimers cannot both delete a record and each believe
 *   it owns the next one. A marker older than {@link RECLAIM_MARKER_STALE_MS}
 *   was left by a crashed reclaimer and is cleared.
 */

import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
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
 * reclaim is in progress (the lock then counts as held).
 */
export function reclaimLockRecord(lockPath: string, seen: LockRecordReading): boolean {
  const marker = `${lockPath}.reclaim`;
  if (!tryMakeMarker(marker)) return false;
  try {
    // Re-read under the marker: only the record judged stale may go.
    const currentRecord = readLockRecord(lockPath);
    if (currentRecord.kind !== "missing" && seen.kind !== "missing" && currentRecord.raw === seen.raw) {
      unlinkQuietly(lockPath);
    }
    return true;
  } finally {
    rmdirQuietly(marker);
  }
}

export function removeLockRecord(lockPath: string): void {
  unlinkQuietly(lockPath);
}

function tryMakeMarker(marker: string): boolean {
  try {
    mkdirSync(marker);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  const markerMtimeMs = statSync(marker, { throwIfNoEntry: false })?.mtimeMs;
  if (markerMtimeMs !== undefined && Date.now() - markerMtimeMs < RECLAIM_MARKER_STALE_MS) return false;
  rmdirQuietly(marker);
  try {
    mkdirSync(marker);
    return true;
  } catch {
    return false;
  }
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
