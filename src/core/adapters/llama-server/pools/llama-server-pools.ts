// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

/**
 * Managed llama-server pools: one catalog model served by N detached
 * llama-server processes on random loopback ports, recorded in `pools.json` so
 * any later process can report, stop or restart them. Every side effect —
 * spawn, HTTP, signals, port probes, clock — is injected.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

import { ConfigValueInvalidError } from "../../../primitives/errors/index.js";
import { EmbeddingModelNotPublishedError } from "../../embeddings/errors.js";
import { servedModelMatches } from "../../embeddings/llama-server/provider.js";
import { EMBEDDING_MODEL_CATALOG, type EmbeddingModelCatalogEntry } from "../../embeddings/model-catalog.js";
import { LlamaServerPoolDimensionsMismatchError, LlamaServerPoolStartError } from "./errors.js";
import {
  llamaServerPoolsDir,
  readLlamaServerPoolRecords,
  writeLlamaServerPoolRecords,
  type LlamaServerPoolRecord,
} from "./pool-registry.js";
import { pickFreePorts } from "./ports.js";

const LOOPBACK_HOST = "127.0.0.1";
const DEFAULT_HEALTH_TIMEOUT_MS = 120_000;
const HEALTH_POLL_INTERVAL_MS = 250;
const PROBE_REQUEST_TIMEOUT_MS = 2_000;
/** The first embedding also loads the weights onto the device, so it gets far longer than a status probe. */
const EMBEDDING_PROBE_TIMEOUT_MS = 30_000;
const DIMENSION_PROBE_TEXT = "dimension probe";
/** How long an upgrade restart waits for a stopped instance to release its port. */
const PORT_RELEASE_TIMEOUT_MS = 10_000;
const PORT_RELEASE_POLL_MS = 100;

export interface LlamaServerPoolsDeps {
  /** tea-rags data dir: GGUFs under `models/`, the registry and logs under `llama-server/`. */
  dataDir: string;
  /** The llama-server binary path; null when none is installed. */
  resolveBinary: () => string | null;
  /** Start a DETACHED process writing stdout+stderr to `logPath`; it must outlive the caller. */
  spawn: (binary: string, args: string[], logPath: string) => { pid: number };
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  kill: (pid: number) => void;
  isAlive: (pid: number) => boolean;
  isPortFree: (port: number) => Promise<boolean>;
  /** [0, 1) — drives port choice. */
  random: () => number;
  /** Epoch milliseconds. */
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Models a pool may serve; defaults to the shipped catalog. */
  catalog?: readonly EmbeddingModelCatalogEntry[];
  /** How long one instance may take to answer `/health`; default 120 s. */
  healthTimeoutMs?: number;
}

export interface LlamaServerPoolStartOptions {
  /** Catalog id. */
  model: string;
  instances: number;
  /** Parallel slots per instance (`-np`). */
  slots: number;
  gpuLayers: number;
  flashAttention: boolean;
  /** Bind these ports instead of picking random ones — restarting a recorded pool keeps its endpoints. */
  ports?: number[];
  /** Provisioned weights; when set, start skips the catalog lookup and serves `path` with `-c = slots × window`. */
  /**
   * `dimensions`: the width the served embeddings must have; a mismatch stops
   * the pool before it is recorded. Absent = not checked here.
   */
  gguf?: { path: string; window: number; dimensions?: number };
  /** `--sleep-idle-seconds`: unload the weights after this many idle seconds; absent or -1 keeps them loaded. */
  idleSeconds?: number;
}

export interface LlamaServerPoolStatus {
  model: string;
  slots: number;
  instances: { port: number; pid: number; alive: boolean }[];
}

/** Per-instance launch settings a pool starts with unless told otherwise — CLI `start` / `bench` and the dispatcher. */
export const LLAMA_SERVER_POOL_LAUNCH_DEFAULTS = { slots: 4, gpuLayers: 999, flashAttention: true } as const;

/**
 * Launch args shared by every instance of a pool (each adds `--port`): `-c = slots × window`, `-b = -ub = window`;
 * a positive `idleSeconds` appends `--sleep-idle-seconds`, absent or -1 appends nothing.
 */
export function buildPoolLaunchArgs(o: {
  ggufPath: string;
  window: number;
  slots: number;
  gpuLayers: number;
  flashAttention: boolean;
  idleSeconds?: number;
}): string[] {
  const idle = o.idleSeconds !== undefined && o.idleSeconds > 0 ? ["--sleep-idle-seconds", String(o.idleSeconds)] : [];
  return [
    "-m",
    o.ggufPath,
    "--embedding",
    "--host",
    LOOPBACK_HOST,
    "-ngl",
    String(o.gpuLayers),
    "-fa",
    o.flashAttention ? "on" : "off",
    "-np",
    String(o.slots),
    "-c",
    String(o.slots * o.window),
    "-b",
    String(o.window),
    "-ub",
    String(o.window),
    ...idle,
  ];
}

