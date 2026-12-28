/**
 * No completed registry flush is overwritten by a stale one (bd
 * tea-rags-mcp-pm2qw): two `index-codebase --name` runs started together both
 * exited 0, and one alias was gone. The stat check alone leaves a window between
 * the second stat and the rename; these tests put a rival process into it.
 */

import { spawn, type ChildProcess } from "node:child_process";
import fs, { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CollectionEntry, RegistryFileV1 } from "../../../../../src/core/contracts/types/registry.js";
import {
  RegistryConcurrencyError,
  RegistryFileCorruptedError,
} from "../../../../../src/core/domains/maintenance/registry/errors.js";
import {
  flushWithCAS,
  loadRegistryFile,
  migrateRegistryFileWithCAS,
  REGISTRY_FILE_NAME,
  saveRegistryFile,
} from "../../../../../src/core/domains/maintenance/registry/registry-file.js";

const WRITER_SCRIPT = join(import.meta.dirname, "__fixtures__", "register-aliases.ts");
const REPO_ROOT = join(import.meta.dirname, "..", "..", "..", "..", "..");
/** How long the window stays open for a rival that is (correctly) kept out. */
const WINDOW_MS = 600;

interface RegistryWriter {
  ready: Promise<void>;
  exitCode: Promise<number | null>;
}

