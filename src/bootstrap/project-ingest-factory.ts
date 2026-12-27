/**
 * ProjectIngestFactory — resolves the IngestFacade an index run must use, built
 * from the TARGET PROJECT's registry env rather than from the process env.
 *
 * The CLI applies a project's recorded env by seeding it into the environment
 * of the worker it forks per run. An MCP server has no such seam: it is
 * long-lived, its process env is fixed at spawn, and it serves many projects —
 * so a project indexed through `index_codebase` ran with whatever the server
 * happened to be started with, silently ignoring its own registered tuning
 * (tea-rags-mcp-pmfm4).
 *
 * This factory closes that gap at REQUEST scope. It never writes process.env:
 * the resolved env is merged into a private map and handed to `buildIngest`,
 * which parses a request-scoped config from it. Two projects indexing
 * concurrently therefore cannot clobber each other's environment — the only
 * shared state is a memo keyed by the resolved env itself.
 *
 * Replaying "under" the server env was only half of that fix: every key the
 * server env happened to set still beat the project's registry, so a server
 * spawned for one project re-chunked the others. In a server process a
 * project's own stamped index shape therefore outranks the spawn env, which
 * keeps winning for runtime tuning only (tea-rags-mcp-o0qsw).
 *
 * The same rule now holds for every index run, whatever process runs it
 * (bd tea-rags-mcp-fl2q.1.4): a run that extends an existing index (`live`)
 * keeps that index's stamped shape against any ambient env, and only a
 * `rebuild` — `--force` / `forceReindex`, or a path with no entry of its own —
 * lets the env re-shape it. A project's `.tea-rags/config.yml` outranks both.
 */

import { realpathSync } from "node:fs";
import { resolve } from "node:path";

import {
  overlayOnto,
  pickRegistryEnvSeed,
  projectConfigForEntry,
  resolveChildCollectionEnv,
  resolveProjectEnv,
  withoutAmbientValues,
  type CollectionEntry,
  type IngestFacade,
  type ProjectEnvMode,
  type RegistryLookup,
} from "../core/api/index.js";
import type {
  CollectionContentType,
  EmbeddingIdentityDrift,
  ProjectConfigEnv,
} from "../core/contracts/types/project-config.js";

/** How an index run resolves its env. `mode` omitted: own entry → `live`, none → `rebuild`. */
export interface IndexRunEnvOptions {
  mode?: ProjectEnvMode;
}

/** What an index run of one path resolves to. */
export interface IndexRunEnvResolution {
  /** Only the keys that differ from the ambient env — empty when the process env IS the run's env. */
  overlay: Record<string, string>;
  /** `overlay` merged over the ambient env by alias group: the env the run is built from. */
  env: Record<string, string>;
  identityDrift: EmbeddingIdentityDrift[];
}

/**
 * The env an index run of `target.path` resolves to (bd tea-rags-mcp-fl2q.1.4).
 * The project's OWN entry runs in the requested mode (default `live`); a path
 * with none is a first index and always rebuilds, so a borrowed seed (a new
 * project, a worktree of a known repo — some other index's shape) only fills
 * what the env leaves unset. `target.project` picks that seed by name, as the
 * CLI's `--project` does. Throws whatever `projectConfigOf` throws: a broken
 * project config fails the run, it is never skipped.
 */
export function resolveIndexRunEnv(
  deps: { registry: RegistryLookup; projectConfigOf?: (root: string) => ProjectConfigEnv },
  target: { path: string; project?: string },
  ambient: NodeJS.ProcessEnv,
  options: IndexRunEnvOptions = {},
): IndexRunEnvResolution {
  const path = normalizePath(target.path);
  const own = deps.registry.findByPath(path);
  const entry = own ?? pickRegistryEnvSeed(deps.registry, { project: target.project, path });
  const mode: ProjectEnvMode = own ? (options.mode ?? "live") : "rebuild";
  const projectConfig = deps.projectConfigOf?.(own ? own.path : path);
  const resolved = resolveProjectEnv(entry, ambient, mode, projectConfig);
  const overlay = withoutAmbientValues(resolved.overlay, ambient);
  return { overlay, env: overlayOnto(ambient, overlay), identityDrift: resolved.identityDrift };
}

