import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { configuredEmbeddingBaseUrl, type EmbeddingProvider } from "../../../adapters/embeddings/base.js";
import { validatePath, validatePathSync } from "../../../adapters/filesystem/path-canonicalization.js";
import type { QdrantManager } from "../../../adapters/qdrant/client.js";
import type { QdrantPointReader } from "../../../adapters/qdrant/ports.js";
import { chunkPointsFilter } from "../../../adapters/qdrant/service-points.js";
import { llamaServerMarkerProviderConflict } from "../../../contracts/llama-server-marker.js";
import { MAIN_COLLECTION_NAME } from "../../../contracts/types/project-config.js";
import {
  PROJECT_LISTING_COMPACT_FIELDS,
  PROJECT_NAME_RE,
  type ProjectListingRow,
} from "../../../contracts/types/registry.js";
import type { Distributions } from "../../../contracts/types/trajectory.js";
import { isCollectionBuildInFlight } from "../../../domains/ingest/infra/index.js";
import {
  applyOperatorEnvPinEdit,
  applyRegistryEnvEdit,
  canonicalRegistryEnvKeys,
  isChildEntry,
  isIndexRecordedEnvKey,
  parseRegistryEnvBoolean,
  REGISTRY_ENV_ALLOWLIST,
  registryQdrantBackendFields,
  registryStampOf,
  type CollectionEntry,
  type CollectionRegistry,
  type ProjectInfo,
  type RegistryEnvEdit,
} from "../../../domains/maintenance/registry/index.js";
import { ConfigError } from "../../../primitives/errors/index.js";
import { resolveCollectionName } from "../../../primitives/ids/index.js";
import type {
  CollectionCatalogCard,
  ListProjectsRequest,
  ListProjectsResponse,
  ProjectGroupRegistration,
  ProjectGroupRegistrationRequest,
  ProjectGroupRemoval,
  ProjectRegistryAddress,
  StaleProjectEntry,
  StaleProjectPruneReport,
} from "../../public/dto/registry.js";
import {
  InvalidParameterError,
  MissingArgumentError,
  PathDoesNotExistError,
  ProjectEnvKeyUnknownError,
  ProjectNameInvalidError,
  ProjectNameNotUniqueError,
  ProjectNotRegisteredError,
  ProjectPathAlreadyRegisteredError,
} from "../../public/errors.js";
import {
  collectionCatalogRowOf,
  collectionCatalogRowsOf,
  formatCappedLines,
  formatCollectionCatalogLine,
  formatCollectionCatalogMore,
} from "../../public/project-format.js";
import { searchExclusionPredicateOf, type DeclaredCollectionsReader } from "../search-target-resolver.js";

/** A registry entry reduced to the compact `list_projects` fields; absent fields stay absent. */
/** The project alias contract — also what a group name must satisfy. */
function assertValidAlias(name: string): void {
  if (!name || name.length === 0) throw new ProjectNameInvalidError(name, "empty");
  if (name.length > 64) throw new ProjectNameInvalidError(name, "tooLong");
  if (!PROJECT_NAME_RE.test(name)) throw new ProjectNameInvalidError(name, "regex");
}

function toListingRow(projectInfo: ProjectInfo): ProjectListingRow {
  const row: Record<string, unknown> = {};
  for (const field of PROJECT_LISTING_COMPACT_FIELDS) {
    if (projectInfo[field] !== undefined) row[field] = projectInfo[field];
  }
  return row;
}

/** Classic two-row edit distance — aliases are short, the registry is dozens of entries. */
function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      current[j] = Math.min(substitution, (previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1);
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

const MAX_ALIAS_SUGGESTIONS = 5;

/** Aliases containing (or contained in) the miss first, then by edit distance, then alphabetical. */
function nearestAliases(miss: string, aliases: readonly string[]): string[] {
  const needle = miss.toLowerCase();
  const scored = aliases.map((alias) => {
    const lower = alias.toLowerCase();
    const related = lower.includes(needle) || needle.includes(lower);
    return { alias, related, distance: editDistance(needle, lower) };
  });
  scored.sort(
    (x, y) => Number(y.related) - Number(x.related) || x.distance - y.distance || x.alias.localeCompare(y.alias),
  );
  return scored.slice(0, MAX_ALIAS_SUGGESTIONS).map((s) => s.alias);
}

export interface ProjectRegistryOpsDeps {
  registry: CollectionRegistry;
  qdrant?: QdrantManager;
  embeddings?: EmbeddingProvider;
  snapshotDir?: string;
  /**
   * Does this project directory exist? Seam for the stale sweep so its spec
   * needs no filesystem. Production leaves it out and gets `existsSync`.
   */
  pathExists?: (path: string) => boolean;
  /**
   * Refuse a project env value the config schema would reject at the next
   * index run — throws a `ConfigError`. The schema lives in `bootstrap`, which
   * this layer may not import, so the entry point injects it
   * (`assertRegistryEnvValueParses`). Left out, only key-level validation runs.
   */
  validateEnvValue?: (key: string, value: string) => void;
  /** A collection's persisted stats distributions (StatsCache), null when none — the catalog card reads it. */
  readDistributions?: (collectionName: string) => Distributions | null;
  /** The collections a project root declares — the catalog leaves out those no search reads. Omitted → every child is listed. */
  declaredCollectionsOf?: DeclaredCollectionsReader;
}

/** `list_projects` collections block budget (spec §4 "Collection catalog for agents"). */
const COLLECTION_CATALOG_MAX_CHARS = 1500;
/** Languages a collection card lists. */
const COLLECTION_CARD_TOP_LANGUAGES = 5;

/** Top languages by share of chunks, in whole percent, largest first (ties by name). */
function languageShares(language: Record<string, number>): { language: string; percent: number }[] {
  const total = Object.values(language).reduce((sum, n) => sum + n, 0);
  if (total <= 0) return [];
  return Object.entries(language)
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, COLLECTION_CARD_TOP_LANGUAGES)
    .map(([name, chunks]) => ({ language: name, percent: Math.round((chunks / total) * 100) }));
}

