/**
 * Request-to-collection resolution.
 *
 * Lives in `api/internal` rather than `infra` because it is input validation:
 * it consults the project registry and throws `InputValidationError` subclasses,
 * which `.claude/rules/typed-errors.md` places in the api layer ("facades
 * validate input"). The foundation keeps only the stateless helpers
 * (`validatePath`, `resolveCollectionName`) that every layer needs.
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import { validatePathSync } from "../../adapters/filesystem/path-canonicalization.js";
import { findGitToplevel, resolveGitCommonDir } from "../../adapters/vcs/index.js";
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
  PathCollectionResolver,
  ProjectGroupLookup,
  RegistryLookup,
  ResolveInput,
} from "../../contracts/types/registry.js";
import type { WorkingTree } from "../../contracts/types/working-tree.js";
import { CollectionNotFoundError } from "../../domains/explore/errors/index.js";
import { childEntriesOf, isChildEntry } from "../../domains/maintenance/registry/index.js";
import { collectionAliasOfRegistryEntry, resolveCollectionName } from "../../primitives/ids/index.js";
import {
  CollectionListNotSupportedError,
  CollectionNotProvidedError,
  InvalidParameterError,
  ProjectNotRegisteredError,
  StaleProjectAliasError,
  SubmoduleNotIndexedError,
  UnknownSubCollectionError,
} from "../public/errors.js";

/** Declared in `contracts/types/registry.ts`; re-exported for this file's callers. */
export type { ResolveInput };

/**
 * Resolve a collection identifier from a request.
 *
 * Priority:
 *   1. `collection` — explicit Qdrant collection name, used as-is.
 *   2. `project` — registry lookup by sticky name; throws if unknown.
 *   3. `path` — deterministic hash of the absolute path.
 *   4. none — CollectionNotProvidedError.
 */
export function resolveCollection(
  registry: RegistryLookup,
  input: ResolveInput,
): { collectionName: string; path?: string } {
  if (input.collection) {
    if (input.collection === ALL_COLLECTIONS_SELECTOR) throw new CollectionListNotSupportedError("This call");
    const parent = familyOfCollectionName(registry, input, input.collection)?.parent ?? null;
    // A project that declares no sub-collection keeps the pre-collections
    // meaning: the name is a raw Qdrant collection (spec §6, additive).
    if (!parent || (input.collection !== MAIN_COLLECTION_NAME && childrenOfParent(registry, parent).length === 0)) {
      return { collectionName: input.collection, path: input.path };
    }
    const target = subCollectionEntry(registry, parent, input.collection);
    return { collectionName: target.collectionName, path: input.path ?? parent.path };
  }
  if (input.project) {
    const entry = registry.findByName(input.project);
    if (!entry) {
      const available = registry
        .list()
        .map((e) => e.name)
        .filter((n): n is string => n !== null);
      throw new ProjectNotRegisteredError(input.project, available);
    }
    // Stale-alias guard: registry retains entries from removed worktrees /
    // moved repos. Without this check, callers operate on a phantom path
    // (resolving the alias silently to a deleted directory) and either
    // index 0/0 files or read stale stats from the surviving Qdrant
    // collection. Empty path means recoverFromQdrant stub — handled by
    // ProjectPathMissingError downstream, NOT a stale alias.
    if (entry.path && !existsSync(resolve(entry.path))) {
      throw new StaleProjectAliasError(input.project, entry.path);
    }
    return { collectionName: entry.collectionName, path: entry.path };
  }
  if (input.path) {
    // Registry-aware path lookup: when a project alias was moved (its
    // worktree relocated; `register_project` re-pointed the existing entry
    // at the new path), the original `collectionName` stays with the
    // entry. Path-based callers must honor that mapping — otherwise they
    // would derive a fresh `code_<newhash>` and operate on a brand-new
    // empty collection while the actual indexed data still lives under
    // the old `collectionName`. Fallback to the deterministic hash only
    // when the path is not yet registered.
    //
    // CANONICALIZE ON A MISS (bd tea-rags-mcp-dxa9w). Entries are recorded
    // realpath'd and `findByPath` is an exact string compare, so a trailing
    // slash, a `..` segment or a symlinked ancestor would miss the entry and
    // fall through to the hash — this function's own defect, at its own door.
    // Callers hand over raw request paths (the MCP auto-update hint passes the
    // tool argument verbatim), so the rule belongs here rather than in each
    // caller's discipline. It also pins the HASH to the canonical spelling, so
    // an unregistered path resolves to the same name a later index writes it
    // under.
    //
    // The plain `resolve` is tried FIRST, and it is not only about sparing this
    // function — which sits on the serving query path — a blocking realpath per
    // request. `resolve` already normalizes a trailing slash and a `..`, and an
    // entry written by a pre-canonicalization writer (the old worktree
    // provisioner recorded a bare `resolve`) is findable ONLY by this spelling.
    // A hit is canonical by construction: it equals the entry's own path.
    //
    // The optional-chain guards against test stubs that predate
    // findByPath — those stubs imply no rename ever happened, so the
    // hash fallback is correct for their fixture.
    const resolvedPath = resolve(input.path);
    const direct = registry?.findByPath?.(resolvedPath);
    if (direct) return { collectionName: direct.collectionName, path: resolvedPath };

    const canonicalPath = validatePathSync(input.path);
    const entry = canonicalPath === resolvedPath ? undefined : registry?.findByPath?.(canonicalPath);
    return {
      collectionName: entry?.collectionName ?? resolveCollectionName(canonicalPath),
      path: canonicalPath,
    };
  }
  throw new CollectionNotProvidedError();
}

