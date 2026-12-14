// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

/**
 * Make a model reference runnable by a managed llama-server pool: the binary
 * (reused when one resolves, else installed from the pinned llama.cpp release)
 * and the model's GGUF. A catalog id downloads its pinned Hugging Face GGUF
 * into `<dataDir>/models/`; any other reference is an Ollama registry
 * reference, downloaded into `<dataDir>/models/gguf/`. Transient network
 * failures are retried with backoff; every other failure is final and typed.
 */

import { join } from "node:path";

import { ConfigValueInvalidError } from "../../../primitives/errors/index.js";
import { EMBEDDING_MODEL_CATALOG, type EmbeddingModelCatalogEntry } from "../../embeddings/model-catalog.js";
import { OllamaRegistryManifestMissingError } from "../../embeddings/ollama-registry/errors.js";
import type { OllamaRegistryGgufSource } from "../../embeddings/ollama-registry/gguf-source.js";
import { NativeAssetDownloadError, NativeAssetIntegrityError } from "../../native-assets/index.js";
import { llamaCppInstallRoot } from "../binary.js";
import type { LlamaServerInstallOptions } from "../install/install.js";
import type { LlamaServerBackend } from "../install/llama-cpp-assets.js";
import { LlamaServerPoolProvisionError, type LlamaServerPoolProvisionFailure } from "./errors.js";

export type LlamaServerPoolProvisionPhase = "installing" | "downloading" | "ready";

export interface LlamaServerPoolProvisionEvent {
  phase: LlamaServerPoolProvisionPhase;
  model: string;
  percent?: number;
}

/** A transient failure that will be retried; `attempt` is the one that just failed. */
export interface LlamaServerPoolProvisionWarning {
  model: string;
  attempt: number;
  maxAttempts: number;
  cause: string;
}

export interface LlamaServerPoolProvisionerDeps {
  dataDir: string;
  platform: NodeJS.Platform;
  arch: string;
  /** An already present llama-server (LLAMA_SERVER_PATH, install root, PATH); null when none. */
  resolveBinary: () => string | null;
  installBinary: (o: LlamaServerInstallOptions) => Promise<string>;
  detectBackend: () => LlamaServerBackend;
  downloadCatalogGguf: (entry: EmbeddingModelCatalogEntry, dir: string) => Promise<string>;
  resolveOllamaGguf: (ref: string) => Promise<OllamaRegistryGgufSource>;
  downloadOllamaGguf: (src: OllamaRegistryGgufSource, dir: string) => Promise<string>;
  /** The GGUF's declared training context length; undefined when the metadata has none. */
  readContextLength: (path: string) => Promise<number | undefined>;
  sleep: (ms: number) => Promise<void>;
  catalog?: readonly EmbeddingModelCatalogEntry[];
  onEvent?: (e: LlamaServerPoolProvisionEvent) => void;
  onWarning?: (w: LlamaServerPoolProvisionWarning) => void;
}

export interface LlamaServerProvisionedModel {
  model: string;
  binary: string;
  backend: LlamaServerBackend;
  gguf: { path: string; window: number };
}

const MAX_ATTEMPTS = 3;
/** Wait before attempt 2, then before attempt 3. */
const RETRY_BACKOFF_MS = [1000, 4000] as const;

const NETWORK_ERRNO_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
]);

/** What a provisioning step fetches; picks the manual command the hint names. */
type LlamaServerProvisionStep = "binary" | "gguf";

/** A provisioning step and the directory it writes into. */
interface LlamaServerProvisionTarget {
  step: LlamaServerProvisionStep;
  dir: string;
}

/** `code` of the error or of any error in its `cause` chain. */
function errnoCodes(error: unknown): string[] {
  const codes: string[] = [];
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    const { code } = e as { code?: unknown };
    if (typeof code === "string") codes.push(code);
  }
  return codes;
}

/** Undefined = not a provisioning failure we know how to describe; the caller rethrows it unchanged. */
function classifyProvisionFailure(
  error: unknown,
  step: LlamaServerProvisionStep,
): LlamaServerPoolProvisionFailure | undefined {
  const codes = errnoCodes(error);
  // Checked first: a full disk mid-transfer surfaces wrapped as an interrupted download.
  if (codes.includes("ENOSPC")) return "disk-full";
  if (error instanceof NativeAssetIntegrityError) return "checksum";
  if (error instanceof OllamaRegistryManifestMissingError) return error.status >= 500 ? "network" : "unknown-model";
  if (error instanceof NativeAssetDownloadError) {
    return error.cause !== undefined || (error.status ?? 0) >= 500 ? "network" : undefined;
  }
  if (step === "binary" && error instanceof ConfigValueInvalidError) return "no-asset";
  if (codes.some((code) => NETWORK_ERRNO_CODES.has(code))) return "network";
  if (error instanceof TypeError && error.message === "fetch failed") return "network";
  return undefined;
}

