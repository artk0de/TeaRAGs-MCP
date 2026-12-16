/**
 * One collection of a project index run (sub-collections, bd
 * tea-rags-mcp-fl2q.2). Internal run field of `IndexOptions` — in no MCP or
 * CLI schema; the project run orchestrator builds it.
 */

import type { CollectionAlias } from "./collection-identity.js";
import type { CollectionRouteSpec } from "./collection-route.js";
import type { CollectionEntry } from "./registry.js";

/** Registry fields a routed run writes onto its collection's entry. */
export type CollectionRunRegistryExtras = Pick<
  CollectionEntry,
  "parent" | "childName" | "scope" | "description" | "collectionType" | "routingFingerprint"
>;

/**
 * Which collection the run writes and which of the project's admitted files
 * it takes. Every path → collection resolution inside the run answers
 * `targetCollection`.
 */
export interface IndexCollectionRun {
  /** Logical alias of THIS collection. */
  targetCollection: CollectionAlias;
  route: CollectionRouteSpec;
  /** Absolute, project-admitted paths; given → the directory walk is skipped (admission still applies). */
  preScannedFiles?: string[];
  registryExtras?: CollectionRunRegistryExtras;
}
