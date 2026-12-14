import type { EmbeddingConfig, EmbeddingProviderType } from "./types/config.js";

/**
 * The backend a reader must assume while EMBEDDING_PROVIDER is unset and the
 * auto-detect has not run: Ollama, the pre-auto-detect default.
 */
const UNSET_EMBEDDING_PROVIDER_FALLBACK: EmbeddingProviderType = "ollama";

/** The configured embedding provider, or Ollama when none is configured. */
export function effectiveEmbeddingProvider(config: Pick<EmbeddingConfig, "provider">): EmbeddingProviderType {
  return config.provider ?? UNSET_EMBEDDING_PROVIDER_FALLBACK;
}
