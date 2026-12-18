/**
 * The process's managed llama-server pools (spec 2026-12-14 llama-server pool
 * dispatcher, bd tea-rags-mcp-lfs8e.8).
 *
 * ONE `LlamaServerPoolDispatcher` per process: the process provider, every
 * registry-built provider and `doctor` reach the same dispatcher, so an ensure
 * of a model is single-flight across all of them. The dispatcher is built on
 * the first ensure — a process that never embeds through a managed pool never
 * builds one — and the first spec wins (one data dir per process).
 *
 * The runtime also remembers what the last ensure of each model ended in, so
 * `infraHealth` and `prime` can say a download is in flight, retried, or
 * failed, with the typed error's hint. A success forgets both.
 */

import type { EmbeddingPaths } from "../core/adapters/embeddings/factory.js";
import {
  LlamaServerPoolProvisionError,
  productionLlamaServerPoolDispatcher,
  type LlamaServerPoolDispatcher,
  type LlamaServerPoolProvisionWarning,
} from "../core/adapters/llama-server/index.js";
import type { EmbeddingConfig } from "../core/contracts/types/config.js";
import type { LlamaServerPoolHealth } from "../core/contracts/types/llama-server-pool-health.js";
import type { AppConfig } from "./config/index.js";

export type LlamaServerPoolDispatcherPort = Pick<LlamaServerPoolDispatcher, "ensurePool" | "inFlight"> &
  Partial<Pick<LlamaServerPoolDispatcher, "servingEndpoints">>;

/** What the process dispatcher is built over: LLAMA_SERVER_INSTANCES / _IDLE_SECONDS and the data dir. */
export interface LlamaServerPoolDispatcherSpec {
  dataDir: string;
  instances: number | "auto";
  idleSeconds: number;
}

export interface LlamaServerPoolRuntimeDeps {
  /** Called at most once, on the first ensure. `onWarning` is the provisioner's retry sink. */
  buildDispatcher: (
    spec: LlamaServerPoolDispatcherSpec & { onWarning: (w: LlamaServerPoolProvisionWarning) => void },
  ) => LlamaServerPoolDispatcherPort;
  /** Operator-facing line sink. Default: stderr. */
  log?: (line: string) => void;
}

export class LlamaServerPoolRuntime {
  private spec?: LlamaServerPoolDispatcherSpec;
  private ignoredSpecReported = false;
  private built?: LlamaServerPoolDispatcherPort;
  private readonly failures = new Map<string, LlamaServerPoolHealth>();
  private readonly warnings = new Map<string, LlamaServerPoolProvisionWarning>();
  private readonly port: LlamaServerPoolDispatcherPort = {
    ensurePool: async (model) => this.recordedEnsure(model),
    inFlight: (model) => this.built?.inFlight(model),
    // A read: builds the dispatcher (no pool is touched) and records nothing (bd tea-rags-mcp-ay678).
    servingEndpoints: async (model) => (await this.dispatcher().servingEndpoints?.(model)) ?? [],
  };

  constructor(private readonly deps: LlamaServerPoolRuntimeDeps) {}

  /**
   * The process dispatcher. The first spec is the one it is built over; a
   * later, different spec (another project's LLAMA_SERVER_INSTANCES /
   * _IDLE_SECONDS) is not honoured, and the first such caller is told which
   * values are in force (bd tea-rags-mcp-qveqf).
   */
  dispatcherFor(spec: LlamaServerPoolDispatcherSpec): LlamaServerPoolDispatcherPort {
    this.spec ??= spec;
    if (!this.ignoredSpecReported && !sameDispatcherSpec(this.spec, spec)) {
      this.ignoredSpecReported = true;
      const inForce = this.spec;
      this.log(
        `[llama-server] notice: this process's managed pools run with LLAMA_SERVER_INSTANCES=${inForce.instances}, ` +
          `LLAMA_SERVER_IDLE_SECONDS=${inForce.idleSeconds} (data dir ${inForce.dataDir}); ` +
          `a project asking for instances=${spec.instances}, idleSeconds=${spec.idleSeconds} ` +
          `(data dir ${spec.dataDir}) gets them too — restart the server to apply other values`,
      );
    }
    return this.port;
  }

