import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LlamaServerPoolLockTimeoutError } from "../../../../../src/core/adapters/llama-server/pools/errors.js";
import {
  withLlamaServerPoolLock,
  type LlamaServerPoolLockDeps,
} from "../../../../../src/core/adapters/llama-server/pools/pool-lock.js";

const MODEL = "nomic-ai/CodeRankEmbed";
const OWN_PID = 4242;
const HOLDER_PID = 777;

describe("withLlamaServerPoolLock", () => {
  let dataDir: string;
  let lockPath: string;

  function plantLock(pid: number): void {
    mkdirSync(join(dataDir, "llama-server", "locks"), { recursive: true });
    writeFileSync(lockPath, String(pid), "utf8");
  }

  function deps(overrides: Partial<LlamaServerPoolLockDeps> = {}): LlamaServerPoolLockDeps {
    return {
      pid: OWN_PID,
      isAlive: () => true,
      now: () => 0,
      sleep: async () => {},
      ...overrides,
    };
  }

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "pool-lock-"));
    lockPath = join(dataDir, "llama-server", "locks", "nomic-ai_CodeRankEmbed.lock");
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("runs the body under a lock file holding our pid, then removes it", async () => {
    const result = await withLlamaServerPoolLock(dataDir, MODEL, deps(), { timeoutMs: 1000 }, async () => {
      expect(readFileSync(lockPath, "utf8")).toBe(String(OWN_PID));
      return "done";
    });

    expect(result).toBe("done");
    expect(existsSync(lockPath)).toBe(false);
  });

  it("removes the lock file and rethrows when the body throws", async () => {
    const failure = new Error("body failed");

    await expect(
      withLlamaServerPoolLock(dataDir, MODEL, deps(), { timeoutMs: 1000 }, async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(existsSync(lockPath)).toBe(false);
  });

  it("waits for a live holder and runs once it releases the lock", async () => {
    plantLock(HOLDER_PID);
    let clock = 0;
    const sleep = vi.fn(async (ms: number) => {
      clock += ms;
      if (sleep.mock.calls.length === 2) unlinkSync(lockPath);
    });
    const body = vi.fn(async () => readFileSync(lockPath, "utf8"));

    const holder = await withLlamaServerPoolLock(
      dataDir,
      MODEL,
      deps({ isAlive: (pid) => pid === HOLDER_PID, now: () => clock, sleep }),
      { timeoutMs: 10_000, pollMs: 100 },
      body,
    );

    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(100);
    expect(body).toHaveBeenCalledTimes(1);
    expect(holder).toBe(String(OWN_PID));
    expect(existsSync(lockPath)).toBe(false);
  });

  it("polls every 250 ms when no pollMs is given", async () => {
    plantLock(HOLDER_PID);
    const sleep = vi.fn(async () => {
      unlinkSync(lockPath);
    });

    await withLlamaServerPoolLock(dataDir, MODEL, deps({ sleep }), { timeoutMs: 10_000 }, async () => {});

    expect(sleep).toHaveBeenCalledWith(250);
  });

  it("takes over a lock whose holder is dead without waiting", async () => {
    plantLock(HOLDER_PID);
    const sleep = vi.fn(async () => {});
    const body = vi.fn(async () => readFileSync(lockPath, "utf8"));

    const holder = await withLlamaServerPoolLock(
      dataDir,
      MODEL,
      deps({ isAlive: () => false, sleep }),
      { timeoutMs: 1000 },
      body,
    );

    expect(sleep).not.toHaveBeenCalled();
    expect(holder).toBe(String(OWN_PID));
    expect(existsSync(lockPath)).toBe(false);
  });

  it("throws LlamaServerPoolLockTimeoutError past timeoutMs and leaves the holder's lock alone", async () => {
    plantLock(HOLDER_PID);
    let clock = 0;
    const body = vi.fn(async () => {});

    const attempt = withLlamaServerPoolLock(
      dataDir,
      MODEL,
      deps({
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
      }),
      { timeoutMs: 1000, pollMs: 300 },
      body,
    );

    await expect(attempt).rejects.toBeInstanceOf(LlamaServerPoolLockTimeoutError);
    await expect(attempt).rejects.toThrow(/nomic-ai\/CodeRankEmbed.*777.*1000/);
    expect(body).not.toHaveBeenCalled();
    expect(readFileSync(lockPath, "utf8")).toBe(String(HOLDER_PID));
  });

  it("does not block a lock on another model", async () => {
    plantLock(HOLDER_PID);
    const sleep = vi.fn(async () => {});

    const result = await withLlamaServerPoolLock(
      dataDir,
      "jinaai/jina-embeddings-v2-base-code",
      deps({ sleep }),
      { timeoutMs: 1000 },
      async () => "other",
    );

    expect(result).toBe("other");
    expect(sleep).not.toHaveBeenCalled();
    expect(readFileSync(lockPath, "utf8")).toBe(String(HOLDER_PID));
  });
});
