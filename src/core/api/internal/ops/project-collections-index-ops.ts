/**
 * One index run of a project that declares sub-collections (bd
 * tea-rags-mcp-fl2q.2.7): scan the project once, index main as the remainder
 * of every declared scope, then each declared sub-collection by its own scope.
 * Each collection runs through its own IngestFacade (its env chain), so this
 * class only resolves, routes and collects outcomes — the index work stays in
 * the facades.
 */

import { relative, sep } from "node:path";

import { validatePathSync } from "../../../adapters/filesystem/path-canonicalization.js";
import { selectProviderKeys } from "../../../contracts/provider-selector.js";
import type { CollectionAlias } from "../../../contracts/types/collection-identity.js";
import type { CollectionRouteSpec, CollectionScope } from "../../../contracts/types/collection-route.js";
import type {
  CollectionRunRegistryExtras,
  IndexCollectionRun,
  SubCollectionDocReferenceRefreshOutcome,
} from "../../../contracts/types/collection-run.js";
import {
  MAIN_COLLECTION_NAME,
  type CollectionContentType,
  type CollectionDeclaration,
  type CollectionsConfig,
  type EmbeddingIdentityDrift,
} from "../../../contracts/types/project-config.js";
import type { CollectionEntry, RegistryLookup } from "../../../contracts/types/registry.js";
import type { CollectionRegistry, ProjectEnvMode } from "../../../domains/maintenance/registry/index.js";
import { TeaRagsError, UnknownError } from "../../../primitives/errors/index.js";
import { childCollectionName, collectionAliasOfRegistryEntry } from "../../../primitives/ids/index.js";
import {
  childScopeAmong,
  collectionRoutingFingerprint,
  compileCollectionRoute,
} from "../../../primitives/paths/index.js";
import type { UnmatchedRecipePath } from "../../../types.js";
import type {
  CollectionIndexOutcome,
  EnrichmentProgressCallback,
  IndexOptions,
  IndexStats,
  ProgressCallback,
} from "../../public/dto/index.js";
import { InvalidParameterError, SubCollectionDisabledError, UnknownSubCollectionError } from "../../public/errors.js";
import { resolveCollection } from "../collection-resolver.js";

/** The slice of an IngestFacade one collection's run needs. */
export interface CollectionIndexRunner {
  indexCodebase: (
    path: string,
    options?: IndexOptions,
    progressCallback?: ProgressCallback,
    enrichmentProgress?: EnrichmentProgressCallback,
  ) => Promise<IndexStats>;
  whenEnrichmentComplete: () => Promise<void>;
  /**
   * The provider keys this collection enriches with — what a project-wide
   * `forceEnrichments` selection is narrowed against (bd tea-rags-mcp-y7swm).
   * Optional: a runner without it is never narrowed and validates on its own.
   */
  readonly enrichmentProviderKeys?: readonly string[];
  /**
   * The project's admitted files (absolute) under THIS facade's admission and
   * the digest of its inputs. Asked of main's facade only: admission is the
   * project's rule, and main's facade is built from the project's env.
   */
  scanProject: (
    path: string,
    options?: Pick<IndexOptions, "extensions" | "ignorePatterns">,
  ) => Promise<{ files: string[]; admissionDigest: string }>;
  /**
   * Refresh the parent's doc references over its docs sub-collections' files
   * without indexing main (bd tea-rags-mcp-j4osh). Asked of main's facade only,
   * after a run that selected docs children but not main. Optional: a runner
   * without it is never asked.
   */
  refreshSubCollectionDocReferences?: (
    path: string,
    collectionRun: IndexCollectionRun,
  ) => Promise<SubCollectionDocReferenceRefreshOutcome>;
}

