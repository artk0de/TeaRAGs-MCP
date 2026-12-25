/**
 * Project config directory contract (`<root>/.tea-rags/`, bd tea-rags-mcp-fl2q.1.1).
 *
 * The filesystem adapter `ProjectConfigDir` produces these; the registry domain
 * consumes a parsed `ProjectConfigEnv` and never reads the files itself.
 */

import type { CollectionScope } from "./collection-route.js";

/** File a project-config value came from: the committed file or its uncommitted overlay. */
export type ProjectConfigSource = "config.yml" | "config.local.yml";

export interface ProjectConfigEnv {
  /** Canonical registry env keys → string values, local overlay applied. */
  env: Record<string, string>;
  /** Which file each key's winning value came from. */
  sourceOf: Record<string, ProjectConfigSource>;
}

/** What a collection holds; federated search prunes collections by it (spec §7). */
export type CollectionContentType = "code" | "tests" | "docs" | "config" | "recipes" | "other";

export const COLLECTION_CONTENT_TYPES: readonly CollectionContentType[] = [
  "code",
  "tests",
  "docs",
  "config",
  "recipes",
  "other",
];

/** `include` of a `recipes` declaration that writes none; every other type must write one. */
export const DEFAULT_RECIPES_INCLUDE: readonly string[] = ["recipes/**/*.md"];

/** Reserved name of the project's own collection: the admitted set minus every sub-collection. */
export const MAIN_COLLECTION_NAME = "main";

export const DEFAULT_MAIN_COLLECTION_DESCRIPTION = "everything not in a sub-collection";

/** One validated sub-collection of `collections.yml` or, when `localOnly`, of `collections.local.yml`. */
export interface CollectionDeclaration {
  /** Validated, never "main". */
  name: string;
  description: string;
  type: CollectionContentType;
  /** Picomatch globs relative to the root; non-empty (`DEFAULT_RECIPES_INCLUDE` for a recipes one that writes none). */
  include: string[];
  /** `[]` when absent. */
  exclude: string[];
  /** Include Git-ignored files matching this collection. Context exclusions still apply. */
  includeIgnored?: boolean;
  /** Canonical registry keys; `collections.local.yml` wins per key. */
  env: Record<string, string>;
  /** `docDrift.ignore: true` → doc drift ignores every doc this collection routes. Absent → not ignored. */
  docDrift?: { ignore: boolean };
  /**
   * `false` → declared but switched off: its files stay routed to it (never to
   * main), no run indexes them and no search reads its kept index. Absent →
   * enabled. `collections.local.yml` wins over `collections.yml`.
   */
  enabled?: false;
  /** Declared by `collections.local.yml` alone: this machine's own collection. Absent → committed. */
  localOnly?: true;
}

/** A sub-collection's declared scope with the content type that decides who wins a shared file. */
export interface TypedCollectionScope extends CollectionScope {
  type?: CollectionContentType;
}

export interface CollectionsConfig {
  /** Declaration order. */
  collections: CollectionDeclaration[];
  /** The project's own collection: description and type only. */
  main: { description: string; type: CollectionContentType };
}

/** An embedding-identity key whose declared value disagrees with the one the index was built with. */
export interface EmbeddingIdentityDrift {
  /** Canonical registry env key, e.g. "EMBEDDING_MODEL". */
  key: string;
  declared: string;
  indexed: string;
  /** `collections.yml`: a sub-collection's declaration env (`collections.local.yml` applied). */
  source: ProjectConfigSource | "collections.yml" | "env";
}

/** `docDrift` of config.yml ⊕ config.local.yml: picomatch globs relative to the root, union of both files. */
export interface ProjectConfigDocDrift {
  ignore: string[];
}

/**
 * The scopes whose docs doc drift ignores for a collection — `config.yml`
 * `docDrift.ignore` globs and each `docDrift.ignore: true` sub-collection route.
 * Empty → nothing beyond the built-in archive is left out.
 */
export type DocDriftIgnoreLookup = (collectionName: string) => readonly CollectionScope[];
