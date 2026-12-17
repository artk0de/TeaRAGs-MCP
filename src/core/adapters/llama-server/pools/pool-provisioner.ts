// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

/**
 * Make a model reference runnable by a managed llama-server pool: the binary
 * (reused when one resolves, else installed from the pinned llama.cpp release)
 * and the model's GGUF. A local import (`models add`) serves first, with no
 * download; otherwise a catalog id downloads its pinned Hugging Face GGUF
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
import { llamaCppInstallRoot } from "../install/binary.js";
import {
  chooseManagedLlamaServerBuild,
  parseLlamaCppBuild,
  type LlamaServerManagedInstall,
} from "../install/build-currency.js";
import type { LlamaServerInstallOptions } from "../install/install.js";
import { LLAMA_CPP_BUILD, type LlamaServerBackend } from "../install/llama-cpp-assets.js";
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
  /**
   * A user-owned llama-server used as-is (LLAMA_SERVER_PATH); null hands the
   * choice to the managed install under `<dataDir>/llama.cpp/`.
   */
  resolveBinary: () => string | null;
  installBinary: (o: LlamaServerInstallOptions) => Promise<string>;
  /** The managed installs on disk; absent = none, so the pinned build is installed. */
  listManagedInstalls?: () => LlamaServerManagedInstall[];
  /** llama-server on PATH; used only when the pinned build cannot be installed (no asset, network down). */
  pathBinary?: () => string | null;
  /** `<binary> --version` output, null when it cannot be read; checks a user-owned binary against the pin. */
  readVersion?: (binary: string) => Promise<string | null>;
  /** Build-currency notices: a kept newer build, a user-owned build off the pin, a PATH fallback. */
  log?: (line: string) => void;
  detectBackend: () => LlamaServerBackend;
  downloadCatalogGguf: (entry: EmbeddingModelCatalogEntry, dir: string) => Promise<string>;
  resolveOllamaGguf: (ref: string) => Promise<OllamaRegistryGgufSource>;
  downloadOllamaGguf: (src: OllamaRegistryGgufSource, dir: string) => Promise<string>;
  /** The GGUF's declared training context length; undefined when the metadata has none. */
  readContextLength: (path: string) => Promise<number | undefined>;
  /**
   * The GGUF a user imported by hand for `reference` (`tea-rags llama-server
   * models add`) and its window; absent or undefined = no import, so the
   * catalog and then the Ollama registry provide it.
   */
  findLocalImport?: (reference: string) => Promise<{ path: string; window: number } | undefined>;
  /**
   * The GGUF an earlier Ollama registry download left in `dir` for `reference`;
   * absent or undefined = not cached, so the registry manifest is read.
   */
  findCachedOllamaGguf?: (reference: string, dir: string) => Promise<string | undefined>;
  sleep: (ms: number) => Promise<void>;
  catalog?: readonly EmbeddingModelCatalogEntry[];
  onEvent?: (e: LlamaServerPoolProvisionEvent) => void;
  onWarning?: (w: LlamaServerPoolProvisionWarning) => void;
}

export interface LlamaServerProvisionedModel {
  model: string;
  binary: string;
  backend: LlamaServerBackend;
  /** `dimensions`: the catalog width a local import of a catalog id must serve; the pool start checks it. */
  gguf: { path: string; window: number; dimensions?: number };
  /** True when this provision installed the pinned build; older installs may then be pruned. */
  installed?: boolean;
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
  /** Notices already logged by this provisioner — each currency notice is logged once. */
  private readonly logged = new Set<string>();

  constructor(private readonly deps: LlamaServerPoolProvisionerDeps) {
    this.catalog = deps.catalog ?? EMBEDDING_MODEL_CATALOG;
  }

  async provision(model: string): Promise<LlamaServerProvisionedModel> {
    const { binary, backend, installed } = await this.provisionBinary(model);
    const gguf = await this.provisionGguf(model);
    this.deps.onEvent?.({ phase: "ready", model });
    return installed ? { model, binary, backend, gguf, installed } : { model, binary, backend, gguf };
  }

  /** The llama-server a pool should run now, without installing anything; null while the pinned build is due. */
  currentBinary(): string | null {
    const explicit = this.deps.resolveBinary();
    if (explicit !== null) return explicit;
    const managed = this.managedChoice(this.deps.detectBackend());
    return managed.install ? null : managed.binary;
  }

  /** The pinned install, else an installed newer build, else the pin marked for install. */
  private managedChoice(
    backend: LlamaServerBackend,
  ): { install: true } | { install: false; binary: string; newerThanPin: boolean; dir: string } {
    const installs = this.deps.listManagedInstalls?.() ?? [];
    const choice = chooseManagedLlamaServerBuild(
      installs.map((install) => install.dir),
      `${LLAMA_CPP_BUILD}-${backend}`,
    );
    const binary = installs.find((install) => install.dir === choice.use)?.binary;
    if (choice.install || binary === undefined) return { install: true };
    return { install: false, binary, newerThanPin: choice.newerThanPin, dir: choice.use };
  }

