// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

/** The real process, network and clock side of {@link LlamaServerPoolsDeps} and {@link LlamaServerPoolProvisionerDeps}. */

import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync } from "node:fs";
import { dirname } from "node:path";
import { promisify } from "node:util";

import { readGgufContextLength } from "../../embeddings/llama-server/gguf-metadata.js";
import { downloadEmbeddingModelGguf } from "../../embeddings/model-catalog.js";
import { downloadVerifiedGguf, resolveOllamaRegistryGguf } from "../../embeddings/ollama-registry/gguf-source.js";
import { isPidAlive } from "../../process-tree/pid-liveness.js";
import { resolveLlamaServerBinary } from "../binary.js";
import { detectLlamaServerBackend } from "../install/gpu-backend.js";
import { downloadLlamaServer } from "../install/install.js";
import { LlamaServerPoolStartError } from "./errors.js";
import type { LlamaServerPoolsDeps } from "./llama-server-pools.js";
import type { LlamaServerPoolProvisionerDeps } from "./pool-provisioner.js";
import { isLoopbackPortFree } from "./ports.js";

/** Start `binary` in its own process group, detached from this process, appending its output to `logPath`. */
function spawnDetachedLlamaServer(binary: string, args: string[], logPath: string): { pid: number } {
  mkdirSync(dirname(logPath), { recursive: true });
  const logFd = openSync(logPath, "a");
  try {
    const child = spawn(binary, args, { detached: true, stdio: ["ignore", logFd, logFd], windowsHide: true });
    // A spawn failure (ENOENT, EACCES) arrives as an async "error" event; the
    // missing pid below reports it, so the event must not crash the process.
    child.on("error", () => {});
    child.unref();
    if (child.pid === undefined) {
      throw new LlamaServerPoolStartError(`Could not start ${binary}`, `Check that ${binary} exists and is executable`);
    }
    return { pid: child.pid };
  } finally {
    closeSync(logFd);
  }
}

export function productionLlamaServerPoolsDeps(o: {
  dataDir: string;
  env: Record<string, string | undefined>;
  /** Absolute path of `cmd` on PATH, null when absent. */
  which: (cmd: string) => string | null;
}): LlamaServerPoolsDeps {
  return {
    dataDir: o.dataDir,
    resolveBinary: () =>
      resolveLlamaServerBinary({
        env: o.env,
        dataDir: o.dataDir,
        which: o.which,
        exists: existsSync,
        listDir: (p) => readdirSync(p),
      }),
    spawn: spawnDetachedLlamaServer,
    fetch: async (input, init) => fetch(input, init),
    kill: (pid) => {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // Already gone between the liveness check and the signal.
      }
    },
    isAlive: isPidAlive,
    isPortFree: isLoopbackPortFree,
    random: Math.random,
    now: Date.now,
    sleep: async (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
  };
}

async function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function productionLlamaServerPoolProvisionerDeps(o: {
  dataDir: string;
  env: Record<string, string | undefined>;
  /** Absolute path of `cmd` on PATH, null when absent. */
  which: (cmd: string) => string | null;
}): LlamaServerPoolProvisionerDeps {
  const network = { fetch: async (input: string, init?: RequestInit) => fetch(input, init) };
  return {
    dataDir: o.dataDir,
    platform: process.platform,
    arch: process.arch,
    resolveBinary: productionLlamaServerPoolsDeps(o).resolveBinary,
    installBinary: async (opts) =>
      downloadLlamaServer(opts, {
        ...network,
        run: async (cmd, args) => {
          // promisify at call time: a module-level `execFile` read breaks every test that
          // partially mocks node:child_process without it.
          await promisify(execFile)(cmd, args);
        },
      }),
    detectBackend: () =>
      detectLlamaServerBackend(process.platform, process.arch, { which: (cmd) => o.which(cmd) !== null }),
    downloadCatalogGguf: async (entry, dir) => downloadEmbeddingModelGguf(entry, dir, network),
    resolveOllamaGguf: async (ref) => resolveOllamaRegistryGguf(ref, { fetch }),
    downloadOllamaGguf: async (src, dir) => downloadVerifiedGguf(src, dir, { fetch }),
    readContextLength: readGgufContextLength,
    sleep: sleepMs,
  };
}
