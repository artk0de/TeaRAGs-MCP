/**
 * Shared DTO primitives reused across domain DTOs.
 */

import type { CollectionSelector } from "../../../contracts/types/federated-search.js";

/**
 * Shared mixin for any DTO that addresses a single collection.
 * Resolution priority: collection > project > path.
 */
export interface CollectionIdentifier {
  collection?: string;
  project?: string;
  path?: string;
}

/**
 * A request of a federated search tool (semantic_search, hybrid_search,
 * find_symbol): `collection` may also be a list or `*`, and `group` addresses
 * a project group (bd tea-rags-mcp-a9b3, spec §6).
 */
export type WithCollectionSelector<Request extends CollectionIdentifier> = Omit<Request, "collection"> & {
  collection?: CollectionSelector;
  group?: string;
};
