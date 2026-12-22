/**
 * `find_recipe` (bd tea-rags-mcp-hyp8y.1.8, spec §`find_recipe`): the project's
 * rule for the task an agent is about to do. Target resolution is the search
 * tools' own; everything after it differs. Every recipe of a collection is
 * read, not a top-k, because the area filter runs on globs Qdrant cannot
 * evaluate and `outOfArea` needs the recipes the filter dropped. Scores are
 * zoned per collection and merged by zone, never compared raw.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { READ_PATH_EMBEDDING_RECOVERY_WAIT_MS } from "../../../adapters/embeddings/base.js";
import type { StatsCache } from "../../../adapters/filesystem/stats-cache.js";
import type { QdrantPointReader, QdrantSearchReader } from "../../../adapters/qdrant/ports.js";
import { ALL_COLLECTIONS_SELECTOR, type FederatedSearchTarget } from "../../../contracts/types/federated-search.js";
import { MAIN_COLLECTION_NAME, type CollectionDeclaration } from "../../../contracts/types/project-config.js";
import type { RecipePayload } from "../../../contracts/types/recipe.js";
import type { ProjectGroupLookup, RegistryLookup } from "../../../contracts/types/registry.js";
import {
  CollectionNotFoundError,
  ExploreRequestScope,
  mergeZonedRecipes,
  recipeBodyOf,
  recipeCoversPath,
  zoneRecipes,
  type RecipeCandidate,
  type ZonedRecipe,
} from "../../../domains/explore/index.js";
import { normalizeRecipeTag } from "../../../domains/ingest/pipeline/chunker/recipe/recipe-format.js";
import type { FindRecipeRequest, FindRecipeResult, RecipeAnswer } from "../../public/dto/recipe.js";
import { InvalidParameterError } from "../../public/errors.js";
import type { CollectionEmbeddingsResolver } from "../collection-embeddings.js";
import {
  childrenOfParent,
  resolveCollectionFamily,
  resolveWorkingTree,
  type CollectionFamily,
  type IndexExistenceCheck,
} from "../collection-resolver.js";
import { resolveSearchTargets } from "../search-target-resolver.js";

const DEFAULT_RECIPE_LIMIT = 3;
/** Recipes scored per collection: above any real one, so the area filter never runs on a cut list. */
const RECIPE_SCAN_LIMIT = 1000;
const RECIPE_PAYLOAD_FIELDS = ["relativePath", "recipe"];
/** `find_recipe` takes no `group`. */
const NO_PROJECT_GROUPS: ProjectGroupLookup = { groupMembers: () => null, groupNames: () => [] };

/** What `find_recipe` reads of one collections.yml declaration. */
export type RecipeCollectionDeclaration = Pick<CollectionDeclaration, "name" | "type">;

export interface RecipeOpsDeps {
  qdrant: Pick<QdrantSearchReader, "search"> & Pick<QdrantPointReader, "scrollPayloadPages">;
  registry: RegistryLookup;
  /** The collections a tree root declares; undefined when its declaration cannot be read. */
  declarationsOf: (root: string) => readonly RecipeCollectionDeclaration[] | undefined;
  indexExists: IndexExistenceCheck;
  /** The provider each collection was embedded with, so an intent meets vectors of its own model. */
  embeddings: CollectionEmbeddingsResolver;
  statsCache: Pick<StatsCache, "load">;
}

/** One collection's recipes, before the area filter. */
interface CollectionRecipes {
  recipes: RecipeCandidate[];
  /** The recipes that reached `possible`; absent for a tag listing, which scores nothing. */
  zoned?: ZonedRecipe[];
  calibrated: boolean;
}

export class RecipeOps {
  constructor(private readonly deps: RecipeOpsDeps) {}

