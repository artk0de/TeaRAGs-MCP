/** Live reads of a project root's sub-collection declarations for the composition roots. */
import { ProjectConfigDir } from "../core/adapters/filesystem/project-config-dir.js";
import type { DeclaredCollections } from "../core/contracts/types/federated-search.js";
import type { CollectionDeclaration } from "../core/contracts/types/project-config.js";

/** `root`'s sub-collection declarations; undefined when they cannot be read. */
export function readCollectionDeclarations(root: string): readonly CollectionDeclaration[] | undefined {
  try {
    return new ProjectConfigDir(root).readCollections().collections;
  } catch {
    return undefined;
  }
}

/**
 * The sub-collection names `root` declares, and which of them are switched off
 * (bd tea-rags-mcp-bp46g.7, qcd28). An unreadable declaration answers
 * undefined, so a broken file never hides a collection from search.
 */
export function readDeclaredCollections(root: string): DeclaredCollections | undefined {
  const declarations = readCollectionDeclarations(root);
  if (declarations === undefined) return undefined;
  const byName = new Map(declarations.map((declaration) => [declaration.name, declaration]));
  return {
    has: (name) => byName.has(name),
    isDisabled: (name) => byName.get(name)?.enabled === false,
  };
}
