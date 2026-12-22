// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { effectiveEmbeddingProvider } from "../../contracts/embedding-provider.js";
import type { EmbeddingConfig } from "../../contracts/types/config.js";
import { ConfigValueInvalidError, ConfigValueMissingError } from "../../primitives/errors/index.js";
import { boundedUnixSocketPath } from "../filesystem/unix-socket-path.js";
import { LlamaServerPools } from "../llama-server/pools/llama-server-pools.js";
import type { LlamaServerPoolDispatcher } from "../llama-server/pools/pool-dispatcher.js";
import { reviveManagedLlamaServerPool } from "../llama-server/pools/pool-revive.js";
import {
  productionLlamaServerPoolDispatcher,
  productionLlamaServerPoolsDeps,
} from "../llama-server/pools/production-deps.js";
import type { EmbeddingProvider } from "./base.js";
import { CohereEmbeddings } from "./cohere.js";
import { EmbeddingEndpointDownVerdictStore } from "./endpoint-down-verdicts.js";
import {
  LLAMA_SERVER_DEFAULT_URL,
  LlamaServerEmbeddings,
  type LlamaServerEmbeddingsDeps,
} from "./llama-server/provider.js";
import { onnxModelPooling } from "./model-catalog.js";
import { DEFAULT_OLLAMA_EMBEDDING_MODEL, OllamaEmbeddings } from "./ollama.js";
import { DEFAULT_ONNX_MODEL, OnnxEmbeddings } from "./onnx.js";
import { onnxDaemonPaths } from "./onnx/daemon-paths.js";
import { OpenAIEmbeddings } from "./openai.js";
import { withTextPrefixes } from "./prefixed-provider.js";
import { VoyageEmbeddings } from "./voyage.js";

export type { EmbeddingProviderType } from "../../contracts/types/config.js";

export interface EmbeddingPaths {
  models: string;
  /**
   * The ONNX daemon files of builds that ran one daemon for every model. The
   * factory keys its daemons by model (`onnxDaemonPaths`) under `dataDir`, or
   * under this pid file's dir when no `dataDir` is given.
   */
  daemonSocket: string;
  daemonPid: string;
  /** Cross-process endpoint-down verdict file (llama-server); absent → no verdicts are shared. */
  endpointDownVerdicts?: string;
  /** tea-rags data dir holding the managed llama-server pools (`llama-server/pools.json`); absent → no pool is restarted. */
  dataDir?: string;
  /**
   * Managed llama-server pools (`llamaServerManaged`). Absent → the factory
   * builds a production dispatcher over `dataDir` on the first resolve.
   */
  llamaServerDispatcher?: Pick<LlamaServerPoolDispatcher, "ensurePool" | "inFlight"> &
    Partial<Pick<LlamaServerPoolDispatcher, "servingEndpoints">>;
}

/* v8 ignore start -- fallback for backward compat when DI paths not provided */
function fallbackPaths(): EmbeddingPaths {
  const appData = process.env.TEA_RAGS_DATA_DIR ?? join(homedir(), ".tea-rags");
  return {
    models: join(appData, "models"),
    daemonSocket: boundedUnixSocketPath(appData, "onnx.sock"),
    daemonPid: join(appData, "onnx-daemon.pid"),
    endpointDownVerdicts: join(appData, "embedding-endpoint-health.json"),
    dataDir: appData,
  };
}
/* v8 ignore stop */

function rejectOllamaEndpointList(variable: string, value: string | undefined): void {
  if (!value?.includes(",")) return;
  throw new ConfigValueInvalidError(
    `${variable} (provider: ollama)`,
    value,
    "a single URL - the ollama provider supports one endpoint per role; comma-separated lists are llama-server only",
  );
}

function endpointDownVerdictStore(paths: EmbeddingPaths | undefined): EmbeddingEndpointDownVerdictStore | undefined {
  const file = (paths ?? fallbackPaths()).endpointDownVerdicts;
  return file === undefined ? undefined : new EmbeddingEndpointDownVerdictStore(file);
}

