/**
 * The machine Qdrant daemon is shared by many processes, each recording its own
 * ref. A ref written while ANOTHER process is between its read and its write of
 * the refs file must survive (bd tea-rags-mcp-2y9wk): a lost attach lets the
 * idle watcher stop a daemon in use, a lost detach keeps an unused one alive.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { countLiveDaemonRefs } from "../../../../../src/core/adapters/qdrant/embedded/daemon-refs.js";
import { getDaemonPaths, resolveQdrantUrl } from "../../../../../src/core/adapters/qdrant/embedded/daemon.js";
import type * as DownloadModule from "../../../../../src/core/adapters/qdrant/embedded/download.js";
import type { DaemonPaths, QdrantResolution } from "../../../../../src/core/adapters/qdrant/embedded/types.js";

vi.mock("../../../../../src/core/adapters/qdrant/embedded/download.js", async (importOriginal) => ({
  ...(await importOriginal<typeof DownloadModule>()),
  downloadQdrant: vi.fn(async () => {
    throw new Error("an attach must never reach the cold-spawn download");
  }),
  warnIfStaleBinary: vi.fn(),
}));

/** Alive but not ours to signal, so an attach can neither evict nor kill it. */
const DAEMON_PID = 49_711;
const HOLD_MS = 300;

/** Attaches one ref the way a tea-rags process does, pausing inside the critical section. */
const SLOW_ATTACHER = `
  const fs = require("node:fs");
  const [refsFile, lockFile] = process.argv.slice(1);
  const fd = fs.openSync(lockFile, "wx");
  fs.writeFileSync(fd, String(process.pid));
  const holders = fs.readFileSync(refsFile, "utf-8").trim().split("\\n").slice(1);
  process.stdout.write("locked");
  setTimeout(() => {
    holders.push(String(process.ppid));
    fs.writeFileSync(refsFile, [holders.length, ...holders].join("\\n"));
    fs.closeSync(fd);
    fs.unlinkSync(lockFile);
  }, ${String(HOLD_MS)});
`;

describe("Qdrant daemon refs under contention between processes", () => {
  let appDataPath: string;
  let paths: DaemonPaths;

  beforeEach(() => {
    appDataPath = mkdtempSync(join(tmpdir(), "qdrant-contention-"));
    const storagePath = join(appDataPath, "qdrant");
    mkdirSync(storagePath, { recursive: true });
    vi.stubEnv("QDRANT_EMBEDDED_STORAGE_PATH", storagePath);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    paths = getDaemonPaths(storagePath);

    const realKill = process.kill.bind(process);
    vi.spyOn(process, "kill").mockImplementation((pid: number, signal?: string | number) => {
      if (pid === DAEMON_PID) throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
      return realKill(pid, signal);
    });
    writeFileSync(paths.pidFile, String(DAEMON_PID));
    writeFileSync(paths.portFile, "1"); // nothing listens there
    writeFileSync(paths.refsFile, "0");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(appDataPath, { recursive: true, force: true });
  });

  async function startSlowAttacher(): Promise<{ done: Promise<unknown> }> {
    const child: ChildProcess = spawn(process.execPath, ["-e", SLOW_ATTACHER, paths.refsFile, paths.lockFile], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    const done = once(child, "exit");
    await once(child.stdout as NodeJS.ReadableStream, "data");
    return { done };
  }

  function release(resolution: QdrantResolution): void {
    if (resolution.mode === "embedded") resolution.release();
  }

  it("keeps both refs when another process attaches at the same time", async () => {
    const other = await startSlowAttacher();

    const resolution = await resolveQdrantUrl("embedded", appDataPath);
    await other.done;

    expect(countLiveDaemonRefs(paths.refsFile)).toBe(2);
    release(resolution);
  });

  it("drops its ref when another process attaches during the release", async () => {
    const resolution = await resolveQdrantUrl("embedded", appDataPath);
    const other = await startSlowAttacher();

    release(resolution);
    await other.done;

    expect(countLiveDaemonRefs(paths.refsFile)).toBe(1);
  });
});