  private async provisionBinary(
    model: string,
  ): Promise<{ binary: string; backend: LlamaServerBackend; installed: boolean }> {
    const backend = this.deps.detectBackend();
    const explicit = this.deps.resolveBinary();
    if (explicit !== null) {
      await this.noticeExplicitBuildOffPin(explicit);
      return { binary: explicit, backend, installed: false };
    }
    const managed = this.managedChoice(backend);
    if (!managed.install) {
      if (managed.newerThanPin) {
        this.logOnce(
          `[llama-server] keeping ${managed.dir}, newer than the pinned ${LLAMA_CPP_BUILD}; never downgraded`,
        );
      }
      return { binary: managed.binary, backend, installed: false };
    }
    this.deps.onEvent?.({ phase: "installing", model });
    const { dataDir, platform, arch } = this.deps;
    try {
      const binary = await this.withRetries(model, { step: "binary", dir: llamaCppInstallRoot(dataDir) }, async () =>
        this.deps.installBinary({ dataDir, platform, arch, backend }),
      );
      return { binary, backend, installed: true };
    } catch (error) {
      const fallback = this.pathFallbackFor(error);
      if (fallback === undefined) throw error;
      this.logOnce(
        `[llama-server] cannot install the pinned ${LLAMA_CPP_BUILD} (${(error as Error).message}); using ${fallback} from PATH`,
      );
      return { binary: fallback, backend, installed: false };
    }
  }

  /** PATH's llama-server when the pinned build cannot be installed at all: no release asset, or the network is down. */
  private pathFallbackFor(error: unknown): string | undefined {
    if (!(error instanceof LlamaServerPoolProvisionError)) return undefined;
    if (error.failure !== "no-asset" && error.failure !== "network") return undefined;
    return this.deps.pathBinary?.() ?? undefined;
  }

  /** One notice when a user-owned binary reports a build other than the pin. */
  private async noticeExplicitBuildOffPin(binary: string): Promise<void> {
    if (this.deps.readVersion === undefined) return;
    const output = await this.deps.readVersion(binary);
    const build = output === null ? null : parseLlamaCppBuild(output);
    if (build === null || build === parseLlamaCppBuild(LLAMA_CPP_BUILD)) return;
    this.logOnce(
      `[llama-server] LLAMA_SERVER_PATH ${binary} is build ${build}, not the pinned ${LLAMA_CPP_BUILD}; using it as-is`,
    );
  }

  private logOnce(line: string): void {
    if (this.logged.has(line)) return;
    this.logged.add(line);
    this.deps.log?.(line);
  }

  /**
   * `downloading` is emitted before the downloader runs; a verified file already
   * on disk is returned by the downloader without network, so the phase may be
   * momentary.
   */
  private async provisionGguf(model: string): Promise<LlamaServerProvisionedModel["gguf"]> {
    const entry = this.catalog.find((candidate) => candidate.id === model);
    // A hand-imported GGUF wins and never downloads. For a catalog id the catalog window (what its
    // indexes were built against) beats the header's, and its width rides along for the post-start check.
    const localImport = await this.deps.findLocalImport?.(model);
    if (localImport !== undefined) {
      const { path } = localImport;
      if (entry === undefined) return { path, window: localImport.window };
      return { path, window: entry.window, dimensions: entry.dimensions };
    }
    if (entry !== undefined) {
      this.deps.onEvent?.({ phase: "downloading", model });
      const dir = join(this.deps.dataDir, "models");
      const path = await this.withRetries(model, { step: "gguf", dir }, async () =>
        this.deps.downloadCatalogGguf(entry, dir),
      );
      return { path, window: entry.window };
    }
    const dir = join(this.deps.dataDir, "models", "gguf");
    // A GGUF an earlier download left on disk serves offline: the manifest read is skipped.
    const path = (await this.deps.findCachedOllamaGguf?.(model, dir)) ?? (await this.downloadOllamaGguf(model, dir));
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

  /** Resolve `model` in the Ollama registry and download its GGUF into `dir`. */
  private async downloadOllamaGguf(model: string, dir: string): Promise<string> {
    const source = await this.withRetries(model, { step: "gguf", dir }, async () => this.deps.resolveOllamaGguf(model));
    this.deps.onEvent?.({ phase: "downloading", model });
    return this.withRetries(model, { step: "gguf", dir }, async () => this.deps.downloadOllamaGguf(source, dir));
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
