/**
 * ExploreRequestScope (bd tea-rags-mcp-89k7k.1.18) — the reads that are
 * invariant across the explore calls ONE caller request makes. A naming review
 * runs dozens of concept searches against one index and one tree; without a
 * scope each re-probed the index's existence and re-measured the tree, and
 * those reads, not the vector search, dominated the review's wall clock.
 *
 * The caller creates one per request and passes it explicitly to every
 * explore call of that request; it is never kept across requests, so a later
 * request sees the index and tree as they are then.
 */

import { WorkingTreeMeasurements } from "./working-tree/overlay.js";

export class ExploreRequestScope {
  /** The request's tree measurements, shared by every view its calls ask for. */
  readonly workingTree = new WorkingTreeMeasurements();

  /** Existence probes by collection name; a failed probe is forgotten, so the next call probes again. */
  private readonly existence = new Map<string, Promise<boolean>>();

  /** Whether `collectionName` exists, probed once per request by `probe`. */
  async collectionExists(collectionName: string, probe: (name: string) => Promise<boolean>): Promise<boolean> {
    let exists = this.existence.get(collectionName);
    if (exists === undefined) {
      exists = probe(collectionName);
      this.existence.set(collectionName, exists);
      exists.catch(() => {
        if (this.existence.get(collectionName) === exists) this.existence.delete(collectionName);
      });
    }
    return exists;
  }

  /**
   * Query vectors by embedding identity, then query text (bd tea-rags-mcp-a9b3):
   * a federated search over collections embedded by one model embeds its query
   * once. A failed embed is forgotten, so the next call embeds again.
   */
  private readonly queryEmbeddings = new Map<unknown, Map<string, Promise<unknown>>>();

  /** The embedding of `queryKey` under `identity`, computed once per request by `embed`. */
  async queryEmbeddingOf<Embedding>(
    identity: unknown,
    queryKey: string,
    embed: () => Promise<Embedding>,
  ): Promise<Embedding> {
    let byQuery = this.queryEmbeddings.get(identity);
    if (byQuery === undefined) {
      byQuery = new Map();
      this.queryEmbeddings.set(identity, byQuery);
    }
    const cached = byQuery.get(queryKey) as Promise<Embedding> | undefined;
    if (cached !== undefined) return cached;
    const embedding = embed();
    byQuery.set(queryKey, embedding);
    const entries = byQuery;
    embedding.catch(() => {
      if (entries.get(queryKey) === embedding) entries.delete(queryKey);
    });
    return embedding;
  }
}
