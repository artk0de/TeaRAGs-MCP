// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

/**
 * Bring a model's managed llama-server pool to a running state: reuse a pool
 * that still answers, restart a recorded one that does not (after a reboot),
 * or provision, size and start a new one. Cross-process exclusion is the
 * per-model pool lock; inside one process, concurrent ensures of a model share
 * one promise.
 */

import { pruneUnreferencedLlamaCppBuilds } from "../install/build-currency.js";
import { buildPoolLaunchArgs, poolLaunchWindowOf, type LlamaServerPools } from "./llama-server-pools.js";
import { readCachedPoolInstances, writeCachedPoolInstances } from "./pool-bench-cache.js";
import { withLlamaServerPoolLock, type LlamaServerPoolLockDeps } from "./pool-lock.js";
import type {
  LlamaServerPoolProvisioner,
  LlamaServerPoolProvisionEvent,
  LlamaServerPoolProvisionPhase,
  LlamaServerProvisionedModel,
} from "./pool-provisioner.js";
import type { LlamaServerPoolRecord } from "./pool-registry.js";

/** A cold start is install + download + bench: minutes, not seconds. */
const DEFAULT_LOCK_TIMEOUT_MS = 15 * 60 * 1000;

export interface LlamaServerPoolDispatcherDeps {
  dataDir: string;
  pools: Pick<LlamaServerPools, "start" | "restart" | "endpointsFor">;
  provisioner: Pick<LlamaServerPoolProvisioner, "provision">;
  readRecords: (dataDir: string) => Promise<LlamaServerPoolRecord[]>;
  /** TCP connect only — an HTTP probe would keep a sleeping pool awake. */
  portAcceptsConnection: (url: string) => Promise<boolean>;
  /** Bench the provisioned model and return the instance count to start. */
  bench: (o: { model: string; gguf: { path: string; window: number } }) => Promise<number>;
  lock: LlamaServerPoolLockDeps;
  /** Default 15 min (cold start = download + bench). */
  lockTimeoutMs?: number;
  /** LLAMA_SERVER_INSTANCES. */
  instances: number | "auto";
  /** LLAMA_SERVER_IDLE_SECONDS. */
  idleSeconds: number;
  launch: { slots: number; gpuLayers: number; flashAttention: boolean };
  /** llama.cpp release tag — part of the bench cache key. */
  build: string;
  /**
   * The llama-server a pool should run now, without installing; null while the
   * pinned build still has to be installed. Absent = a recorded pool is never
   * judged stale.
   */
  currentBinary?: () => string | null;
  log?: (line: string) => void;
}

/** `upgraded` = a recorded pool restarted on its ports with the current binary and launch args. */
export type LlamaServerPoolEnsureOutcome = "reused" | "restarted" | "started" | "upgraded";

/** What a stale pool is restarted with. */
type LlamaServerPoolLaunch = Pick<LlamaServerPoolRecord, "binary" | "args" | "ggufPath">;

/** Where an ensure in flight is: probing, the provisioner's phase, benching, or starting the pool. */
export type LlamaServerPoolEnsurePhase = "checking" | LlamaServerPoolProvisionPhase | "benchmarking" | "starting";

export interface LlamaServerPoolEnsureProgress {
  phase: LlamaServerPoolEnsurePhase;
  percent?: number;
}

export interface LlamaServerPoolEnsureResult {
  record: LlamaServerPoolRecord;
  endpoints: string[];
  outcome: LlamaServerPoolEnsureOutcome;
}

export class LlamaServerPoolDispatcher {
  private readonly ensures = new Map<string, Promise<LlamaServerPoolEnsureResult>>();
  private readonly progress = new Map<string, LlamaServerPoolEnsureProgress>();

  constructor(private readonly deps: LlamaServerPoolDispatcherDeps) {}

  /**
   * The provisioner's `onEvent` sink: tracks the phase of a model whose ensure
   * is in flight here; an event for any other model is ignored.
   */
  readonly onProvisionEvent = (e: LlamaServerPoolProvisionEvent): void => {
    if (!this.progress.has(e.model)) return;
    this.progress.set(e.model, e.percent === undefined ? { phase: e.phase } : { phase: e.phase, percent: e.percent });
  };