const REGISTRY_ENV_KEYS: ReadonlySet<string> = new Set(REGISTRY_ENV_ALLOWLIST);

/** The one address field a validated {@link ProjectRegistryAddress} carries. */
type RegistryAddressTarget = { kind: "name" | "path" | "collection"; value: string };

/** Exactly one of `name` / `path` / `collection`, non-empty — typed errors otherwise. */
function validateRegistryAddress(address: ProjectRegistryAddress): RegistryAddressTarget {
  const given = (["name", "path", "collection"] as const).flatMap((kind) => {
    const value = address[kind];
    return typeof value === "string" && value.length > 0 ? [{ kind, value }] : [];
  });
  if (given.length > 1) {
    throw new InvalidParameterError(
      given[1].kind,
      `${given.map((g) => g.kind).join(" and ")} are mutually exclusive — pass exactly one`,
    );
  }
  if (given.length === 0) throw new MissingArgumentError(["name, path or collection"]);
  return given[0];
}

/** Whether `candidate` is a versioned `<logical>_vN` generation of `logical`. */
function isGenerationOf(candidate: string, logical: string): boolean {
  return candidate.startsWith(`${logical}_v`) && /^\d+$/.test(candidate.slice(logical.length + 2));
}

export class ProjectRegistryOps {
  constructor(private readonly deps: ProjectRegistryOpsDeps) {}

  async register(input: {
    path: string;
    name: string;
    /** Project env to persist with the alias — see {@link ProjectRegistryOps#editEnv}. */
    env?: Readonly<Record<string, string>>;
  }): Promise<{ collectionName: string; alreadyIndexed: boolean }> {
    // Validated before anything is written: a rejected env registers nothing.
    const envEdit = input.env && Object.keys(input.env).length > 0 ? { set: input.env } : null;
    if (envEdit) this.validateEnvEdit(envEdit);
    const out = await this.registerAlias(input);
    if (envEdit) this.editEnv({ name: input.name, ...envEdit });
    return out;
  }

  /**
   * Set and/or unset keys of a registered project's env (bd tea-rags-mcp-5uk75)
   * — configuration, not an indexing run. The next run replays it registry-first
   * (`resolveProjectEnv`), and its own `record()` stamps back the effective
   * value, so an edit holds until the ambient env of a run overrides it.
   *
   * Keys are any spelling of `REGISTRY_ENV_ALLOWLIST`, stored canonically;
   * `EMBEDDING_BASE_URL` / `EMBEDDING_FALLBACK_URL` / `CODEGRAPH_ENABLED` land
   * in their dedicated entry fields (`applyRegistryEnvEdit`). Persisted through
   * `CollectionRegistry#record`, the same CAS flush every writer uses.
   *
   * @throws ProjectNotRegisteredError — no entry carries `name`.
   * @throws ProjectEnvKeyUnknownError — a key outside the registry env vocabulary.
   * @throws InvalidParameterError — nothing to edit, an index-recorded key
   *   (`EMBEDDING_MODEL`, `QDRANT_URL`), an empty value, a non-boolean
   *   `CODEGRAPH_ENABLED`, or a value the config schema refuses.
   */
  editEnv(input: { name: string } & RegistryEnvEdit): CollectionEntry {
    const edit: RegistryEnvEdit = {
      ...(input.set ? { set: input.set } : {}),
      ...(input.unset ? { unset: input.unset } : {}),
    };
    this.validateEnvEdit(edit);
    const { registry } = this.deps;
    const entry = registry.findByName(input.name);
    if (!entry) {
      const available = registry
        .list()
        .map((e) => e.name)
        .filter((n): n is string => typeof n === "string" && n.length > 0);
      throw new ProjectNotRegisteredError(input.name, available);
    }
    const edited = applyRegistryEnvEdit(entry, edit);
    // Per-key checks cannot see a combination: the post-edit stamp as a whole
    // must still parse (bd tea-rags-mcp-irq65).
    const markerConflict = llamaServerMarkerProviderConflict(registryStampOf(edited));
    if (markerConflict !== undefined) throw new InvalidParameterError("LLAMA_SERVER_MANAGED", markerConflict);
    // Values and pins together: the pin is what lets a throughput-tuned value
    // replay as a ceiling (bd tea-rags-mcp-y1ynz).
    const { name: _name, autoUpdate: _autoUpdate, ...recordable } = applyOperatorEnvPinEdit(edited, edit);
    registry.record(recordable);
    return registry.get(entry.collectionName) ?? entry;
  }

