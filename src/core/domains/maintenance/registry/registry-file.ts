import fs, { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  acquireExclusiveFileLock,
  type ExclusiveFileLockHandle,
} from "../../../adapters/filesystem/exclusive-file-lock.js";
import type {
  CollectionEntry,
  EmbeddingThroughputOptimumWrite,
  RegistryFileV1,
} from "../../../contracts/types/registry.js";
import { REGISTRY_CODEGRAPH_DEFAULT_MIGRATION_REVISION } from "./codegraph-default-migration.js";
import { applyEmbeddingThroughputOptimumWrites, liftEmbeddingThroughputOptima } from "./embedding-throughput-optima.js";
import { RegistryConcurrencyError, RegistryFileCorruptedError, RegistryWriteError } from "./errors.js";
import { applyProjectGroupWrites, readProjectGroupsSection, type ProjectGroupWrite } from "./project-groups.js";

export const REGISTRY_FILE_NAME = "registry.json";
const CURRENT_VERSION = 1 as const;
/**
 * The data revision a registry created from scratch is born at: it holds no
 * legacy data, so no one-time data migration has anything to do on it.
 */
const LATEST_REGISTRY_REVISION = REGISTRY_CODEGRAPH_DEFAULT_MIGRATION_REVISION;
const CAS_MAX_ATTEMPTS = 5;
const CAS_BACKOFF_MS_BASE = 10;
/** `registry.json.lock`: held around every read-merge-write of the registry. */
const REGISTRY_LOCK_SUFFIX = ".lock";
/** One hold takes milliseconds, so this covers a long queue of writers. */
const REGISTRY_LOCK_WAIT_MS = 2_000;
const REGISTRY_LOCK_MAX_HOLD_MS = 10_000;

/**
 * Registered migrations transform an older on-disk shape into the current
 * RegistryFileV1. Empty in this PR — framework only. When a V2 lands, add
 * `1: (raw) => transformV1toV2(raw)` here in the same PR as the schema bump.
 *
 * DATA migrations do not go here: they keep the shape, advance
 * `RegistryFileV1.revision` instead of `version`, and run through
 * `migrateRegistryFileWithCAS`, because they may need values this layer cannot
 * compute (the env-pin cleanup needs the code defaults, injected from
 * bootstrap) and must not race a concurrent writer.
 */
const KNOWN_MIGRATIONS: Record<number, (raw: unknown) => RegistryFileV1> = {};

function filePath(dataDir: string): string {
  return join(dataDir, REGISTRY_FILE_NAME);
}

/**
 * Rename a corrupt registry.json to registry.json.corrupt-<ISO>.bak so the
 * user can recover entries by hand or via `tea-rags doctor --recover-registry`
 * (PR2). Best-effort: if the rename itself fails, log to stderr and re-throw
 * the caller's corruption error — never silently overwrite.
 */
function backupCorruptFile(path: string): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = `${path}.corrupt-${stamp}.bak`;
  try {
    renameSync(path, backupPath);
    process.stderr.write(`[tea-rags] corrupt registry preserved at ${backupPath}\n`);
  } catch (err) {
    process.stderr.write(`[tea-rags] failed to back up corrupt registry: ${(err as Error).message}\n`);
  }
}

type RegistryFileReading =
  | { kind: "missing" }
  | { kind: "current"; file: RegistryFileV1 }
  | { kind: "outdated"; migrated: RegistryFileV1 }
  | { kind: "corrupt"; reason: string };

function readRegistryFile(path: string): RegistryFileReading {
  if (!existsSync(path)) return { kind: "missing" };
  const raw = readFileSync(path, "utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { kind: "corrupt", reason: `JSON parse failed: ${(err as Error).message}` };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { kind: "corrupt", reason: "root is not an object" };
  }
  const obj = parsed as { version?: unknown; collections?: unknown; embeddingThroughputOptima?: unknown };
  if (obj.version === CURRENT_VERSION) {
    if (typeof obj.collections !== "object" || obj.collections === null) {
      return { kind: "corrupt", reason: "collections is not an object" };
    }
    // The optima section is a runtime hint, never worth the whole registry: a
    // malformed one is dropped (and relearnt), not treated as corruption.
    const optima = obj.embeddingThroughputOptima;
    if (optima !== undefined && (typeof optima !== "object" || optima === null || Array.isArray(optima))) {
      const { embeddingThroughputOptima: _malformed, ...rest } = obj;
      return { kind: "current", file: rest as RegistryFileV1 };
    }
    return { kind: "current", file: obj as RegistryFileV1 };
  }
  if (typeof obj.version === "number" && KNOWN_MIGRATIONS[obj.version]) {
    return { kind: "outdated", migrated: KNOWN_MIGRATIONS[obj.version](parsed) };
  }
  return { kind: "corrupt", reason: `unsupported version ${String(obj.version)}` };
}

