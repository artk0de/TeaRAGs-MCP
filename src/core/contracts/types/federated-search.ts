/**
 * Federated search vocabulary (bd tea-rags-mcp-a9b3, spec
 * 2026-12-15-project-config-collections-federated-design.md §6–§8): a search
 * call addressed to several sub-collections, `*`, or a project group runs the
 * single-collection pipeline once per target and merges the lists.
 */
import type { CollectionContentType } from "./project-config.js";

/** `collection: "*"` next to a project / group: main + every sub-collection. */
export const ALL_COLLECTIONS_SELECTOR = "*";

/** A sub-collection selector: one name, a list, or `*`. */
export type CollectionSelector = string | readonly string[];

/**
 * A federated search's `project` / `path`: one, or a list — an ad-hoc group of
 * aliases or of working trees (bd tea-rags-mcp-xjw2c).
 */
export type AddressListSelector = string | readonly string[];

/** One resolved search target of a federated call. */
export interface FederatedSearchTarget {
  /** Project alias. */
  project: string;
  /** Declared name; `main` for the project's own collection. */
  collection: string;
  /** Raw Qdrant collection name the single-collection pipeline addresses. */
  collectionName: string;
  /** Registered project root. */
  path: string;
  /**
   * The caller's working tree for THIS target — set when the request named one
   * tree per project (`path: [..]`, bd tea-rags-mcp-xjw2c). Absent → the
   * request's own `path`, else {@link path}.
   */
  workingTreePath?: string;
  type: CollectionContentType;
  /** Named by the caller (never pruned) vs reached through `*` / a group. */
  explicit: boolean;
  /**
   * Registered child no longer declared in collections.yml (bd
   * tea-rags-mcp-bp46g.7): its files route to main, so only an explicit name
   * reaches it, and its rows carry `orphan: true`.
   */
  orphan?: true;
}

/** A target that failed; the call still returns the others. */
export interface FederatedTargetDegradation {
  project: string;
  collection: string;
  error: { code: string; message: string };
}

/** A target pruned by type before searching. */
export interface FederatedTargetSkip {
  project: string;
  collection: string;
  type: CollectionContentType;
  reason: string;
}

/** The sub-collections a project root declares, by name; a plain `Set` of names declares them all enabled. */
export interface DeclaredCollections {
  has: (name: string) => boolean;
  /** Declared with `enabled: false`. Absent → none is. */
  isDisabled?: (name: string) => boolean;
}
