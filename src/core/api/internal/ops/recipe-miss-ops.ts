/**
 * The `find_recipe` lookups a project had no sure rule for (bd
 * tea-rags-mcp-hyp8y.5): which project's list a tree belongs to, and the read
 * side behind `tea-rags recipes misses`. `RecipeOps#findRecipe` writes them.
 */

import type { RecipeMissStore } from "../../../adapters/filesystem/recipe-miss-store.js";
import type { RecipeMiss } from "../../../contracts/types/recipe.js";
import type { CollectionEntry, RegistryLookup } from "../../../contracts/types/registry.js";
import { InvalidParameterError } from "../../public/errors.js";
import { projectAliasOf, requireCollectionFamily } from "../collection-resolver.js";

export interface RecipeMissReport {
  /** Alias of the project the list belongs to. */
  project: string;
  /** Entries kept, the ones past `limit` included. */
  total: number;
  /** Newest first. */
  misses: RecipeMiss[];
}

/** The project whose list a lookup in `parent` belongs to: the source project of a worktree clone while it is registered, else `parent`. */
export function recipeMissOwnerOf(registry: RegistryLookup, parent: CollectionEntry): CollectionEntry {
  return (parent.worktreeOf === undefined ? null : registry.get(parent.worktreeOf)) ?? parent;
}

export function listRecipeMisses(
  { registry, missStore }: { registry: RegistryLookup; missStore: Pick<RecipeMissStore, "list"> },
  { project, path, limit }: { project?: string; path?: string; limit?: number },
): RecipeMissReport {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new InvalidParameterError("limit", `takes 1 or more, got ${limit}`);
  }
  const owner = recipeMissOwnerOf(registry, requireCollectionFamily(registry, { project, path }).parent);
  const misses = missStore.list(owner.collectionName);
  return { project: projectAliasOf(owner), total: misses.length, misses: misses.slice(0, limit) };
}