  private validateEnvEdit(edit: RegistryEnvEdit): void {
    const setEntries = Object.entries(edit.set ?? {});
    const unsetKeys = edit.unset ?? [];
    if (setEntries.length === 0 && unsetKeys.length === 0) {
      throw new InvalidParameterError("env", "nothing to set or unset — pass at least one KEY=VALUE or KEY");
    }
    for (const key of [...setEntries.map(([key]) => key), ...unsetKeys]) {
      if (!REGISTRY_ENV_KEYS.has(key)) throw new ProjectEnvKeyUnknownError(key);
      if (isIndexRecordedEnvKey(key)) {
        throw new InvalidParameterError(
          key,
          "records what the index was built with and is written only by the index run — re-index with it exported instead",
        );
      }
    }
    for (const [key, value] of setEntries) {
      if (value.length === 0) {
        throw new InvalidParameterError(key, "empty value — unset the key to fall back to the default");
      }
      if (canonicalRegistryEnvKeys(key).includes("CODEGRAPH_ENABLED") && parseRegistryEnvBoolean(value) === undefined) {
        throw new InvalidParameterError(key, `'${value}' is not a boolean — use true, false, 1 or 0`);
      }
      this.validateEnvValue(key, value);
    }
  }

  private validateEnvValue(key: string, value: string): void {
    try {
      this.deps.validateEnvValue?.(key, value);
    } catch (err) {
      if (err instanceof ConfigError) {
        throw new InvalidParameterError(key, `'${value}' is refused by the config schema — ${err.hint}`);
      }
      throw err;
    }
  }

  private async registerAlias(input: {
    path: string;
    name: string;
  }): Promise<{ collectionName: string; alreadyIndexed: boolean }> {
    assertValidAlias(input.name);
    if (!existsSync(resolve(input.path))) {
      throw new PathDoesNotExistError(input.path);
    }
    const realPath = await validatePath(input.path);

    // One path, one entry (bd tea-rags-mcp-dxa9w). Ask who CLAIMS this
    // directory before asking what it hashes to: a relocation leaves the
    // registry holding a collection the path no longer hashes to, so deriving
    // the name first would record a SECOND entry for the same directory and
    // split every path-addressed reader between the two, with nothing to say
    // which is right.
    //
    // The claimant decides the collection, and every outcome then falls out of
    // the code below unchanged: an UNNAMED entry is adopted by the `setName`
    // further down; the SAME name is the idempotent re-register; a DIFFERENT
    // name is the alias RENAME this method has always supported — an entry
    // holds one name, so renaming it cannot leave a path carrying two aliases.
    // All three end with exactly one entry on the directory.
    const claimant = this.deps.registry.findByPath(realPath);
    const collectionName = claimant?.collectionName ?? resolveCollectionName(realPath);

    // Alias-rename semantics: when the name is already held by a STALE
    // entry (its path no longer exists on disk), keep the existing
    // collection and just RE-POINT it at the new path. The physical Qdrant
    // collection, snapshot file, codegraph DB and chunksCount all stay
    // intact — only the registry's `path` field is updated. This preserves
    // every indexed datum across worktree churn (the original 2026-05-28
    // bug forced a full reindex per worktree). Subsequent path-based
    // callers (`resolveCollection({path: newPath})`) consult
    // `findByPath` and pick up the same collectionName, so the rename
    // stays transparent to the rest of the system.
    //
    // Live-live collisions (both paths still on disk) keep the original
    // ProjectNameNotUniqueError contract so users do not accidentally
    // relabel a working project's collection by re-registering its name.
    const conflicting = this.deps.registry.findByName(input.name);
    if (conflicting && conflicting.collectionName !== collectionName) {
      if (conflicting.path && !existsSync(resolve(conflicting.path))) {
        // ONE path, ONE entry (bd tea-rags-mcp-dxa9w). This is the only route
        // left by which a directory ends up carrying two entries: the stale
        // alias is re-pointed at a path some OTHER entry already holds, and
        // from then on `findByPath` answers with whichever the map yields
        // first. The re-point itself is untouched for the case it exists for —
        // a worktree that moved to a directory nothing claims.
        if (claimant) {
          throw new ProjectPathAlreadyRegisteredError(realPath, claimant);
        }
        this.deps.registry.updatePath(conflicting.collectionName, realPath);
        return { collectionName: conflicting.collectionName, alreadyIndexed: conflicting.chunksCount > 0 };
      }
      throw new ProjectNameNotUniqueError(input.name, conflicting.collectionName);
    }

    const existing = this.deps.registry.get(collectionName);

    // Rename-only fast path: entry is already populated (chunksCount > 0).
    // Skip Qdrant round-trip + record() — index_codebase owns enrichment
    // freshness; register_project is just about the alias. Calling record()
    // here would risk overwriting live data with a transient fallback if
    // Qdrant blips during the read.
    if (existing && existing.chunksCount > 0) {
      this.deps.registry.setName(collectionName, input.name);
      return { collectionName, alreadyIndexed: true };
    }

    // First register OR stub entry (chunksCount === 0, e.g. from
    // recoverFromQdrant or register-before-index): try to populate from live
    // Qdrant. Preserves the zkaz fix where re-register after index can
    // surface chunksCount / embeddingModel into a previously-empty entry.
    const enriched = await this.tryEnrichFromQdrant(collectionName, existing);

    this.deps.registry.record({
      collectionName,
      path: realPath,
      embeddingModel: enriched.embeddingModel,
      embeddingDimensions: enriched.embeddingDimensions,
      qdrantUrl: enriched.qdrantUrl,
      ...(enriched.qdrantEmbedded !== undefined ? { qdrantEmbedded: enriched.qdrantEmbedded } : {}),
      ...(enriched.embeddingBaseUrl !== undefined ? { embeddingBaseUrl: enriched.embeddingBaseUrl } : {}),
      ...(enriched.embeddingFallbackUrl !== undefined ? { embeddingFallbackUrl: enriched.embeddingFallbackUrl } : {}),
      indexedAt: enriched.indexedAt,
      teaRagsVersion: enriched.teaRagsVersion,
      chunksCount: enriched.chunksCount,
    });
    this.deps.registry.setName(collectionName, input.name);
    return { collectionName, alreadyIndexed: enriched.chunksCount > 0 };
  }

