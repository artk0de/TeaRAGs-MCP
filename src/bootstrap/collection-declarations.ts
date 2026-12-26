/** Live reads of what a project root declares under `.tea-rags/`, for the composition roots. */
import { ProjectConfigDir } from "../core/adapters/filesystem/project-config-dir.js";
import type { DeclaredCollections } from "../core/contracts/types/federated-search.js";
import type { CollectionDeclaration } from "../core/contracts/types/project-config.js";
import type { ProjectTermsReading } from "../core/contracts/types/project-terms.js";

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

/**
 * `root`'s declared terms, read on every call so an edit applies at once. An
 * invalid file counts as no file and never throws; `refusal` carries why.
 */
export function readProjectTerms(root: string): ProjectTermsReading {
  try {
    return { terms: new ProjectConfigDir(root).readTerms() };
  } catch (error) {
    return { terms: [], refusal: error instanceof Error ? error.message : String(error) };
  }
}