export interface ProjectIngestFactoryDeps {
  /** Project registry the target path is looked up in. */
  registry: RegistryLookup;
  /**
   * Facade built from the process env — returned when the registry contributes
   * nothing beyond what the ambient env already sets. That is exactly the CLI
   * worker's situation (its env was seeded from the registry before the fork),
   * so the CLI keeps running on the single composition-root facade.
   */
  processIngest: IngestFacade;
  /**
   * Builds an IngestFacade from a fully-resolved env map. May be async: the
   * per-project composition preloads the lazy language provider modules
   * (bd tea-rags-mcp-zkd96). `contentType` is given for a collection whose type
   * decides how its files are chunked.
   */
  buildIngest: (
    env: Record<string, string>,
    contentType?: CollectionContentType,
  ) => IngestFacade | Promise<IngestFacade>;
  /** Env this process was started with. Read only — never mutated. */
  ambientEnv?: NodeJS.ProcessEnv;
  /**
   * Parsed project config of a root (`.tea-rags/config.yml` ⊕ `.local`),
   * `{ env: {}, sourceOf: {} }` when absent; throws `ProjectConfigError` on a
   * broken one. Omitted → no project-config layer (bd tea-rags-mcp-fl2q.1.4).
   */
  projectConfigOf?: (root: string) => ProjectConfigEnv;
}

export class ProjectIngestFactory {
  /**
   * One facade per distinct resolved env, NOT per project: the facade owns the
   * run state a repeat index depends on (enrichment coordinator, its settle
   * promise, the stats-refresh hook), so a fresh one per request would strand
   * the previous run's background enrichment. Keying on the env rather than the
   * path also bounds the map by the number of distinct configurations, and
   * projects that share a configuration share a facade — which is exactly what
   * every project did before this factory existed.
   */
  private readonly byEnv = new Map<string, IngestFacade>();

  constructor(private readonly deps: ProjectIngestFactoryDeps) {}

  /** The IngestFacade an index run of `path` must use. A broken project config rejects. */
  async forPath(path: string, options?: IndexRunEnvOptions): Promise<IngestFacade> {
    const { overlay, env } = this.resolutionFor(path, options);
    return this.facadeFor(overlay, env);
  }

  /**
   * The IngestFacade an index run of a sub-collection must use (bd
   * tea-rags-mcp-fl2q.2.5): `child.entry` is the child's own registry entry
   * (omitted → its first index, a rebuild), `child.parent` the parent's, whose
   * project config is read from its path. Same env-keyed memo as `forPath`, so
   * a child resolving to its parent's env shares the parent's facade. `mode`
   * omitted → `live`. A broken parent project config rejects. A recipes child
   * gets a facade of its own whatever its env: its files are chunked by the
   * collection's type (bd tea-rags-mcp-hyp8y). `collectionType` omitted → the
   * type the child's entry is stamped with.
   */
  async forCollection(
    child: {
      entry?: CollectionEntry;
      parent: CollectionEntry;
      declarationEnv: Record<string, string>;
      collectionType?: CollectionContentType;
    },
    runOptions: IndexRunEnvOptions = {},
  ): Promise<IngestFacade> {
    const { overlay, env } = this.childResolutionFor(child, runOptions);
    const contentType = child.collectionType ?? child.entry?.collectionType;
    return this.facadeFor(overlay, env, contentType === "recipes" ? contentType : undefined);
  }

  /**
   * Embedding-identity drift of a sub-collection's index run (bd
   * tea-rags-mcp-bp46g.2): each model its collections.yml declaration, the
   * parent's project config or the ambient env declares that the run kept the
   * child's stamp against. The same resolution `forCollection` builds from.
   */
  identityDriftForCollection(
    child: {
      entry?: CollectionEntry;
      parent: CollectionEntry;
      declarationEnv: Record<string, string>;
      collectionType?: CollectionContentType;
    },
    runOptions: IndexRunEnvOptions = {},
  ): EmbeddingIdentityDrift[] {
    return this.childResolutionFor(child, runOptions).identityDrift;
  }

