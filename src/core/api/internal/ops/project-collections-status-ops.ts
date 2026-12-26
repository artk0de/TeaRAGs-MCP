/**
 * Sub-collection state for `get_index_status` (bd tea-rags-mcp-fl2q.2.9):
 * each registered child with its files and freshness, the orphans, and whether
 * the routing stamps still match the current declarations. The fingerprint is
 * recomputed from the same inputs an index run stamps (`mainRouteOf` /
 * `childRouteOf` + the main facade's admission digest) — without walking the
 * tree: the digest reads only the scanner's admission inputs.
 */

import { validatePathSync } from "../../../adapters/filesystem/path-canonicalization.js";
import type { CollectionRouteSpec } from "../../../contracts/types/collection-route.js";
import { MAIN_COLLECTION_NAME, type CollectionsConfig } from "../../../contracts/types/project-config.js";
import type { CollectionEntry, RegistryLookup } from "../../../contracts/types/registry.js";
import type { CollectionRegistry } from "../../../domains/maintenance/registry/index.js";
import { collectionRoutingFingerprint } from "../../../primitives/paths/index.js";
import type { RejectedRecipeFile } from "../../../types.js";
import type { ProjectCollectionsStatus } from "../../public/dto/registry.js";
import { UnknownSubCollectionError } from "../../public/errors.js";
import {
  resolveBaseIndexEntry,
  resolveCollection,
  resolveCollectionFamily,
  type CollectionFamily,
} from "../collection-resolver.js";
import {
  childRouteOf,
  declaredIdentityDrift,
  mainRouteOf,
  type ProjectCollectionsIndexOpsDeps,
} from "./project-collections-index-ops.js";

/**
 * The index a `get_index_status` collection selector names (bd tea-rags-mcp-k40h7).
 * `binding` = the registered child's env chain, the one its index runs under;
 * absent for a raw collection the project does not register as its child.
 */
export interface SubCollectionIndexTarget {
  collectionName: string;
  binding?: { entry: CollectionEntry; parent: CollectionEntry; declarationEnv: Record<string, string> };
}

export interface ProjectCollectionsStatusOpsDeps {
  registry: Pick<RegistryLookup, "findByPath"> & Pick<CollectionRegistry, "childrenOf">;
  readCollections: (root: string) => CollectionsConfig;
  /** The project's admission digest under its main facade — no walk (`IngestFacade#admissionDigest`). */
  admissionDigest: (root: string) => Promise<string>;
  /**
   * The full registry lookup the shared `project + collection` resolver reads
   * (bd tea-rags-mcp-k40h7). Omitted → no selector names a sub-collection:
   * `subCollectionTargetOf` answers undefined and the project's own status stands.
   */
  registryLookup?: RegistryLookup;
  /**
   * Embedding-identity drift of a child's next run under its env chain (bd
   * tea-rags-mcp-bp46g.2) — `ProjectCollectionsIndexOpsDeps` has the same.
   * Omitted → no child row carries drift.
   */
  identityDriftForCollection?: ProjectCollectionsIndexOpsDeps["identityDriftForCollection"];
  /**
   * Recipe files a collection rejected, with their reasons, by logical alias (bd
   * tea-rags-mcp-hyp8y); undefined when none. Omitted → no child row carries them.
   */
  rejectedRecipeFilesOf?: (collectionName: string) => Promise<RejectedRecipeFile[] | undefined>;
}

export class ProjectCollectionsStatusOps {
  constructor(private readonly deps: ProjectCollectionsStatusOpsDeps) {}

