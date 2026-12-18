/**
 * Provider auto-detect (spec 2026-12-14 llama-server pool dispatcher §1–2):
 * which embedding backend a run uses when the operator left the choice open.
 *
 * Order:
 * 1. an explicit provider other than llama-server → as configured, no probe;
 * 2. llama-server with EMBEDDING_BASE_URL → that external server, no probe;
 * 3. a llama-server on LLAMA_SERVER_DEFAULT_URL whose `/props` names the model
 *    → used externally at that URL;
 * 4. provider unset and the local Ollama lists the model → ollama;
 * 5. otherwise → a managed llama-server pool (`llamaServerManaged: true`).
 *
 * Pure: the input is never mutated and nothing is written to the registry —
 * an auto-detected provider must not be pinned, or a zero-config project
 * would replay it and never auto-detect again.
 */

import { fetchLlamaServerProps } from "../core/adapters/embeddings/llama-server/props.js";
import { LLAMA_SERVER_DEFAULT_URL, servedModelMatches } from "../core/adapters/embeddings/llama-server/provider.js";
import { DEFAULT_OLLAMA_EMBEDDING_MODEL } from "../core/adapters/embeddings/ollama.js";
import type { EmbeddingConfig } from "../core/contracts/types/config.js";

export interface EmbeddingProviderChoiceDeps {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** Bound of each probe. Default 1000 ms. */
  probeTimeoutMs?: number;
  log?: (line: string) => void;
}

const DEFAULT_PROBE_TIMEOUT_MS = 1_000;
const OLLAMA_DEFAULT_URL = "http://localhost:11434";

/**
 * Does the auto-detect still have a choice to make? False for an explicit
 * provider other than llama-server and for llama-server with a base URL —
 * those configs are binding and never probed — and so is a config the
 * LLAMA_SERVER_MANAGED marker closed on a managed pool (bd tea-rags-mcp-t1f10).
 */
export function embeddingProviderChoiceIsOpen(
  config: Pick<EmbeddingConfig, "provider" | "baseUrl" | "llamaServerManaged">,
): boolean {
  if (config.llamaServerManaged === true) return false;
  if (config.provider === undefined) return true;
  return config.provider === "llama-server" && !config.baseUrl;
}

/** Decide provider + managed flag; config with an explicit provider is returned as-is (no probe). */
export async function resolveEmbeddingProviderChoice(
  config: EmbeddingConfig,
  deps: EmbeddingProviderChoiceDeps,
): Promise<EmbeddingConfig> {
  if (!embeddingProviderChoiceIsOpen(config)) return { ...config };

  const timeoutMs = deps.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const model = config.model ?? DEFAULT_OLLAMA_EMBEDDING_MODEL;
  const decide = (resolved: EmbeddingConfig, why: string): EmbeddingConfig => {
    deps.log?.(`[embedding] provider auto-detect: ${why}`);
    return resolved;
  };

  const props = await fetchLlamaServerProps(LLAMA_SERVER_DEFAULT_URL, { fetch: deps.fetch, timeoutMs });
  if (props?.modelPath !== undefined && servedModelMatches(model, props.modelPath)) {
    return decide(
      { ...config, provider: "llama-server", baseUrl: LLAMA_SERVER_DEFAULT_URL },
      `llama-server at ${LLAMA_SERVER_DEFAULT_URL} serves ${model}`,
    );
  }

  if (config.provider === undefined && (await ollamaListsModel(model, deps.fetch, timeoutMs))) {
    return decide({ ...config, provider: "ollama" }, `ollama at ${OLLAMA_DEFAULT_URL} has ${model}`);
  }

  return decide(
    { ...config, provider: "llama-server", llamaServerManaged: true },
    `no running server serves ${model} — starting a managed llama-server pool`,
  );
}

/** Ollama resolves a reference without a tag to `:latest`. */
function withOllamaTag(reference: string): string {
  const lastSegment = reference.slice(reference.lastIndexOf("/") + 1);
  return lastSegment.includes(":") ? reference : `${reference}:latest`;
}

/** Does `GET /api/tags` of the local Ollama list the model? Any failure = no. */
async function ollamaListsModel(
  model: string,
  fetch: EmbeddingProviderChoiceDeps["fetch"],
  timeoutMs: number,
): Promise<boolean> {
  try {
    const response = await fetch(`${OLLAMA_DEFAULT_URL}/api/tags`, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { models?: unknown };
    if (!Array.isArray(body.models)) return false;
    const wanted = withOllamaTag(model);
    return body.models.some(
      (entry: unknown) =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as { name?: unknown }).name === "string" &&
        withOllamaTag((entry as { name: string }).name) === wanted,
    );
  } catch {
    return false;
  }
}
