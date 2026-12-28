/**
 * Two waiters and one dead holder (bd tea-rags-mcp-k27er): the injected
 * `isAlive` IS the judgement, so a rival takes the lock over from inside it.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LlamaServerPoolLockTimeoutError } from "../../../../../src/core/adapters/llama-server/pools/errors.js";
import { withLlamaServerPoolLock } from "../../../../../src/core/adapters/llama-server/pools/pool-lock.js";

const OWN_PID = 4242;
const RIVAL_PID = 5151;
const DEAD_PID = 777;

describe("withLlamaServerPoolLock — takeover and release ownership", () => {
  let dataDir: string;
  let lockPath: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "pool-lock-takeover-"));
    mkdirSync(join(dataDir, "llama-server", "locks"), { recursive: true });
    lockPath = join(dataDir, "llama-server", "locks", "model.lock");
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("does not take the lock a rival took over between the dead verdict and the removal", async () => {
    writeFileSync(lockPath, String(DEAD_PID));
    let rivalInside = false;
    const isAlive = (pid: number): boolean => {
      if (pid === DEAD_PID && !rivalInside) {
        unlinkSync(lockPath);
        writeFileSync(lockPath, String(RIVAL_PID));
        rivalInside = true;
      }
      return pid !== DEAD_PID;
    };
    const sleep = vi.fn(async () => {
      expect(readFileSync(lockPath, "utf8")).toBe(String(RIVAL_PID));
      unlinkSync(lockPath);
      rivalInside = false;
    });

    const ranWithRivalInside = await withLlamaServerPoolLock(
      dataDir,
      "model",
      { pid: OWN_PID, isAlive, now: () => 0, sleep },
      { timeoutMs: 1000 },
      async () => rivalInside,
    );

    expect(ranWithRivalInside).toBe(false);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("polls, and times out, while another process keeps reclaiming the stale lock", async () => {
    writeFileSync(lockPath, String(DEAD_PID));
    mkdirSync(`${lockPath}.reclaim`);
    let clock = 0;
    const sleep = async (ms: number): Promise<void> => {
      clock += ms;
    };

    await expect(
      withLlamaServerPoolLock(
        dataDir,
        "model",
        { pid: OWN_PID, isAlive: () => false, now: () => clock, sleep },
        { timeoutMs: 1000, pollMs: 300 },
        async () => undefined,
      ),
    ).rejects.toBeInstanceOf(LlamaServerPoolLockTimeoutError);
    expect(readFileSync(lockPath, "utf8")).toBe(String(DEAD_PID));
  });

  it("release keeps the lock of a process that took it over", async () => {
    await withLlamaServerPoolLock(
      dataDir,
      "model",
      { pid: OWN_PID, isAlive: () => true, now: () => 0, sleep: async () => undefined },
      { timeoutMs: 1000 },
      async () => {
        unlinkSync(lockPath);
        writeFileSync(lockPath, String(RIVAL_PID));
      },
    );
    expect(readFileSync(lockPath, "utf8")).toBe(String(RIVAL_PID));
  });

  describe("builds of different versions on one machine", () => {
    const deps = {
      pid: OWN_PID,
      isAlive: (pid: number) => pid !== DEAD_PID,
      now: () => 1,
      sleep: async () => undefined,
    };

    it("keeps the bare-pid lock of a live older build, however old it is", async () => {
      writeFileSync(lockPath, String(RIVAL_PID));
      await expect(
        withLlamaServerPoolLock(dataDir, "model", deps, { timeoutMs: 0 }, async () => undefined),
      ).rejects.toBeInstanceOf(LlamaServerPoolLockTimeoutError);
      expect(readFileSync(lockPath, "utf8")).toBe(String(RIVAL_PID));
    });

    it("takes over the bare-pid lock of a dead older build", async () => {
      writeFileSync(lockPath, String(DEAD_PID));
      expect(await withLlamaServerPoolLock(dataDir, "model", deps, { timeoutMs: 0 }, async () => "ran")).toBe("ran");
      expect(existsSync(lockPath)).toBe(false);
    });

    it("writes a lock an older build can tell live from dead", async () => {
      // The rule of the releases before the guarded takeover: NaN would block them until their timeout.
      const readByOlderBuild = async (): Promise<number> => Number.parseInt(readFileSync(lockPath, "utf8"), 10);
      expect(await withLlamaServerPoolLock(dataDir, "model", deps, { timeoutMs: 0 }, readByOlderBuild)).toBe(OWN_PID);
    });
  });
});