  /**
   * Null when the project is unregistered, or has neither registered children nor declarations.
   * `collection` (a name or list; `main` = the parent row) scopes the report to those
   * collections: their rows, and a routing flag judged over them only.
   */
  async statusOf(path: string, collection?: string | string[]): Promise<ProjectCollectionsStatus | null> {
    const family = this.familyOf(validatePathSync(path));
    if (!family) return null;
    // A linked worktree reports against ITS OWN collections config (bd
    // tea-rags-mcp-gigc2): that is the file a user edits in that checkout, and
    // the stamps then answer "does indexing this tree as declared HERE still
    // match the index" — the main checkout's config may differ until a merge.
    const { parent, root } = family;
    const config = this.deps.readCollections(root);
    const registered = this.deps.registry.childrenOf(parent.collectionName);
    if (registered.length === 0 && config.collections.length === 0) return null;

    const scope = scopeOf(collection, config, registered, root);
    const admissionDigest = await this.deps.admissionDigest(root);
    const stampOf = (route: CollectionRouteSpec): string =>
      collectionRoutingFingerprint({ own: route, admissionDigest });
    const declarations = new Map(config.collections.map((d) => [d.name, d]));

    const children: ProjectCollectionsStatus["children"] = [];
    const orphans: string[] = [];
    for (const child of registered) {
      const name = child.childName ?? child.collectionName;
      const declaration = declarations.get(name);
      if (scope && !scope.has(name)) continue;
      if (!declaration) {
        orphans.push(name);
        continue;
      }
      if (declaration.enabled === false) {
        // No run updates it, so no routing or identity claim has a remedy.
        children.push({
          name,
          ...(child.filesCount !== undefined ? { filesCount: child.filesCount } : {}),
          indexedAt: child.indexedAt,
          routingChanged: false,
          disabled: true,
        });
        continue;
      }
      const envDrift = declaredIdentityDrift(
        this.deps.identityDriftForCollection?.(
          { entry: child, parent, declarationEnv: declaration.env },
          { mode: "live" },
        ),
      );
      const rejectedRecipeFiles = await this.deps.rejectedRecipeFilesOf?.(child.collectionName);
      children.push({
        name,
        ...(child.filesCount !== undefined ? { filesCount: child.filesCount } : {}),
        indexedAt: child.indexedAt,
        routingChanged: child.routingFingerprint !== stampOf(childRouteOf(declaration, config)),
        ...(envDrift ? { envDrift } : {}),
        ...(rejectedRecipeFiles ? { rejectedRecipeFiles } : {}),
      });
    }
    const mainChanged =
      (!scope || scope.has(MAIN_COLLECTION_NAME)) && parent.routingFingerprint !== stampOf(mainRouteOf(config));
    return {
      alias: parent.name ?? parent.collectionName,
      children,
      orphans,
      routingChanged: mainChanged || children.some((child) => child.routingChanged),
    };
  }

  /**
   * The family `root` addresses — through the working-tree chain every read
   * shares (`resolveCollectionFamily`) when the full registry lookup is wired,
   * so a linked worktree or a subdirectory reaches the main checkout's parent.
   * Without it only a path registered exactly addresses a family.
   */
  private familyOf(root: string): CollectionFamily | null {
    if (this.deps.registryLookup) return resolveCollectionFamily(this.deps.registryLookup, { path: root });
    const parent = this.deps.registry.findByPath(root);
    return parent ? { parent, root } : null;
  }

  /**
   * The collection `selector` names next to `path`, by the rule every `project +
   * collection` reader shares (`ExploreOps#subCollectionOf`): the path resolves to
   * its base index, `resolveCollection` reads the selector against it. `main` →
   * undefined (the path's own status); an undeclared name → its typed error.
   */
  subCollectionTargetOf(path: string, selector: string): SubCollectionIndexTarget | undefined {
    const lookup = this.deps.registryLookup;
    if (!lookup) return undefined;
    const root = validatePathSync(path);
    const parent = resolveBaseIndexEntry(lookup, root);
    const { collectionName } = resolveCollection(lookup, {
      collection: selector,
      path: parent?.path ?? root,
    });
    if (collectionName === parent?.collectionName) return undefined;
    if (!parent) return { collectionName };
    const entry = lookup.get(collectionName);
    if (entry?.parent !== parent.collectionName) return { collectionName };
    const declaration = this.deps.readCollections(parent.path).collections.find((d) => d.name === entry.childName);
    return { collectionName, binding: { entry, parent, declarationEnv: declaration?.env ?? {} } };
  }
}

/** The names a `collection` scope selects, validated against main, the declared and the registered; undefined = all. */
function scopeOf(
  collection: string | string[] | undefined,
  config: CollectionsConfig,
  registered: { childName?: string | null; collectionName: string }[],
  project: string,
): Set<string> | undefined {
  if (collection === undefined) return undefined;
  const wanted = Array.isArray(collection) ? collection : [collection];
  const known = [
    ...new Set([
      MAIN_COLLECTION_NAME,
      ...config.collections.map((d) => d.name),
      ...registered.map((c) => c.childName ?? c.collectionName),
    ]),
  ];
  for (const name of wanted) {
    if (!known.includes(name)) throw new UnknownSubCollectionError(project, name, known);
  }
  return new Set(wanted);
}