/**
 * Read the registry. A plain read takes no lock (writers rename a whole file
 * into place); one that has to replace or move the file does.
 */
export function loadRegistryFile(dataDir: string): RegistryFileV1 | null {
  const reading = readRegistryFile(filePath(dataDir));
  if (reading.kind === "missing") return null;
  if (reading.kind === "current") return reading.file;
  return withRegistryLock(dataDir, () => loadRegistryFileLocked(dataDir));
}

/**
 * `loadRegistryFile` for a caller that holds the registry lock. It reads anew:
 * the corrupt file seen before the lock may since have been replaced by another
 * writer, and moving THAT one aside would lose a completed flush.
 */
function loadRegistryFileLocked(dataDir: string): RegistryFileV1 | null {
  const path = filePath(dataDir);
  const reading = readRegistryFile(path);
  switch (reading.kind) {
    case "missing":
      return null;
    case "current":
      return reading.file;
    case "outdated":
      saveRegistryFile(dataDir, reading.migrated);
      return reading.migrated;
    case "corrupt":
      backupCorruptFile(path);
      throw new RegistryFileCorruptedError(path, reading.reason);
  }
}

/**
 * Run `body` as the only registry writer on the machine. Not reentrant: code
 * under the lock reads through `loadRegistryFileLocked`.
 *
 * @throws RegistryConcurrencyError when another writer keeps the lock past the bounded wait.
 * @throws RegistryWriteError when the lock file cannot be created.
 */
function withRegistryLock<T>(dataDir: string, body: (lock: ExclusiveFileLockHandle) => T): T {
  const path = filePath(dataDir);
  let lock: ExclusiveFileLockHandle | null;
  try {
    mkdirSync(dataDir, { recursive: true });
    lock = acquireExclusiveFileLock(`${path}${REGISTRY_LOCK_SUFFIX}`, {
      waitMs: REGISTRY_LOCK_WAIT_MS,
      maxHoldMs: REGISTRY_LOCK_MAX_HOLD_MS,
    });
  } catch (err) {
    throw new RegistryWriteError(path, err);
  }
  if (lock === null) {
    throw new RegistryConcurrencyError(path, `is locked by another writer (waited ${REGISTRY_LOCK_WAIT_MS} ms)`);
  }
  try {
    return body(lock);
  } finally {
    lock.release();
  }
}

/** Replace the registry whole. Merges nothing and takes no lock: a writer that read the file first holds it. */
export function saveRegistryFile(dataDir: string, file: RegistryFileV1): void {
  mkdirSync(dataDir, { recursive: true });
  const path = filePath(dataDir);
  const tmp = `${path}.tmp.${process.pid}`;
  const json = JSON.stringify(file, null, 2);
  try {
    writeFileSync(tmp, json, "utf-8");
    renameSync(tmp, path);
  } catch (err) {
    throw new RegistryWriteError(path, err);
  }
}

/**
 * Per-collection last-writer-wins with a directional bias on the sticky
 * `name` field:
 *
 *   - in-memory non-null wins (explicit user action via setName)
 *   - in-memory null + disk non-null → disk wins (don't erase concurrent rename)
 *
 * All other fields take the in-memory value (the local process is the
 * authoritative source for chunksCount / indexedAt / etc.).
 */
export function mergeRegistryEntries(disk: CollectionEntry, mem: CollectionEntry): CollectionEntry {
  const name = mem.name !== null ? mem.name : disk.name;
  return { ...mem, name };
}

/**
 * Three-way merge of one entry at top-level-field granularity: start from the
 * DISK entry and take only the fields whose in-memory value differs from the
 * entry as this process loaded it. A field present at load and dropped in
 * memory is dropped from the result.
 *
 * Every other field keeps whatever is on disk, so a value another process wrote
 * since we loaded survives our flush instead of being rolled back by our stale
 * cache.
 */