  /** Provisioning state of the model's pool; undefined while it is healthy. */
  readLlamaServerPoolHealth(model: string): LlamaServerPoolHealth | undefined {
    const progress = this.built?.inFlight(model);
    if (progress !== undefined) {
      const warning = this.warnings.get(model);
      const at = `${progress.phase}${progress.percent === undefined ? "" : ` ${progress.percent}%`}`;
      return {
        model,
        state: warning ? "degraded" : "provisioning",
        phase: progress.phase,
        ...(progress.percent === undefined ? {} : { percent: progress.percent }),
        message: warning
          ? `llama-server provisioning ${model}: attempt ${warning.attempt}/${warning.maxAttempts} failed (${warning.cause}), retrying — ${at}`
          : `llama-server pool for ${model}: ${at}`,
      };
    }
    return this.failures.get(model);
  }

  private async recordedEnsure(model: string): ReturnType<LlamaServerPoolDispatcherPort["ensurePool"]> {
    try {
      const result = await this.dispatcher().ensurePool(model);
      this.failures.delete(model);
      this.warnings.delete(model);
      return result;
    } catch (error) {
      this.warnings.delete(model);
      this.failures.set(model, failedPoolHealth(model, error));
      throw error;
    }
  }

  private dispatcher(): LlamaServerPoolDispatcherPort {
    if (this.built) return this.built;
    // dispatcherFor is the only way to reach the port, so a spec is always set here.
    const spec = this.spec as LlamaServerPoolDispatcherSpec;
    this.built = this.deps.buildDispatcher({
      ...spec,
      onWarning: (w) => {
        this.warnings.set(w.model, w);
        this.log(
          `[llama-server] warning: provisioning ${w.model}: attempt ${w.attempt}/${w.maxAttempts} failed (${w.cause})`,
        );
      },
    });
    return this.built;
  }

  private log(line: string): void {
    if (this.deps.log) this.deps.log(line);
    else process.stderr.write(`${line}\n`);
  }
}

function sameDispatcherSpec(a: LlamaServerPoolDispatcherSpec, b: LlamaServerPoolDispatcherSpec): boolean {
  return a.dataDir === b.dataDir && a.instances === b.instances && a.idleSeconds === b.idleSeconds;
}

function failedPoolHealth(model: string, error: unknown): LlamaServerPoolHealth {
  const reason = error instanceof Error ? error.message : String(error);
  const hint = hintOf(error);
  if (error instanceof LlamaServerPoolProvisionError) {
    return {
      model,
      state: "failed",
      failure: error.failure,
      message: `llama-server pool for ${model} failed (${error.failure}): ${reason}`,
      ...(hint === undefined ? {} : { hint }),
    };
  }
  return {
    model,
    state: "failed",
    message: `llama-server pool for ${model} failed: ${reason}`,
    ...(hint === undefined ? {} : { hint }),
  };
}

function hintOf(error: unknown): string | undefined {
  const hint = (error as { hint?: unknown } | null)?.hint;
  return typeof hint === "string" && hint.length > 0 ? hint : undefined;
}

let processRuntime: LlamaServerPoolRuntime | undefined;

/** The one runtime of this process, over the production dispatcher. */
export function processLlamaServerPoolRuntime(): LlamaServerPoolRuntime {
  processRuntime ??= new LlamaServerPoolRuntime({
    buildDispatcher: ({ onWarning, ...spec }) =>
      productionLlamaServerPoolDispatcher({
        ...spec,
        env: process.env,
        which: () => null,
        onWarning,
      }),
  });
  return processRuntime;
}

/**
 * The paths an embedding provider is built with: the process's files plus the
 * shared pool dispatcher, so a managed config never lacks its data dir.
 */
export function embeddingPathsOf(
  appConfig: AppConfig,
  config: EmbeddingConfig,
  runtime: LlamaServerPoolRuntime = processLlamaServerPoolRuntime(),
): EmbeddingPaths {
  const { paths } = appConfig;
  return {
    models: paths.models,
    daemonSocket: paths.daemonSocket,
    daemonPid: paths.daemonPid,
    endpointDownVerdicts: paths.embeddingEndpointHealth,
    dataDir: paths.appData,
    llamaServerDispatcher: runtime.dispatcherFor({
      dataDir: paths.appData,
      instances: config.llamaServerInstances ?? "auto",
      idleSeconds: config.llamaServerIdleSeconds ?? 300,
    }),
  };
}