describe("registry writers in different processes", () => {
  let dir: string;
  let registryPath: string;
  let goFile: string;
  const children: ChildProcess[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "registry-writers-"));
    registryPath = join(dir, REGISTRY_FILE_NAME);
    goFile = join(dir, "go");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const child of children.splice(0)) if (child.exitCode === null) child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });

  function startWriter(aliases: string[]): RegistryWriter {
    const child = spawn(process.execPath, ["--import", "tsx", WRITER_SCRIPT, dir, goFile, ...aliases], {
      cwd: REPO_ROOT,
      stdio: ["ignore", "pipe", "inherit"],
    });
    children.push(child);
    const exitCode = new Promise<number | null>((resolve) => child.once("exit", resolve));
    const ready = new Promise<void>((resolve) =>
      child.stdout.once("data", () => {
        resolve();
      }),
    );
    return { ready, exitCode };
  }

  /** Let the waiting rival write between this process's second stat and its rename. */
  function openWindowAfterSecondStat(rivalAlias: string): void {
    const realStat = fs.statSync.bind(fs);
    let registryStats = 0;
    vi.spyOn(fs, "statSync").mockImplementation(((path: string) => {
      const stat = realStat(path);
      if (path === registryPath && ++registryStats === 2) {
        writeFileSync(goFile, "");
        const deadline = Date.now() + WINDOW_MS;
        while (Date.now() < deadline && !readFileSync(registryPath, "utf-8").includes(`"name": "${rivalAlias}"`)) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        }
      }
      return stat;
    }) as typeof fs.statSync);
  }

  function aliasesOnDisk(): Record<string, string | null> {
    const collections = loadRegistryFile(dir)?.collections ?? {};
    return Object.fromEntries(Object.entries(collections).map(([key, entry]) => [key, entry.name]));
  }

  it("a flush does not overwrite a rival's flush that lands after its stability check", async () => {
    saveRegistryFile(dir, { version: 1, collections: {} });
    const rival = startWriter(["rival"]);
    await rival.ready;
    openWindowAfterSecondStat("rival");

    flushWithCAS(dir, new Map([["code_own", registryEntry("code_own", "own")]]));

    expect(await rival.exitCode).toBe(0);
    expect(aliasesOnDisk()).toEqual({ code_own: "own", code_rival: "rival" });
  }, 30_000);

  it("a data migration does not overwrite a rival's flush that lands after its stability check", async () => {
    saveRegistryFile(dir, { version: 1, collections: { code_own: registryEntry("code_own", "own") } });
    const rival = startWriter(["rival"]);
    await rival.ready;
    openWindowAfterSecondStat("rival");

    migrateRegistryFileWithCAS(dir, (disk) => ({ file: { ...disk, revision: 1 } }));

    expect(await rival.exitCode).toBe(0);
    expect(aliasesOnDisk()).toEqual({ code_own: "own", code_rival: "rival" });
  }, 30_000);

  it("every alias survives when processes register different projects at once", async () => {
    const aliasesByWriter = Array.from({ length: 5 }, (_, writer) =>
      Array.from({ length: 5 }, (_unused, project) => `w${writer}p${project}`),
    );
    const writers = aliasesByWriter.map(startWriter);
    await Promise.all(writers.map(async (writer) => writer.ready));
    writeFileSync(goFile, "");

    expect(await Promise.all(writers.map(async (writer) => writer.exitCode))).toEqual(writers.map(() => 0));
    expect(aliasesOnDisk()).toEqual(
      Object.fromEntries(aliasesByWriter.flat().map((alias) => [`code_${alias}`, alias])),
    );
  }, 60_000);

  it("a lock left by a crashed writer is taken over, by one waiter at a time", async () => {
    const crashed = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    await new Promise((resolve) => crashed.once("exit", resolve));
    writeFileSync(
      `${registryPath}.lock`,
      `${JSON.stringify({ pid: crashed.pid, acquiredAt: new Date().toISOString() })}\n`,
    );
    const aliases = ["a", "b", "c", "d"];
    const writers = aliases.map((alias) => startWriter([alias]));
    await Promise.all(writers.map(async (writer) => writer.ready));
    writeFileSync(goFile, "");

    expect(await Promise.all(writers.map(async (writer) => writer.exitCode))).toEqual([0, 0, 0, 0]);
    expect(aliasesOnDisk()).toEqual(Object.fromEntries(aliases.map((alias) => [`code_${alias}`, alias])));
    expect(existsSync(`${registryPath}.lock`)).toBe(false);
  }, 60_000);

  describe("while a live writer keeps the lock", () => {
    beforeEach(() => {
      // The parent of this worker: alive for the whole test, and not this process.
      const record = { pid: process.ppid, acquiredAt: new Date().toISOString() };
      writeFileSync(`${registryPath}.lock`, `${JSON.stringify(record)}\n`);
    });

    it("a flush gives up with RegistryConcurrencyError and writes nothing", () => {
      expect(() => flushWithCAS(dir, new Map([["code_own", registryEntry("code_own", "own")]]))).toThrow(
        RegistryConcurrencyError,
      );
      expect(existsSync(registryPath)).toBe(false);
    });

    it("a healthy registry is still read", () => {
      const file: RegistryFileV1 = { version: 1, collections: {} };
      saveRegistryFile(dir, file);
      expect(loadRegistryFile(dir)).toEqual(file);
    });

    it("a corrupt registry is left in place: the writer may be about to replace it", () => {
      writeFileSync(registryPath, "{ not json");
      expect(() => loadRegistryFile(dir)).toThrow(RegistryConcurrencyError);
      expect(readFileSync(registryPath, "utf-8")).toBe("{ not json");
    });
  });

  it("a writer whose lock was taken over while it was suspended starts again instead of writing", () => {
    saveRegistryFile(dir, { version: 1, collections: {} });
    const realStat = fs.statSync.bind(fs);
    let registryStats = 0;
    vi.spyOn(fs, "statSync").mockImplementation(((path: string) => {
      if (path === registryPath && ++registryStats === 2) {
        const abandoned = { pid: process.ppid, acquiredAt: new Date(0).toISOString() };
        writeFileSync(`${registryPath}.lock`, `${JSON.stringify(abandoned)}\n`);
      }
      return realStat(path);
    }) as typeof fs.statSync);

    flushWithCAS(dir, new Map([["code_own", registryEntry("code_own", "own")]]));

    expect(registryStats).toBe(4);
    expect(aliasesOnDisk()).toEqual({ code_own: "own" });
  });

  it("releases the lock when the flush finds a corrupt registry", () => {
    writeFileSync(registryPath, "{ not json");
    expect(() => flushWithCAS(dir, new Map())).toThrow(RegistryFileCorruptedError);
    expect(existsSync(`${registryPath}.lock`)).toBe(false);
  });
});

function registryEntry(collectionName: string, name: string): CollectionEntry {
  return {
    collectionName,
    path: `/projects/${name}`,
    name,
    embeddingModel: "test-model",
    embeddingDimensions: 8,
    qdrantUrl: "http://localhost:6333",
    teaRagsVersion: "0.0.0",
    indexedAt: "2026-01-01T00:00:00.000Z",
    chunksCount: 1,
  };
}
