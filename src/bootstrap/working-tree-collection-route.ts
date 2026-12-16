/**
 * The sub-collection route the working-tree overlay narrows a view's changed
 * files to (bd tea-rags-mcp-a9b3): a child admits its own scope, a parent with
 * children the remainder of their scopes, anything else everything. Read from
 * the registry at view time, so a glob edit takes effect with the next index.
 */
import type { CollectionEntry } from "../core/contracts/types/registry.js";
import { compileCollectionRoute, type CollectionRouteMatcher } from "../core/primitives/paths/index.js";

export interface WorkingTreeCollectionRouteRegistryDeps {
  get: (collectionName: string) => CollectionEntry | null | undefined;
  childrenOf: (parentCollectionName: string) => CollectionEntry[];
}

export function createWorkingTreeCollectionRoute(
  registry: WorkingTreeCollectionRouteRegistryDeps,
): (collectionName: string) => CollectionRouteMatcher | undefined {
  return (collectionName) => {
    const entry = registry.get(collectionName);
    if (!entry) return undefined;
    if (entry.parent !== undefined) {
      return entry.scope ? compileCollectionRoute({ kind: "child", scope: entry.scope }) : undefined;
    }
    const childScopes = registry.childrenOf(collectionName).flatMap((child) => (child.scope ? [child.scope] : []));
    return childScopes.length > 0 ? compileCollectionRoute({ kind: "remainder", childScopes }) : undefined;
  };
}
