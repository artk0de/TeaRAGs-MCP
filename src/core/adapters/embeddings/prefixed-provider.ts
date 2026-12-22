import type { EmbeddingProvider } from "./base.js";

/** Text put before each input ahead of embedding, per side of the search. */
export interface EmbeddingTextPrefixes {
  query?: string;
  document?: string;
}

/**
 * `embeddings` with the configured prefixes: `embed` / `embedBatch` prepend the
 * document prefix, `forQueries()` answers with the query side. With neither set
 * the provider itself comes back, so an unconfigured project is untouched.
 */
export function withTextPrefixes(
  embeddings: EmbeddingProvider,
  { query, document }: EmbeddingTextPrefixes,
): EmbeddingProvider {
  if (!query && !document) return embeddings;
  const queries = prefixing(embeddings, query ?? "");
  return prefixing(embeddings, document ?? "", () => queries);
}

/**
 * A proxy rather than a wrapper class: callers test the provider's class and
 * the presence of its optional members, and assign its hooks. Methods run
 * bound to the target, so a batch that falls back to the provider's own
 * `embed` is not prefixed twice.
 */
function prefixing(
  embeddings: EmbeddingProvider,
  prefix: string,
  forQueries?: () => EmbeddingProvider,
): EmbeddingProvider {
  const overrides: Partial<EmbeddingProvider> = {
    embed: async (text, options) => embeddings.embed(prefix + text, options),
    embedBatch: async (texts, options) =>
      embeddings.embedBatch(
        texts.map((text) => prefix + text),
        options,
      ),
    forQueries,
  };
  return new Proxy(embeddings, {
    get(target, key) {
      if (Object.hasOwn(overrides, key)) return overrides[key as keyof EmbeddingProvider];
      const member: unknown = Reflect.get(target, key, target);
      return typeof member === "function" ? (member.bind(target) as unknown) : member;
    },
  });
}
