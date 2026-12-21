/**
 * The sub-collection route the working-tree overlay narrows a view's changed
 * files to (bd tea-rags-mcp-a9b3): a child admits its own scope, a parent with
 * children the remainder of their scopes, anything else everything. Read from
 * the registry at view time, so a glob edit takes effect with the next index.
 *
 * The remainder subtracts only the children collections.yml still declares (bd
 * tea-rags-mcp-8pozk): an orphan's files route to main at index time
 * (`mainRouteOf`) and in review (`reviewCollectionOwners`), so main's overlay
 * and contains hits keep them too — by the same `orphanPredicateOf`.
 */
import { orphanPredicateOf, type DeclaredCollectionsReader } from "../core/api/index.js";
import type { CollectionEntry } from "../core/contracts/types/registry.js";
import { compileCollectionRoute, type CollectionRouteMatcher } from "../core/primitives/paths/index.js";

export interface WorkingTreeCollectionRouteRegistryDeps {
  get: (collectionName: string) => CollectionEntry | null | undefined;
  childrenOf: (parentCollectionName: string) => CollectionEntry[];
}

/**
 * `declaredCollectionsOf` omitted → every registered child counts as declared.
 * The route takes the addressed tree's root: orphans are judged by THAT tree's
 * collections config (`orphanPredicateOf`), as federation, status and review
 * judge them; omitted → the parent's own root.
 */
export function createWorkingTreeCollectionRoute(
  registry: WorkingTreeCollectionRouteRegistryDeps,
  declaredCollectionsOf?: DeclaredCollectionsReader,
): (collectionName: string, treeRoot?: string) => CollectionRouteMatcher | undefined {
  return (collectionName, treeRoot) => {
    const entry = registry.get(collectionName);
    if (!entry) return undefined;
    if (entry.parent !== undefined) {
      return entry.scope ? compileCollectionRoute({ kind: "child", scope: entry.scope }) : undefined;
    }
    const isOrphan = orphanPredicateOf(entry, declaredCollectionsOf, treeRoot);
    const childScopes = registry
      .childrenOf(collectionName)
      .flatMap((child) => (child.scope && !isOrphan(child) ? [child.scope] : []));
    return childScopes.length > 0 ? compileCollectionRoute({ kind: "remainder", childScopes }) : undefined;
  };
}