/**
 * The collection family a request addresses: the registered parent its
 * sub-collection names are read against, and the root of the tree the request
 * reads that family in.
 */
export interface CollectionFamily {
  parent: CollectionEntry;
  /**
   * The addressed tree's counterpart of `parent.path` — a linked worktree's
   * root for a request made there, `parent.path` for one made at the parent.
   * Computed on first read: a caller that only needs the parent pays no git.
   */
  readonly root: string;
}

/**
 * The ONE owner of "which family does this request address" (bd
 * tea-rags-mcp-duzh1): `project` → the entry of that alias; `path` → the entry
 * registered at it, else the base index `resolveWorkingTree` reaches through
 * the same-repository chain — so a linked worktree or a subdirectory addresses
 * the main checkout's family exactly as a read there resolves its index. Null
 * when neither is given or nothing is registered there: a `collection` then
 * keeps its raw Qdrant-name meaning (spec §6, "Part 3 is additive"). A path
 * that does not exist keeps the exact lookup only — it has no tree to resolve.
 */
export function resolveCollectionFamily(
  registry: RegistryLookup,
  address: { project?: string; path?: string },
): CollectionFamily | null {
  if (address.project !== undefined) {
    const parent = registry?.findByName?.(address.project) ?? null;
    if (!parent) return null;
    const treePath = address.path;
    if (treePath === undefined) return { parent, root: parent.path };
    let root: string | undefined;
    return {
      parent,
      get root() {
        root ??= requireSameRepositoryTree(address, treePath, parent.path || undefined);
        return root;
      },
    };
  }
  if (address.path === undefined) return null;
  const requestPath = resolve(address.path);
  const registered = registry?.findByPath?.(requestPath);
  if (registered) return { parent: registered, root: registered.path };
  if (!existsSync(requestPath)) return null;
  const workingTree = resolveWorkingTree(registry, { path: address.path });
  const parent = registry?.get?.(workingTree.baseIndex.collectionName) ?? null;
  return parent && !isChildEntry(parent) ? { parent, root: workingTree.root } : null;
}

/**
 * The family ONE collection name is read against. A raw Qdrant name never
 * needed a family, so an address the working-tree chain cannot settle — a
 * repository indexed under several projects, an unindexed submodule — leaves
 * it passing through as before (null). Only a name that needs the family —
 * `main`, or the declared name of some registered child — surfaces the error.
 */
function familyOfCollectionName(
  registry: RegistryLookup,
  address: { project?: string; path?: string },
  name: string,
): CollectionFamily | null {
  try {
    return resolveCollectionFamily(registry, address);
  } catch (error) {
    if (!(error instanceof InvalidParameterError || error instanceof SubmoduleNotIndexedError)) throw error;
    const needsFamily =
      name === MAIN_COLLECTION_NAME ||
      (registry?.list?.() ?? []).some((entry) => isChildEntry(entry) && entry.childName === name);
    if (needsFamily) throw error;
    return null;
  }
}

/**
 * A parent's registered sub-collections, derived from `list()` (the
 * `RegistryLookup` port has no `childrenOf`), in the catalog's order.
 */
function childrenOfParent(registry: RegistryLookup, parent: CollectionEntry): CollectionEntry[] {
  return childEntriesOf(registry?.list?.() ?? [], parent.collectionName);
}