  private async tryEnrichFromQdrant(
    collectionName: string,
    existing: CollectionEntry | null,
  ): Promise<{
    chunksCount: number;
    embeddingModel: string;
    embeddingDimensions: number;
    qdrantUrl: string;
    qdrantEmbedded?: boolean;
    embeddingBaseUrl?: string;
    embeddingFallbackUrl?: string;
    indexedAt: string;
    teaRagsVersion: string;
  }> {
    // Capture embedding endpoints live from the wired provider — symmetric
    // with `qdrantUrl: qdrant.url` (read live, not from existing entry). When
    // the deps lack an embeddings provider (legacy bootstrap call), fall
    // back to the existing entry's persisted value so re-register on a
    // pre-fix entry does not erase the URL it already had on disk.
    // For registry persistence use CONFIGURED primary (getPrimaryBaseUrl);
    // never the post-failover active URL. Fall back to getBaseUrl when an
    // implementation doesn't expose the primary accessor (older provider).
    // A provider WITH the accessor is authoritative: undefined there means
    // nothing is configured (a managed llama-server pool), so the existing
    // entry's value — possibly a dead pool endpoint — is not carried over
    // (bd tea-rags-mcp-lfs8e.16).
    const { embeddings } = this.deps;
    const liveEmbeddingBaseUrl = embeddings ? configuredEmbeddingBaseUrl(embeddings) : undefined;
    const providerOwnsEmbeddingBaseUrl = embeddings?.getPrimaryBaseUrl !== undefined;
    const liveEmbeddingFallbackUrl = embeddings?.getFallbackBaseUrl?.();
    const fallback = {
      chunksCount: existing?.chunksCount ?? 0,
      embeddingModel: existing?.embeddingModel ?? "",
      embeddingDimensions: existing?.embeddingDimensions ?? 0,
      qdrantUrl: existing?.qdrantUrl ?? "",
      embeddingBaseUrl: providerOwnsEmbeddingBaseUrl
        ? liveEmbeddingBaseUrl
        : (liveEmbeddingBaseUrl ?? existing?.embeddingBaseUrl),
      embeddingFallbackUrl: liveEmbeddingFallbackUrl ?? existing?.embeddingFallbackUrl,
      indexedAt: existing?.indexedAt ?? "",
      teaRagsVersion: existing?.teaRagsVersion ?? "",
    };
    const { qdrant } = this.deps;
    if (!qdrant) return fallback;
    try {
      const exists = await qdrant.collectionExists(collectionName);
      if (!exists) return fallback;
    } catch {
      return fallback;
    }
    let { chunksCount } = fallback;
    try {
      // Chunks only — the indexing marker and schema metadata point are not
      // chunks, and status/metrics leave them out too (bd tea-rags-mcp-39xca.12).
      chunksCount = await qdrant.countPoints(collectionName, chunkPointsFilter());
    } catch {
      // keep fallback
    }
    let { embeddingDimensions } = fallback;
    try {
      const info = await qdrant.getCollectionInfo(collectionName);
      embeddingDimensions = info.vectorSize ?? embeddingDimensions;
    } catch {
      // keep fallback
    }
    let { embeddingModel, teaRagsVersion, indexedAt } = fallback;
    try {
      // Scroll the indexing-marker point (_type=indexing_metadata, one per
      // collection). Its payload carries embeddingModel, teaRagsVersion and
      // (after completion) indexedAt — set by storeIndexingMarker. Regular
      // code chunks do not.
      const markerFilter = { must: [{ key: "_type", match: { value: "indexing_metadata" } }] };
      const sample = await qdrant.scrollFiltered(collectionName, markerFilter, 1);
      const payload = (sample[0]?.payload ?? {}) as {
        embeddingModel?: unknown;
        teaRagsVersion?: unknown;
        indexedAt?: unknown;
        completedAt?: unknown;
      };
      const { embeddingModel: modelCandidate, teaRagsVersion: versionCandidate } = payload;
      if (typeof modelCandidate === "string" && modelCandidate.length > 0) {
        embeddingModel = modelCandidate;
      }
      if (typeof versionCandidate === "string" && versionCandidate.length > 0) {
        teaRagsVersion = versionCandidate;
      }
      // Prefer the explicit indexedAt; fall back to completedAt for markers
      // written by older versions that only had completedAt.
      const markerIndexedAt =
        typeof payload.indexedAt === "string" && payload.indexedAt.length > 0
          ? payload.indexedAt
          : typeof payload.completedAt === "string" && payload.completedAt.length > 0
            ? payload.completedAt
            : "";
      if (markerIndexedAt.length > 0) {
        indexedAt = markerIndexedAt;
      }
    } catch {
      // keep fallback
    }
    // Marker-derived value wins; otherwise stay honest. We do NOT stamp
    // new Date() to fake a timestamp the collection never had — `projects
    // info` renders empty indexedAt as "(unknown)". Audit #14.
    const resolvedIndexedAt = indexedAt.length > 0 ? indexedAt : fallback.indexedAt;
    return {
      chunksCount,
      embeddingModel,
      embeddingDimensions,
      ...registryQdrantBackendFields(qdrant),
      embeddingBaseUrl: fallback.embeddingBaseUrl,
      embeddingFallbackUrl: fallback.embeddingFallbackUrl,
      indexedAt: resolvedIndexedAt,
      teaRagsVersion,
    };
  }

