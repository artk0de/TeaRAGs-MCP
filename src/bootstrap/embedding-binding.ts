/**
 * The ONE construction path of an embedding provider and the model guard that
 * travels with it (bd tea-rags-mcp-b91f5).
 *
 * The process provider (built from the spawn env at startup) and every
 * per-collection provider (built from a project's registry env on first query,
 * `RegistryCollectionEmbeddingsResolver`) come out of here, so a registry-built
 * provider is wired exactly like the process one: the same failover
 * observability, the same recovery-wait reporting, the same eager init and
 * model-parameter discovery, and a guard measured against THIS provider's model.
 */

import type { EmbeddingProvider } from "../core/adapters/embeddings/base.js";
import { EmbeddingProviderFactory, type EmbeddingPaths } from "../core/adapters/embeddings/factory.js";
import { LlamaServerEmbeddings } from "../core/adapters/embeddings/llama-server/provider.js";
import { OllamaEmbeddings, type OllamaRecoveryWaitEvent } from "../core/adapters/embeddings/ollama.js";
import type { QdrantManager } from "../core/adapters/qdrant/client.js";
import { EmbeddingModelGuard } from "../core/adapters/qdrant/embedding-model-guard.js";
import { pipelineLog } from "../core/api/index.js";
import type { EmbeddingConfig } from "../core/contracts/types/config.js";
import { armEmbeddingModelParameters } from "./embedding-parameters.js";
import type { PreparedCollectionEmbeddingBinding } from "./registry-collection-embeddings-resolver.js";

export interface EmbeddingBindingDeps {
  qdrant: QdrantManager;
  paths: EmbeddingPaths;
  /** Notified while a provider waits out an outage (CLI progress, over IPC). */
  onRecoveryWait?: (event: OllamaRecoveryWaitEvent) => void;
  /**
   * Leave a managed llama-server pool unstarted until the provider's first
   * embed: no background ensure, no startup model-info probe (which resolves
   * the pool's endpoints too). A one-shot process sets it — it may never embed,
   * and a cold start downloads and launches servers. Default `false`: the
   * long-lived MCP server starts the pool at once.
   */
  deferManagedPoolStart?: boolean;
}

/**
 * Build a provider from `config` and the guard holding collections to its
 * model. The binding is usable at once; `ready` settles once the provider has
 * initialised and described its model — the process path awaits it before
 * anything reads `getDimensions()`.
 */
export function buildEmbeddingBinding(
  config: EmbeddingConfig,
  deps: EmbeddingBindingDeps,
): PreparedCollectionEmbeddingBinding {
  const embeddings = EmbeddingProviderFactory.create(config, deps.paths);

  // Filled once the guard below exists. The fallback hook can fire before that
  // — any provider call that decides the endpoint (an eager ONNX-style init,
  // model info for a fixed endpoint) may run first — so the handler reaches
  // the guard through a slot instead of closing over a binding that is still
  // in its temporal dead zone.
  const modelGuardSlot: { current?: EmbeddingModelGuard } = {};

  // Wire Ollama fallback observability into pipeline debug log
  if (embeddings instanceof OllamaEmbeddings) {
    embeddings.onFallbackSwitch = (event) => {
      const level = event.direction === "to-fallback" ? 1 : 0;
      pipelineLog.fallback(
        { component: "Ollama" },
        level,
        `${event.direction}: ${event.primaryUrl} → ${event.fallbackUrl} (${event.reason})`,
      );
      // The canary verdict is measured against whichever endpoint answered.
      // Keeping it across a switch would 409 every search for the rest of the
      // process, even once the provider is back on an endpoint that agrees
      // with the index. Drop it and let the next check re-measure.
      modelGuardSlot.current?.invalidateAll();
    };
    // Armed before the first request below, so a provider that is already
    // down at startup is reported as a wait from its first pause on.
    if (deps.onRecoveryWait) embeddings.onRecoveryWait = deps.onRecoveryWait;
  } else if (embeddings instanceof LlamaServerEmbeddings && deps.onRecoveryWait) {
    embeddings.onRecoveryWait = deps.onRecoveryWait;
  }

  // The provider is what lets the guard catch a model that kept its name and
  // changed its weights: it re-embeds the canary stored in the marker.
  const modelGuard = new EmbeddingModelGuard(
    deps.qdrant,
    embeddings.getModel(),
    embeddings.getDimensions(),
    embeddings,
  );
  modelGuardSlot.current = modelGuard;

  // A managed pool is ensured at once, in the background: a cold start
  // (download + bench) takes minutes, and nothing at startup may wait on it.
  // The provider's model is the configured one, so a switched model starts its
  // own pool; a failure is reported here and recorded by the dispatcher's
  // owner for infraHealth — never thrown, never a fallback to another model.
  // A deferred pool is provisioned by the provider's own first embed instead.
  const deferredManagedPool = config.llamaServerManaged === true && deps.deferManagedPoolStart === true;
  const managedPools = deps.paths.llamaServerDispatcher;
  if (config.llamaServerManaged === true && managedPools && !deferredManagedPool) {
    const model = embeddings.getModel();
    managedPools.ensurePool(model).catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      process.stderr.write(`[llama-server] managed pool for ${model} did not start: ${reason}\n`);
    });
  }

  return {
    binding: { embeddings, modelGuard },
    ready: prepareEmbeddings(embeddings, config.dimensions, !deferredManagedPool),
  };
}

async function prepareEmbeddings(
  embeddings: EmbeddingProvider,
  configuredDimensions: number | undefined,
  probeModelInfo: boolean,
): Promise<void> {
  // Eagerly init ONNX to get calibrated batch size before pipeline config
  if ("initialize" in embeddings && typeof embeddings.initialize === "function") {
    await (embeddings as { initialize: () => Promise<void> }).initialize();
  }
  // A managed provider answers model info by resolving its pool's endpoints,
  // i.e. by starting the pool. Deferred, it answers on the first request that
  // needs it, which caches the answer the same way.
  if (!probeModelInfo) return;
  // Ask the model what it actually is before anything consumes getDimensions().
  // The constructor could only read a static table; the model's own config is
  // the authority. A provider that picks its endpoint lazily is asked once it
  // has picked it — asking here would force the pick at start (B3).
  await armEmbeddingModelParameters(embeddings, configuredDimensions);
}