/**
 * Restart-on-demand for llama-server endpoints that are a managed pool. The
 * registry is read at outage time, so endpoints matching no recorded pool are
 * left alone. Restart replays the recorded binary, so no binary lookup runs.
 */
function managedPoolReviver(
  paths: EmbeddingPaths | undefined,
): ((endpoints: string[]) => Promise<boolean>) | undefined {
  const dataDir = paths?.dataDir;
  if (dataDir === undefined) return undefined;
  return async (endpoints) =>
    reviveManagedLlamaServerPool(endpoints, {
      dataDir,
      pools: new LlamaServerPools(productionLlamaServerPoolsDeps({ dataDir, env: process.env, which: () => null })),
      log: (line) => {
        console.error(line);
      },
    });
}

/**
 * Managed-mode deps of the llama-server provider: endpoints come from the
 * pool dispatcher for `model`. Without an injected dispatcher one is built
 * over the data dir on the first resolve; no data dir → a config error now.
 */
function managedPoolEndpoints(
  model: string,
  config: EmbeddingConfig,
  paths: EmbeddingPaths | undefined,
): Pick<LlamaServerEmbeddingsDeps, "resolveEndpoints" | "provisioningState" | "servingEndpoints"> {
  const injected = paths?.llamaServerDispatcher;
  const buildDispatcher = injected === undefined ? productionDispatcherBuilder(config, paths) : () => injected;
  let dispatcher = injected;
  return {
    resolveEndpoints: async () => {
      dispatcher ??= buildDispatcher();
      return (await dispatcher.ensurePool(model)).endpoints;
    },
    provisioningState: () => dispatcher?.inFlight(model),
    // Read-only: a dispatcher without the read reports no serving pool (bd tea-rags-mcp-ay678).
    servingEndpoints: async () => {
      dispatcher ??= buildDispatcher();
      return (await dispatcher.servingEndpoints?.(model)) ?? [];
    },
  };
}

/** Lazy production dispatcher over the data dir; no data dir → a config error at construction. */
function productionDispatcherBuilder(
  config: EmbeddingConfig,
  paths: EmbeddingPaths | undefined,
): () => NonNullable<EmbeddingPaths["llamaServerDispatcher"]> {
  const { dataDir } = paths ?? fallbackPaths();
  if (dataDir === undefined) throw new ConfigValueMissingError("dataDir", "TEA_RAGS_DATA_DIR");
  return () =>
    productionLlamaServerPoolDispatcher({
      dataDir,
      env: process.env,
      which: () => null,
      instances: config.llamaServerInstances ?? "auto",
      idleSeconds: config.llamaServerIdleSeconds ?? 300,
    });
}

/** The value of `EmbeddingProvider#vectorSettings` under `config`. */
function configuredVectorSettings({ pooling, documentPrefix, dimensions }: EmbeddingConfig): string | undefined {
  if (!pooling && !documentPrefix && !dimensions) return undefined;
  return JSON.stringify({ pooling, documentPrefix, dimensions });
}

export class EmbeddingProviderFactory {
  static create(config: EmbeddingConfig, paths?: EmbeddingPaths): EmbeddingProvider {
    const provider = EmbeddingProviderFactory.createUnprefixed(config, paths);
    const vectorSettings = configuredVectorSettings(config);
    if (vectorSettings !== undefined) provider.vectorSettings = vectorSettings;
    return withTextPrefixes(provider, { query: config.queryPrefix, document: config.documentPrefix });
  }

