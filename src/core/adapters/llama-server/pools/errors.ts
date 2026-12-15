// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

import { InfraError } from "../../errors.js";

/** A managed llama-server pool could not be brought up; whatever it had spawned is already stopped. */
export class LlamaServerPoolStartError extends InfraError {
  constructor(message: string, hint: string, cause?: Error) {
    super({ code: "INFRA_LLAMA_SERVER_POOL_START_FAILED", message, hint, cause });
  }
}

/** A bench embed request was refused or answered a non-2xx status; the measurement for that count is void. */
export class LlamaServerPoolBenchError extends InfraError {
  constructor(endpoint: string, detail: string, cause?: Error) {
    super({
      code: "INFRA_LLAMA_SERVER_POOL_BENCH_FAILED",
      message: `llama-server pool bench: ${endpoint} failed an embeddings request (${detail})`,
      hint: "Check the instance log under <data dir>/llama-server/logs, then re-run tea-rags llama-server bench",
      cause,
    });
  }
}

/** `pools.json` is unreadable; refusing it beats forgetting which processes are running. */
export class LlamaServerPoolRegistryCorruptedError extends InfraError {
  constructor(path: string, cause?: Error) {
    super({
      code: "INFRA_LLAMA_SERVER_POOL_REGISTRY_CORRUPTED",
      message: `llama-server pool registry ${path} is not valid JSON`,
      hint: `Stop the llama-server processes it listed by hand, then delete ${path}`,
      cause,
    });
  }
}

/** Another process held the per-model pool lock for longer than we were willing to wait. */
export class LlamaServerPoolLockTimeoutError extends InfraError {
  constructor(model: string, holderPid: number, timeoutMs: number) {
    super({
      code: "INFRA_LLAMA_SERVER_POOL_LOCK_TIMEOUT",
      message: `llama-server pool lock for ${model} is held by pid ${holderPid}; gave up after ${timeoutMs} ms`,
      hint: `Another tea-rags process is starting this pool; retry once it finishes. If pid ${holderPid} is not tea-rags, delete its lock under <data dir>/llama-server/locks`,
    });
  }
}

/** Why a model could not be made runnable: the class decides whether a retry could help and which remedy the hint names. */
export type LlamaServerPoolProvisionFailure =
  | "network"
  | "checksum"
  | "no-asset"
  | "unknown-model"
  | "disk-full"
  | "no-context-length";

/** The llama-server binary or a model's GGUF could not be provisioned; nothing half-downloaded is kept. */
export class LlamaServerPoolProvisionError extends InfraError {
  readonly model: string;
  readonly failure: LlamaServerPoolProvisionFailure;

  constructor(model: string, failure: LlamaServerPoolProvisionFailure, cause: Error, hint: string) {
    super({
      code: "INFRA_LLAMA_SERVER_POOL_PROVISION_FAILED",
      message: `llama-server provisioning for ${model} failed (${failure}): ${cause.message}`,
      hint,
      cause,
    });
    this.model = model;
    this.failure = failure;
  }
}

/** `tea-rags llama-server autostart` has no login-agent mechanism for this platform. */
export class LlamaServerAutostartUnsupportedPlatformError extends InfraError {
  constructor(platform: string) {
    super({
      code: "INFRA_LLAMA_SERVER_AUTOSTART_UNSUPPORTED_PLATFORM",
      message: `llama-server autostart is not supported on ${platform}`,
      hint: "Supported: macOS (launchd), Linux (systemd --user), Windows (Task Scheduler). Run `tea-rags llama-server ensure --all` from your own login script instead",
    });
  }
}

/** A launchctl / systemctl / schtasks step of installing or removing the login agent exited non-zero. */
export class LlamaServerAutostartCommandError extends InfraError {
  constructor(command: string, exitCode: number, hint: string) {
    super({
      code: "INFRA_LLAMA_SERVER_AUTOSTART_COMMAND_FAILED",
      message: `llama-server autostart: \`${command}\` exited with code ${exitCode}`,
      hint,
    });
  }
}

/** A downloaded GGUF is still in use — a recorded pool serves it or a registered project resolves to its model. */
export class LlamaServerModelInUseError extends InfraError {
  readonly reference: string;
  readonly pools: readonly string[];
  readonly projects: readonly string[];

  constructor(reference: string, users: { pools: readonly string[]; projects: readonly string[] }) {
    const holders = [
      ...(users.pools.length > 0 ? [`pool ${users.pools.join(", ")}`] : []),
      ...(users.projects.length > 0 ? [`project ${users.projects.join(", ")}`] : []),
    ];
    const remedies = [
      ...users.pools.map((model) => `tea-rags llama-server stop --model ${model}`),
      ...(users.projects.length > 0
        ? [`switch ${users.projects.join(", ")} to another EMBEDDING_MODEL (tea-rags projects set-env)`]
        : []),
    ];
    super({
      code: "INFRA_LLAMA_SERVER_MODEL_IN_USE",
      message: `llama-server model ${reference} is in use by ${holders.join(" and ")}; its GGUF was not removed`,
      hint: `${remedies.join(", then ")}, then retry tea-rags llama-server models rm ${reference}`,
    });
    this.reference = reference;
    this.pools = users.pools;
    this.projects = users.projects;
  }
}
/** A file handed to `tea-rags llama-server models add` is missing or is not a GGUF; nothing was imported. */
export class LlamaServerLocalGgufInvalidError extends InfraError {
  constructor(path: string, detail: string) {
    super({
      code: "INFRA_LLAMA_SERVER_LOCAL_GGUF_INVALID",
      message: `${path} cannot be imported as a llama-server GGUF: ${detail}`,
      hint: "Pass a GGUF file produced by llama.cpp (convert_hf_to_gguf.py, optionally llama-quantize)",
    });
  }
}

/** `models/local-imports.json` is unreadable; refusing it beats forgetting which GGUFs were imported. */
export class LlamaServerLocalGgufManifestCorruptedError extends InfraError {
  constructor(path: string, cause?: Error) {
    super({
      code: "INFRA_LLAMA_SERVER_LOCAL_GGUF_MANIFEST_CORRUPTED",
      message: `llama-server local GGUF import manifest ${path} is not valid JSON`,
      hint: `Delete ${path}, then re-run tea-rags llama-server models add for each imported model`,
      cause,
    });
  }
}

/** A started pool serves embeddings of another width than its catalog model declares; the pool was stopped. */
export class LlamaServerPoolDimensionsMismatchError extends InfraError {
  readonly model: string;
  readonly expected: number;
  readonly served: number;

  constructor(model: string, dims: { expected: number; served: number }, ggufPath: string) {
    super({
      code: "INFRA_LLAMA_SERVER_POOL_DIMENSIONS_MISMATCH",
      message: `llama-server pool for ${model} serves ${dims.served}-dimensional embeddings from ${ggufPath}, but ${model} has ${dims.expected}; the pool was stopped`,
      hint: `The GGUF is not ${model}: re-import the right file with tea-rags llama-server models add ${model} <file>, or remove it with tea-rags llama-server models rm ${model}`,
    });
    this.model = model;
    this.expected = dims.expected;
    this.served = dims.served;
  }
}

// Declared beside the provider that throws it (a managed provider called
// before its pool is up), so the embeddings adapter needs no edge into pools.
export { LlamaServerPoolProvisioningError } from "../../embeddings/llama-server/errors.js";