/**
 * The entry a collection `name` next to `parent` addresses: `main` → the
 * parent; a declared child name → that child. A raw collection name the
 * registry knows (the parent's, a child's, a worktree clone's) is accepted
 * unchanged for compatibility; anything else is an unknown sub-collection.
 */
function subCollectionEntry(registry: RegistryLookup, parent: CollectionEntry, name: string): CollectionEntry {
  if (name === MAIN_COLLECTION_NAME) return parent;
  const children = childrenOfParent(registry, parent);
  const declared = children.find((child) => child.childName === name);
  if (declared) return declared;
  if (name === parent.collectionName) return parent;
  const known = children.find((child) => child.collectionName === name) ?? registry?.get?.(name);
  if (known) return known;
  throw new UnknownSubCollectionError(projectAliasOf(parent), name, [
    MAIN_COLLECTION_NAME,
    ...children.map((child) => child.childName ?? child.collectionName),
  ]);
}

function projectAliasOf(entry: CollectionEntry): string {
  return entry.name ?? entry.collectionName;
}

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
 * `*` or a `group` is federated: `*` = main + every registered child and a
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
 * sub-collections: the single-collection read stands unchanged.
 */
export function addressFamilyTargets(
  registry: RegistryLookup,
  input: SearchTargetInput,
  declaredCollectionsOf?: DeclaredCollectionsReader,
): FederatedSearchTarget[] | undefined {
  if (input.collection !== undefined || input.group !== undefined) return undefined;
  const projects = addressListOf("project", input.project);
  const paths = addressListOf("path", input.path);
  if ((projects?.length ?? 0) > 1 || (paths?.length ?? 0) > 1) return undefined;
  const family = resolveCollectionFamily(registry, { project: projects?.[0], path: paths?.[0] });
  if (!family || family.parent.parent !== undefined) return undefined;
  const orphanRoot = declaredCollectionsOf ? family.root : undefined;
  const targets = projectSearchTargets(
    registry,
    family.parent,
    ALL_COLLECTIONS_SELECTOR,
    false,
    declaredCollectionsOf,
    orphanRoot,
  );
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
  return projectSearchTargets(registry, parent, ALL_COLLECTIONS_SELECTOR, false).filter(
    (target) => target.collectionName !== collectionName,
  );
}

/**
 * One project's targets for a selector. `undefined` → main only; `*` → main +
 * every child; names → those names, which must be declared when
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
  if (collection === ALL_COLLECTIONS_SELECTOR) {
    // An orphan receives no files any more — they route to main — so `*` and
    // the type-pruned fan-out built on it leave it out (bd tea-rags-mcp-bp46g.7).
    return [parent, ...childrenOfParent(registry, parent).filter((child) => !isOrphan(child))].map((entry) =>
      searchTargetOf(parent, entry, false),
    );
  }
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

/**
 * The working tree a request reads, and the index it reads that tree against
 * (bd tea-rags-mcp-xi2r9).
 *
 * One MCP server serves every subagent, and only the agent knows which tree it
 * stands in — so its working directory alone has to address both. The tree is
 * the caller's; the index is the lower layer the tree is compared with, which
 * for an unregistered linked worktree is its repository's main checkout. The
 * shape is declared in contracts, where the explore overlay can name it.
 */
export type { WorkingTree };

/**
 * Nearest ancestor (inclusive) holding `.git` — the tree's toplevel. Filesystem
 * only, for the reason `resolveGitCommonDir` is: this sits on the serving query
 * path, where a git spawn per request is the scarce resource. A linked worktree
 * holds a `.git` FILE, so `existsSync` covers both layouts.
 */
export function findWorkingTreeRoot(path: string): string | undefined {
  return findGitToplevel(validatePathSync(path));
}

/**
 * Resolve a request to the {@link WorkingTree} it reads.
 *
 * An explicit `collection` / `project` names the index and keeps
 * {@link resolveCollection}'s rules; a `path` beside it only picks the tree,
 * and must be a checkout of the same repository — reading one repository's tree
 * against another's index would report every file as changed.
 *
 * `path` alone: the index is, in order of preference, an entry registered in
 * the caller's own tree (a worktree clone keeps its own index), one registered
 * in the repository's main checkout, or any entry of the repository; within the
 * preferred group the deepest entry containing `path` wins, and a group with
 * several and none containing `path` is a question only the caller can answer,
 * so it is refused rather than guessed. A tree of no registered repository keeps
 * the path-hash fallback — unless it is a submodule of an indexed superproject,
 * which is refused by name instead of hashing to a collection nobody created.
 *
 * Either way the tree root is the tree's counterpart of the index root (see
 * {@link WorkingTree.root}): an index registered at `<repo>/sub` reads
 * `<tree toplevel>/sub`, not the toplevel (live P2-2).
 *
 * A `path` that does not exist inside a git working tree is refused: walking up
 * from it would silently answer for whatever repository encloses the typo (live
 * P2-9). Outside every repository a missing path keeps the path-hash rule, which
 * addresses an index by the path it was built at and needs no tree on disk. A
 * relative `path` resolves against the process's working directory, which the
 * CLI relies on.
 */
