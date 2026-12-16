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

/**
 * The children of a parent among `entries` (`parent === parentCollectionName`),
 * sorted by `childName` in code-unit order, not locale order: the catalog must
 * list the same way on every host. The one ordering every child listing uses.
 */
export function childEntriesOf(entries: Iterable<CollectionEntry>, parentCollectionName: string): CollectionEntry[] {
  return [...entries]
    .filter((entry) => entry.parent === parentCollectionName)
    .sort((a, b) => {
      const left = a.childName ?? "";
      const right = b.childName ?? "";
      return left < right ? -1 : left > right ? 1 : 0;
    });
}
