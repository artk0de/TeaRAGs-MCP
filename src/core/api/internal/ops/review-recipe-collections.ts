/**
 * The recipes collections of the project under review (bd
 * tea-rags-mcp-hyp8y.1.10), whichever of its collections the review addresses.
 * The reviewed tree's collections.yml decides which exist, as it does for
 * `find_recipe`; the registry stands in when that declaration cannot be read. A
 * declared collection with no index is listed without a `collectionName`, so
 * the section can name it instead of answering as if the project had none.
 */

import type { CollectionDeclaration } from "../../../contracts/types/project-config.js";
import type { RegistryLookup } from "../../../contracts/types/registry.js";
import { compileCollectionScope } from "../../../primitives/paths/index.js";
import { childrenOfParent, type IndexExistenceCheck } from "../collection-resolver.js";
import type { ReviewRecipeCollection } from "./review-sections/index.js";

/** Reads what a tree root's collections.yml declares; undefined when it cannot be read. */
export type CollectionDeclarationsReader = (
  root: string,
) => readonly Pick<CollectionDeclaration, "name" | "type" | "include" | "exclude">[] | undefined;

export async function resolveReviewRecipeCollections(
  deps: {
    registry: RegistryLookup;
    collectionDeclarationsOf?: CollectionDeclarationsReader;
    indexExists?: IndexExistenceCheck;
  },
  addressedCollectionName: string,
  treeRoot: string | undefined,
): Promise<ReviewRecipeCollection[]> {
  const { registry, collectionDeclarationsOf, indexExists } = deps;
  const entry = registry.get(addressedCollectionName);
  const parent = entry?.parent === undefined ? entry : registry.get(entry.parent);
  if (!parent) return [];
  const registered = childrenOfParent(registry, parent);
  const declared =
    collectionDeclarationsOf?.(treeRoot ?? parent.path) ??
    registered.map(({ childName, collectionName, collectionType, scope }) => ({
      name: childName ?? collectionName,
      type: collectionType,
      include: scope?.include ?? [],
      exclude: scope?.exclude ?? [],
    }));
  return Promise.all(
    declared
      .filter(({ type }) => type === "recipes")
      .map(async ({ name, include, exclude }) => {
        const collectionName = registered.find(
          (child) => (child.childName ?? child.collectionName) === name,
        )?.collectionName;
        const isIndexed =
          collectionName !== undefined && (indexExists === undefined || (await indexExists(collectionName)));
        return {
          name,
          ...(isIndexed ? { collectionName } : {}),
          admits: compileCollectionScope({ include, exclude }),
        };
      }),
  );
}