/** The window {@link buildPoolLaunchArgs} was given (its `-b` value); undefined for args it did not produce. */
export function poolLaunchWindowOf(args: readonly string[]): number | undefined {
  const at = args.indexOf("-b");
  const window = at === -1 ? Number.NaN : Number(args[at + 1]);
  return Number.isInteger(window) && window > 0 ? window : undefined;
}

function slotsOf(args: readonly string[]): number {
  const index = args.indexOf("-np");
  return index === -1 ? 1 : Number(args[index + 1]);
}

/** A model id as a file-name stem: every run outside `[A-Za-z0-9._-]` becomes `_`. */
export function logFileSlug(model: string): string {
  return model.replace(/[^A-Za-z0-9._-]+/g, "_");
}

export class LlamaServerPools {
  constructor(private readonly deps: LlamaServerPoolsDeps) {}

  /**
   * Spawn the pool, wait until every instance answers `/health`, check `/props`
   * serves the model, then record it. A model that already has a pool is
   * stopped first. Any failure stops everything this call spawned.
   */
  async start(o: LlamaServerPoolStartOptions): Promise<LlamaServerPoolRecord> {
    if (!Number.isInteger(o.instances) || o.instances < 1) {
      throw new ConfigValueInvalidError("llama-server pool instances", String(o.instances), "an integer ≥ 1");
    }
    if (o.ports !== undefined && o.ports.length !== o.instances) {
      throw new ConfigValueInvalidError("llama-server pool ports", o.ports.join(","), `${o.instances} ports`);
    }
    const weights = o.gguf ?? this.fetchedWeightsOf(o.model);
    const binary = this.deps.resolveBinary();
    if (binary === null) {
      throw new LlamaServerPoolStartError(
        "No llama-server binary found; install one with: tea-rags llama-server install",
        "Run tea-rags llama-server install, or point LLAMA_SERVER_PATH at an existing llama-server",
      );
    }
    await this.stop(o.model);

    const args = buildPoolLaunchArgs({
      ggufPath: weights.path,
      window: weights.window,
      slots: o.slots,
      gpuLayers: o.gpuLayers,
      flashAttention: o.flashAttention,
      idleSeconds: o.idleSeconds,
    });
    const ports =
      o.ports ?? (await pickFreePorts(o.instances, { isFree: this.deps.isPortFree, random: this.deps.random }));
    const instances = await this.launchInstances(o.model, binary, args, ports);
    if (o.gguf?.dimensions !== undefined) {
      await this.verifyServedDimensions(o.model, { path: weights.path, dimensions: o.gguf.dimensions }, instances);
    }

    const record: LlamaServerPoolRecord = {
      model: o.model,
      ggufPath: weights.path,
      binary,
      instances,
      args,
      startedAt: new Date(this.deps.now()).toISOString(),
    };
    await this.recordPool(record);
    return record;
  }

  /**
   * Start a recorded pool again from its record — same binary, launch args and
   * ports — once none of its instances answers (after a reboot). The recorded
   * pids are never signalled: with nothing listening on the ports they may
   * belong to unrelated processes. A port still held makes its instance fail,
   * which stops what this call spawned and throws. `launch` replaces the
   * recorded binary, args and GGUF — an upgrade on the same ports, so the
   * recorded instances whose port is still held are stopped first.
   */
  async restart(
    record: LlamaServerPoolRecord,
    launch?: Pick<LlamaServerPoolRecord, "binary" | "args" | "ggufPath">,
  ): Promise<LlamaServerPoolRecord> {
    if (launch !== undefined) await this.releaseHeldPorts(record.instances);
    const next = launch === undefined ? record : { ...record, ...launch };
    const instances = await this.launchInstances(
      next.model,
      next.binary,
      next.args,
      record.instances.map((instance) => instance.port),
    );
    const restarted: LlamaServerPoolRecord = {
      ...next,
      instances,
      startedAt: new Date(this.deps.now()).toISOString(),
    };
    await this.recordPool(restarted);
    return restarted;
  }