export interface ProjectCollectionsIndexOpsDeps {
  registry: RegistryLookup & Pick<CollectionRegistry, "childrenOf" | "findChild">;
  /** Parsed and validated `collections.yml` ⊕ `.local` of a project root. */
  readCollections: (root: string) => CollectionsConfig;
  /** The facade of main's run — the project's own env chain; it also scans the project. */
  ingestForMain: (path: string, run?: { mode?: ProjectEnvMode }) => Promise<CollectionIndexRunner>;
  /** The facade of one sub-collection's run — its declaration env over the parent's. */
  ingestForCollection: (
    child: {
      entry?: CollectionEntry;
      parent: CollectionEntry;
      declarationEnv: Record<string, string>;
      collectionType?: CollectionContentType;
    },
    run?: { mode?: ProjectEnvMode },
  ) => Promise<CollectionIndexRunner>;
  /**
   * Embedding-identity drift of one sub-collection's run — the same env chain
   * `ingestForCollection` builds from (bd tea-rags-mcp-bp46g.2). Omitted → no
   * outcome carries drift.
   */
  identityDriftForCollection?: (
    child: {
      entry?: CollectionEntry;
      parent: CollectionEntry;
      declarationEnv: Record<string, string>;
      collectionType?: CollectionContentType;
    },
    run?: { mode?: ProjectEnvMode },
  ) => EmbeddingIdentityDrift[];
  /**
   * `paths` globs of an indexed recipes collection that name no project file (bd
   * tea-rags-mcp-hyp8y); undefined when none. Omitted → no outcome carries them.
   */
  unmatchedRecipePathsOf?: (root: string, collectionName: string) => Promise<UnmatchedRecipePath[] | undefined>;
}

interface ProjectRunScan {
  files: string[];
  admissionDigest: string;
}

/** A project-wide `forceEnrichments` run, narrowed per collection (bd tea-rags-mcp-y7swm). */
interface ForceEnrichmentsNarrowing {
  selectors: readonly string[];
  /** Child facades resolved up front to read their provider keys, by declaration name. */
  childRunners: Map<string, CollectionIndexRunner>;
}

/** The selectors one collection recomputes; `skipReason` set when it matches none of them. */
interface ForceEnrichmentsApplicability {
  selectors: string[];
  skipReason?: string;
}

export class ProjectCollectionsIndexOps {
  /** Every facade a run of this process used — `whenEnrichmentComplete` waits on all of them. */
  private readonly runnersUsed = new Set<CollectionIndexRunner>();

  constructor(private readonly deps: ProjectCollectionsIndexOpsDeps) {}

  /** True when `path` declares sub-collections or still has registered ones (orphans included). */
  appliesTo(path: string): boolean {
    const root = validatePathSync(path);
    if (this.deps.readCollections(root).collections.length > 0) return true;
    const own = this.deps.registry.findByPath(root);
    return own !== null && this.deps.registry.childrenOf(own.collectionName).length > 0;
  }

  async run(
    path: string,
    options?: IndexOptions,
    progressCallback?: ProgressCallback,
    enrichmentProgress?: EnrichmentProgressCallback,
  ): Promise<IndexStats> {
    const root = validatePathSync(path);
    const config = this.deps.readCollections(root);
    const selected = selectCollections(config.collections, options?.collection, root);
    const runOptions: IndexOptions = { ...options };
    delete runOptions.collection;
    // One walk, under the project's admission: main's facade is built from the
    // project's env, and the run's own scanner overrides apply as they would
    // to an unrouted run.
    const mainRunner = await this.deps.ingestForMain(
      path,
      ...(runOptions.forceReindex ? [{ mode: "rebuild" as const }] : []),
    );
    const scan = await mainRunner.scanProject(root, scanOverridesOf(runOptions));

    const narrowing = await this.forceEnrichmentsNarrowingOf(root, selected, mainRunner, options, runOptions);

    const outcomes: CollectionIndexOutcome[] = [];
    let mainStats: IndexStats | undefined;
    const mainApplicability =
      narrowing && forceEnrichmentsApplicabilityOf(narrowing.selectors, mainRunner.enrichmentProviderKeys);
    if (selected.main && mainApplicability?.skipReason !== undefined) {
      outcomes.push(skippedOutcomeOf(MAIN_COLLECTION_NAME, this.mainAlias(root), mainApplicability.skipReason));
    } else if (selected.main) {
      mainStats = await this.runMain(
        mainRunner,
        path,
        root,
        config,
        scan,
        mainApplicability ? { ...runOptions, forceEnrichments: mainApplicability.selectors } : runOptions,
        progressCallback,
        enrichmentProgress,
      );
      outcomes.push(this.outcomeOf(MAIN_COLLECTION_NAME, this.mainAlias(root), mainStats));
    }

    const parent = this.deps.registry.findByPath(root);
    const { children } = selected;
    if (children.length > 0 && !parent) {
      throw new InvalidParameterError(
        "collection",
        `main collection of ${root} is not indexed — index the project without collection first`,
      );
    }
    let firstChildStats: IndexStats | undefined;
    for (const declaration of children) {
      const child = await this.runChild(
        path,
        parent as CollectionEntry,
        declaration,
        config,
        scan,
        runOptions,
        narrowing,
        progressCallback,
        enrichmentProgress,
      );
      outcomes.push(child.outcome);
      firstChildStats ??= child.stats;
    }
    if (parent) {
      const parentAlias = collectionAliasOfRegistryEntry(parent);
      for (const { name } of selected.disabled) {
        outcomes.push(skippedOutcomeOf(name, childCollectionName(parentAlias, name), DISABLED_SKIP_REASON));
      }
    }
    if (!selected.main && children.some((declaration) => declaration.type === "docs")) {
      await this.refreshParentDocReferences(mainRunner, path, root, config, scan);
    }

    const declared = new Set(config.collections.map((d) => d.name));
    const orphanCollections = parent
      ? this.deps.registry
          .childrenOf(parent.collectionName)
          .map((child) => child.childName ?? "")
          .filter((name) => name !== "" && !declared.has(name))
      : [];

    const base = mainStats ?? firstChildStats ?? failedChildStats(scan, outcomes[0]);
    return { ...base, collections: outcomes, orphanCollections };
  }