  async findRecipe(request: FindRecipeRequest): Promise<FindRecipeResult> {
    const intent = request.intent?.trim();
    const tag = request.tag === undefined ? undefined : normalizeRecipeTag(request.tag);
    const limit = request.limit ?? DEFAULT_RECIPE_LIMIT;
    if (!intent && !tag) throw new InvalidParameterError("intent", "intent or tag is required");
    if (!Number.isInteger(limit) || limit < 1) {
      throw new InvalidParameterError("limit", `takes 1 or more, got ${limit}`);
    }

    const family = this.familyOf(request);
    const targets = await this.recipeTargets(family, request);
    if (targets.length === 0) return { match: "none", recipes: [], reason: "noRecipeCollections" };

    const perCollection = intent
      ? await this.scoredRecipes(targets, intent, tag)
      : await Promise.all(targets.map(async (target) => this.listedRecipes(target)));
    const inArea = areaFilterOf(request.relativePath);
    const reached = intent
      ? perCollection.map(({ zoned }) => zoned ?? [])
      : perCollection.map(({ recipes }) => zoneRecipes(recipes.filter(carriesTag(tag)), undefined));
    const answered = mergeZonedRecipes(reached.map((recipes) => recipes.filter(inArea)));

    const best = answered.filter(({ zone }) => zone === answered[0].zone);
    if (best[0]?.zone === "confident") {
      const recipes = best.slice(0, limit).map(answerOf);
      const body = best.length === 1 ? await readRecipeBody(family.root, recipes[0].relativePath) : undefined;
      return { match: "confident", recipes: body === undefined ? recipes : [{ ...recipes[0], body }] };
    }
    const outOfArea = best.length === 0 && reached.some((recipes) => recipes.length > 0);
    return {
      match: best.length > 0 ? "possible" : "none",
      recipes: best.slice(0, limit).map(answerOf),
      ...(best.length === 0 ? { reason: outOfArea ? "outOfArea" : "belowThreshold" } : {}),
      ...(intent && perCollection.some(({ calibrated }) => !calibrated) ? { calibrated: false } : {}),
      tags: tagsByFrequency(perCollection.flatMap(({ recipes }) => recipes.filter(inArea))),
    };
  }

  /** The project whose recipes the request reads, at the addressed tree; refusals are the other read tools' own. */
  private familyOf({ project, path, collection }: FindRecipeRequest): CollectionFamily {
    const { registry } = this.deps;
    // A raw collection name alone addresses its parent project.
    const [rawName] = project === undefined && path === undefined ? [collection].flat() : [];
    const parentName = rawName === undefined ? undefined : registry.get(rawName)?.parent;
    const parentPath = parentName === undefined ? undefined : registry.get(parentName)?.path;
    const address = { project, path: path ?? parentPath };
    const { baseIndex } = resolveWorkingTree(registry, address);
    const family = resolveCollectionFamily(registry, address);
    if (!family) throw new CollectionNotFoundError(baseIndex.collectionName);
    return family;
  }

  /** The recipes collections to read, each indexed: the named ones, else every one the project has. */
  private async recipeTargets(
    { parent, root }: CollectionFamily,
    { project, path, collection }: FindRecipeRequest,
  ): Promise<FederatedSearchTarget[]> {
    const { registry, indexExists } = this.deps;
    const declarations = this.deps.declarationsOf(root);
    const declaredTypes = new Map(declarations?.map(({ name, type }) => [name, type]));
    const registered = childrenOfParent(registry, parent);
    const names = collection === undefined ? undefined : [collection].flat();
    if (names?.includes(ALL_COLLECTIONS_SELECTOR)) {
      throw new InvalidParameterError("collection", "omit it to search every recipes collection; * is not accepted");
    }
    const requested =
      names ??
      (declarations ?? registered.map(({ childName, collectionType }) => ({ name: childName, type: collectionType })))
        .filter(({ type }) => type === "recipes")
        .flatMap(({ name }) => name ?? []);
    if (requested.length === 0) return [];

    const known = new Set(registered.flatMap(({ childName }) => childName ?? []));
    const unindexed = requested.find((name) => declaredTypes.get(name) === "recipes" && !known.has(name));
    if (unindexed !== undefined) throw new CollectionNotFoundError(unindexed);

    const address = project === undefined && path === undefined ? { path: parent.path } : { project, path };
    const resolution = resolveSearchTargets(registry, NO_PROJECT_GROUPS, { ...address, collection: requested });
    const targets = resolution.kind === "federated" ? distinctCollections(resolution.targets) : [];
    for (const target of targets) {
      const type = declaredTypes.get(target.collection) ?? target.type;
      if (target.collection === MAIN_COLLECTION_NAME || type !== "recipes") {
        throw new InvalidParameterError(
          "collection",
          `'${target.collection}' is of type ${type}; find_recipe reads collections of type recipes`,
        );
      }
    }
    await Promise.all(
      targets.map(async ({ collection: name, collectionName }) => {
        if (!(await indexExists(collectionName))) throw new CollectionNotFoundError(name);
      }),
    );
    return targets;
  }