function mergeChangedFields(
  disk: CollectionEntry,
  mem: CollectionEntry,
  loadedEntry: CollectionEntry,
): CollectionEntry {
  const out: Record<string, unknown> = { ...disk };
  const memFields = mem as unknown as Record<string, unknown>;
  const loadedFields = loadedEntry as unknown as Record<string, unknown>;
  for (const key of new Set([...Object.keys(memFields), ...Object.keys(loadedFields)])) {
    if (isDeepStrictEqual(memFields[key], loadedFields[key])) continue;
    if (Object.hasOwn(memFields, key)) {
      out[key] = memFields[key];
    } else {
      delete out[key];
    }
  }
  return out as unknown as CollectionEntry;
}

/**
 * Merge an in-memory delta (Map<collectionName, CollectionEntry>) into the
 * on-disk RegistryFileV1. Disk-only entries are preserved; delta-only
 * entries are inserted.
 *
 * Optional `loadedSnapshot` is the entries as they were when this process
 * loaded the file. With it, an overlapping entry is merged field by field
 * (`mergeChangedFields`) — only what changed since load wins — and an entry
 * unchanged since load that another process deleted is NOT resurrected.
 * Without a snapshot entry the process either created the entry or wrote it
 * whole, so in-memory wins outright through mergeRegistryEntries.
 *
 * Optional `tombstones` carry intentional removes: any collection name in
 * the set is dropped from the merged result even if it is still on disk.
 *
 * The registry-level optima section (bd tea-rags-mcp-auoxk) is the DISK's,
 * with the identities it lacks lifted from the disk entries' legacy per-entry
 * records BEFORE the delta lands — so an entry this flush rewrites without its
 * legacy field loses nothing — and `optimumWrites` applied against it.
 *
 * The project groups section (bd tea-rags-mcp-a9b3) is likewise the DISK's,
 * with `groupWrites` applied against it: a flush carrying no group write never
 * rewrites a group another process landed.
 */
export function mergeRegistryDelta(
  disk: RegistryFileV1 | null,
  delta: Map<string, CollectionEntry>,
  tombstones?: ReadonlySet<string>,
  loadedSnapshot?: ReadonlyMap<string, CollectionEntry>,
  optimumWrites: readonly EmbeddingThroughputOptimumWrite[] = [],
  groupWrites: readonly ProjectGroupWrite[] = [],
): RegistryFileV1 {
  const groups = applyProjectGroupWrites(readProjectGroupsSection(disk?.groups), groupWrites);
  const optima = applyEmbeddingThroughputOptimumWrites(
    liftEmbeddingThroughputOptima(disk?.embeddingThroughputOptima, disk?.collections ?? {}),
    optimumWrites,
  );
  const out: Record<string, CollectionEntry> = {};
  if (disk) {
    for (const [k, v] of Object.entries(disk.collections)) out[k] = v;
  }
  for (const [k, mem] of delta.entries()) {
    const loadedEntry = loadedSnapshot?.get(k);
    const onDisk = out[k];
    if (loadedEntry === undefined) {
      out[k] = onDisk ? mergeRegistryEntries(onDisk, mem) : mem;
    } else if (onDisk !== undefined) {
      out[k] = mergeChangedFields(onDisk, mem, loadedEntry);
    } else if (!isDeepStrictEqual(mem, loadedEntry)) {
      out[k] = mem;
    }
  }
  if (tombstones) {
    for (const k of tombstones) delete out[k];
  }
  // The revision is the DISK's: only a data migration advances it. Stamping the
  // latest revision here would let any flush from an instance that never ran a
  // due migration mark it done without running it.
  const revision = disk ? disk.revision : LATEST_REGISTRY_REVISION;
  return {
    version: CURRENT_VERSION,
    ...(revision !== undefined ? { revision } : {}),
    ...(Object.keys(optima).length > 0 ? { embeddingThroughputOptima: optima } : {}),
    ...(Object.keys(groups).length > 0 ? { groups } : {}),
    collections: out,
  };
}

function sleepSync(ms: number): void {
  // flush() is sync today; this matches the existing API. Busy-wait bounded:
  // max single sleep 80 ms (10 · 2^3), 4 sleeps total before the final
  // attempt → ~150 ms cumulative wait worst case.
  const end = Date.now() + ms;
  while (Date.now() < end) {
    /* spin */
  }
}

function statOrNull(path: string): { ino: number; mtimeMs: number } | null {
  try {
    // Use the default fs namespace so vi.spyOn(fs, "statSync") can intercept
    // in tests (named ESM imports are read-only bindings).
    const s = fs.statSync(path);
    return { ino: Number(s.ino), mtimeMs: s.mtimeMs };
  } catch {
    return null;
  }
}