  /** Settles once the enrichment of every collection facade this process ran has. */
  async whenEnrichmentComplete(): Promise<void> {
    await Promise.all([...this.runnersUsed].map(async (runner) => runner.whenEnrichmentComplete()));
  }

  /** Main's logical alias: the registry entry claiming `root`, else its path hash (the one owner decides). */
  private mainAlias(root: string): CollectionAlias {
    return collectionAliasOfRegistryEntry(resolveCollection(this.deps.registry, { path: root }));
  }

  /**
   * The outcome's `chunksCount` is the collection's TOTAL after the run, read
   * from its registry entry (the pipeline records a point count there). The
   * run's own `chunksCreated` is "created this run" — 0 for an incremental run
   * that touched nothing — so it is only the fallback when no entry exists.
   */
  private outcomeOf(collection: string, collectionName: string, stats: IndexStats): CollectionIndexOutcome {
    return outcomeOf(collection, collectionName, stats, this.deps.registry.get(collectionName)?.chunksCount);
  }

  private async runMain(
    runner: CollectionIndexRunner,
    path: string,
    root: string,
    config: CollectionsConfig,
    scan: ProjectRunScan,
    options: IndexOptions,
    progressCallback?: ProgressCallback,
    enrichmentProgress?: EnrichmentProgressCallback,
  ): Promise<IndexStats> {
    const route = mainRouteOf(config);
    this.runnersUsed.add(runner);
    const registryExtras: CollectionRunRegistryExtras = {
      description: config.main.description,
      collectionType: config.main.type,
      routingFingerprint: collectionRoutingFingerprint({ own: route, admissionDigest: scan.admissionDigest }),
    };
    const subCollectionDocFiles = docsSubCollectionFilesOf(config, root, scan.files);
    return runner.indexCodebase(
      path,
      {
        ...options,
        collectionRun: {
          targetCollection: this.mainAlias(root),
          route,
          preScannedFiles: scan.files,
          registryExtras,
          ...(subCollectionDocFiles ? { subCollectionDocFiles } : {}),
        },
      },
      progressCallback,
      enrichmentProgress,
    );
  }

  /**
   * A children-only run never runs main, whose doc-reference pass is the only
   * one that sees a docs child's markdown (bd tea-rags-mcp-j4osh): ask main's
   * facade to refresh it over the docs-child files, with main's own route.
   */
  private async refreshParentDocReferences(
    runner: CollectionIndexRunner,
    path: string,
    root: string,
    config: CollectionsConfig,
    scan: ProjectRunScan,
  ): Promise<void> {
    if (!runner.refreshSubCollectionDocReferences) return;
    const subCollectionDocFiles = docsSubCollectionFilesOf(config, root, scan.files) ?? [];
    await runner.refreshSubCollectionDocReferences(path, {
      targetCollection: this.mainAlias(root),
      route: mainRouteOf(config),
      preScannedFiles: scan.files,
      subCollectionDocFiles,
    });
  }

