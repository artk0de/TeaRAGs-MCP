/**
 * `withLlamaServerPoolLock` under filesystem faults that are NOT contention: a
 * lock path occupied by something unreadable surfaces the filesystem error
 * instead of being mistaken for a live holder and polled until timeout, and the
 * body never runs.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { withLlamaServerPoolLock } from "../../../../../src/core/adapters/llama-server/pools/pool-lock.js";

describe("withLlamaServerPoolLock — filesystem faults", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "pool-lock-faults-"));
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("a directory squatting on the lock path fails fast with its read error, without polling", async () => {
    mkdirSync(join(dataDir, "llama-server", "locks", "nomic-embed-text.lock"), { recursive: true });
    const sleep = vi.fn(async () => undefined);
    const body = vi.fn(async () => "ran");

    await expect(
      withLlamaServerPoolLock(
        dataDir,
        "nomic-embed-text",
        { pid: process.pid, isAlive: () => true, now: () => 0, sleep },
        { timeoutMs: 60_000 },
        body,
      ),
    ).rejects.toMatchObject({ code: "EISDIR" });

    expect(body).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });
});
