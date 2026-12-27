/**
 * `find_recipe` (bd tea-rags-mcp-hyp8y.1.8, spec §`find_recipe`): the project's
 * rule for the task an agent is about to do. Target resolution is the search
 * tools' own; everything after it differs. Every recipe of a collection is
 * read, not a top-k, because the area filter runs on globs Qdrant cannot
 * evaluate and `outOfArea` and the lead of a confident recipe need the recipes
 * the filter dropped. Scores are zoned per collection and merged by zone, never compared raw.
 */

import { readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { queryEmbeddingProvider, READ_PATH_EMBEDDING_RECOVERY_WAIT_MS } from "../../../adapters/embeddings/base.js";
import type { RecipeMissStore } from "../../../adapters/filesystem/recipe-miss-store.js";
import type { StatsCache } from "../../../adapters/filesystem/stats-cache.js";
import type { QdrantPointReader, QdrantSearchReader } from "../../../adapters/qdrant/ports.js";
import { isReviewOnlyRecipe } from "../../../contracts/recipe-review-only.js";
import { ALL_COLLECTIONS_SELECTOR, type FederatedSearchTarget } from "../../../contracts/types/federated-search.js";
import { MAIN_COLLECTION_NAME, type CollectionDeclaration } from "../../../contracts/types/project-config.js";
import type { RecipeMiss, RecipeMode, RecipePayload } from "../../../contracts/types/recipe.js";
import type { ProjectGroupLookup, RegistryLookup } from "../../../contracts/types/registry.js";
import {
  changeCircumstancesOf,
  CollectionNotFoundError,
  ExploreRequestScope,
  mergeZonedRecipes,
  namesDirectory,
  rankRecipesByCircumstance,
  recipeBodyOf,
  recipeCoversPath,
  recipeFitsMode,
  recipeTagsByFrequency,
  scoreRecipes,
  selectRecipesForReview,
  summarizeGovernedFiles,
  zoneRecipes,
  type RecipeCandidate,
  type ZonedRecipe,
} from "../../../domains/explore/index.js";
import { normalizeRecipeTag } from "../../../domains/ingest/pipeline/chunker/recipe/recipe-format.js";
import type { FindRecipeRequest, FindRecipeResult, NoRecipeReason, RecipeAnswer } from "../../public/dto/recipe.js";
import { InvalidParameterError, SubCollectionDisabledError } from "../../public/errors.js";
import type { CollectionEmbeddingsResolver } from "../collection-embeddings.js";
import {
  childrenOfParent,
  projectAliasOf,
  requireCollectionFamily,
  type CollectionFamily,
  type IndexExistenceCheck,
} from "../collection-resolver.js";
import { readPayloadRecipes, type IndexedRecipe } from "../infra/payload-recipe-reader.js";
import { resolveSearchTargets } from "../search-target-resolver.js";
import { recipeMissOwnerOf } from "./recipe-miss-ops.js";

const DEFAULT_RECIPE_LIMIT = 3;
/**
 * Rules listed for a named file: an area of this size is listed whole, because
 * a rule that comes up only while the code is written stands low by the intent.
 * On 30 real tasks an agent kept 97 % of the obligatory rules from the whole
 * area and 88 % from a list cut to 10 by the intent and 12 of the component:
 * `.claude-plugin/.benchmarks/recipes/2026-12-24-when-rewrite`.
 */
const DEFAULT_AREA_RULE_LIMIT = 40;
/**
 * Places in the list of a more crowded area kept for the rules of the component
 * itself, per collection. The intent alone misses most of them, as it names the
 * subject of the task: measured in
 * `.claude-plugin/.benchmarks/recipes/2026-12-24-component-rules`.
 */
const COMPONENT_RULE_LIMIT = 12;
/** Recipes scored per collection: above any real one, so the area filter never runs on a cut list. */
const RECIPE_SCAN_LIMIT = 1000;
/** `find_recipe` takes no `group`. */
const NO_PROJECT_GROUPS: ProjectGroupLookup = { groupMembers: () => null, groupNames: () => [] };

/** What `find_recipe` reads of one collections.yml declaration. */
export type RecipeCollectionDeclaration = Pick<CollectionDeclaration, "name" | "type" | "enabled">;

export interface RecipeOpsDeps {
  qdrant: Pick<QdrantSearchReader, "search"> & Pick<QdrantPointReader, "scrollPayloadPages">;
  registry: RegistryLookup;
  /** The collections a tree root declares; undefined when its declaration cannot be read. */
  declarationsOf: (root: string) => readonly RecipeCollectionDeclaration[] | undefined;
  indexExists: IndexExistenceCheck;
  /** The provider each collection was embedded with, so an intent meets vectors of its own model. */
  embeddings: CollectionEmbeddingsResolver;
  statsCache: Pick<StatsCache, "load">;
  /** Keeps the lookups without a sure rule on this machine; absent → none is kept. */
  misses?: Pick<RecipeMissStore, "record">;
}

/** A lookup for a change about to be coded: one place at most, by its kind of change. */
type RecipeForChangeRequest = Omit<FindRecipeRequest, "mode" | "relativePath"> & {
  mode?: RecipeMode;
  relativePath?: string;
};

/** One collection's recipes, before the area filter. */
interface CollectionRecipes {
  recipes: readonly RecipeCandidate[];
  /** The recipes that reached `possible`, or all of them for an area's list; absent for a tag listing, which scores nothing. */
  zoned?: ZonedRecipe[];
  /** The recipes by how much they are about the changed component; absent when that was not asked. */
  byCircumstance?: readonly RecipeCandidate[];
  calibrated: boolean;
}

interface RecipeQuestion {
  intent: string;
  tag: string | undefined;
  /** Keep the recipes below `possible` too. */
  keepRest: boolean;
  /** What happens to the changed component, in words; empty → its rules are not asked for. */
  circumstances: readonly string[];
}

export class RecipeOps {
  constructor(private readonly deps: RecipeOpsDeps) {}

  async findRecipe(request: FindRecipeRequest): Promise<FindRecipeResult> {
    const { mode, relativePath } = request;
    if (mode === "review") return this.recipesForReview(request);
    if (Array.isArray(relativePath)) {
      throw new InvalidParameterError("relativePath", "takes a list only with mode review");
    }
    return this.recipesForChange({ ...request, mode, relativePath });
  }

  /**
   * The recipes a reviewer must check for the changed files. The files may lie
   * outside the tree (an external MR), so the tree does not tell the kind of
   * change and recipes for either are listed. Never recorded as a miss.
   */
  private async recipesForReview(request: FindRecipeRequest): Promise<FindRecipeResult> {
    const { limit, path, relativePath } = request;
    const tag = request.tag === undefined ? undefined : normalizeRecipeTag(request.tag);
    const named = [relativePath ?? []].flat();
    if (named.length === 0) throw new InvalidParameterError("relativePath", "is required with mode review");
    if (limit !== undefined) assertRecipeLimit(limit);

    const family = this.familyOf(request);
    const files = await Promise.all(
      named.map(async (file) => {
        const fromRoot = await rootRelativePathOf(family.root, { path, relativePath: file });
        return treeRelativePathOf(family.root, fromRoot) ?? file;
      }),
    );
    const targets = await this.recipeTargets(family, request);
    const perCollection = await Promise.all(
      targets.map(async (target) => {
        const indexed = await readPayloadRecipes(this.deps.qdrant, target.collectionName);
        return indexed.map((recipe) => ({ collection: target.collection, ...recipe }));
      }),
    );
    const recipes = perCollection.flat().filter(carriesTag(tag));
    const { selected, withoutReviewCondition } = selectRecipesForReview(
      recipes,
      [...new Set(files)].map((file) => ({ relativePath: file })),
    );
    if (selected.length > 0) {
      return { match: "possible", recipes: selected.slice(0, limit).map(reviewRuleOf), withoutReviewCondition };
    }
    const noRecipeReason = (): NoRecipeReason => {
      if (targets.length === 0) return "noRecipeCollections";
      return withoutReviewCondition > 0 ? "noReviewCondition" : "outOfArea";
    };
    return { match: "none", recipes: [], reason: noRecipeReason(), withoutReviewCondition };
  }

  private async recipesForChange(request: RecipeForChangeRequest): Promise<FindRecipeResult> {
    const intent = request.intent?.trim();
    const tag = request.tag === undefined ? undefined : normalizeRecipeTag(request.tag);
    // The agent chooses among the rules of the file it names, so no threshold hides one.
    const listsArea = Boolean(intent) && request.relativePath !== undefined;
    const limit = request.limit ?? (listsArea ? DEFAULT_AREA_RULE_LIMIT : DEFAULT_RECIPE_LIMIT);
    if (!intent && !tag) throw new InvalidParameterError("intent", "intent or tag is required");
    assertRecipeLimit(limit);

    const family = this.familyOf(request);
    const relativePath = await rootRelativePathOf(family.root, request);
    const mode = request.mode ?? (await changeModeOf(family.root, relativePath));
    // An explicit limit is the size of the whole list.
    const changedPath = treeRelativePathOf(family.root, relativePath);
    const circumstances =
      listsArea && request.limit === undefined && changedPath !== undefined
        ? changeCircumstancesOf(changedPath, mode)
        : [];
    const targets = await this.recipeTargets(family, request);
    if (targets.length === 0) return { match: "none", recipes: [], reason: "noRecipeCollections" };

    const perCollection = intent
      ? await this.scoredRecipes(targets, { intent, tag, keepRest: listsArea, circumstances })
      : await Promise.all(targets.map(async (target) => this.listedRecipes(target)));
    const inArea = areaFilterOf(relativePath);
    const fits = ({ recipe }: RecipeCandidate): boolean => recipeFitsMode(recipe, mode);
    const reached = intent
      ? perCollection.map(({ zoned }) => zoned ?? [])
      : perCollection.map(({ recipes }) => zoneRecipes(recipes.filter(carriesTag(tag)), undefined));
    const covering = mergeZonedRecipes(reached.map((recipes) => recipes.filter(inArea)));
    const answered = covering.filter(fits);
    const withheld = answered.length < covering.length ? { appliedMode: mode } : {};

    const best = listsArea ? answered : answered.filter(({ zone }) => zone === answered[0].zone);
    const crowded = circumstances.length > 0 && best.length > limit;
    const byIntent = best.slice(0, crowded ? limit - COMPONENT_RULE_LIMIT : limit);
    const byComponent = perCollection
      .flatMap(({ byCircumstance = [] }) => byCircumstance.filter(inArea).filter(fits).slice(0, COMPONENT_RULE_LIMIT))
      .filter((rule) => !byIntent.some((listed) => isSameRecipe(listed, rule)));
    const recipes = listsArea ? [...byIntent, ...byComponent].map(ruleOf) : byIntent.map(answerOf);
    if (best[0]?.zone === "confident") {
      const single = best[1]?.zone !== "confident";
      const body = single ? await readRecipeBody(family.root, recipes[0].relativePath) : undefined;
      return {
        match: "confident",
        recipes: body === undefined ? recipes : [{ ...recipes[0], body }, ...recipes.slice(1)],
        ...withheld,
      };
    }
    const noRecipeReason = (): NoRecipeReason => {
      if (covering.length > 0) return "otherMode";
      return reached.some((recipes) => recipes.length > 0) ? "outOfArea" : "belowThreshold";
    };
    const match = best.length > 0 ? "possible" : "none";
    if (intent) {
      this.recordMiss(family, {
        intent,
        relativePath: changedPath,
        mode,
        match,
        recordedAt: new Date().toISOString(),
        firstRecipe: recipes[0]?.relativePath,
      });
    }
    return {
      match,
      recipes,
      ...(best.length === 0 ? { reason: noRecipeReason() } : {}),
      ...withheld,
      ...(intent && perCollection.some(({ calibrated }) => !calibrated) ? { calibrated: false } : {}),
      tags: recipeTagsByFrequency(
        perCollection.flatMap(({ recipes }) => recipes.filter(inArea).filter(fits)).map(({ recipe }) => recipe),
      ),
    };
  }

  /** Keeps the lookup for the project of the tree; the answer never depends on whether that worked. */
  private recordMiss({ parent }: CollectionFamily, miss: RecipeMiss): void {
    const { misses, registry } = this.deps;
    try {
      misses?.record(recipeMissOwnerOf(registry, parent).collectionName, miss);
    } catch {
      // A hint for later, not worth a failed lookup.
    }
  }

  /** The project whose recipes the request reads, at the addressed tree; refusals are the other read tools' own. */
  private familyOf({ project, path, collection }: FindRecipeRequest): CollectionFamily {
    const { registry } = this.deps;
    // A raw collection name alone addresses its parent project.
    const [rawName] = project === undefined && path === undefined ? [collection].flat() : [];
    const parentName = rawName === undefined ? undefined : registry.get(rawName)?.parent;
    const parentPath = parentName === undefined ? undefined : registry.get(parentName)?.path;
    return requireCollectionFamily(registry, { project, path: path ?? parentPath });
  }

  /** The recipes collections to read, each indexed: the named ones, else every enabled one the project has. */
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
    const disabledName = declarations?.find(({ name, enabled }) => enabled === false && names?.includes(name))?.name;
    if (disabledName !== undefined) throw new SubCollectionDisabledError(projectAliasOf(parent), disabledName);
    const requested =
      names ??
      (
        declarations?.filter(({ enabled }) => enabled !== false) ??
        registered.map(({ childName, collectionType }) => ({ name: childName, type: collectionType }))
      )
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
    { intent, tag, keepRest, circumstances }: RecipeQuestion,
  ): Promise<CollectionRecipes[]> {
    const scope = new ExploreRequestScope();
    return Promise.all(
      targets.map(async ({ collection, collectionName }) => {
        const { embeddings, modelGuard, identityKey } = await this.deps.embeddings.forCollection(collectionName);
        const callOptions = { maxRecoveryWaitMs: READ_PATH_EMBEDDING_RECOVERY_WAIT_MS };
        await modelGuard.ensureMatch(collectionName, { failOnProviderOutage: true, ...callOptions });
        const provider = queryEmbeddingProvider(embeddings);
        const identity = identityKey ?? embeddings;
        const [{ embedding }, circumstanceVectors] = await Promise.all([
          scope.queryEmbeddingOf(identity, intent, async () => provider.embed(intent, callOptions)),
          circumstances.length === 0
            ? []
            : scope.queryEmbeddingOf(identity, JSON.stringify(circumstances), async () =>
                provider.embedBatch([...circumstances], callOptions),
              ),
        ]);
        const hits = await this.deps.qdrant.search(collectionName, embedding, RECIPE_SCAN_LIMIT);
        const stats = this.deps.statsCache.load(collectionName)?.recipes;
        const { recipes, calibration } = scoreRecipes(
          hits
            .flatMap(({ payload, score }) => recipeCandidateOf(collection, payload, score))
            .filter(({ recipe }) => !isReviewOnlyRecipe(recipe)),
          embedding,
          stats,
        );
        return {
          recipes,
          zoned: zoneRecipes(recipes, calibration, { keepRest }).filter(carriesTag(tag)),
          byCircumstance: rankRecipesByCircumstance(
            recipes,
            circumstanceVectors.map((vector) => vector.embedding),
            stats,
          ).filter(carriesTag(tag)),
          calibrated: calibration !== undefined,
        };
      }),
    );
  }

  /** A target's recipes in path order, unscored: a tag request makes no embedding call. */
  private async listedRecipes({ collection, collectionName }: FederatedSearchTarget): Promise<CollectionRecipes> {
    const indexed = await readPayloadRecipes(this.deps.qdrant, collectionName);
    const recipes = indexed
      .filter(({ recipe }) => !isReviewOnlyRecipe(recipe))
      .map((recipe): RecipeCandidate => ({ collection, ...recipe, score: 0 }));
    return { recipes: recipes.sort((a, b) => a.relativePath.localeCompare(b.relativePath)), calibrated: true };
  }
}

function assertRecipeLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new InvalidParameterError("limit", `takes 1 or more, got ${limit}`);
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

/**
 * The kind of change a named file stands for: `edit` when the tree holds it,
 * `create` when the tree lacks it. Undefined when that is unknown: no path, or a
 * directory.
 */
async function changeModeOf(root: string, relativePath: string | undefined): Promise<RecipeMode | undefined> {
  if (relativePath === undefined) return undefined;
  const target = await stat(resolve(root, relativePath)).catch(() => undefined);
  if (target) return target.isDirectory() ? undefined : "edit";
  return namesDirectory(relativePath) ? undefined : "create";
}

/**
 * The named file from the tree's root. An agent working in a folder may pass that
 * folder as `path` and name the file from there; read as a path from the root it
 * lies in no rule's area, and the answer would be a false "no rule".
 */
async function rootRelativePathOf(
  root: string,
  { path, relativePath }: Pick<RecipeForChangeRequest, "path" | "relativePath">,
): Promise<string | undefined> {
  // A relative `path` counts from the working directory, as it does for finding the tree.
  const folder = path === undefined ? undefined : treeRelativePathOf(root, resolve(path));
  if (relativePath === undefined || folder === undefined || folder === ".") return relativePath;
  const fromRoot = treeRelativePathOf(root, relativePath);
  if (fromRoot === undefined || isAbsolute(relativePath) || fromRoot.startsWith(`${folder}${sep}`)) return relativePath;
  // A new file is told by its folder; the root itself proves nothing for a bare name.
  const known = dirname(fromRoot) === "." ? fromRoot : dirname(fromRoot);
  const exists = await stat(join(root, known)).then(
    () => true,
    () => false,
  );
  return exists ? relativePath : join(folder, relativePath);
}

