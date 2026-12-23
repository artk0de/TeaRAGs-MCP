/**
 * Request-to-search-target resolution: which collections a search request
 * addresses — one, or a federated set over lists, `*` and groups. The
 * collection-family rules it reads them by stay in `collection-resolver.ts`.
 */

import { resolve } from "node:path";

import {
  ALL_COLLECTIONS_SELECTOR,
  type AddressListSelector,
  type CollectionSelector,
  type FederatedSearchTarget,
  type FederatedTargetDegradation,
} from "../../contracts/types/federated-search.js";
import { MAIN_COLLECTION_NAME } from "../../contracts/types/project-config.js";
import type {
  CollectionEntry,
  ProjectGroupLookup,
  RegistryLookup,
  ResolveInput,
} from "../../contracts/types/registry.js";
import { isChildEntry } from "../../domains/maintenance/registry/index.js";
import { InvalidParameterError, ProjectNotRegisteredError } from "../public/errors.js";
import {
  childrenOfParent,
  familyOfCollectionName,
  projectAliasOf,
  resolveCollectionFamily,
  subCollectionEntry,
} from "./collection-resolver.js";

/** `resolveSearchTargets` input: the request's addressing fields. */
export interface SearchTargetInput {
  project?: AddressListSelector;
  path?: AddressListSelector;
  group?: string;
  collection?: CollectionSelector;
}

/**
 * What a search request addresses: one collection (handed to the
 * single-collection pipeline with `input`'s scalar `project` / `path` — a list
 * of one is normalized to its element; {@link resolveCollection} rewrites a
 * child name), or a federated set of targets plus the group members that failed.
 */
export type SearchTargetResolution =
  | { kind: "single"; input: ResolveInput }
  | { kind: "federated"; targets: FederatedSearchTarget[]; degraded: FederatedTargetDegradation[] };

/**
 * Resolve a search request's targets (bd tea-rags-mcp-a9b3, spec §6). A list,
 * `*` or a `group` is federated: `*` = main + every registered child but the
 * recipes ones (read by `find_recipe` or by name, hyp8y.1.2) and a
 * group without `collection` = each member's main (both `explicit: false`, the
 * type-prunable ones); named collections are `explicit: true`. A group member
 * lacking a named collection is skipped; a member no longer registered is a
 * `degraded` entry carrying the original error.
 *
 * A `project` or `path` list (bd tea-rags-mcp-xjw2c) is an ad-hoc group — see
 * {@link projectListSearchTargets} / {@link pathListSearchTargets}; a list of
 * one is the scalar request.
 */
export function resolveSearchTargets(
  registry: RegistryLookup,
  groups: ProjectGroupLookup,
  input: SearchTargetInput,
  declaredCollectionsOf?: DeclaredCollectionsReader,
): SearchTargetResolution {
  const { group, collection } = input;
  if (group !== undefined) {
    if (input.project !== undefined || input.path !== undefined) {
      throw new InvalidParameterError("group", "group excludes project and path (one or a list)");
    }
    return groupSearchTargets(registry, groups, group, collection, declaredCollectionsOf);
  }
  const projects = addressListOf("project", input.project);
  const paths = addressListOf("path", input.path);
  if (projects !== undefined && projects.length > 1) {
    if (paths !== undefined) {
      throw new InvalidParameterError("path", "a project list excludes path — each project is read at its root");
    }
    return projectListSearchTargets(registry, projects, collection, declaredCollectionsOf);
  }
  if (paths !== undefined && paths.length > 1) {
    return pathListSearchTargets(registry, paths, collection, projects?.[0], declaredCollectionsOf);
  }
  return singleProjectSearchTargets(
    registry,
    { project: projects?.[0], path: paths?.[0], collection },
    declaredCollectionsOf,
  );
}

/** One addressing field as a list; an empty list addresses nothing and is refused. */
function addressListOf(
  field: "project" | "path",
  value: AddressListSelector | undefined,
): readonly string[] | undefined {
  if (value === undefined) return undefined;
  const list = typeof value === "string" ? [value] : value;
  if (list.length === 0) throw new InvalidParameterError(field, "an empty list addresses nothing");
  return list;
}

