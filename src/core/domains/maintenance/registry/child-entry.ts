import type { CollectionEntry } from "../../../contracts/types/registry.js";

/**
 * Whether a registry entry is a sub-collection child (bd tea-rags-mcp-fl2q.2).
 * A child shares its parent's `path`, so every path-based lookup and every
 * same-repository scan skips it — the parent is the unit a path addresses.
 * The one predicate those skips call.
 */
export function isChildEntry(entry: Pick<CollectionEntry, "parent">): boolean {
  return typeof entry.parent === "string";
}