/** Whether the index a request resolved to exists (Qdrant, by its addressed name). */
export type IndexExistenceCheck = (collectionName: string) => Promise<boolean>;

/**
 * {@link resolveWorkingTree} for a READ: the index the tree resolved to must
 * exist, or the read is refused with the typed not-found error every search
 * tool answers (live round-3 D3, bd tea-rags-mcp-xi2r9). Checked before the
 * overlay measures anything, so no marker is ever made for an index nobody
 * created — the graph tools used to answer `[]` with a degraded marker naming
 * a reindex of that phantom collection. An index that exists but carries no
 * commit stamp passes, and the overlay degrades its marker as before. No
 * check wired (unit wiring) → the tree as resolved.
 */
export async function resolveIndexedWorkingTree(
  registry: RegistryLookup,
  input: ResolveInput,
  indexExists: IndexExistenceCheck | undefined,
): Promise<WorkingTree> {
  const workingTree = resolveWorkingTree(registry, input);
  const { collectionName } = workingTree.baseIndex;
  if (indexExists && !(await indexExists(collectionName))) throw new CollectionNotFoundError(collectionName);
  return workingTree;
}

export function resolveWorkingTree(registry: RegistryLookup, input: ResolveInput): WorkingTree {
  if (input.path !== undefined) {
    const absolutePath = resolve(input.path);
    if (!existsSync(absolutePath) && findGitToplevel(dirname(absolutePath)) !== undefined) {
      throw new InvalidParameterError("path", `'${input.path}' does not exist`);
    }
  }
  if (input.collection !== undefined || input.project !== undefined) {
    const resolved = resolveCollection(registry, input);
    const indexRoot =
      input.project !== undefined ? resolved.path : (registry?.get?.(resolved.collectionName)?.path ?? undefined);
    const root = input.path === undefined ? indexRoot : requireSameRepositoryTree(input, input.path, indexRoot);
    return { root: root ?? "", baseIndex: { collectionName: resolved.collectionName, root: indexRoot } };
  }
  if (input.path === undefined) throw new CollectionNotProvidedError();

  const requestPath = validatePathSync(input.path);
  const gitRoot = findGitToplevel(requestPath);
  if (gitRoot === undefined) {
    const entry = registry?.findByPath?.(requestPath);
    if (entry) return { root: requestPath, baseIndex: { collectionName: entry.collectionName, root: entry.path } };
    const resolved = resolveCollection(registry, { path: input.path });
    return { root: requestPath, baseIndex: { collectionName: resolved.collectionName, root: resolved.path } };
  }

  const selected = selectSameRepositoryEntry(registry, gitRoot, requestPath);
  if (selected) {
    return {
      root: selected.root,
      baseIndex: { collectionName: selected.entry.collectionName, root: selected.entry.path },
    };
  }
  const atToplevel = registry?.findByPath?.(gitRoot);
  if (atToplevel) {
    return { root: gitRoot, baseIndex: { collectionName: atToplevel.collectionName, root: atToplevel.path } };
  }
  rejectUnindexedSubmodule(registry, input.path, gitRoot);

  const resolved = resolveCollection(registry, { path: input.path });
  return { root: gitRoot, baseIndex: { collectionName: resolved.collectionName, root: resolved.path } };
}

/**
 * The registry entry whose index a read addressed by `path` alone is served
 * from — {@link resolveWorkingTree}'s `baseIndex`, as an entry. A linked
 * worktree nobody registered resolves to its repository's entry, so a
 * collaborator that replays a project's registry env (the `call` CLI) seeds
 * the env of the index the server will actually read. Null when that index is
 * the hash of a path no entry claims.
 *
 * @throws the {@link resolveWorkingTree} validation errors for a bad path.
 */
export function resolveBaseIndexEntry(registry: RegistryLookup, path: string): CollectionEntry | null {
  return registry.get(resolveWorkingTree(registry, { path }).baseIndex.collectionName);
}