/**
 * Run read-change-write attempts until one commits, each under the registry
 * lock. The lock excludes every writer that takes it; the stat pair around the
 * read still catches one that does not (an older build), and `isHeld` a lock
 * taken from us while we were suspended. Both retry with exponential backoff,
 * outside the lock.
 *
 * `prepare` returns the file to write and the caller's result, or `write: null`
 * to finish without writing.
 *
 * @throws RegistryConcurrencyError when the lock stays taken or the attempts run out.
 */
function commitRegistryChange<T>(
  dataDir: string,
  prepare: (disk: RegistryFileV1 | null) => { write: RegistryFileV1 | null; result: T },
): T {
  const path = filePath(dataDir);
  for (let attempt = 0; attempt < CAS_MAX_ATTEMPTS; attempt++) {
    const committed = withRegistryLock(dataDir, (lock) => {
      const before = statOrNull(path);
      const { write, result } = prepare(loadRegistryFileLocked(dataDir));
      if (write === null) return { result };
      const after = statOrNull(path);
      const stable =
        (before === null && after === null) ||
        (before !== null && after !== null && before.ino === after.ino && before.mtimeMs === after.mtimeMs);
      if (!stable || !lock.isHeld()) return null;
      saveRegistryFile(dataDir, write);
      return { result };
    });
    if (committed !== null) return committed.result;
    if (attempt < CAS_MAX_ATTEMPTS - 1) {
      sleepSync(CAS_BACKOFF_MS_BASE * 2 ** attempt);
    }
  }
  throw new RegistryConcurrencyError(path, `was modified concurrently across ${CAS_MAX_ATTEMPTS} attempts`);
}

/**
 * Flush an in-memory delta to disk as one exclusive read-merge-write (see
 * `commitRegistryChange`). Closes audit #1.
 *
 * Optional `tombstones` carry intentional remove() requests so the merge
 * can drop those keys instead of resurrecting them from disk.
 *
 * Optional `loadedSnapshot` is the caller's copy of the entries at load time;
 * it turns the per-entry merge into a three-way one (see mergeRegistryDelta).
 * Optional `optimumWrites` land in the registry-level optima section, each
 * reconciled against the value on disk at the attempt that commits — a retry
 * re-reads it, so a concurrent writer's record is never lost.
 * Returns the file that was written, so the caller can refresh that snapshot.
 *
 * @throws RegistryConcurrencyError when the registry stays locked by another
 *   writer, or its file keeps changing under us.
 */
export function flushWithCAS(
  dataDir: string,
  delta: Map<string, CollectionEntry>,
  tombstones?: ReadonlySet<string>,
  loadedSnapshot?: ReadonlyMap<string, CollectionEntry>,
  optimumWrites: readonly EmbeddingThroughputOptimumWrite[] = [],
  groupWrites: readonly ProjectGroupWrite[] = [],
): RegistryFileV1 {
  return commitRegistryChange(dataDir, (disk) => {
    const merged = mergeRegistryDelta(disk, delta, tombstones, loadedSnapshot, optimumWrites, groupWrites);
    return { write: merged, result: merged };
  });
}

/**
 * Apply a one-time DATA migration to the on-disk registry as the same exclusive
 * read-change-write as `flushWithCAS`, writing through `saveRegistryFile`
 * (temp file + rename, so a crash leaves the old file or the new one, never a
 * torn one).
 *
 * `migrate` sees the file as currently on disk and returns the migrated result,
 * or null when it has nothing to do (already migrated — possibly by a
 * concurrent process between attempts). It is re-run on every attempt, so it
 * must be pure. It first runs without the lock: every registry open comes
 * through here, and one with nothing to migrate must neither wait for a writer
 * nor need a writable directory.
 *
 * Returns the file as it now stands (null when there is none) and the outcome
 * that was written, if any.
 *
 * @throws RegistryConcurrencyError when the registry stays locked by another
 *   writer, or its file keeps changing under us.
 */
export function migrateRegistryFileWithCAS<T extends { file: RegistryFileV1 }>(
  dataDir: string,
  migrate: (disk: RegistryFileV1) => T | null,
): { file: RegistryFileV1 | null; applied: T | null } {
  const unlocked = loadRegistryFile(dataDir);
  if (unlocked === null || migrate(unlocked) === null) return { file: unlocked, applied: null };
  return commitRegistryChange<{ file: RegistryFileV1 | null; applied: T | null }>(dataDir, (disk) => {
    const outcome = disk === null ? null : migrate(disk);
    if (outcome === null) return { write: null, result: { file: disk, applied: null } };
    return { write: outcome.file, result: { file: outcome.file, applied: outcome } };
  });
}
