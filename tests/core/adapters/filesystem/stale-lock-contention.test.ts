/**
 * Many processes contend for a lock whose holder is dead, over and over: at most
 * one may hold it at a time, and none may starve (bd tea-rags-mcp-k27er).
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CONTENDER_SCRIPT = join(import.meta.dirname, "__fixtures__", "contend-for-lock.ts");
const REPO_ROOT = join(import.meta.dirname, "..", "..", "..", "..");
const CONTENDERS = 8;
const ENTRIES = 25;

describe("a lock left by a dead process, contended by many processes", () => {
  let dir: string;
  const children: ChildProcess[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "stale-lock-"));
    mkdirSync(join(dir, "llama-server", "locks"), { recursive: true });
    writeFileSync(join(dir, "counter"), "0");
  });

  afterEach(() => {
    for (const child of children.splice(0)) if (child.exitCode === null) child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ["daemon", "contended.lock"],
    ["pool", join("llama-server", "locks", "contended.lock")],
  ])(
    "%s lock: one holder at a time, and every contender gets its turns",
    async (kind, lockFile) => {
      const deadPid = String(spawnSync(process.execPath, ["-e", ""]).pid);
      writeFileSync(join(dir, lockFile), deadPid);
      const goFile = join(dir, "go");
      const contenders = Array.from({ length: CONTENDERS }, () => {
        const child = spawn(
          process.execPath,
          ["--import", "tsx", CONTENDER_SCRIPT, kind, dir, goFile, deadPid, String(ENTRIES)],
          { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "inherit"] },
        );
        children.push(child);
        return {
          ready: new Promise((resolve) => child.stdout.once("data", resolve)),
          exitCode: new Promise((resolve) => child.once("exit", resolve)),
        };
      });
      await Promise.all(contenders.map(async ({ ready }) => ready));
      writeFileSync(goFile, "");
      const exitCodes = await Promise.all(contenders.map(async ({ exitCode }) => exitCode));

      const violations = join(dir, "violations");
      expect(existsSync(violations) ? readFileSync(violations, "utf8").split("\n").filter(Boolean) : []).toEqual([]);
      expect(exitCodes).toEqual(contenders.map(() => 0));
      expect(readFileSync(join(dir, "counter"), "utf8")).toBe(String(CONTENDERS * ENTRIES));
    },
    60_000,
  );
});