/**
 * The tree `path` addresses — the counterpart of the index root in the tree's
 * toplevel — provided it is a checkout of the repository the named index was
 * built from. An index with no recorded root (an unregistered collection, a
 * recoverFromQdrant stub) has nothing to compare against, so the path's
 * toplevel is taken at its word.
 */
function requireSameRepositoryTree(input: ResolveInput, path: string, indexRoot: string | undefined): string {
  const treeRoot = findWorkingTreeRoot(path) ?? validatePathSync(path);
  if (!indexRoot) return treeRoot;
  if (resolveGitCommonDir(treeRoot) !== commonDirOf(indexRoot)) {
    const index = input.project !== undefined ? `project "${input.project}"` : `collection "${input.collection}"`;
    const nested = findEnclosingNestedRepository(treeRoot);
    const insideIndexRepository =
      nested !== undefined && resolveGitCommonDir(nested.superproject) === commonDirOf(indexRoot);
    const detail = insideIndexRepository
      ? `'${path}' is inside ${nested.kind} '${relative(nested.superproject, nested.root)}' of ${index} (${indexRoot}) — ` +
        "a separate repository, not a checkout of it; address the superproject or index the submodule"
      : `'${path}' is not a checkout of ${index} (${indexRoot})`;
    throw new InvalidParameterError("path", detail);
  }
  return counterpartRoot(treeRoot, indexRoot);
}

/**
 * The index root's counterpart in the tree whose toplevel is `treeToplevel`:
 * the same path below the toplevel that the index root has below its own.
 */
function counterpartRoot(treeToplevel: string, indexRoot: string): string {
  const indexToplevel = toplevelOf(indexRoot);
  if (indexToplevel === undefined) return treeToplevel;
  const below = relative(indexToplevel, indexRoot);
  return below === "" ? treeToplevel : join(treeToplevel, below);
}

function contains(root: string, path: string): boolean {
  return path === root || path.startsWith(root + sep);
}

interface SameRepositoryCandidate {
  entry: CollectionEntry;
  /** the entry root's counterpart in the requesting tree */
  root: string;
}

/**
 * The registry entry indexing the repository behind `treeToplevel`, and the
 * tree root it is read at. Groups in order: entries registered inside this very
 * tree, entries inside the main checkout, any entry of the repository; the first
 * non-empty group decides. Inside it, the deepest counterpart containing
 * `requestPath` wins; none containing it leaves only a group of one unambiguous.
 * Entries with an empty `path` (recoverFromQdrant stubs) belong to no tree, and
 * sub-collection children (`isChildEntry`) share their parent's root — the
 * parent answers for it, a child would only tie with it.
 */
function selectSameRepositoryEntry(
  registry: RegistryLookup,
  treeToplevel: string,
  requestPath: string,
): SameRepositoryCandidate | null {
  const commonDir = resolveGitCommonDir(treeToplevel);
  const candidates = (registry?.list?.() ?? [])
    .filter((entry) => entry.path && !isChildEntry(entry) && commonDirOf(entry.path) === commonDir)
    .map((entry) => ({ entry, toplevel: toplevelOf(entry.path), root: counterpartRoot(treeToplevel, entry.path) }));
  if (candidates.length === 0) return null;

  // The main checkout is the tree whose `.git` IS the shared dir; a bare
  // repository has none.
  const mainCheckout = basename(commonDir) === ".git" ? dirname(commonDir) : undefined;
  const groups = [
    candidates.filter((candidate) => candidate.toplevel === treeToplevel),
    candidates.filter((candidate) => mainCheckout !== undefined && candidate.toplevel === mainCheckout),
    candidates,
  ];
  const group = groups.find((members) => members.length > 0) ?? candidates;

  const containing = group.filter((candidate) => contains(candidate.root, requestPath));
  if (containing.length === 0 && group.length === 1) return group[0];
  const deepest = Math.max(...containing.map((candidate) => candidate.root.length));
  const winners = containing.filter((candidate) => candidate.root.length === deepest);
  if (winners.length === 1) return winners[0];

  const aliases = (winners.length > 0 ? winners : group)
    .map((candidate) => candidate.entry.name ?? candidate.entry.collectionName)
    .join(", ");
  throw new InvalidParameterError(
    "path",
    `'${requestPath}' belongs to a repository indexed under several projects: ${aliases} — pass project=<alias>`,
  );
}