export class LlamaServerPoolProvisioner {
  private readonly catalog: readonly EmbeddingModelCatalogEntry[];

  constructor(private readonly deps: LlamaServerPoolProvisionerDeps) {
    this.catalog = deps.catalog ?? EMBEDDING_MODEL_CATALOG;
  }

  async provision(model: string): Promise<LlamaServerProvisionedModel> {
    const { binary, backend } = await this.provisionBinary(model);
    const gguf = await this.provisionGguf(model);
    this.deps.onEvent?.({ phase: "ready", model });
    return { model, binary, backend, gguf };
  }

  private async provisionBinary(model: string): Promise<{ binary: string; backend: LlamaServerBackend }> {
    const backend = this.deps.detectBackend();
    const present = this.deps.resolveBinary();
    if (present !== null) return { binary: present, backend };
    this.deps.onEvent?.({ phase: "installing", model });
    const { dataDir, platform, arch } = this.deps;
    const binary = await this.withRetries(model, { step: "binary", dir: llamaCppInstallRoot(dataDir) }, async () =>
      this.deps.installBinary({ dataDir, platform, arch, backend }),
    );
    return { binary, backend };
  }

  /**
   * `downloading` is emitted before the downloader runs; a verified file already
   * on disk is returned by the downloader without network, so the phase may be
   * momentary.
   */
  private async provisionGguf(model: string): Promise<LlamaServerProvisionedModel["gguf"]> {
    const entry = this.catalog.find((candidate) => candidate.id === model);
    if (entry !== undefined) {
      this.deps.onEvent?.({ phase: "downloading", model });
      const dir = join(this.deps.dataDir, "models");
      const path = await this.withRetries(model, { step: "gguf", dir }, async () =>
        this.deps.downloadCatalogGguf(entry, dir),
      );
      return { path, window: entry.window };
    }
    const dir = join(this.deps.dataDir, "models", "gguf");
    const source = await this.withRetries(model, { step: "gguf", dir }, async () => this.deps.resolveOllamaGguf(model));
    this.deps.onEvent?.({ phase: "downloading", model });
    const path = await this.withRetries(model, { step: "gguf", dir }, async () =>
      this.deps.downloadOllamaGguf(source, dir),
    );
    const window = await this.deps.readContextLength(path);
    if (window === undefined) {
      throw new LlamaServerPoolProvisionError(
        model,
        "no-context-length",
        new Error(`${path} declares no context length in its GGUF metadata`),
        this.hintFor(model, { step: "gguf", dir }, "no-context-length"),
      );
    }
    return { path, window };
  }

  private async withRetries<T>(model: string, target: LlamaServerProvisionTarget, op: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await op();
      } catch (error) {
        const failure = classifyProvisionFailure(error, target.step);
        if (failure === undefined) throw error;
        const cause = error as Error;
        if (failure === "network" && attempt < MAX_ATTEMPTS) {
          this.deps.onWarning?.({ model, attempt, maxAttempts: MAX_ATTEMPTS, cause: cause.message });
          await this.deps.sleep(RETRY_BACKOFF_MS[attempt - 1]);
          continue;
        }
        throw new LlamaServerPoolProvisionError(model, failure, cause, this.hintFor(model, target, failure));
      }
    }
  }

  private hintFor(
    model: string,
    { step, dir }: LlamaServerProvisionTarget,
    failure: LlamaServerPoolProvisionFailure,
  ): string {
    const manual = step === "binary" ? "tea-rags llama-server install" : `tea-rags llama-server fetch-model ${model}`;
    switch (failure) {
      case "no-asset":
        return `llama.cpp ships no release binary for ${this.deps.platform}-${this.deps.arch}; set LLAMA_SERVER_PATH to an own llama-server build`;
      case "unknown-model":
        return `No such model; check the reference, or use a catalog id: ${this.catalogIds()}`;
      case "disk-full":
        return `Disk full; free space under ${dir}, then run ${manual}`;
      case "checksum":
        return `The download did not match its pinned sha256 and was deleted; run ${manual} to retry — a repeated mismatch means the upstream asset changed`;
      case "no-context-length":
        return `Pick a catalog model instead (${this.catalogIds()}), or re-fetch it with ${manual}`;
      case "network":
        return `Download failed after ${MAX_ATTEMPTS} attempts; check the network, then run ${manual}`;
    }
  }

  private catalogIds(): string {
    return this.catalog.map((entry) => entry.id).join(", ");
  }
}