/** The path from the tree's root; undefined for one outside the tree, which would name a place on this machine. */
function treeRelativePathOf(root: string, path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  const rel = relative(root, resolve(root, path));
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? undefined : rel || ".";
}

function carriesTag(tag: string | undefined): (indexed: IndexedRecipe) => boolean {
  return ({ recipe }) => !tag || recipe.tags.includes(tag);
}

/** One target per collection: a child named twice, or by its raw name too, is read once. */
function distinctCollections(targets: readonly FederatedSearchTarget[]): FederatedSearchTarget[] {
  return [...new Map(targets.map((target) => [target.collectionName, target])).values()];
}

function answerOf({ relativePath, collection, recipe }: ZonedRecipe): RecipeAnswer {
  const { what, tags, paths } = recipe;
  return { relativePath, collection, what, tags, paths };
}

/**
 * One row of an area's list. The agent chooses by `when`, so it gets every line:
 * the one line nearest to the request is often about another kind of change, and
 * agents then rightly turned an obligatory rule down.
 */
function ruleOf({ relativePath, collection, recipe }: RecipeCandidate): RecipeAnswer {
  return { relativePath, collection, what: recipe.what, when: recipe.when };
}

/** One row of a review: the condition to judge the diff by, and the files it is about. */
function reviewRuleOf({
  recipe: { relativePath, collection, recipe },
  files,
}: {
  recipe: IndexedRecipe & { collection: string };
  files: string[];
}): RecipeAnswer {
  const { whenOnReview, mode } = recipe;
  return {
    relativePath,
    collection,
    whenOnReview,
    ...summarizeGovernedFiles(files),
    ...(mode === undefined ? {} : { mode }),
  };
}

function isSameRecipe(a: RecipeCandidate, b: RecipeCandidate): boolean {
  return a.relativePath === b.relativePath && a.collection === b.collection;
}

/** The recipe's body as the addressed tree holds it; undefined when the tree does not yield the file. */
async function readRecipeBody(root: string, relativePath: string): Promise<string | undefined> {
  try {
    return recipeBodyOf(await readFile(join(root, relativePath), "utf8"));
  } catch {
    return undefined;
  }
}