  /** The env binding and run mode of one declared child's facade. */
  private childBindingOf(
    parent: CollectionEntry,
    declaration: CollectionDeclaration,
    options: IndexOptions,
  ): { binding: Parameters<ProjectCollectionsIndexOpsDeps["ingestForCollection"]>[0]; mode: ProjectEnvMode } {
    const entry = this.deps.registry.findChild(parent.collectionName, declaration.name);
    const mode: ProjectEnvMode = !entry || options.forceReindex ? "rebuild" : "live";
    const binding = {
      ...(entry ? { entry } : {}),
      parent,
      declarationEnv: declaration.env,
      collectionType: declaration.type,
    };
    return { binding, mode };
  }

  /**
   * A PROJECT-wide `forceEnrichments` run is narrowed per collection (bd
   * tea-rags-mcp-y7swm): each collection recomputes the selectors its own
   * providers match, and one matching none is skipped. Undefined — the run is
   * not narrowed and every facade validates the selection as given — when a
   * `collection` is named, the selection is empty or meets `forceReindex`
   * (the facade's own rejections), or main is not indexed yet. Child facades
   * are resolved here, before anything runs, so a selector no collection
   * matches rejects the run before any collection is touched.
   */
  private async forceEnrichmentsNarrowingOf(
    root: string,
    selected: { main: boolean; children: CollectionDeclaration[] },
    mainRunner: CollectionIndexRunner,
    options: IndexOptions | undefined,
    runOptions: IndexOptions,
  ): Promise<ForceEnrichmentsNarrowing | undefined> {
    const selectors = runOptions.forceEnrichments;
    if (options?.collection !== undefined || !selectors || selectors.length === 0 || runOptions.forceReindex) {
      return undefined;
    }
    const parent = this.deps.registry.findByPath(root);
    if (!parent) return undefined;

    const childRunners = new Map<string, CollectionIndexRunner>();
    const providerKeys: (readonly string[] | undefined)[] = [mainRunner.enrichmentProviderKeys];
    for (const declaration of selected.children) {
      try {
        const { binding, mode } = this.childBindingOf(parent, declaration, runOptions);
        const runner = await this.deps.ingestForCollection(binding, { mode });
        childRunners.set(declaration.name, runner);
        providerKeys.push(runner.enrichmentProviderKeys);
      } catch {
        // Its own run resolves the facade again and reports the failure.
      }
    }
    assertForceEnrichmentsMatchSomeCollection(selectors, providerKeys);
    return { selectors, childRunners };
  }

  private async runChild(
    path: string,
    parent: CollectionEntry,
    declaration: CollectionDeclaration,
    config: CollectionsConfig,
    scan: ProjectRunScan,
    options: IndexOptions,
    narrowing: ForceEnrichmentsNarrowing | undefined,
    progressCallback?: ProgressCallback,
    enrichmentProgress?: EnrichmentProgressCallback,
  ): Promise<{ outcome: CollectionIndexOutcome; stats?: IndexStats }> {
    const targetCollection = childCollectionName(collectionAliasOfRegistryEntry(parent), declaration.name);
    try {
      const { binding, mode } = this.childBindingOf(parent, declaration, options);
      // Read BEFORE the run, which re-stamps the entry; only a declaration's
      // drift survives — the process env is a server's spawn env (as main's).
      const envDrift = declaredIdentityDrift(this.deps.identityDriftForCollection?.(binding, { mode }));
      const runner =
        narrowing?.childRunners.get(declaration.name) ?? (await this.deps.ingestForCollection(binding, { mode }));
      const applicability =
        narrowing && forceEnrichmentsApplicabilityOf(narrowing.selectors, runner.enrichmentProviderKeys);
      if (applicability?.skipReason !== undefined) {
        return { outcome: skippedOutcomeOf(declaration.name, targetCollection, applicability.skipReason) };
      }
      const childOptions = applicability ? { ...options, forceEnrichments: applicability.selectors } : options;
      this.runnersUsed.add(runner);
      const route = childRouteOf(declaration, config);
      const registryExtras: CollectionRunRegistryExtras = {
        parent: parent.collectionName,
        childName: declaration.name,
        scope: scopeOf(declaration),
        description: declaration.description,
        collectionType: declaration.type,
        routingFingerprint: collectionRoutingFingerprint({ own: route, admissionDigest: scan.admissionDigest }),
      };
      const stats = await runner.indexCodebase(
        path,
        { ...childOptions, collectionRun: { targetCollection, route, preScannedFiles: scan.files, registryExtras } },
        progressCallback,
        enrichmentProgress,
      );
      const outcome = this.outcomeOf(declaration.name, targetCollection, stats);
      const unmatchedRecipePaths = await this.unmatchedRecipePathsOf(parent.path, declaration, targetCollection);
      return {
        outcome: {
          ...outcome,
          ...(envDrift ? { envDrift } : {}),
          ...(unmatchedRecipePaths ? { unmatchedRecipePaths } : {}),
        },
        stats,
      };
    } catch (error) {
      const typed = error instanceof TeaRagsError ? error : new UnknownError(error);
      return {
        outcome: {
          collection: declaration.name,
          collectionName: targetCollection,
          status: "failed",
          filesRouted: 0,
          error: { code: typed.code, message: typed.message },
        },
      };
    }
  }