  async list(): Promise<{ projects: ProjectInfo[] }> {
    return { projects: this.deps.registry.list() };
  }

  /**
   * The `list_projects` answer. Default: compact rows
   * (`PROJECT_LISTING_COMPACT_FIELDS`) — enough to find an alias and its path.
   * `project`: that one entry's full record, env and language versions
   * included; an alias no entry carries answers `unknownProject` with the
   * nearest aliases instead of throwing.
   */
  async listing(request: ListProjectsRequest): Promise<ListProjectsResponse> {
    const entries = this.deps.registry.list();
    if (request.project === undefined) {
      if (request.collection !== undefined) {
        throw new InvalidParameterError("collection", "names a collection of a project — pass project too");
      }
      return { projects: entries.map(toListingRow), ...this.groupsSection() };
    }
    const entry = entries.find((e) => e.name === request.project);
    if (entry) {
      const children = this.deps.registry.childrenOf(entry.collectionName);
      if (request.collection !== undefined) return this.collectionCard(entry, children, request.collection);
      if (children.length === 0) return { projects: [entry] };
      return { projects: [entry], collections: this.collectionCatalog(entry, children) };
    }
    const aliases = entries.map((e) => e.name).filter((n): n is string => typeof n === "string" && n.length > 0);
    return {
      projects: [],
      empty: {
        reason: "unknownProject",
        message: `No project registered as "${request.project}". Retry with one of the suggestions, or call list_projects without project.`,
        suggestions: nearestAliases(request.project, aliases),
      },
    };
  }

  /** The collections block: one row per collection a search reads, `main` included, sorted by files, capped. */
  private collectionCatalog(parent: CollectionEntry, children: CollectionEntry[]): string {
    const isLeftOut = searchExclusionPredicateOf(parent, this.deps.declaredCollectionsOf);
    const searched = children.filter((child) => !isLeftOut(child));
    const lines = collectionCatalogRowsOf(parent, searched).map((row) => formatCollectionCatalogLine(row));
    return formatCappedLines(lines, { maxChars: COLLECTION_CATALOG_MAX_CHARS, more: formatCollectionCatalogMore });
  }

