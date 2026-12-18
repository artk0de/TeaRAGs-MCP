/**
 * A collection's registry embedding stamp that does not resolve (bd tea-rags-mcp-csprg):
 * its searches silently degrade to the process default binding, so `infraHealth`
 * names it instead of leaving a reader to infer it from odd results.
 */
export interface EmbeddingStampHealth {
  status: "invalid";
  /** Why the stamp does not resolve, and which binding searches fall back to. */
  message: string;
  /** How to repair it, when the failure carries one. */
  hint?: string;
}

/**
 * Where `infraHealth` reads a collection's stamp failure from (the bootstrap's
 * registry embeddings resolver). Undefined → the stamp is fine or names nothing.
 */
export type EmbeddingStampHealthReader = (collectionName: string) => { message: string; hint?: string } | undefined;

/** The one line get_index_status and the index status CLI render for an unparseable stamp. */
export function formatEmbeddingStampHealthLine(health: EmbeddingStampHealth): string {
  const line = `embedding stamp: ${health.status} — ${health.message}`;
  return health.hint ? `${line} (${health.hint})` : line;
}