/**
 * The repository `treeToplevel` is nested in, when it is one: a submodule (the
 * superproject's `.gitmodules` lists it) or a plain nested repository.
 */
function findEnclosingNestedRepository(
  treeToplevel: string,
): { kind: "submodule" | "nested repository"; root: string; superproject: string } | undefined {
  const superproject = findGitToplevel(dirname(treeToplevel));
  if (superproject === undefined) return undefined;
  const below = relative(superproject, treeToplevel).split(sep).join("/");
  let gitmodules = "";
  try {
    gitmodules = readFileSync(join(superproject, ".gitmodules"), "utf8");
  } catch {
    // No .gitmodules: a nested repository, not a submodule.
  }
  const listed = gitmodules
    .split("\n")
    .some((line) => /^\s*path\s*=/.test(line) && line.split("=")[1]?.trim() === below);
  return { kind: listed ? "submodule" : "nested repository", root: treeToplevel, superproject };
}

/**
 * Refuse a path inside a submodule (or nested repository) whose superproject is
 * indexed while the submodule is not (live P2-8). The submodule is a separate
 * repository, so the superproject's index cannot answer for it, and the
 * path-hash fallback would name a collection nobody created.
 */
function rejectUnindexedSubmodule(registry: RegistryLookup, path: string, treeToplevel: string): void {
  const nested = findEnclosingNestedRepository(treeToplevel);
  if (nested === undefined) return;
  const superCommonDir = resolveGitCommonDir(nested.superproject);
  const superIndexed = (registry?.list?.() ?? []).some(
    (entry) => entry.path && !isChildEntry(entry) && commonDirOf(entry.path) === superCommonDir,
  );
  if (superIndexed) throw new SubmoduleNotIndexedError(path, nested);
}

/**
 * Toplevel and `resolveGitCommonDir` per registered root, memoised for the
 * process: entry roots are few and stable, and every path-addressed request
 * scans them all. A root may sit BELOW its toplevel (a project registered at a
 * subdirectory), so the common dir is resolved from the toplevel — the
 * subdirectory has no `.git` to read (live P2-2). The unreadable fallback (the
 * root itself) is not memoised: a root that is not a repository yet may become
 * one.
 */
const commonDirByEntryRoot = new Map<string, string>();
const toplevelByEntryRoot = new Map<string, string>();

function toplevelOf(entryRoot: string): string | undefined {
  const memoised = toplevelByEntryRoot.get(entryRoot);
  if (memoised !== undefined) return memoised;
  const toplevel = findGitToplevel(entryRoot);
  if (toplevel !== undefined) toplevelByEntryRoot.set(entryRoot, toplevel);
  return toplevel;
}

function commonDirOf(entryRoot: string): string {
  const memoised = commonDirByEntryRoot.get(entryRoot);
  if (memoised !== undefined) return memoised;
  const toplevel = toplevelOf(entryRoot) ?? entryRoot;
  const commonDir = resolveGitCommonDir(toplevel);
  if (commonDir !== toplevel) commonDirByEntryRoot.set(entryRoot, commonDir);
  return commonDir;
}

/**
 * What a collaborator is handed instead of the registry itself. Declared in
 * `contracts/types/registry.ts` so the domain modules that receive it can name
 * the same type instead of redeclaring its shape; re-exported here because this
 * file is where the rule it stands for lives.
 */
export type { PathCollectionResolver };

/**
 * The path → collection rule of {@link resolveCollection}, packaged for
 * collaborators that hold a path and no request: the drift reporter, and the
 * stamp / reset sites of an index run (bd tea-rags-mcp-waj6k).
 *
 * They must not carry a second rule. Deriving the hash themselves sends a
 * relocated project's report, its consumption reset and its language-version
 * stamp to a collection no search ever resolves — the drift is reported against
 * a name nobody queries, and re-armed on a key nothing consumed.
 *
 * The spelling is canonicalized by {@link resolveCollection} itself, which is
 * the spelling entries are recorded under (`CollectionRegistry#record` and
 * `#updatePath` are both fed `validatePath` output), so a caller handing over a
 * relative, symlinked or trailing-slash path still finds the entry it belongs
 * to. Async only because its collaborators hold it as one.
 */
export function createPathCollectionResolver(registry: RegistryLookup): PathCollectionResolver {
  // A path resolves to the entry that claims it or to the path hash — a project's
  // LOGICAL name either way, never one of its versioned generations.
  return async (path) => collectionAliasOfRegistryEntry(resolveCollection(registry, { path }));
}