  /**
   * Heal a partially dead pool: start again only the recorded instances on
   * `ports` — same binary, launch args and ports — and keep every other
   * instance running untouched. As in {@link restart}, the dead instances'
   * recorded pids are never signalled. The record keeps its `startedAt` and
   * gets the relaunched pids; a failed launch stops only what this call
   * spawned, leaves the record as it was, and throws.
   */
  async restartInstances(record: LlamaServerPoolRecord, ports: readonly number[]): Promise<LlamaServerPoolRecord> {
    const recordedPorts = new Set(record.instances.map((instance) => instance.port));
    const unknown = ports.filter((port) => !recordedPorts.has(port));
    if (unknown.length > 0) throw new Error(`ports ${unknown.join(",")} are not in the ${record.model} pool record`);
    const relaunched = new Map(
      (await this.launchInstances(record.model, record.binary, record.args, ports)).map((instance) => [
        instance.port,
        instance,
      ]),
    );
    const restarted: LlamaServerPoolRecord = {
      ...record,
      instances: record.instances.map((instance) => relaunched.get(instance.port) ?? instance),
    };
    await this.recordPool(restarted);
    return restarted;
  }

  /** Stop one model's pool, or every pool when `model` is omitted, and drop the records. */
  async stop(model?: string): Promise<void> {
    const records = await readLlamaServerPoolRecords(this.deps.dataDir);
    const stopping = records.filter((r) => model === undefined || r.model === model);
    if (stopping.length === 0) return;
    for (const record of stopping) this.killInstances(record.instances);
    await writeLlamaServerPoolRecords(
      this.deps.dataDir,
      records.filter((r) => !stopping.includes(r)),
    );
  }

  async status(): Promise<LlamaServerPoolStatus[]> {
    const records = await readLlamaServerPoolRecords(this.deps.dataDir);
    return records.map((record) => ({
      model: record.model,
      slots: slotsOf(record.args),
      instances: record.instances.map(({ port, pid }) => ({ port, pid, alive: this.deps.isAlive(pid) })),
    }));
  }

  /** The EMBEDDING_BASE_URL endpoints of a pool. */
  endpointsFor(record: LlamaServerPoolRecord): string[] {
    return record.instances.map((instance) => `http://${LOOPBACK_HOST}:${instance.port}`);
  }

  /** A catalog model's fetched GGUF and its window — what a start without provisioned `gguf` serves. */
  private fetchedWeightsOf(model: string): { path: string; window: number } {
    const entry = this.catalogEntry(model);
    return { path: this.ggufPathOf(entry), window: entry.window };
  }

  private catalogEntry(model: string): EmbeddingModelCatalogEntry {
    const catalog = this.deps.catalog ?? EMBEDDING_MODEL_CATALOG;
    const entry = catalog.find((candidate) => candidate.id === model);
    if (entry === undefined) {
      throw new ConfigValueInvalidError(
        "llama-server pool model",
        model,
        `a catalog model: ${catalog.map((candidate) => candidate.id).join(", ")}`,
      );
    }
    return entry;
  }

  /** The GGUF `fetch-model` writes for a catalog entry; it must already be on disk. */
  private ggufPathOf(entry: EmbeddingModelCatalogEntry): string {
    if (entry.gguf === null) throw new EmbeddingModelNotPublishedError(entry.id);
    const path = join(this.deps.dataDir, "models", entry.gguf.file);
    if (!existsSync(path)) {
      throw new LlamaServerPoolStartError(
        `GGUF for ${entry.id} not found at ${path}; download it with: tea-rags llama-server fetch-model ${entry.id}`,
        `Run tea-rags llama-server fetch-model ${entry.id}, then start the pool again`,
      );
    }
    return path;
  }

  /** Spawn one instance per port and wait until each serves `model`; any failure stops every instance spawned here. */
  private async launchInstances(
    model: string,
    binary: string,
    args: readonly string[],
    ports: readonly number[],
  ): Promise<LlamaServerPoolRecord["instances"]> {
    const instances: LlamaServerPoolRecord["instances"] = [];
    try {
      for (const port of ports) {
        const logPath = join(llamaServerPoolsDir(this.deps.dataDir), "logs", `${logFileSlug(model)}-${port}.log`);
        const { pid } = this.deps.spawn(binary, [...args, "--port", String(port)], logPath);
        instances.push({ pid, port, logPath });
      }
      await Promise.all(instances.map(async (instance) => this.waitUntilServing(instance, model)));
    } catch (error) {
      this.killInstances(instances);
      throw error;
    }
    return instances;
  }

