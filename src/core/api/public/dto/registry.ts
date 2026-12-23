/**
 * Registry domain DTOs — the answer shapes of registry maintenance.
 */

import type { EmptyAnswerExplanation } from "../../../contracts/types/empty-answer.js";
import type { CollectionContentType, EmbeddingIdentityDrift } from "../../../contracts/types/project-config.js";
import type { ProjectInfo, ProjectListingRow } from "../../../contracts/types/registry.js";
import type { RejectedRecipeFile } from "../../../types.js";

/**
 * `list_projects` request — `project` narrows the answer to that one alias;
 * `collection` (with `project` only) to one sub-collection's card.
 */
export interface ListProjectsRequest {
  project?: string;
  collection?: string;
}

/**
 * One collection's full card (`list_projects(project, collection)`): what it
 * holds, read from the registry and the collection's index stats — never a scan.
 */
export interface CollectionCatalogCard {
  /** Declared name; `main` for the project's own collection. */
  name: string;
  collectionName: string;
  type: CollectionContentType;
  description: string;
  model: string;
  files?: number;
  chunks: number;
  indexedAt: string;
  /** Routing globs; absent on `main` (it holds the remainder). */
  include?: string[];
  exclude?: string[];
  /** Top languages by share of the collection's chunks, in whole percent. */
  languages?: { language: string; percent: number }[];
  /** Largest top-level directories by file count. */
  topDirs?: { dir: string; files: number }[];
}

/**
 * `list_projects` answer. Default: compact `rows` (alias → path lookup). With
 * `project`: that ONE project's full registry record in `projects`. An unknown
 * alias carries `empty` (unknownProject + nearest aliases) and no rows.
 */
export interface ListProjectsResponse {
  projects: (ProjectListingRow | ProjectInfo)[];
  /** With `project` whose project has sub-collections: one capped text row per collection, `main` included. */
  collections?: string;
  /** With `project` + `collection`: that collection's card. */
  collection?: CollectionCatalogCard;
  /** Without `project`, when any group exists: group name → member project aliases. */
  groups?: Record<string, string[]>;
  empty?: EmptyAnswerExplanation;
}

/** `register_group` request — a group name and its member project aliases. */
export interface ProjectGroupRegistrationRequest {
  name: string;
  projects: readonly string[];
}

/** `register_group` answer: the group as stored (members deduplicated, order kept). */
export interface ProjectGroupRegistration {
  name: string;
  projects: string[];
}

/** `unregister_group` answer. Idempotent: `removed: false` when no such group. */
export interface ProjectGroupRemoval {
  name: string;
  removed: boolean;
}

/**
 * Sub-collection state of a project, for `get_index_status`: each registered
 * child, the orphans (registered, no longer declared) and whether any routing
 * stamp differs from the fingerprint of the current declarations.
 */
export interface ProjectCollectionsStatus {
  /** The parent's alias — addresses the commands the report prints. */
  alias: string;
  children: {
    name: string;
    filesCount?: number;
    indexedAt: string;
    routingChanged: boolean;
    /** Switched off by the collections config: index kept, not updated, not searched. Absent → enabled. */
    disabled?: true;
    /** Embedding identity the child's next incremental run keeps against its declaration (bd tea-rags-mcp-bp46g.2). */
    envDrift?: EmbeddingIdentityDrift[];
    /** Recipe files this collection rejected, with their reasons (bd tea-rags-mcp-hyp8y); absent when none. */
    rejectedRecipeFiles?: RejectedRecipeFile[];
  }[];
  orphans: string[];
  routingChanged: boolean;
}

/**
 * A registry entry whose project directory is gone from disk.
 *
 * Deliberately narrower than `CollectionEntry`: a sweep reports WHICH entry
 * lost its directory and how much index sits behind it, not the embedding
 * endpoints or the env snapshot of the run that produced it.
 */
export interface StaleProjectEntry {
  collectionName: string;
  /** Alias the entry holds, or null when it never got one. */
  name: string | null;
  path: string;
  chunksCount: number;
  indexedAt: string;
  /**
   * Whether the sweep may remove this entry. The verdict is the op's, and it
   * travels here so no consumer re-derives it — a CLI that decided for itself
   * could purge a collection the op keeps, or remove an entry whose footprint
   * it never purged.
   */
  prunable: boolean;
  /** Source collection when the entry is a worktree clone. */
  worktreeOf?: string;
  /** Worktree name — what `tea-rags worktree remove` takes. */
  worktreeName?: string;
}

/**
 * How a registry request addresses ONE project: by its alias, by the
 * directory it was registered at, or by its collection. Exactly one — the op
 * rejects several and none.
 *
 * `path` exists because `index-codebase <path>` registers a project WITHOUT an
 * alias, and a name-only address left that entry unreachable (bd
 * tea-rags-mcp-usbb5). It is resolved by the same rule every path-addressed
 * reader uses, so any spelling that finds the collection finds the entry.
 */
export interface ProjectRegistryAddress {
  name?: string;
  path?: string;
  /**
   * Logical collection name (`code_<hash>`). The one address that survives
   * an entry whose path no longer derives its collection — what the CLI
   * purge hint falls back to.
   */
  collection?: string;
}

/** What a stale-entry sweep removed and what it deliberately left behind. */
export interface StaleProjectPruneReport {
  removed: StaleProjectEntry[];
  /**
   * Stale entries still in the registry: the NAMED ones (their alias re-points
   * on the next `register`) plus anything the caller blocked.
   */
  kept: StaleProjectEntry[];
}