  /** A warning read after the run, so a failure to read it leaves the finished run as it is. */
  private async unmatchedRecipePathsOf(
    root: string,
    { type }: CollectionDeclaration,
    collectionName: string,
  ): Promise<UnmatchedRecipePath[] | undefined> {
    if (type !== "recipes") return undefined;
    try {
      return await this.deps.unmatchedRecipePathsOf?.(root, collectionName);
    } catch (error) {
      console.error(`[Collections] Failed to check the recipe paths of ${collectionName}:`, error);
      return undefined;
    }
  }
}

/**
 * Which collections a run indexes: all of them, one the `collection` name picks,
 * or the list it holds (declaration order; main only when `main` is named).
 * A disabled one is reported by a whole-project run and refused when named.
 */
function selectCollections(
  declarations: CollectionDeclaration[],
  collection: string | string[] | undefined,
  project: string,
): { main: boolean; children: CollectionDeclaration[]; disabled: CollectionDeclaration[] } {
  if (collection === undefined) {
    return {
      main: true,
      children: declarations.filter((d) => d.enabled !== false),
      disabled: declarations.filter((d) => d.enabled === false),
    };
  }
  const named = new Set([collection].flat());
  const disabledName = declarations.find((d) => d.enabled === false && named.has(d.name))?.name;
  if (disabledName !== undefined) throw new SubCollectionDisabledError(project, disabledName);
  if (Array.isArray(collection)) {
    const known = new Set([MAIN_COLLECTION_NAME, ...declarations.map((d) => d.name)]);
    for (const name of collection) {
      if (!known.has(name)) throw new UnknownSubCollectionError(project, name, [...known]);
    }
    const wanted = new Set(collection);
    return {
      main: wanted.has(MAIN_COLLECTION_NAME),
      children: declarations.filter((d) => wanted.has(d.name)),
      disabled: [],
    };
  }
  if (collection === MAIN_COLLECTION_NAME) return { main: true, children: [], disabled: [] };
  const declaration = declarations.find((d) => d.name === collection);
  if (!declaration) {
    const names = [MAIN_COLLECTION_NAME, ...declarations.map((d) => d.name)].join(", ");
    throw new InvalidParameterError("collection", `unknown collection '${collection}' — declared: ${names}`);
  }
  return { main: false, children: [declaration], disabled: [] };
}

const DISABLED_SKIP_REASON = "disabled in the collections config (enabled: false)";

/** The run's scanner overrides — only the ones it sets. */
function scanOverridesOf(options: IndexOptions): Pick<IndexOptions, "extensions" | "ignorePatterns"> {
  return {
    ...(options.extensions ? { extensions: options.extensions } : {}),
    ...(options.ignorePatterns ? { ignorePatterns: options.ignorePatterns } : {}),
  };
}

/** Main's route: the admitted set minus every declared child scope. Status recomputes its fingerprint from it. */
export function mainRouteOf(config: CollectionsConfig): CollectionRouteSpec {
  return { kind: "remainder", childScopes: config.collections.map(scopeOf) };
}

/** A declared child's route: its own scope, minus the files a recipes sibling claims (`childScopeAmong`). */
export function childRouteOf(declaration: CollectionDeclaration, config: CollectionsConfig): CollectionRouteSpec {
  return {
    kind: "child",
    scope: childScopeAmong(declaration, config.collections),
    ...(declaration.includeIgnored ? { includeIgnored: true } : {}),
  };
}

/**
 * The admitted files the project's docs-type sub-collections own, project-relative
 * POSIX (bd tea-rags-mcp-u7z8h) — matched by the route each child's own run scans
 * with, over every declaration whatever the run selected. Docs only: a code or
 * tests child with codegraph builds its own doc references, and a config or
 * other child declares no doc corpus, and a disabled one is not indexed at all. Undefined when the project has no docs child.
 */
