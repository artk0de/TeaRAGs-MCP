/**
 * The recipe tag line of a `find_symbol` answer (bd tea-rags-mcp-hyp8y.1.9,
 * spec "Tag line on read responses"): the tags of the project's recipes whose
 * area covers a file the answer read. An agent cannot ask for a rule it does
 * not know exists, and a read is the moment before generation.
 *
 * Built from `RecipeCollectionStats.areaTags` alone — the class holds no Qdrant
 * client and no embedding provider. A call costs one `stat` per recipes
 * collection; the file is parsed again only once its revision moved. The memo
 * is this class's own: the Reranker keeps the stats of ONE collection, the one
 * being searched, so loading a recipes collection there would evict it.
 */

import type { StatsCache } from "../../../adapters/filesystem/stats-cache.js";
import type { RecipeAreaTags } from "../../../contracts/types/recipe.js";
import type { CollectionEntry, ProjectGroupLookup, RegistryLookup } from "../../../contracts/types/registry.js";
import { recipeCoversPath, recipeTagsByFrequency } from "../../../domains/explore/index.js";
import type { ExploreResponse, FindSymbolRequest, WithCollectionSelector } from "../../public/dto/index.js";
import {
  childrenOfParent,
  familyOfCollectionName,
  projectAliasOf,
  resolveCollectionFamily,
  type CollectionFamily,
} from "../collection-resolver.js";
import { searchExclusionPredicateOf, type DeclaredCollectionsReader } from "../search-target-resolver.js";

const TAG_LINE_LIMIT = 12;

export interface RecipeTagLineOpsDeps {
  registry: RegistryLookup;
  projectGroups: ProjectGroupLookup;
  declaredCollectionsOf?: DeclaredCollectionsReader;
  statsCache?: Pick<StatsCache, "lastWrittenAt" | "load">;
}

type TagLineRequest = WithCollectionSelector<FindSymbolRequest>;

/** A file the answer read, with the project and collections it was read from as far as the answer names them. */
interface AnsweredFile {
  relativePath: string;
  project?: string;
  collections: readonly string[];
}

/** A collection's area tags as of one revision of its stats file. */
interface AreaTagsAtRevision {
  revision: number;
  areaTags: readonly RecipeAreaTags[];
}

export class RecipeTagLineOps {
  private readonly areaTagsByCollection = new Map<string, AreaTagsAtRevision>();

  constructor(private readonly deps: RecipeTagLineOpsDeps) {}

  /** The answer with its tag line; the answer itself when there is none to add. */
  withTagLine(request: TagLineRequest, response: ExploreResponse): ExploreResponse {
    try {
      const tags = this.tagsOf(request, response);
      return tags.length > 0 ? { ...response, recipes: { tags, tool: "find_recipe" } } : response;
    } catch {
      // An advisory line: whatever kept it from being built must not fail the read.
      return response;
    }
  }

  private tagsOf(request: TagLineRequest, response: ExploreResponse): string[] {
    const { registry, statsCache } = this.deps;
    // A server whose projects hold no recipes stops here, before any address is resolved.
    if (!statsCache || !registry.list().some(isRecipesCollection)) return [];
    const files = answeredFilesOf(request, response);
    if (files.length === 0) return [];

    // Two trees of one project share its recipes: a set, so each counts once.
    const covering = new Set<RecipeAreaTags>();
    for (const { parent, root } of this.addressedFamiliesOf(request)) {
      const recipesCollections = childrenOfParent(registry, parent).filter(isRecipesCollection);
      if (recipesCollections.length === 0) continue;
      const names = new Set(recipesCollections.flatMap((child) => [child.childName, child.collectionName]));
      const paths = new Set(
        files
          .filter(({ project }) => project === undefined || project === projectAliasOf(parent))
          .filter(({ collections }) => !collections.some((name) => names.has(name)))
          .map(({ relativePath }) => relativePath),
      );
      if (paths.size === 0) continue;
      const isLeftOut = searchExclusionPredicateOf(parent, this.deps.declaredCollectionsOf, root);
      for (const { collectionName } of recipesCollections.filter((child) => !isLeftOut(child))) {
        for (const recipe of this.areaTagsOf(collectionName, statsCache)) {
          if ([...paths].some((path) => recipeCoversPath(recipe.paths, path))) covering.add(recipe);
        }
      }
    }
    return recipeTagsByFrequency([...covering]).slice(0, TAG_LINE_LIMIT);
  }

  /** The project families the request addresses, each at the tree it is read in. */
  private addressedFamiliesOf({ group, project, path, collection }: TagLineRequest): CollectionFamily[] {
    const { registry, projectGroups } = this.deps;
    const projects = group === undefined ? listOf(project) : (projectGroups.groupMembers(group) ?? []);
    const paths = listOf(path);
    const addresses =
      paths.length > 0
        ? paths.map((treePath) => ({ project: projects.at(0), path: treePath }))
        : projects.map((alias) => ({ project: alias }));

    const named = typeof collection === "string" ? registry.get(collection) : null;
    const owner = named?.parent === undefined ? named : registry.get(named.parent);
    if (typeof collection === "string" && owner) {
      // A raw collection name picks the index whatever `project` / `path` say; they only pick the tree.
      const family = familyOfCollectionName(registry, addresses.at(0) ?? {}, collection);
      const sameProject = family?.parent.collectionName === owner.collectionName;
      return [sameProject ? family : { parent: owner, root: owner.path }];
    }
    return addresses.flatMap((address) => resolveCollectionFamily(registry, address) ?? []);
  }

  private areaTagsOf(
    collectionName: string,
    statsCache: NonNullable<RecipeTagLineOpsDeps["statsCache"]>,
  ): readonly RecipeAreaTags[] {
    const revision = statsCache.lastWrittenAt(collectionName);
    if (revision === undefined) return [];
    const held = this.areaTagsByCollection.get(collectionName);
    if (held?.revision === revision) return held.areaTags;
    const areaTags = statsCache.load(collectionName)?.recipes?.areaTags ?? [];
    this.areaTagsByCollection.set(collectionName, { revision, areaTags });
    return areaTags;
  }
}

function isRecipesCollection({ parent, collectionType }: CollectionEntry): boolean {
  return parent !== undefined && collectionType === "recipes";
}

/** The files behind the rows, and those whose matched lines `contains` quotes outside any row. */
function answeredFilesOf(
  { collection: requested }: TagLineRequest,
  { results, contains }: ExploreResponse,
): AnsweredFile[] {
  // A single-collection answer does not name its collection: the request does.
  const fallback = typeof requested === "string" ? [requested] : [];
  const collectionsOf = (collection: string | undefined): string[] =>
    collection === undefined ? fallback : [collection];
  return [
    ...results.flatMap(({ payload, project, collection, collections }) => {
      const relativePath = payload?.relativePath;
      if (typeof relativePath !== "string") return [];
      return [{ relativePath, project, collections: collections ?? collectionsOf(collection) }];
    }),
    ...(contains?.uncovered ?? []).map(({ relativePath, project, collection }) => ({
      relativePath,
      project,
      collections: collectionsOf(collection),
    })),
  ];
}

function listOf(value: string | readonly string[] | undefined): readonly string[] {
  if (value === undefined) return [];
  return typeof value === "string" ? [value] : value;
}
