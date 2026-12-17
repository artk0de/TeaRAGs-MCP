/**
 * Shared DTO primitives reused across domain DTOs.
 */

import type { AddressListSelector, CollectionSelector } from "../../../contracts/types/federated-search.js";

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
 * a project group (bd tea-rags-mcp-a9b3, spec §6); `project` / `path` may be a
 * list — an ad-hoc group of aliases or of working trees (bd tea-rags-mcp-xjw2c).
 */
export type WithCollectionSelector<Request extends CollectionIdentifier> = Omit<
  Request,
  "collection" | "project" | "path"
> & {
  collection?: CollectionSelector;
  group?: string;
  project?: AddressListSelector;
  path?: AddressListSelector;
};