  private childResolutionFor(
    child: {
      entry?: CollectionEntry;
      parent: CollectionEntry;
      declarationEnv: Record<string, string>;
      collectionType?: CollectionContentType;
    },
    runOptions: IndexRunEnvOptions,
  ): ReturnType<typeof resolveChildCollectionEnv> {
    return resolveChildCollectionEnv({
      child: child.entry,
      ...(child.collectionType ? { collectionType: child.collectionType } : {}),
      declarationEnv: child.declarationEnv,
      parentProjectConfig: this.deps.projectConfigOf?.(child.parent.path),
      parentStamp: child.parent,
      ambient: this.deps.ambientEnv ?? process.env,
      mode: runOptions.mode ?? "live",
    });
  }

  /**
   * The env an index run of `path` resolves to — the same resolution
   * `forPath` builds its facade from. For a READER of the project's index that
   * must compute what an index run would (the working tree's on-demand git
   * signals, round-4 P1), without building a facade.
   */
  envForPath(path: string, options?: IndexRunEnvOptions): Record<string, string> {
    return this.resolutionFor(path, options).env;
  }

  /**
   * Embedding-identity drift of an index run of `path`: each model the ambient
   * env (`source: "env"`) or project config declares that the run did not
   * apply, because the index it extends was built with another. Empty on a
   * rebuild, which applies the declaration instead.
   */
  identityDriftFor(path: string, options?: IndexRunEnvOptions): EmbeddingIdentityDrift[] {
    return this.resolutionFor(path, options).identityDrift;
  }

  /**
   * The env an index run of `entry`'s project resolves to, for a caller that
   * already holds the project's OWN entry — the query side, which addresses a
   * collection rather than a path (bd tea-rags-mcp-b91f5). Same rule as
   * `forPath` on an own entry: the stamp under `mode` (default `live` — a read
   * extends nothing), the project config of the entry's path on top. Throws
   * whatever `projectConfigOf` throws; a read-path caller degrades on it.
   */
  envForEntry(entry: CollectionEntry, options: IndexRunEnvOptions = {}): Record<string, string> {
    const ambient = this.deps.ambientEnv ?? process.env;
    const projectConfig = this.deps.projectConfigOf?.(entry.path);
    const { overlay } = resolveProjectEnv(
      entry,
      ambient,
      options.mode ?? "live",
      projectConfigForEntry(entry, projectConfig),
    );
    return overlayOnto(ambient, overlay);
  }

  /** The resolution of `path` over this process's env: see `resolveIndexRunEnv`. */
  private resolutionFor(path: string, options?: IndexRunEnvOptions): IndexRunEnvResolution {
    return resolveIndexRunEnv(this.deps, { path }, this.deps.ambientEnv ?? process.env, options);
  }

  /**
   * The memoised facade of a resolved env; the process facade when `overlay` is
   * empty. A `contentType` is part of the identity: the process facade has none.
   */
  private async facadeFor(
    overlay: Record<string, string>,
    env: Record<string, string>,
    contentType?: CollectionContentType,
  ): Promise<IngestFacade> {
    // The overlay holds only what differs from the ambient env, so an empty
    // one means this run's resolved config IS the process config.
    if (contentType === undefined && Object.keys(overlay).length === 0) return this.deps.processIngest;

    const key = `${contentType ?? ""}${fingerprint(overlay)}`;
    const cached = this.byEnv.get(key);
    if (cached) return cached;
    const built = await (contentType ? this.deps.buildIngest(env, contentType) : this.deps.buildIngest(env));
    this.byEnv.set(key, built);
    return built;
  }
}

/** Order-independent identity of an env overlay. */
function fingerprint(overlay: Record<string, string>): string {
  return JSON.stringify(Object.entries(overlay).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Normalize exactly as the indexing pipeline does before it records the entry
 * (`adapters/filesystem/path-canonicalization.ts#validatePath` = realpath of the resolved path), so
 * a project addressed through a symlink, a relative path or a trailing slash
 * still finds ITS entry. A miss would fall through to "most recently indexed
 * project" and run this project under another project's tuning. Synchronous
 * because the lookup sits on the request path; an unreadable path degrades to
 * the resolved form, matching validatePath's own fallback.
 */
function normalizePath(path: string): string {
  const absolute = resolve(path);
  try {
    return realpathSync(absolute);
  } catch {
    return absolute;
  }
}
