/**
 * Read one point of a collection by id.
 *
 * The member callers of `App.isCollectionBuildInFlight` supply from their own
 * vector-store client. The Qdrant adapter's `QdrantPointReader` extends it, so
 * the signature has one home.
 */
export interface CollectionPointReader {
  /** One point, or `null` for absent OR unreadable — only a lost connection throws. */
  getPoint: (
    collectionName: string,
    id: string | number,
  ) => Promise<{ id: string | number; payload?: Record<string, unknown> } | null>;
}