  /** A running pool for `model`; concurrent calls for one model in this process share one ensure. */
  async ensurePool(model: string): Promise<LlamaServerPoolEnsureResult> {
    const pending = this.ensures.get(model);
    if (pending !== undefined) return pending;
    this.progress.set(model, { phase: "checking" });
    const ensure = this.ensureUnshared(model).finally(() => {
      this.ensures.delete(model);
      this.progress.delete(model);
    });
    this.ensures.set(model, ensure);
    return ensure;
  }

  /** Phase of an ensure in flight in THIS process, for LlamaServerPoolProvisioningError and infraHealth. */
  inFlight(model: string): LlamaServerPoolEnsureProgress | undefined {
    const progress = this.progress.get(model);
    return progress === undefined ? undefined : { ...progress };
  }

  private async ensureUnshared(model: string): Promise<LlamaServerPoolEnsureResult> {
    const { dataDir, lock } = this.deps;
    const serving = await this.servingRecord(model);
    if (serving !== undefined && this.staleLaunchOf(serving) === undefined) return this.settled(serving, "reused");
    return withLlamaServerPoolLock(
      dataDir,
      model,
      lock,
      { timeoutMs: this.deps.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS },
      async () => {
        // Re-read under the lock: whoever held it may have started the pool meanwhile.
        const record = await this.recordOf(model);
        if (record !== undefined) {
          const stale = this.staleLaunchOf(record);
          if (stale !== undefined) return this.upgrade(record, stale);
          if (await this.anyEndpointAccepts(record)) return this.settled(record, "reused");
          const due = await this.dueLaunchOf(record);
          if (due !== undefined) return this.upgrade(record, due);
          this.setPhase(model, "starting");
          return this.settled(await this.deps.pools.restart(record), "restarted");
        }
        const provisioned = await this.deps.provisioner.provision(model);
        const instances = await this.instanceCount(provisioned);
        this.setPhase(model, "starting");
        const started = await this.deps.pools.start({
          model,
          instances,
          gguf: provisioned.gguf,
          idleSeconds: this.deps.idleSeconds,
          ...this.deps.launch,
        });
        if (provisioned.installed === true) await this.pruneBuilds([provisioned.binary, started.binary]);
        return this.settled(started, "started");
      },
    );
  }

  /**
   * The launch a recorded pool should run instead when the current binary is on
   * disk and differs from the recorded one, or the launch args differ from what
   * {@link buildPoolLaunchArgs} builds now; undefined when it is current or
   * cannot be judged without an install.
   */
  private staleLaunchOf(record: LlamaServerPoolRecord): LlamaServerPoolLaunch | undefined {
    const current = this.deps.currentBinary?.() ?? null;
    if (current === null) return undefined;
    const window = poolLaunchWindowOf(record.args);
    const args =
      window === undefined
        ? record.args
        : buildPoolLaunchArgs({
            ggufPath: record.ggufPath,
            window,
            ...this.deps.launch,
            idleSeconds: this.deps.idleSeconds,
          });
    return this.launchIfChanged(record, { binary: current, args, ggufPath: record.ggufPath });
  }

  /**
   * A pool none of whose instances answers, while the pinned build still has to
   * be installed: provision (which installs it) and launch from that. A failed
   * provision leaves the recorded launch in place — the pool restarts as it was.
   */
  private async dueLaunchOf(record: LlamaServerPoolRecord): Promise<LlamaServerPoolLaunch | undefined> {
    if (this.deps.currentBinary?.() !== null) return undefined;
    let provisioned: LlamaServerProvisionedModel;
    try {
      provisioned = await this.deps.provisioner.provision(record.model);
    } catch (error) {
      this.deps.log?.(
        `[llama-server] pool ${record.model}: upgrade skipped (${(error as Error).message}); restarting as recorded`,
      );
      return undefined;
    }
    const args = buildPoolLaunchArgs({
      ggufPath: provisioned.gguf.path,
      window: provisioned.gguf.window,
      ...this.deps.launch,
      idleSeconds: this.deps.idleSeconds,
    });
    return this.launchIfChanged(record, { binary: provisioned.binary, args, ggufPath: provisioned.gguf.path });
  }