  /** One collection's card; an unknown name answers `unknownCollection` with the project's collection names. */
  private collectionCard(parent: CollectionEntry, children: CollectionEntry[], name: string): ListProjectsResponse {
    const target = name === MAIN_COLLECTION_NAME ? parent : children.find((child) => child.childName === name);
    if (!target) {
      const names = [MAIN_COLLECTION_NAME, ...children.map((child) => child.childName ?? child.collectionName)];
      return {
        projects: [],
        empty: {
          reason: "unknownCollection",
          message: `Project "${parent.name ?? parent.collectionName}" has no collection "${name}". Retry with one of the suggestions.`,
          suggestions: names.slice(0, MAX_ALIAS_SUGGESTIONS),
        },
      };
    }
    const row = collectionCatalogRowOf(target);
    const distributions = this.deps.readDistributions?.(target.collectionName) ?? null;
    const languages = distributions ? languageShares(distributions.language) : [];
    const card: CollectionCatalogCard = {
      name: row.name,
      collectionName: target.collectionName,
      type: row.type,
      description: row.description,
      model: row.model,
      ...(row.files !== undefined ? { files: row.files } : {}),
      chunks: target.chunksCount,
      indexedAt: target.indexedAt,
      ...(target.scope ? { include: target.scope.include, exclude: target.scope.exclude } : {}),
      ...(languages.length > 0 ? { languages } : {}),
      ...(distributions?.topDirs ? { topDirs: distributions.topDirs } : {}),
    };
    return { projects: [], collection: card };
  }

  /**
   * Registry entries whose project directory is gone from disk, each carrying
   * the verdict on whether the sweep may remove it.
   *
   * An entry with an EMPTY or ABSENT path is not stale — `recoverFromQdrant`
   * writes those stubs precisely because no directory is known for them, so
   * there is no directory to miss, and a hand-edited or pre-`path` registry can
   * omit the field entirely (`loadRegistryFile` casts and never validates per
   * entry). `doctor` calls this on every run, so the diagnostic must not be the
   * thing that dies on the registry it is diagnosing.
   *
   * `prunable` is the rule, and it travels ON the entry so no consumer
   * re-derives it: a NAMED stale entry is recoverable — `register` re-points it
   * the moment its alias is registered at the new path, and that recovery is
   * the whole reason the re-point exists (a moved worktree keeps its index). A
   * NAMELESS one has no such route; nothing ever addresses it again.
   */
  listStale(): StaleProjectEntry[] {
    const exists = this.deps.pathExists ?? ((path: string): boolean => existsSync(resolve(path)));
    return (
      this.deps.registry
        .list()
        // A sub-collection child shares its parent's path, so it is stale exactly
        // when its parent is — and it goes with the parent (`pruneStale`), never
        // as a row of its own: a nameless child would otherwise read as prunable
        // under a named, recoverable parent.
        .filter((entry) => !isChildEntry(entry))
        .filter((entry) => typeof entry.path === "string" && entry.path.length > 0 && !exists(entry.path))
        .map((entry) => ({
          collectionName: entry.collectionName,
          name: entry.name,
          path: entry.path,
          chunksCount: entry.chunksCount,
          indexedAt: entry.indexedAt,
          prunable: entry.name === null,
          ...(entry.worktreeOf !== undefined ? { worktreeOf: entry.worktreeOf } : {}),
          ...(entry.worktreeName !== undefined ? { worktreeName: entry.worktreeName } : {}),
        }))
    );
  }

  /**
   * Remove the stale entries nothing can recover — the ones `listStale` marked
   * `prunable`. Everything else it reports as kept, untouched.
   *
   * `stale` is a snapshot the caller already read: the CLI purges a footprint
   * per entry before the removal, and handing the same list back keeps the
   * printed sweep and the removals one read of the filesystem rather than two.
   * Omit it to read fresh.
   *
   * `blocked` names entries the caller wants left behind regardless: the CLI's
   * `--purge` puts an entry there when tearing down its footprint failed, so
   * the registry still points at what is left and the sweep can be retried.
   */
  pruneStale(options?: {
    blocked?: ReadonlySet<string>;
    stale?: readonly StaleProjectEntry[];
  }): StaleProjectPruneReport {
    const blocked = options?.blocked;
    const removed: StaleProjectEntry[] = [];
    const kept: StaleProjectEntry[] = [];
    for (const entry of options?.stale ?? this.listStale()) {
      if (!entry.prunable || blocked?.has(entry.collectionName) === true) {
        kept.push(entry);
        continue;
      }
      if (this.removeWithChildren(entry.collectionName)) removed.push(entry);
      else kept.push(entry);
    }
    return { removed, kept };
  }