/**
 * A `project` list: each alias's targets as a group member's (`*`, names, main),
 * read at its registered root. Unlike a group member, an unregistered alias
 * fails the call — the caller typed it now.
 */
function projectListSearchTargets(
  registry: RegistryLookup,
  aliases: readonly string[],
  collection: CollectionSelector | undefined,
  declaredCollectionsOf?: DeclaredCollectionsReader,
): SearchTargetResolution {
  const targets = aliases.flatMap((alias) => {
    const entry = registry.findByName(alias);
    if (!entry) throw new ProjectNotRegisteredError(alias, registeredAliases(registry));
    return projectSearchTargets(registry, entry, collection, false, declaredCollectionsOf);
  });
  return { kind: "federated", targets: distinctSearchTargets(targets), degraded: [] };
}

/**
 * A `path` list: each working tree resolves its index as a single `path` does
 * ({@link resolveBaseIndexEntry} — an unregistered linked worktree reads its
 * repository's entry), and every target of that project carries the tree.
 */
function pathListSearchTargets(
  registry: RegistryLookup,
  paths: readonly string[],
  collection: CollectionSelector | undefined,
  project: string | undefined,
  declaredCollectionsOf?: DeclaredCollectionsReader,
): SearchTargetResolution {
  // With one `project` the paths are trees of that project — single addressing
  // (project picks the index, path the tree), once per tree.
  const named = project === undefined ? undefined : registry?.findByName?.(project);
  if (project !== undefined && !named) throw new ProjectNotRegisteredError(project, registeredAliases(registry));
  const targets = paths.flatMap((workingTreePath) => {
    const family = resolveCollectionFamily(registry, { project, path: workingTreePath });
    if (!family) {
      throw new InvalidParameterError("path", `no registered project at '${workingTreePath}' — a path list needs one`);
    }
    const orphanRoot = declaredCollectionsOf ? family.root : undefined;
    const targets = projectSearchTargets(registry, family.parent, collection, false, declaredCollectionsOf, orphanRoot);
    return targets.map((target) => ({
      ...target,
      workingTreePath,
    }));
  });
  return { kind: "federated", targets: distinctSearchTargets(targets), degraded: [] };
}

