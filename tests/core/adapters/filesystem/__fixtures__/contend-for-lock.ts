/**
 * One contender process: enters the critical section `entries` times, each time
 * dying in it as far as the lock can tell — it leaves the record of a dead pid
 * instead of releasing. So every entry of every contender is a stale takeover.
 *
 * argv: daemon|pool, directory, go file, dead pid, entries.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { withLlamaServerPoolLock } from "../../../../../src/core/adapters/llama-server/pools/pool-lock.js";
import { isPidAlive } from "../../../../../src/core/adapters/process-tree/pid-liveness.js";
import { DaemonLock } from "../../../../../src/core/adapters/qdrant/embedded/daemon-lock.js";

const WAIT_MS = 20_000;
const [kind, dir, goFile, deadPid, entries] = process.argv.slice(2);
const lockPath = kind === "daemon" ? join(dir, "contended.lock") : join(dir, "llama-server", "locks", "contended.lock");

const sleep = async (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function criticalSection(): Promise<void> {
  const inside = join(dir, "inside");
  const counter = join(dir, "counter");
  try {
    mkdirSync(inside);
  } catch {
    appendFileSync(join(dir, "violations"), `${process.pid} entered while another process was inside\n`);
    return;
  }
  const count = Number(readFileSync(counter, "utf8"));
  await sleep(1);
  writeFileSync(counter, String(count + 1));
  rmdirSync(inside);
  writeFileSync(lockPath, deadPid);
}

async function enterOnce(): Promise<void> {
  if (kind === "pool") {
    const deps = { pid: process.pid, isAlive: isPidAlive, now: Date.now, sleep };
    await withLlamaServerPoolLock(dir, "contended", deps, { timeoutMs: WAIT_MS, pollMs: 1 }, criticalSection);
    return;
  }
  // A new instance per entry: the previous one still counts its lock as held.
  if (new DaemonLock().acquireWithin(lockPath, WAIT_MS) === null) throw new Error("the lock was never free");
  await criticalSection();
}

process.stdout.write("ready\n");
while (!existsSync(goFile)) await sleep(1);
for (let entry = 0; entry < Number(entries); entry++) await enterOnce();