  /** Every target's recipes scored against the intent, which is embedded once per model identity. */
  private async scoredRecipes(
    targets: readonly FederatedSearchTarget[],
    intent: string,
    tag: string | undefined,
  ): Promise<CollectionRecipes[]> {
    const scope = new ExploreRequestScope();
    return Promise.all(
      targets.map(async ({ collection, collectionName }) => {
        const { embeddings, modelGuard, identityKey } = await this.deps.embeddings.forCollection(collectionName);
        const callOptions = { maxRecoveryWaitMs: READ_PATH_EMBEDDING_RECOVERY_WAIT_MS };
        await modelGuard.ensureMatch(collectionName, { failOnProviderOutage: true, ...callOptions });
        // `embed` is the provider's query side: the call every search embeds its query with.
        const { embedding } = await scope.queryEmbeddingOf(identityKey ?? embeddings, intent, async () =>
          embeddings.embed(intent, callOptions),
        );
        const hits = await this.deps.qdrant.search(collectionName, embedding, RECIPE_SCAN_LIMIT);
        const recipes = hits.flatMap(({ payload, score }) => recipeCandidateOf(collection, payload, score));
        const calibration = this.deps.statsCache.load(collectionName)?.recipes?.calibration;
        return {
          recipes,
          zoned: zoneRecipes(recipes.filter(carriesTag(tag)), calibration),
          calibrated: calibration !== undefined,
        };
      }),
    );
  }

  /** A target's recipes in path order, unscored: a tag request makes no embedding call. */
  private async listedRecipes({ collection, collectionName }: FederatedSearchTarget): Promise<CollectionRecipes> {
    const recipes: RecipeCandidate[] = [];
    for await (const page of this.deps.qdrant.scrollPayloadPages(collectionName, RECIPE_PAYLOAD_FIELDS)) {
      recipes.push(...page.flatMap(({ payload }) => recipeCandidateOf(collection, payload, 0)));
    }
    return { recipes: recipes.sort((a, b) => a.relativePath.localeCompare(b.relativePath)), calibrated: true };
  }
}

/** The point as a candidate; empty for a point holding no recipe (the collection's own metadata). */
function recipeCandidateOf(
  collection: string,
  payload: Record<string, unknown> | undefined,
  score: number,
): RecipeCandidate[] {
  const recipe = payload?.recipe as RecipePayload | undefined;
  const relativePath = payload?.relativePath;
  return recipe && typeof relativePath === "string" ? [{ collection, relativePath, recipe, score }] : [];
}

function areaFilterOf(relativePath: string | undefined): (candidate: RecipeCandidate) => boolean {
  return ({ recipe }) => relativePath === undefined || recipeCoversPath(recipe.paths, relativePath);
}

function carriesTag(tag: string | undefined): (candidate: RecipeCandidate) => boolean {
  return ({ recipe }) => !tag || recipe.tags.includes(tag);
}

/** One target per collection: a child named twice, or by its raw name too, is read once. */
function distinctCollections(targets: readonly FederatedSearchTarget[]): FederatedSearchTarget[] {
  return [...new Map(targets.map((target) => [target.collectionName, target])).values()];
}

function tagsByFrequency(candidates: readonly RecipeCandidate[]): string[] {
  const counts = new Map<string, number>();
  for (const tag of candidates.flatMap(({ recipe }) => recipe.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts].sort(([a, m], [b, n]) => n - m || a.localeCompare(b)).map(([tag]) => tag);
}

function answerOf({ relativePath, collection, recipe }: ZonedRecipe): RecipeAnswer {
  const { what, strength, tags, paths } = recipe;
  return { relativePath, collection, what, strength, tags, paths };
}

/** The recipe's body as the addressed tree holds it; undefined when the tree does not yield the file. */
async function readRecipeBody(root: string, relativePath: string): Promise<string | undefined> {
  try {
    return recipeBodyOf(await readFile(join(root, relativePath), "utf8"));
  } catch {
    return undefined;
  }
}