function docsSubCollectionFilesOf(
  config: CollectionsConfig,
  root: string,
  admittedFiles: readonly string[],
): string[] | undefined {
  const docsMatchers = config.collections
    .filter((declaration) => declaration.type === "docs" && declaration.enabled !== false)
    .map((declaration) => compileCollectionRoute(childRouteOf(declaration, config)));
  if (docsMatchers.length === 0) return undefined;
  return admittedFiles
    .map((file) => relative(root, file).split(sep).join("/"))
    .filter((relPath) => docsMatchers.some((matches) => matches(relPath)));
}

function scopeOf(declaration: CollectionDeclaration): CollectionScope {
  return { include: declaration.include, exclude: declaration.exclude };
}

/**
 * The identity drift a sub-collection report carries: a declaration's only
 * (collections.yml, project config) — an ambient `env` claim is a server's
 * spawn env, not this project's (bd tea-rags-mcp-b91f5). Undefined when none.
 */
export function declaredIdentityDrift(
  drift: readonly EmbeddingIdentityDrift[] | undefined,
): EmbeddingIdentityDrift[] | undefined {
  const declared = (drift ?? []).filter((d) => d.source !== "env");
  return declared.length > 0 ? declared : undefined;
}

function outcomeOf(
  collection: string,
  collectionName: string,
  stats: IndexStats,
  totalChunks: number | undefined,
): CollectionIndexOutcome {
  return {
    collection,
    collectionName,
    status: stats.status,
    filesRouted: stats.filesRouted ?? stats.filesScanned,
    // Incremental filesScanned includes deletions (toIndexStats), filesIndexed does not.
    filesChanged: stats.changeDetails ? stats.filesScanned : stats.filesIndexed,
    chunksCount: totalChunks ?? stats.chunksCreated,
    ...(stats.rejectedRecipeFiles ? { rejectedRecipeFiles: stats.rejectedRecipeFiles } : {}),
  };
}

function availableProvidersText(keys: readonly string[]): string {
  return keys.length > 0 ? keys.join(", ") : "(none registered)";
}

/**
 * The selectors of a narrowed run that `keys` match. Keys unknown (a runner
 * without them) → the selection unchanged, left to the facade's validation.
 */
function forceEnrichmentsApplicabilityOf(
  selectors: readonly string[],
  keys: readonly string[] | undefined,
): ForceEnrichmentsApplicability {
  if (!keys) return { selectors: [...selectors] };
  const { unknown } = selectProviderKeys(keys, selectors);
  const applicable = selectors.filter((selector) => !unknown.includes(selector));
  if (applicable.length > 0) return { selectors: applicable };
  return {
    selectors: [],
    skipReason: `no enrichment provider matches ${unknown.join(", ")}. Available: ${availableProvidersText(keys)}`,
  };
}

/**
 * A selector no collection of the project matches is the caller's mistake,
 * rejected as the single-collection facade rejects it. Skipped when some
 * collection's keys are unknown — its own facade validates then.
 */
function assertForceEnrichmentsMatchSomeCollection(
  selectors: readonly string[],
  providerKeys: readonly (readonly string[] | undefined)[],
): void {
  const known = providerKeys.filter((keys): keys is readonly string[] => keys !== undefined);
  if (known.length < providerKeys.length) return;
  const union = [...new Set(known.flat())];
  const { unknown } = selectProviderKeys(union, selectors);
  if (unknown.length > 0) {
    throw new InvalidParameterError(
      "forceEnrichments",
      `no enrichment provider matches ${unknown.join(", ")} in any collection. Available: ${availableProvidersText(union)}`,
    );
  }
}

function skippedOutcomeOf(collection: string, collectionName: string, skipReason: string): CollectionIndexOutcome {
  return { collection, collectionName, status: "skipped", filesRouted: 0, skipReason };
}

/** The run's stats when its one selected sub-collection failed: nothing was indexed. */
function failedChildStats(scan: ProjectRunScan, outcome: CollectionIndexOutcome | undefined): IndexStats {
  return {
    filesScanned: scan.files.length,
    filesIndexed: 0,
    chunksCreated: 0,
    durationMs: 0,
    status: "failed",
    ...(outcome?.error ? { errors: [outcome.error.message] } : {}),
  };
}
