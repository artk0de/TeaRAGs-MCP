// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

/**
 * Per-model lock around starting a managed llama-server pool, so two tea-rags
 * processes never bench or spawn the same model at once. The lock is a file
 * created exclusively (`wx`) holding the holder's pid; a holder that died
 * leaves a stale file, which the next caller removes and takes over. The content
 * stays a bare pid: an older build running beside this one takes anything else
 * for a live holder and would never clear a dead one.
 */

import { mkdir, open } from "node:fs/promises";
import { dirname, join } from "node:path";

import { readLockRecord, reclaimAbandonedLock, removeLockRecord } from "../../filesystem/pid-lock-record.js";
import { LlamaServerPoolLockTimeoutError } from "./errors.js";
import { logFileSlug } from "./llama-server-pools.js";
import { llamaServerPoolsDir } from "./pool-registry.js";

export interface LlamaServerPoolLockDeps {
  /** Pid written into the lock file while we hold it. */
  pid: number;
  isAlive: (pid: number) => boolean;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const DEFAULT_POLL_MS = 250;

function llamaServerPoolLockPath(dataDir: string, model: string): string {
  return join(llamaServerPoolsDir(dataDir), "locks", `${logFileSlug(model)}.lock`);
}

function isErrno(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException).code === code;
}

/** Create the lock file holding `pid`; `false` when someone else already holds it. */
async function tryCreateLock(path: string, pid: number): Promise<boolean> {
  try {
    const handle = await open(path, "wx");
    try {
      await handle.writeFile(String(pid), "utf8");
    } finally {
      await handle.close();
    }
    return true;
  } catch (error) {
    if (isErrno(error, "EEXIST")) return false;
    throw error;
  }
}

/**
 * The holder's pid; `undefined` when the lock vanished meanwhile. A file whose
 * pid is not written yet reads as `NaN` and counts as a live holder.
 */
function readHolderPid(path: string): number | undefined {
  const record = readLockRecord(path);
  if (record.kind === "missing") return undefined;
  return record.kind === "pid" ? record.pid : NaN;
}

/**
 * Remove the lock only while it still names us. Nothing replaces it between the
 * two steps: a takeover needs our pid dead, and a second caller in this process
 * waits like any other.
 */
function releaseLock(path: string, pid: number): void {
  if (readHolderPid(path) === pid) removeLockRecord(path);
}

/**
 * Run `body` while holding `model`'s pool lock. A dead holder's lock is taken
 * over at once; a live holder, or another process in the middle of a takeover, is
 * polled every `pollMs` until `timeoutMs`, then `LlamaServerPoolLockTimeoutError`.
 * The lock is released whether `body` resolves or throws.
 */
export async function withLlamaServerPoolLock<T>(
  dataDir: string,
  model: string,
  deps: LlamaServerPoolLockDeps,
  o: { timeoutMs: number; pollMs?: number },
  body: () => Promise<T>,
): Promise<T> {
  const path = llamaServerPoolLockPath(dataDir, model);
  await mkdir(dirname(path), { recursive: true });
  const deadline = deps.now() + o.timeoutMs;
  const isAbandoned = (): boolean => {
    const pid = readHolderPid(path);
    return pid !== undefined && !Number.isNaN(pid) && !deps.isAlive(pid);
  };
  while (!(await tryCreateLock(path, deps.pid))) {
    const holderPid = readHolderPid(path);
    if (holderPid === undefined) continue;
    if (isAbandoned() && reclaimAbandonedLock(path, isAbandoned)) continue;
    if (deps.now() >= deadline) throw new LlamaServerPoolLockTimeoutError(model, holderPid, o.timeoutMs);
    await deps.sleep(o.pollMs ?? DEFAULT_POLL_MS);
  }
  try {
    return await body();
  } finally {
    releaseLock(path, deps.pid);
  }
}
