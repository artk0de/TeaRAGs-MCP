/**
 * The LLAMA_SERVER_MANAGED marker as one env LAYER declares it (bd
 * tea-rags-mcp-t1f10, tea-rags-mcp-irq65): which env keys make up an embedding
 * BINDING, and which combinations inside a single layer cannot parse.
 *
 * A layer is one source of env — the ambient process env, a registry stamp, a
 * project config, a sub-collection declaration. Across layers the higher one
 * decides the binding (env resolution owns that order); inside one layer the
 * marker beside an endpoint or another provider is a contradiction the config
 * parser would either reject (provider) or silently resolve (endpoint), so it is
 * refused where it is written.
 */

export const LLAMA_SERVER_MANAGED_KEY = "LLAMA_SERVER_MANAGED";

/** Every spelling of the embedding endpoint families, canonical first. */
export const EMBEDDING_ENDPOINT_SPELLINGS: readonly string[] = [
  "EMBEDDING_BASE_URL",
  "OLLAMA_URL",
  "EMBEDDING_FALLBACK_URL",
  "OLLAMA_FALLBACK_URL",
];

export type EnvLayer = Readonly<Record<string, string | undefined>>;

const isSet = (value: string | undefined): value is string => value !== undefined && value !== "";

/** `true` / `1` — the values the config parser reads as the marker. */
export function isLlamaServerManagedMarkerValue(value: string | undefined): boolean {
  return value === "true" || value === "1";
}

/** The layer sets the marker key to any value — it states the binding either way. */
export function layerSetsLlamaServerMarker(env: EnvLayer): boolean {
  return isSet(env[LLAMA_SERVER_MANAGED_KEY]);
}

/** The first endpoint spelling the layer sets. */
export function layerEmbeddingEndpointKey(env: EnvLayer): string | undefined {
  return EMBEDDING_ENDPOINT_SPELLINGS.find((key) => isSet(env[key]));
}

/** The provider the layer names when it is not the managed pool's. */
export function layerForeignEmbeddingProvider(env: EnvLayer): string | undefined {
  const provider = env.EMBEDDING_PROVIDER;
  return isSet(provider) && provider !== "llama-server" ? provider : undefined;
}

/**
 * The layer declares a binding the marker cannot coexist with: an endpoint, or
 * a provider other than llama-server. Such a layer above the marker clears it.
 */
export function layerDeclaresUnmanagedBinding(env: EnvLayer): boolean {
  return layerEmbeddingEndpointKey(env) !== undefined || layerForeignEmbeddingProvider(env) !== undefined;
}

/**
 * The marker beside a provider other than llama-server — the combination the
 * config parser refuses. A registry stamp is checked for this one only: a
 * stamped endpoint under a stamped marker is the marker outranking a recorded
 * URL (bd tea-rags-mcp-t1f10). Undefined when there is no conflict.
 */
export function llamaServerMarkerProviderConflict(env: EnvLayer): string | undefined {
  if (!isLlamaServerManagedMarkerValue(env[LLAMA_SERVER_MANAGED_KEY])) return undefined;
  const provider = layerForeignEmbeddingProvider(env);
  if (provider === undefined) return undefined;
  return (
    `LLAMA_SERVER_MANAGED=${env[LLAMA_SERVER_MANAGED_KEY]} marks a managed llama-server pool, but EMBEDDING_PROVIDER is "${provider}" — ` +
    "unset EMBEDDING_PROVIDER or set it to llama-server, or drop the marker"
  );
}

/**
 * Why a single DECLARED layer (project config, a sub-collection declaration)
 * cannot carry its marker, as an operator-facing sentence naming the conflict
 * and the fix — undefined when it can. Beside the provider conflict, a declared
 * endpoint next to a declared marker is refused: the parser would silently
 * drop the endpoint the same file names.
 */
export function llamaServerMarkerLayerConflict(env: EnvLayer): string | undefined {
  const providerConflict = llamaServerMarkerProviderConflict(env);
  if (providerConflict !== undefined) return providerConflict;
  if (!isLlamaServerManagedMarkerValue(env[LLAMA_SERVER_MANAGED_KEY])) return undefined;
  const endpoint = layerEmbeddingEndpointKey(env);
  if (endpoint === undefined) return undefined;
  return (
    `LLAMA_SERVER_MANAGED=${env[LLAMA_SERVER_MANAGED_KEY]} marks a managed llama-server pool, but ${endpoint} names a server — ` +
    `drop ${endpoint} to use the pool, or drop the marker to use that server`
  );
}