  /**
   * Create or overwrite a project group (bd tea-rags-mcp-a9b3, spec 2026-12-15
   * §8). The name follows the project alias contract but lives in its own
   * namespace — equal to a project alias is fine. Every member must be a
   * registered PARENT alias (a sub-collection child is reached through
   * `collection`, never as a member); the first unknown one is rejected and
   * nothing is written.
   */
  async registerGroup(input: ProjectGroupRegistrationRequest): Promise<ProjectGroupRegistration> {
    assertValidAlias(input.name);
    const projects = [...new Set(input.projects)];
    if (projects.length === 0) {
      throw new InvalidParameterError("projects", "a group needs at least one member project alias");
    }
    for (const alias of projects) {
      const entry = this.deps.registry.findByName(alias);
      if (entry === null || isChildEntry(entry)) {
        throw new ProjectNotRegisteredError(alias, this.parentAliases());
      }
    }
    this.deps.registry.setGroup(input.name, projects);
    return { name: input.name, projects };
  }

  /**
   * Drop a project group. Idempotent: `removed: false` when no such group.
   * Unregistering a member project never rewrites groups — a stale member is
   * reported in `degraded` at search time instead.
   */
  async unregisterGroup(input: { name: string }): Promise<ProjectGroupRemoval> {
    return { name: input.name, removed: this.deps.registry.removeGroup(input.name) };
  }

  /** `{ groups }` for the compact listing, or nothing when no group exists. */
  private groupsSection(): Pick<ListProjectsResponse, "groups"> {
    const names = this.deps.registry.groupNames();
    if (names.length === 0) return {};
    const groups: Record<string, string[]> = {};
    for (const name of names) groups[name] = [...(this.deps.registry.groupMembers(name) ?? [])];
    return { groups };
  }

  /** Aliases of every registered parent entry — the valid group members. */
  private parentAliases(): string[] {
    return this.deps.registry
      .list()
      .filter((e) => !isChildEntry(e))
      .map((e) => e.name)
      .filter((n): n is string => typeof n === "string" && n.length > 0);
  }

  /**
   * Remove the entry the address names. Idempotent: `removed: false` when
   * nothing claims it. Addressable by `path` because `index-codebase <path>`
   * registers WITHOUT an alias, and a name-only op left such an entry
   * impossible to remove (bd tea-rags-mcp-usbb5).
   */
  async unregister(input: ProjectRegistryAddress): Promise<{ removed: boolean }> {
    const entry = this.findEntry(input);
    if (!entry) return { removed: false };
    return { removed: this.removeWithChildren(entry.collectionName) };
  }

  /**
   * Remove an entry and, first, every sub-collection child it parents — the
   * parent is the unit, and a child left behind would point at a parent that
   * no longer exists. A child addressed on its own has no children, so this
   * removes it alone.
   */
  private removeWithChildren(collectionName: string): boolean {
    for (const child of this.deps.registry.childrenOf(collectionName)) {
      this.deps.registry.remove(child.collectionName);
    }
    return this.deps.registry.remove(collectionName);
  }

  /**
   * The entry an address names, or null when nothing claims it. Validates the
   * address: exactly one of `name` / `path` / `collection`.
   *
   * A path is looked up by `resolveCollection`'s rule, not a new one: the plain
   * `resolve` spelling first (it is what a pre-canonicalization writer
   * recorded), then the realpath'd spelling `register` and `index-codebase`
   * record. Anything that finds the collection by path finds its entry here.
   */
  findEntry(address: ProjectRegistryAddress): CollectionEntry | null {
    const target = validateRegistryAddress(address);
    if (target.kind === "name") return this.deps.registry.findByName(target.value);
    if (target.kind === "collection") return this.deps.registry.get(target.value);
    const resolvedPath = resolve(target.value);
    const direct = this.deps.registry.findByPath(resolvedPath);
    if (direct) return direct;
    const canonicalPath = validatePathSync(resolvedPath);
    return canonicalPath === resolvedPath ? null : this.deps.registry.findByPath(canonicalPath);
  }

  /**
   * How to reach this entry's footprint once the entry itself is gone — what
   * the "collection still present" hint prints (bd tea-rags-mcp-usbb5).
   *
   * Never the name: an unregister removes it, so `--name X --purge` afterwards
   * finds nothing. The path when it still derives the collection (the common
   * case — `register` and `index-codebase` name a collection after its path),
   * the collection itself otherwise (a re-pointed alias, a worktree clone, a
   * recovered stub with no path). {@link unclaimedCollectionFor} reads this
   * address back to the same collection.
   */
  leftoverAddress(entry: CollectionEntry): { path: string } | { collection: string } {
    if (entry.path && resolveCollectionName(validatePathSync(entry.path)) === entry.collectionName) {
      return { path: entry.path };
    }
    return { collection: entry.collectionName };
  }

