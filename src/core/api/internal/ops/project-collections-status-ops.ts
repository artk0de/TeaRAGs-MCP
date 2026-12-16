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
import type { RegistryLookup } from "../../../contracts/types/registry.js";
import type { CollectionRegistry } from "../../../domains/maintenance/registry/index.js";
import { collectionRoutingFingerprint } from "../../../primitives/paths/index.js";
import type { ProjectCollectionsStatus } from "../../public/dto/registry.js";
import { UnknownSubCollectionError } from "../../public/errors.js";
import { childRouteOf, mainRouteOf } from "./project-collections-index-ops.js";

export interface ProjectCollectionsStatusOpsDeps {
  registry: Pick<RegistryLookup, "findByPath"> & Pick<CollectionRegistry, "childrenOf">;
  readCollections: (root: string) => CollectionsConfig;
  /** The project's admission digest under its main facade — no walk (`IngestFacade#admissionDigest`). */
  admissionDigest: (root: string) => Promise<string>;
}

export class ProjectCollectionsStatusOps {
  constructor(private readonly deps: ProjectCollectionsStatusOpsDeps) {}

  /**
   * Null when the project is unregistered, or has neither registered children nor declarations.
   * `collection` (a name or list; `main` = the parent row) scopes the report to those
   * collections: their rows, and a routing flag judged over them only.
   */
  async statusOf(path: string, collection?: string | string[]): Promise<ProjectCollectionsStatus | null> {
    const root = validatePathSync(path);
    const parent = this.deps.registry.findByPath(root);
    if (!parent) return null;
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
      children.push({
        name,
        ...(child.filesCount !== undefined ? { filesCount: child.filesCount } : {}),
        indexedAt: child.indexedAt,
        routingChanged: child.routingFingerprint !== stampOf(childRouteOf(declaration)),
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