  private static createUnprefixed(config: EmbeddingConfig, paths?: EmbeddingPaths): EmbeddingProvider {
    const { model, dimensions, baseUrl, tune } = config;
    const provider = effectiveEmbeddingProvider(config);

    const rateLimitConfig = {
      maxRequestsPerMinute: tune.maxRequestsPerMinute,
      retryAttempts: tune.retryAttempts,
      retryDelayMs: tune.retryDelayMs,
      unavailableRetryMaxWaitMs: tune.unavailableRetryMaxWaitMs,
      unavailableRetryBaseDelayMs: tune.unavailableRetryBaseDelayMs,
      failoverConsecutiveFailures: tune.failoverConsecutiveFailures,
      ollamaQuantization: config.ollamaQuantization,
      ollamaAutoPull: config.autoPull,
    };

    switch (provider) {
      case "openai":
        if (!config.openaiApiKey) {
          throw new ConfigValueMissingError("apiKey", "OPENAI_API_KEY");
        }
        return new OpenAIEmbeddings(
          config.openaiApiKey,
          model || "text-embedding-3-small",
          dimensions,
          rateLimitConfig,
        );

      case "cohere":
        if (!config.cohereApiKey) {
          throw new ConfigValueMissingError("apiKey", "COHERE_API_KEY");
        }
        return new CohereEmbeddings(config.cohereApiKey, model || "embed-english-v3.0", dimensions, rateLimitConfig);

      case "voyage":
        if (!config.voyageApiKey) {
          throw new ConfigValueMissingError("apiKey", "VOYAGE_API_KEY");
        }
        return new VoyageEmbeddings(
          config.voyageApiKey,
          model || "voyage-2",
          dimensions,
          rateLimitConfig,
          baseUrl || "https://api.voyageai.com/v1",
        );

      case "ollama":
        // Ollama holds exactly one endpoint per role (failover is a boolean
        // flip); only the llama-server pool parses a comma list. The raw list
        // reached fetch as one URL and surfaced as a silent ERR_INVALID_URL.
        rejectOllamaEndpointList("EMBEDDING_BASE_URL", baseUrl);
        rejectOllamaEndpointList("EMBEDDING_FALLBACK_URL", config.fallbackBaseUrl);
        return new OllamaEmbeddings(
          model || DEFAULT_OLLAMA_EMBEDDING_MODEL,
          dimensions,
          rateLimitConfig,
          baseUrl || "http://localhost:11434",
          config.ollamaLegacyApi,
          config.ollamaNumGpu,
          config.fallbackBaseUrl,
        );

      case "llama-server":
        if (config.llamaServerManaged === true) {
          const managedModel = model || DEFAULT_OLLAMA_EMBEDDING_MODEL;
          return new LlamaServerEmbeddings(
            managedModel,
            dimensions,
            rateLimitConfig,
            "",
            config.fallbackBaseUrl,
            config.apiKey,
            {
              endpointDownVerdicts: endpointDownVerdictStore(paths),
              ...managedPoolEndpoints(managedModel, config, paths),
            },
          );
        }
        return new LlamaServerEmbeddings(
          model || DEFAULT_OLLAMA_EMBEDDING_MODEL,
          dimensions,
          rateLimitConfig,
          baseUrl || LLAMA_SERVER_DEFAULT_URL,
          config.fallbackBaseUrl,
          config.apiKey,
          { endpointDownVerdicts: endpointDownVerdictStore(paths), reviveEndpoints: managedPoolReviver(paths) },
        );

      case "onnx": {
        const { models, dataDir, daemonPid } = paths ?? fallbackPaths();
        const onnxModel = model || DEFAULT_ONNX_MODEL;
        const pooling = onnxModelPooling(onnxModel, config.pooling);
        const daemon = onnxDaemonPaths(dataDir ?? dirname(daemonPid), onnxModel, pooling);
        return new OnnxEmbeddings(
          onnxModel,
          dimensions,
          models,
          config.device,
          daemon.socketPath,
          daemon.pidFile,
          undefined,
          daemon.homeDir,
          pooling,
        );
      }

      default:
        throw new ConfigValueInvalidError(
          "embeddingProvider",
          String(provider),
          "ollama | llama-server | onnx | openai | cohere | voyage",
        );
    }
  }
}