  /**
   * The collection an address names when NO registry entry claims it — the
   * leftover footprint a `--purge` after an unregister tears down. Null when
   * the address cannot name a collection (a name dies with its entry) or when
   * the collection, or the logical collection it is a generation of, is still
   * registered: that footprint is live data, never leftover.
   */
  unclaimedCollectionFor(address: ProjectRegistryAddress): string | null {
    const target = validateRegistryAddress(address);
    if (target.kind === "name") return null;
    const candidate =
      target.kind === "collection" ? target.value : resolveCollectionName(validatePathSync(target.value));
    const claimed = this.deps.registry
      .list()
      .some((entry) => candidate === entry.collectionName || isGenerationOf(candidate, entry.collectionName));
    return claimed ? null : candidate;
  }

  /**
   * Whether a collection's build lease is live — the same predicate the orphan
   * report, the version cleanup and `recoverFromQdrant` below honour (bd
   * tea-rags-mcp-9ovlp, 9j2cy). Surfaced as a method (bd tea-rags-mcp-89k7k.9)
   * so `cli/` reads it through the api surface — the App interface delegates
   * here — instead of the retired barrel re-export of the domain function.
   * The marker reader is caller-supplied: the read-only CLI paths hold their
   * own Qdrant client, not an App.
   */
  async isCollectionBuildInFlight(
    qdrant: Pick<QdrantPointReader, "getPoint">,
    collection: string,
    options: { deadWriterEvidenceUpTo?: number } = {},
  ): Promise<boolean> {
    return isCollectionBuildInFlight(qdrant, collection, options);
  }

  /**
   * Recover the project registry from live Qdrant state.
   *
   * Walks all collections in Qdrant and inserts an entry for each collection
   * not yet present in the registry. Best-effort: missing dimensions or
   * embedding model are tolerated and stored as defaults so the registry can
   * still be browsed by name. Used by `tea-rags doctor` to rebuild a
   * corrupted or wiped registry file from Qdrant + snapshots.
   *
   * A collection a live run is building (a force reindex's `_v<N>` before the
   * alias flips) is skipped: it is that run's, not a project to recover — the
   * same lease the orphan report and version cleanup honour (bd
   * tea-rags-mcp-9j2cy).
   */
  async recoverFromQdrant(): Promise<void> {
    const { qdrant } = this.deps;
    if (!qdrant) {
      throw new Error("recoverFromQdrant requires qdrant in deps");
    }
    const physicalCollectionNames = await qdrant.listCollections();
    for (const physicalCollectionName of physicalCollectionNames) {
      if (this.deps.registry.get(physicalCollectionName) !== null) continue;
      if (await this.isCollectionBuildInFlight(qdrant, physicalCollectionName)) continue;
      let dimensions = 0;
      try {
        const info = await qdrant.getCollectionInfo(physicalCollectionName);
        dimensions = info.vectorSize ?? 0;
      } catch {
        // ignore — fall back to default
      }
      let embeddingModel = "";
      let teaRagsVersion = "";
      let indexedAt = "";
      try {
        const markerFilter = { must: [{ key: "_type", match: { value: "indexing_metadata" } }] };
        const sample = await qdrant.scrollFiltered(physicalCollectionName, markerFilter, 1);
        const [first] = sample;
        const payload = (first?.payload ?? {}) as {
          embeddingModel?: unknown;
          teaRagsVersion?: unknown;
          indexedAt?: unknown;
          completedAt?: unknown;
        };
        const {
          embeddingModel: modelCandidate,
          teaRagsVersion: versionCandidate,
          indexedAt: indexedAtCandidate,
          completedAt: completedAtCandidate,
        } = payload;
        if (typeof modelCandidate === "string") {
          embeddingModel = modelCandidate;
        }
        if (typeof versionCandidate === "string") {
          teaRagsVersion = versionCandidate;
        }
        if (typeof indexedAtCandidate === "string" && indexedAtCandidate.length > 0) {
          indexedAt = indexedAtCandidate;
        } else if (typeof completedAtCandidate === "string") {
          indexedAt = completedAtCandidate;
        }
      } catch {
        // ignore — fall back to default
      }
      let chunksCount = 0;
      try {
        // Chunks only, same definition as the register path above (bd tea-rags-mcp-39xca.12).
        chunksCount = await qdrant.countPoints(physicalCollectionName, chunkPointsFilter());
      } catch {
        // ignore — keep 0
      }
      this.deps.registry.record({
        collectionName: physicalCollectionName,
        path: "",
        embeddingModel,
        embeddingDimensions: dimensions,
        // Sentinel + flag, symmetric with recordRegistryEntry — the daemon's
        // URL is an ephemeral port that goes stale on restart (tea-rags-mcp-jo5yj,
        // tea-rags-mcp-lzynm).
        ...registryQdrantBackendFields(qdrant),
        indexedAt,
        teaRagsVersion,
        chunksCount,
      });
    }
  }
}