/** One target per collection and working tree, first occurrence kept. */
function distinctSearchTargets(targets: readonly FederatedSearchTarget[]): FederatedSearchTarget[] {
  const seen = new Set<string>();
  return targets.filter((target) => {
    const tree = target.workingTreePath === undefined ? "" : resolve(target.workingTreePath);
    const key = `${target.collectionName}\0${tree}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function singleProjectSearchTargets(
  registry: RegistryLookup,
  input: { project?: string; path?: string; collection?: CollectionSelector },
  declaredCollectionsOf?: DeclaredCollectionsReader,
): SearchTargetResolution {
  const { project, path, collection } = input;
  if (collection === undefined) return { kind: "single", input: { project, path, collection } };
  if (isSingleCollectionName(collection)) {
    // A named orphan still resolves (read it before purging), as a one-target
    // federation so its rows carry `orphan: true` (bd tea-rags-mcp-bp46g.7).
    const orphan = namedOrphanTargetOf(registry, { project, path }, collection, declaredCollectionsOf);
    if (orphan) return { kind: "federated", targets: [orphan], degraded: [] };
    return { kind: "single", input: { project, path, collection } };
  }
  if (project === undefined && path === undefined) {
    throw new InvalidParameterError("collection", "a list or * needs project, path or group");
  }
  const family = resolveCollectionFamily(registry, { project, path });
  if (!family) {
    if (project !== undefined) throw new ProjectNotRegisteredError(project, registeredAliases(registry));
    throw new InvalidParameterError("path", `no registered project at '${path}' — a list or * needs one`);
  }
  const orphanRoot = declaredCollectionsOf ? family.root : undefined;
  return {
    kind: "federated",
    targets: projectSearchTargets(registry, family.parent, collection, true, declaredCollectionsOf, orphanRoot),
    degraded: [],
  };
}

/**
 * The collections an exact-address read (find_symbol) spans when the request
 * names ONE project or path and no `collection`: main first, then the declared
 * children (orphans excluded) — an address is read where it lives, unlike a
 * search, which stays on main (spec §6 Addressing). Undefined for an explicit
 * `collection`, a group, a project / path list, or a project without
 * sub-collections: the single-collection read stands unchanged. A recipes child
 * is part of the family for an address, not for a `contains` text search.
 */
export function addressFamilyTargets(
  registry: RegistryLookup,
  input: SearchTargetInput & { contains?: string | readonly string[] },
  declaredCollectionsOf?: DeclaredCollectionsReader,
): FederatedSearchTarget[] | undefined {
  if (input.collection !== undefined || input.group !== undefined) return undefined;
  const projects = addressListOf("project", input.project);
  const paths = addressListOf("path", input.path);
  if ((projects?.length ?? 0) > 1 || (paths?.length ?? 0) > 1) return undefined;
  const family = resolveCollectionFamily(registry, { project: projects?.[0], path: paths?.[0] });
  if (!family || family.parent.parent !== undefined) return undefined;
  const orphanRoot = declaredCollectionsOf ? family.root : undefined;
  const isOrphan = orphanPredicateOf(family.parent, declaredCollectionsOf, orphanRoot);
  const targets =
    input.contains === undefined
      ? familyTargetsOf(registry, family.parent, isOrphan)
      : generalSearchTargetsOf(registry, family.parent, isOrphan);
  return targets.length > 1 ? targets : undefined;
}

/**
 * The orphan target `name` addresses next to `address`, or undefined when it is
 * no registered orphan — judged by the addressed tree's declarations.
 */
function namedOrphanTargetOf(
  registry: RegistryLookup,
  address: { project?: string; path?: string },
  name: string,
  declaredCollectionsOf: DeclaredCollectionsReader | undefined,
): FederatedSearchTarget | undefined {
  if (declaredCollectionsOf === undefined || name === MAIN_COLLECTION_NAME) return undefined;
  const family = familyOfCollectionName(registry, address, name);
  if (!family) return undefined;
  const { parent } = family;
  const child = childrenOfParent(registry, parent).find((entry) => entry.childName === name);
  if (!child || !orphanPredicateOf(parent, declaredCollectionsOf, family.root)(child)) return undefined;
  return { ...searchTargetOf(parent, child, true), orphan: true };
}

function isSingleCollectionName(collection: CollectionSelector): collection is string {
  return typeof collection === "string" && collection !== ALL_COLLECTIONS_SELECTOR;
}

function registeredAliases(registry: RegistryLookup): string[] {
  return registry
    .list()
    .map((entry) => entry.name)
    .filter((name): name is string => name !== null);
}

/**
 * Every collection of the project a registered collection belongs to, main
 * first, the collection itself excluded (bd tea-rags-mcp-bp46g.3); empty for a
 * project without sub-collections or an unregistered name.
 */
export function siblingCollectionTargetsOf(registry: RegistryLookup, collectionName: string): FederatedSearchTarget[] {
  const entry = registry?.get?.(collectionName);
  const parent = entry ? registry.get(entry.parent ?? entry.collectionName) : null;
  if (!parent) return [];
  return familyTargetsOf(registry, parent, () => false).filter((target) => target.collectionName !== collectionName);
}

/**
 * Main and every child of `parent` but the orphans: one receives no files any
 * more — they route to main (bd tea-rags-mcp-bp46g.7).
 */
function familyTargetsOf(
  registry: RegistryLookup,
  parent: CollectionEntry,
  isOrphan: (entry: CollectionEntry) => boolean,
): FederatedSearchTarget[] {
  return [parent, ...childrenOfParent(registry, parent).filter((child) => !isOrphan(child))].map((entry) =>
    searchTargetOf(parent, entry, false),
  );
}

/**
 * The family a search without a collection name spans, `*` and the type-pruned
 * fan-out built on it: a recipe answers an intent through `find_recipe`, never
 * as a document among general results. Main stays whatever its declared type.
 */
function generalSearchTargetsOf(
  registry: RegistryLookup,
  parent: CollectionEntry,
  isOrphan: (entry: CollectionEntry) => boolean,
): FederatedSearchTarget[] {
  return familyTargetsOf(registry, parent, isOrphan).filter(
    ({ collection, type }) => collection === MAIN_COLLECTION_NAME || type !== "recipes",
  );
}

/**
 * One project's targets for a selector. `undefined` → main only; `*` →
 * {@link generalSearchTargetsOf}; names → those names, which must be declared when
 * `requireDeclared`; otherwise (a group member) an undeclared one is skipped (spec §6).
 */
function projectSearchTargets(
  registry: RegistryLookup,
  parent: CollectionEntry,
  collection: CollectionSelector | undefined,
  requireDeclared: boolean,
  declaredCollectionsOf?: DeclaredCollectionsReader,
  treeRoot?: string,
): FederatedSearchTarget[] {
  if (collection === undefined) return [searchTargetOf(parent, parent, false)];
  const isOrphan = orphanPredicateOf(parent, declaredCollectionsOf, treeRoot);
  if (collection === ALL_COLLECTIONS_SELECTOR) return generalSearchTargetsOf(registry, parent, isOrphan);
  const names = typeof collection === "string" ? [collection] : collection;
  const targets: FederatedSearchTarget[] = [];
  const pushNamed = (entry: CollectionEntry): void => {
    const target = searchTargetOf(parent, entry, true);
    targets.push(isOrphan(entry) ? { ...target, orphan: true } : target);
  };
  for (const name of names) {
    if (requireDeclared) {
      pushNamed(subCollectionEntry(registry, parent, name));
      continue;
    }
    const declared =
      name === MAIN_COLLECTION_NAME
        ? parent
        : childrenOfParent(registry, parent).find((child) => child.childName === name);
    if (declared) pushNamed(declared);
  }
  return targets;
}

/**
 * Reads the sub-collection names a project root's collections.yml declares;
 * undefined when the root's declaration cannot be read (every child counts as declared).
 */
export type DeclaredCollectionsReader = (root: string) => ReadonlySet<string> | undefined;

/**
 * Whether a registered child of `parent` is an orphan — registered but no longer
 * declared, the rule `ProjectCollectionsStatusOps#statusOf` reports orphans by.
 * The declarations read are `treeRoot`'s — the addressed tree's counterpart of
 * `parent.path` (`CollectionFamily#root`) — so a linked worktree judges by its
 * own collections config, as status does; omitted → the parent's own root.
 * No reader, or an unreadable declaration → nothing is an orphan.
 */
export function orphanPredicateOf(
  parent: CollectionEntry,
  declaredCollectionsOf: DeclaredCollectionsReader | undefined,
  treeRoot: string = parent.path,
): (entry: CollectionEntry) => boolean {
  const declared = declaredCollectionsOf?.(treeRoot);
  if (declared === undefined) return () => false;
  return (entry) =>
    entry.parent === parent.collectionName && entry.childName !== undefined && !declared.has(entry.childName);
}

function groupSearchTargets(
  registry: RegistryLookup,
  groups: ProjectGroupLookup,
  group: string,
  collection: CollectionSelector | undefined,
  declaredCollectionsOf?: DeclaredCollectionsReader,
): SearchTargetResolution {
  const members = groups.groupMembers(group);
  if (members === null) {
    const registered = [...groups.groupNames()].sort();
    throw new InvalidParameterError(
      "group",
      `unknown group '${group}' — registered: ${registered.length > 0 ? registered.join(", ") : "(none)"}`,
    );
  }
  const targets: FederatedSearchTarget[] = [];
  const degraded: FederatedTargetDegradation[] = [];
  for (const alias of members) {
    const member = registry.findByName(alias);
    if (!member) {
      const error = new ProjectNotRegisteredError(alias, registeredAliases(registry));
      degraded.push({
        project: alias,
        collection: MAIN_COLLECTION_NAME,
        error: { code: error.code, message: error.message },
      });
      continue;
    }
    targets.push(...projectSearchTargets(registry, member, collection, false, declaredCollectionsOf));
  }
  return { kind: "federated", targets, degraded };
}

function searchTargetOf(parent: CollectionEntry, entry: CollectionEntry, explicit: boolean): FederatedSearchTarget {
  const child = entry !== parent && isChildEntry(entry);
  return {
    project: projectAliasOf(parent),
    collection: entry === parent ? MAIN_COLLECTION_NAME : (entry.childName ?? entry.collectionName),
    collectionName: entry.collectionName,
    path: parent.path,
    type: entry.collectionType ?? (child ? "other" : "code"),
    explicit,
  };
}
