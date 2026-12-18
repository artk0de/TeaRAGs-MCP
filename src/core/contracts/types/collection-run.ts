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
  /**
   * Main's run only: project-relative POSIX paths of the admitted files the
   * project's docs-type sub-collections own (bd tea-rags-mcp-u7z8h), so the
   * parent's doc-reference hook covers markdown whose own run has no codegraph.
   * Absent when the project declares no docs sub-collection.
   */
  subCollectionDocFiles?: string[];
}