  /** Write `record` into `pools.json`, replacing the pool of the same model. */
  private async recordPool(record: LlamaServerPoolRecord): Promise<void> {
    const others = (await readLlamaServerPoolRecords(this.deps.dataDir)).filter((r) => r.model !== record.model);
    await writeLlamaServerPoolRecords(this.deps.dataDir, [...others, record]);
  }

  /**
   * Stop the recorded instances whose port is still held — a port nobody holds
   * means its pid may be reused by an unrelated process — and wait until those
   * ports are free, at most {@link PORT_RELEASE_TIMEOUT_MS}.
   */
  private async releaseHeldPorts(instances: LlamaServerPoolRecord["instances"]): Promise<void> {
    const held: LlamaServerPoolRecord["instances"] = [];
    for (const instance of instances) {
      if (!(await this.deps.isPortFree(instance.port))) held.push(instance);
    }
    this.killInstances(held);
    const deadline = this.deps.now() + PORT_RELEASE_TIMEOUT_MS;
    for (const { port } of held) {
      while (!(await this.deps.isPortFree(port)) && this.deps.now() < deadline) {
        await this.deps.sleep(PORT_RELEASE_POLL_MS);
      }
    }
  }

  private killInstances(instances: readonly { pid: number }[]): void {
    for (const { pid } of instances) {
      if (this.deps.isAlive(pid)) this.deps.kill(pid);
    }
  }

  /** Poll `/health` until 200, then judge `/props` `model_path` the way the embedding provider does. */
  private async waitUntilServing(
    instance: { pid: number; port: number; logPath: string },
    model: string,
  ): Promise<void> {
    const base = `http://${LOOPBACK_HOST}:${instance.port}`;
    const deadline = this.deps.now() + (this.deps.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS);
    while (!(await this.answersHealth(base))) {
      if (!this.deps.isAlive(instance.pid)) {
        throw new LlamaServerPoolStartError(
          `llama-server on port ${instance.port} exited before it became healthy`,
          `See its log: ${instance.logPath}`,
        );
      }
      if (this.deps.now() >= deadline) {
        throw new LlamaServerPoolStartError(
          `llama-server on port ${instance.port} did not answer /health in time`,
          `See its log: ${instance.logPath}`,
        );
      }
      await this.deps.sleep(HEALTH_POLL_INTERVAL_MS);
    }
    const modelPath = await this.servedModelPath(base);
    if (modelPath !== undefined && !servedModelMatches(model, modelPath)) {
      throw new LlamaServerPoolStartError(
        `llama-server on port ${instance.port} serves ${modelPath}, not ${model}`,
        `Re-fetch the model with: tea-rags llama-server fetch-model ${model}`,
      );
    }
  }

  private async answersHealth(base: string): Promise<boolean> {
    try {
      const response = await this.deps.fetch(`${base}/health`, {
        signal: AbortSignal.timeout(PROBE_REQUEST_TIMEOUT_MS),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  /**
   * Embed one probe text on the first instance and compare the vector width
   * with `weights.dimensions`; a mismatch stops every instance. A probe that
   * cannot be read decides nothing — the embedding provider's model guard
   * judges the vectors later.
   */
  private async verifyServedDimensions(
    model: string,
    weights: { path: string; dimensions: number },
    instances: LlamaServerPoolRecord["instances"],
  ): Promise<void> {
    const served = await this.servedEmbeddingWidth(`http://${LOOPBACK_HOST}:${instances[0].port}`);
    if (served === undefined || served === weights.dimensions) return;
    this.killInstances(instances);
    throw new LlamaServerPoolDimensionsMismatchError(model, { expected: weights.dimensions, served }, weights.path);
  }

  private async servedEmbeddingWidth(base: string): Promise<number | undefined> {
    try {
      const response = await this.deps.fetch(`${base}/v1/embeddings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: [DIMENSION_PROBE_TEXT] }),
        signal: AbortSignal.timeout(EMBEDDING_PROBE_TIMEOUT_MS),
      });
      if (!response.ok) return undefined;
      const body = (await response.json()) as { data?: { embedding?: unknown }[] };
      const embedding = body.data?.[0]?.embedding;
      return Array.isArray(embedding) ? embedding.length : undefined;
    } catch {
      // Refused, timed out or not JSON: the width cannot be read from this probe.
      return undefined;
    }
  }

  private async servedModelPath(base: string): Promise<string | undefined> {
    const response = await this.deps.fetch(`${base}/props`, { signal: AbortSignal.timeout(PROBE_REQUEST_TIMEOUT_MS) });
    if (!response.ok) return undefined;
    const props = (await response.json()) as { model_path?: unknown };
    return typeof props.model_path === "string" ? props.model_path : undefined;
  }
}
