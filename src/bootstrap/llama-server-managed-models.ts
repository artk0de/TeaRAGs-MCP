/**
 * The managed llama-server pools the registered projects resolve to (bd
 * tea-rags-mcp-lfs8e.8, owner decision 2026-12-15).
 *
 * One model set for both `tea-rags llama-server ensure --all` and the MCP
 * server's startup: the registry, each project's own env stamp replayed over
 * nothing, and the provider auto-detect for a project that leaves the provider
 * open. The ambient (spawn env) model is not part of it — the server never
 * starts it eagerly; it provisions on its first embed.
 */

import { CollectionRegistry, resolveProjectEnv, type CollectionEntry } from "../core/api/index.js";
import { DEFAULT_OLLAMA_EMBEDDING_MODEL } from "../core/api/public/index.js";
import { parseAppConfigZod } from "./config/index.js";
import { resolveEmbeddingProviderChoice } from "./embedding-provider-choice.js";
import type { LlamaServerPoolDispatcherPort } from "./llama-server-pool-runtime.js";

export interface LlamaServerManagedModelsDeps {
  entries: () => CollectionEntry[];
  /** The entry's registry env replayed over nothing — the project's own stamp. */
  resolveEnv: (entry: CollectionEntry) => Record<string, string>;
  /** Provider auto-detect for a provider-unset project's model (8080 `/props`, then Ollama). */
  choose: (model: string) => Promise<{ llamaServerManaged?: boolean }>;
}

/**
 * Distinct models of the registered projects whose embeddings come from a
 * managed pool: an explicit `llama-server` without `EMBEDDING_BASE_URL`, or no
 * provider at all when the auto-detect (asked once per distinct model) says
 * managed. Ollama, remote APIs and an external llama-server are skipped.
 */
export async function listLlamaServerManagedModels(deps: LlamaServerManagedModelsDeps): Promise<string[]> {
  const managed = new Set<string>();
  const autoDetect = new Set<string>();
  for (const entry of deps.entries()) {
    const env = deps.resolveEnv(entry);
    const model = env.EMBEDDING_MODEL ?? DEFAULT_OLLAMA_EMBEDDING_MODEL;
    const provider = env.EMBEDDING_PROVIDER;
    if (provider === undefined) autoDetect.add(model);
    else if (provider === "llama-server" && !env.EMBEDDING_BASE_URL) managed.add(model);
  }
  for (const model of autoDetect) {
    if (managed.has(model)) continue;
    if ((await deps.choose(model)).llamaServerManaged === true) managed.add(model);
  }
  return [...managed];
}

/**
 * {@link listLlamaServerManagedModels} over the registry under `dataDir`: no
 * env code defaults on the registry, so a project's stamp is read as written,
 * and the auto-detect starts from the code defaults, never the spawn env.
 */
export async function listRegisteredLlamaServerManagedModels(dataDir: string): Promise<string[]> {
  const codeDefaults = parseAppConfigZod({ HOME: process.env.HOME, PATH: process.env.PATH }).embedding;
  return listLlamaServerManagedModels({
    entries: () => new CollectionRegistry(dataDir).list(),
    resolveEnv: (entry) => resolveProjectEnv(entry, {}, "live").overlay,
    choose: async (model) =>
      resolveEmbeddingProviderChoice(
        { ...codeDefaults, provider: undefined, baseUrl: undefined, model },
        { fetch: async (input, init) => fetch(input, init) },
      ),
  });
}

export interface RegisteredLlamaServerPoolsStartDeps {
  /** The models to start, read once the caller's turn is over. */
  managedModels: () => Promise<string[]>;
  dispatcher: Pick<LlamaServerPoolDispatcherPort, "ensurePool">;
  /** Operator-facing line sink. Default: stderr. */
  log?: (line: string) => void;
}

/**
 * Ensure each registered managed pool, one after another, starting after the
 * caller's current turn so nothing at startup waits on the registry read or a
 * cold start. A failure is logged and left to the dispatcher's owner, which
 * records it for `infraHealth` / `prime`; it is never thrown.
 */
export async function startRegisteredLlamaServerPools(deps: RegisteredLlamaServerPoolsStartDeps): Promise<void> {
  const log = deps.log ?? ((line: string): void => void process.stderr.write(`${line}\n`));
  await new Promise<void>((resolve) => setImmediate(resolve));
  let models: string[];
  try {
    models = await deps.managedModels();
  } catch (error) {
    log(`[llama-server] registered managed pools not started: ${reasonOf(error)}`);
    return;
  }
  for (const model of models) {
    try {
      await deps.dispatcher.ensurePool(model);
    } catch (error) {
      log(`[llama-server] managed pool for ${model} did not start: ${reasonOf(error)}`);
    }
  }
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