  private launchIfChanged(
    record: LlamaServerPoolRecord,
    launch: LlamaServerPoolLaunch,
  ): LlamaServerPoolLaunch | undefined {
    const same =
      launch.binary === record.binary &&
      launch.ggufPath === record.ggufPath &&
      launch.args.length === record.args.length &&
      launch.args.every((arg, i) => arg === record.args[i]);
    return same ? undefined : launch;
  }

  /** Restart a stale pool on its ports with `launch`, then drop the llama.cpp builds no pool runs any more. */
  private async upgrade(
    record: LlamaServerPoolRecord,
    launch: LlamaServerPoolLaunch,
  ): Promise<LlamaServerPoolEnsureResult> {
    this.deps.log?.(
      `[llama-server] pool ${record.model} is stale (binary ${record.binary} → ${launch.binary}); restarting`,
    );
    this.setPhase(record.model, "starting");
    const upgraded = await this.deps.pools.restart(record, launch);
    await this.pruneBuilds([upgraded.binary]);
    return this.settled(upgraded, "upgraded");
  }

  /** Remove the managed builds that neither a pool record nor `inUse` references; a failure is logged, never thrown. */
  private async pruneBuilds(inUse: string[]): Promise<void> {
    try {
      const records = await this.deps.readRecords(this.deps.dataDir);
      const referenced = [...records.map((record) => record.binary), ...inUse];
      for (const dir of await pruneUnreferencedLlamaCppBuilds(this.deps.dataDir, referenced)) {
        this.deps.log?.(`[llama-server] removed unused build ${dir}`);
      }
    } catch (error) {
      this.deps.log?.(`[llama-server] pruning unused builds failed: ${(error as Error).message}`);
    }
  }

  /** The configured count, else the bench cache for this model × backend × build, else a fresh bench (cached). */
  private async instanceCount(provisioned: LlamaServerProvisionedModel): Promise<number> {
    if (this.deps.instances !== "auto") return this.deps.instances;
    const key = { model: provisioned.model, backend: provisioned.backend, build: this.deps.build };
    const cached = await readCachedPoolInstances(this.deps.dataDir, key);
    if (cached !== undefined) return cached;
    this.setPhase(provisioned.model, "benchmarking");
    const chosen = await this.deps.bench({ model: provisioned.model, gguf: provisioned.gguf });
    await writeCachedPoolInstances(this.deps.dataDir, key, chosen);
    return chosen;
  }

  /** The recorded pool for `model` when one of its endpoints accepts a connection. */
  private async servingRecord(model: string): Promise<LlamaServerPoolRecord | undefined> {
    const record = await this.recordOf(model);
    return record !== undefined && (await this.anyEndpointAccepts(record)) ? record : undefined;
  }

  private async recordOf(model: string): Promise<LlamaServerPoolRecord | undefined> {
    return (await this.deps.readRecords(this.deps.dataDir)).find((record) => record.model === model);
  }

  private async anyEndpointAccepts(record: LlamaServerPoolRecord): Promise<boolean> {
    const accepts = await Promise.all(
      this.deps.pools.endpointsFor(record).map(async (url) => this.deps.portAcceptsConnection(url)),
    );
    return accepts.includes(true);
  }

  private setPhase(model: string, phase: LlamaServerPoolEnsurePhase): void {
    this.progress.set(model, { phase });
  }

  private settled(record: LlamaServerPoolRecord, outcome: LlamaServerPoolEnsureOutcome): LlamaServerPoolEnsureResult {
    const endpoints = this.deps.pools.endpointsFor(record);
    this.deps.log?.(`llama-server pool ${record.model}: ${outcome} (${endpoints.length} instances)`);
    return { record, endpoints, outcome };
  }
}
