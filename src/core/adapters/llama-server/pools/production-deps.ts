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
import { portAcceptsConnection } from "../../embeddings/utils/port-accepts-connection.js";
import { isPidAlive } from "../../process-tree/pid-liveness.js";
import { resolveLlamaServerBinary } from "../binary.js";
import { detectLlamaServerBackend } from "../install/gpu-backend.js";
import { downloadLlamaServer } from "../install/install.js";
import { LLAMA_CPP_BUILD } from "../install/llama-cpp-assets.js";
import { LlamaServerPoolStartError } from "./errors.js";
import {
  LLAMA_SERVER_POOL_LAUNCH_DEFAULTS,
  LlamaServerPools,
  type LlamaServerPoolsDeps,
} from "./llama-server-pools.js";
import {
  benchPoolThroughput,
  chooseInstanceCount,
  createLlamaServerPoolBenchEmbed,
  defaultPoolBenchMaxInstances,
} from "./pool-bench.js";
import { LlamaServerPoolDispatcher } from "./pool-dispatcher.js";
import {
  LlamaServerPoolProvisioner,
  type LlamaServerPoolProvisionerDeps,
  type LlamaServerPoolProvisionEvent,
} from "./pool-provisioner.js";
import { readLlamaServerPoolRecords } from "./pool-registry.js";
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

/** A pool endpoint that does not accept a TCP connection within this window counts as down. */
const POOL_PORT_PROBE_TIMEOUT_MS = 1000;

/**
 * The dispatcher over the real pools, provisioner, bench and lock. The
 * provisioner reports its phases to the dispatcher's `onProvisionEvent`, so
 * `inFlight` sees them without the provisioner knowing who listens.
 */
export function productionLlamaServerPoolDispatcher(o: {
  dataDir: string;
  env: Record<string, string | undefined>;
  /** Absolute path of `cmd` on PATH, null when absent. */
  which: (cmd: string) => string | null;
  /** LLAMA_SERVER_INSTANCES. */
  instances: number | "auto";
  /** LLAMA_SERVER_IDLE_SECONDS. */
  idleSeconds: number;
  log?: (line: string) => void;
  /** A second sink for the provisioner's phases, beside the dispatcher's own (`tea-rags llama-server ensure` progress). */
  onProvisionEvent?: (e: LlamaServerPoolProvisionEvent) => void;
}): LlamaServerPoolDispatcher {
  const pools = new LlamaServerPools(productionLlamaServerPoolsDeps(o));
  const launch = LLAMA_SERVER_POOL_LAUNCH_DEFAULTS;
  const fetchUrl = async (input: string, init: RequestInit): Promise<Response> => fetch(input, init);
  let dispatcher: LlamaServerPoolDispatcher | undefined = undefined;
  const provisioner = new LlamaServerPoolProvisioner({
    ...productionLlamaServerPoolProvisionerDeps(o),
    onEvent: (e) => {
      dispatcher?.onProvisionEvent(e);
      o.onProvisionEvent?.(e);
    },
    onWarning: (w) =>
      o.log?.(`llama-server provisioning ${w.model}: attempt ${w.attempt}/${w.maxAttempts} failed (${w.cause})`),
  });
  dispatcher = new LlamaServerPoolDispatcher({
    dataDir: o.dataDir,
    pools,
    provisioner,
    readRecords: readLlamaServerPoolRecords,
    portAcceptsConnection: async (url) => portAcceptsConnection(url, POOL_PORT_PROBE_TIMEOUT_MS),
    bench: async ({ model, gguf }) =>
      chooseInstanceCount(
        await benchPoolThroughput(
          { model, maxInstances: defaultPoolBenchMaxInstances(process), ...launch },
          {
            // Every bench pool serves the provisioned weights, not a catalog lookup.
            pools: {
              start: async (opts) => pools.start({ ...opts, gguf }),
              stop: async (m) => pools.stop(m),
              endpointsFor: (record) => pools.endpointsFor(record),
            },
            embed: createLlamaServerPoolBenchEmbed({ fetch: fetchUrl, slots: launch.slots }),
            now: Date.now,
          },
        ),
      ),
    lock: { pid: process.pid, isAlive: isPidAlive, now: Date.now, sleep: sleepMs },
    instances: o.instances,
    idleSeconds: o.idleSeconds,
    launch,
    build: LLAMA_CPP_BUILD,
    log: o.log,
  });
  return dispatcher;
}
