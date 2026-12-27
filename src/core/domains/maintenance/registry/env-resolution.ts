/**
 * Registry-first environment resolution for an indexing run.
 *
 * An index run bootstraps its embedding / codegraph / tuning config from env
 * (`parseAppConfig`). Rather than forcing the operator to re-export EMBEDDING_*
 * by hand, the run pulls the actual config from the project registry — the same
 * register-first source `prime` reads. For a brand-new project (no entry yet) it
 * borrows the BACKEND of the most recently indexed project — never its indexing
 * env (`pickRegistryEnvSeed`) — so a fresh index "just works" against the same
 * backend the operator last used. Ambient env
 * still wins, preserving explicit overrides.
 *
 * Both entry points consume this: the CLI seeds the resolved map into its forked
 * worker's env, while the long-lived MCP server — whose process env is fixed for
 * its lifetime — applies it per request through `ProjectIngestFactory`.
 */

import { resolveGitCommonDir } from "../../../adapters/vcs/index.js";
import {
  layerDeclaresUnmanagedBinding,
  layerEmbeddingEndpointKey,
  layerForeignEmbeddingProvider,
  layerSetsLlamaServerMarker,
  LLAMA_SERVER_MANAGED_KEY,
} from "../../../contracts/llama-server-marker.js";
import type {
  CollectionContentType,
  EmbeddingIdentityDrift,
  ProjectConfigEnv,
} from "../../../contracts/types/project-config.js";
// RegistryLookup is defined in contracts (bd tea-rags-mcp-0qaht.36); this
// module re-exports it unchanged for its existing consumers.
import { EMBEDDED_MARKER, type CollectionEntry, type RegistryLookup } from "../../../contracts/types/registry.js";
import { isChildEntry } from "./child-entry.js";
import { collectionTypeBindingEnv, collectionTypeFlagEnv, collectionTypeOwnsRuntime } from "./collection-type-env.js";
import {
  canonicalRegistryEnvKeys,
  isBackendRegistryEnvKey,
  isThroughputTunedEnvKey,
  REGISTRY_ENV_GROUPS,
  registryEnvGroupMembers,
} from "./env-groups.js";
import {
  ambientIdentityDrift,
  applyProjectConfigEnv,
  EMBEDDING_IDENTITY_KEYS,
  EMBEDDING_MODEL_BOUND_KEYS,
  firstSetValue,
  outerEnvForProjectStamp,
  replayRegistryEnv,
  type ProjectEnvMode,
} from "./env-replay.js";
import { resolveRegistryQdrantBackend } from "./qdrant-backend-resolution.js";

export type { RegistryLookup };

/**
 * Pick the registry entry whose config should seed the worker env:
 * 1. the named project (`--project`),
 * 2. else the entry for this exact path (re-indexing a known project),
 * 3. else an entry for ANOTHER working tree of the SAME repository — a linked
 *    worktree is the same codebase as its checkout, so that entry's backend and
 *    tuning are a far better seed than whatever was indexed last,
 * 4. else the most recently indexed project (new project — borrow last config;
 *    an env seed narrows it to the backend, see {@link pickRegistryEnvSeed}),
 * 5. else null (empty registry → fall back to ambient env / defaults).
 */
export function pickRegistryEntry(
  registry: RegistryLookup,
  target: { project?: string; path?: string },
): CollectionEntry | null {
  return pickRegistryEntryWithProvenance(registry, target)?.entry ?? null;
}

/**
 * The entry whose stamp an index run of `target` replays — {@link pickRegistryEntry}
 * with the borrow of rule 4 narrowed to the BACKEND (bd tea-rags-mcp-h4l6k).
 *
 * The named project, the path's own entry and a sibling worktree's entry are
 * the same codebase, so their whole stamp applies. The most recent entry of an
 * UNRELATED repository is not: its `env` records how THAT project was indexed —
 * a `TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES=777` set for one repo was inherited by
 * every project indexed next, and then pinned into its own entry. A new project
 * borrows only what reaches the operator's backends ({@link isBackendRegistryEnvKey}
 * plus the dedicated identity fields) and takes code defaults for the rest.
 */
export function pickRegistryEnvSeed(
  registry: RegistryLookup,
  target: { project?: string; path?: string },
): CollectionEntry | null {
  const picked = pickRegistryEntryWithProvenance(registry, target);
  if (!picked) return null;
  if (picked.provenance !== "foreign-repo") return picked.entry;
  const { tuning: _legacy, ...entry } = picked.entry;
  const stamp = picked.entry.env ?? picked.entry.tuning ?? {};
  return {
    ...entry,
    env: Object.fromEntries(Object.entries(stamp).filter(([key]) => isBackendRegistryEnvKey(key))),
  };
}

/** Where {@link pickRegistryEntry}'s choice came from — only a `foreign-repo` borrow is another codebase. */
type RegistryEntryProvenance = "named" | "own-path" | "same-repo" | "foreign-repo";

function pickRegistryEntryWithProvenance(
  registry: RegistryLookup,
  target: { project?: string; path?: string },
): { entry: CollectionEntry; provenance: RegistryEntryProvenance } | null {
  if (target.project) {
    const named = registry.findByName(target.project);
    return named ? { entry: named, provenance: "named" } : null;
  }
  if (target.path) {
    const byPath = registry.findByPath(target.path);
    if (byPath) return { entry: byPath, provenance: "own-path" };
  }
  // Children carry their parent's stamp; the parent is the entry a borrow reads.
  const all = registry.list().filter((e) => !isChildEntry(e));
  if (all.length === 0) return null;
  const newest = (entries: CollectionEntry[]): CollectionEntry =>
    entries.reduce((latest, e) => (e.indexedAt > latest.indexedAt ? e : latest));

  const sameRepo = target.path ? entriesSharingRepo(all, target.path) : [];
  if (sameRepo.length > 0) return { entry: newest(sameRepo), provenance: "same-repo" };
  return { entry: newest(all), provenance: "foreign-repo" };
}

/**
 * Entries whose path is a working tree of the same repository as `path` — the
 * one sibling rule, shared by the env borrow above and by the worktree seed
 * (`findWorktreeSeedCandidates`), so a new worktree seeds from the same family
 * it borrowed its config from.
 */
export function entriesSharingRepo(entries: CollectionEntry[], path: string): CollectionEntry[] {
  const identity = resolveGitCommonDir(path);
  // Not a repo → `resolveGitCommonDir` echoes the path back; an echo would
  // match only itself, and that case is already handled by `findByPath`.
  if (identity === path) return [];
  // A sub-collection child shares its parent's path and is no sibling of its
  // own: the parent is the unit a borrow and a seed read.
  return entries.filter((e) => !isChildEntry(e) && resolveGitCommonDir(e.path) === identity);
}

/**
 * The overlay a run of `entry`'s project applies over `ambient` under a run
 * mode, with the project's config laid on top (bd tea-rags-mcp-fl2q.1.2), and
 * every embedding identity a `live` run held at the stamp against a differing
 * declaration — from env (`source: "env"`) or from project config.
 *
 * The overlay maps the entry's stored config to env-var overrides.
 *
 * QDRANT_URL is seeded too: a brand-new `--name` index from a bare shell would
 * otherwise leave QDRANT_URL unset, so the worker probes localhost:6333 and then
 * spawns / attaches the embedded daemon — racing its RocksDB lock (SIGSEGV).
 *
 * Which backend the entry addresses is `resolveRegistryQdrantBackend`'s call —
 * it weighs the stored flag against the URL's shape according to how much the
 * writing release can be trusted. An EMBEDDED verdict seeds the marker rather
 * than the stored port: the daemon rebinds an ephemeral port on restart, so the
 * frozen `qdrantUrl` can be stale, and pinning it would force external mode —
 * losing the embedded reconnect path. The marker keeps the worker in embedded
 * mode (`resolveQdrantUrl` → `ensureDaemon`), re-resolving the daemon fresh.
 *
 * An EXTERNAL verdict seeds the stored `qdrantUrl` so the worker connects
 * directly to the same backend the operator last indexed against. Empty-string
 * values (recovered registry stubs) resolve as `unaddressed` and seed nothing,
 * so they don't poison the env.
 *
 * Without an entry there is no stamp: nothing is held, project config still
 * applies. Pass `live` only for a project's OWN entry — a borrowed seed has no
 * stamp of this project's index to stay consistent with.
 *
 * @throws RegistryQdrantBackendUnresolvedError when the entry's own records of
 *   its backend contradict each other beyond rescue.
 */
export function resolveProjectEnv(
  entry: CollectionEntry | null,
  ambient: NodeJS.ProcessEnv | Record<string, string>,
  mode: ProjectEnvMode,
  projectConfig?: ProjectConfigEnv,
): { overlay: Record<string, string>; identityDrift: EmbeddingIdentityDrift[] } {
  const replaySet: Record<string, string> = entry ? registryStampOf(entry) : {};
  const env: Record<string, string> = {};
  const identityDrift = mode === "live" ? ambientIdentityDrift(replaySet, ambient) : [];
  if (entry) {
    // ONE replay set, ONE rule (outer env > registry env > code default):
    // the entry's stamp plus the Qdrant backend, then applied through the single
    // alias-group-aware replay — an externally-set deprecated spelling
    // (OLLAMA_URL, EMBEDDING_CONCURRENCY) beats the stored canonical key instead
    // of being shadowed after the later `{...env, ...process.env}` merge.
    const backend = resolveRegistryQdrantBackend(entry);
    if (backend.kind === "embedded") replaySet.QDRANT_URL = EMBEDDED_MARKER;
    else if (backend.kind === "external") replaySet.QDRANT_URL = backend.url;
    // A rebuild lets the ambient env outrank the stamp in every group, the
    // binding included: an ambient marker, endpoint or foreign provider re-binds
    // the project, so the stamp's marker does not replay (bd tea-rags-mcp-irq65).
    if (mode === "rebuild" && (layerSetsLlamaServerMarker(ambient) || layerDeclaresUnmanagedBinding(ambient))) {
      delete replaySet[LLAMA_SERVER_MANAGED_KEY];
    }
    const outer = outerEnvForProjectStamp(replaySet, ambient, mode);
    replayRegistryEnv(replaySet, env, outer);
    clearDroppedGroups(env, ambient, outer);
  }
  if (!projectConfig) return { overlay: env, identityDrift };
  const applied = applyProjectConfigEnv({ overlay: env, projectConfig, stamp: replaySet, mode });
  const { overlay } = applied;
  // An endpoint (or a foreign provider) the project config declares sits above
  // the stamp and the ambient env, so it clears a marker either of them set —
  // unless the config states the marker itself.
  if (!layerSetsLlamaServerMarker(projectConfig.env) && layerDeclaresUnmanagedBinding(overlay)) {
    const markedBelow = isSetValue(overlay[LLAMA_SERVER_MANAGED_KEY]) || isSetValue(ambient[LLAMA_SERVER_MANAGED_KEY]);
    if (markedBelow && configBindingApplied(projectConfig.env, overlay)) overlay[LLAMA_SERVER_MANAGED_KEY] = "";
  }
  return { overlay, identityDrift: [...identityDrift, ...applied.identityDrift] };
}

const isSetValue = (value: string | undefined): boolean => value !== undefined && value !== "";

/** The config's endpoint or foreign provider made it into the overlay (a live identity hold skips both). */
function configBindingApplied(configEnv: Record<string, string>, overlay: Record<string, string>): boolean {
  return Object.entries(configEnv).some(
    ([key, value]) =>
      overlay[key] === value &&
      (layerEmbeddingEndpointKey({ [key]: value }) !== undefined ||
        layerForeignEmbeddingProvider({ [key]: value }) !== undefined),
  );
}

/**
 * Every alias group `ambient` sets, `outer` dropped and the replay did not
 * replace is written to `overlay` as an empty value — the config parser reads
 * empty as unset. Callers compose the run's env as `overlayOnto(ambient,
 * overlay)`, so without it a dropped key the stamp has no value for (an ambient
 * provider or endpoint under the LLAMA_SERVER_MANAGED marker) comes back
 * (bd tea-rags-mcp-irq65).
 */
function clearDroppedGroups(
  overlay: Record<string, string>,
  ambient: NodeJS.ProcessEnv | Record<string, string>,
  outer: NodeJS.ProcessEnv | Record<string, string>,
): void {
  if (outer === ambient) return;
  for (const group of REGISTRY_ENV_GROUPS) {
    const members = [group.canonical, ...group.aliases];
    if (firstSetValue(ambient, members) === undefined || firstSetValue(outer, members) !== undefined) continue;
    if (members.some((member) => member in overlay)) continue;
    overlay[group.canonical] = "";
  }
}

/**
 * The env a process DETACHED by a long-lived server must inherit to index
 * `entry`'s project the way the server itself would (tea-rags-mcp-o0qsw).
 *
 * Handing the detached run this env, already narrowed under `mode`, leaves its
 * own replay nothing to lose. Returns `ambient` itself when nothing is dropped,
 * so the spawner can keep plain inheritance for that case.
 *
 * Never throws: the Qdrant backend, the one part of the replay set that can,
 * is a runtime group and plays no part here.
 */
export function outerEnvForRegistryEntry(
  entry: CollectionEntry | null,
  ambient: NodeJS.ProcessEnv | Record<string, string>,
  mode: ProjectEnvMode,
): NodeJS.ProcessEnv | Record<string, string> {
  return entry ? outerEnvForProjectStamp(registryStampOf(entry), ambient, mode) : ambient;
}

/**
 * What the entry recorded about its last run: identity keys from their
 * dedicated CollectionEntry fields composed with the general env snapshot
 * (`entry.env`; legacy entries stored it as `entry.tuning`). The Qdrant backend
 * is left to `resolveProjectEnv`, which weighs it separately.
 */
export function registryStampOf(entry: CollectionEntry): Record<string, string> {
  const stamp: Record<string, string> = { ...replayableRegistryEnv(entry) };
  if (entry.embeddingModel) stamp.EMBEDDING_MODEL = entry.embeddingModel;
  if (entry.embeddingBaseUrl) stamp.EMBEDDING_BASE_URL = entry.embeddingBaseUrl;
  if (entry.embeddingFallbackUrl) stamp.EMBEDDING_FALLBACK_URL = entry.embeddingFallbackUrl;
  // Both values replay: codegraph is on by default, so a recorded `false` is
  // what keeps a project indexed without it off.
  if (entry.codegraphEnabled !== undefined) stamp.CODEGRAPH_ENABLED = String(entry.codegraphEnabled);
  return stamp;
}

/**
 * The part of `entry`'s env stamp (`env`, legacy `tuning`) a run may replay:
 * everything except a throughput-tuned key (`isThroughputTunedEnvKey`) the
 * operator did not pin (`operatorPinnedEnvKeys`, bd tea-rags-mcp-y1ynz).
 *
 * Every reader that replays a stamp into a run's env goes through here —
 * `resolveProjectEnv`, and the `prime` / `tune` commands that replay into
 * `process.env` — because the config parser cannot tell a replayed value from
 * one the operator exported: whatever lands in the env is an explicit setting,
 * and for these keys an explicit setting is the throughput tuner's hard
 * ceiling. Filtering on the READ side leaves the stamp on disk untouched; an
 * entry written before pins existed simply stops replaying its tuned values.
 *
 * Undefined when the entry carries no stamp at all, like `entry.env ?? entry.tuning`.
 */
export function replayableRegistryEnv(
  entry: Pick<CollectionEntry, "env" | "tuning" | "operatorPinnedEnvKeys"> | null | undefined,
): Record<string, string> | undefined {
  const stamp = entry?.env ?? entry?.tuning;
  if (stamp === undefined) return undefined;
  const pinned = new Set(entry?.operatorPinnedEnvKeys);
  const isReplayable = (key: string): boolean =>
    !isThroughputTunedEnvKey(key) || canonicalRegistryEnvKeys(key).some((canonical) => pinned.has(canonical));
  return Object.fromEntries(Object.entries(stamp).filter(([key]) => isReplayable(key)));
}

export interface ChildCollectionEnvInput {
  /** The child's own registry entry; undefined → its first index, which always rebuilds. */
  child: CollectionEntry | undefined;
  /** `CollectionDeclaration.type`; omitted → the type the child's entry is stamped with. */
  collectionType?: CollectionContentType;
  /** `CollectionDeclaration.env`, `collections.local.yml` applied — canonical keys only. */
  declarationEnv: Record<string, string>;
  parentProjectConfig: ProjectConfigEnv | undefined;
  /** The parent's own entry: the child's stamp while it has none, enrichment flags included. */
  parentStamp: CollectionEntry;
  ambient: Record<string, string | undefined>;
  mode: ProjectEnvMode;
}

export interface ChildCollectionEnvResolution {
  /** Only the keys that differ from the ambient env — empty when the process env IS the run's env. */
  overlay: Record<string, string>;
  /** `overlay` merged over the ambient env by alias group: the env the child's run is built from. */
  env: Record<string, string>;
  identityDrift: EmbeddingIdentityDrift[];
}

/**
 * The env an index run of a sub-collection resolves to (bd tea-rags-mcp-fl2q.2.5,
 * spec §3 "Env chain of a sub-collection"): declaration env > the parent's
 * `config.local.yml` > `config.yml` > the child's stamp — the parent's while the
 * child has none — > code default, under `resolveProjectEnv`'s live / rebuild
 * rule. The declaration rides as the outermost project-config layer, so a live
 * child holds its stamped model against it and reports the drift.
 *
 * A first index rebuilds, so the env applies over the borrowed parent stamp —
 * except for the embedding identity: a child declaring none embeds with the
 * model its parent resolves to in this run, held or rebuilt, never with a model
 * the parent's config or the env declares but the parent does not use.
 *
 * Identity rule: a child whose resolved `EMBEDDING_MODEL` differs from its
 * parent's inherits none of the parent's model-bound settings
 * (`EMBEDDING_MODEL_BOUND_KEYS`: endpoints with their `OLLAMA_*` spellings,
 * dimensions, pooling, prefixes) — from the parent stamp, the parent config, or an ambient
 * env serving another model. Each describes one model. Only the declaration and
 * the child's own stamp may name one; with no endpoint, the managed
 * llama-server provider pools the child's model on first embed.
 *
 * Type defaults (`collection-type-env.ts`, the one place they are decided) sit
 * right below the declaration, so a declared key always wins:
 * - codegraph of a `docs` or `recipes` collection is off, whatever its parent,
 *   the ambient env or its own stamp say;
 * - on a rebuild (a first index included) `docs` takes the text model under the
 *   managed llama-server pool, and `recipes` takes its own runtime and model,
 *   chosen from the env the parent resolves to in this run. A `recipes` rebuild
 *   replays no binding of its own stamp: that one followed an earlier parent.
 *
 * A live run holds the stamped identity as always. For a `recipes` collection
 * whose runtime the type decided, the parent's config is no claim about that
 * runtime, so a differing one is no drift (`projectConfigForEntry`).
 *
 * Throws whatever `resolveProjectEnv` throws.
 */
export function resolveChildCollectionEnv(input: ChildCollectionEnvInput): ChildCollectionEnvResolution {
  const { child, declarationEnv: declared, parentProjectConfig, parentStamp, ambient, mode } = input;
  const type = input.collectionType ?? child?.collectionType;
  const parentEnv = overlayOnto(ambient, resolveProjectEnv(parentStamp, ambient, mode, parentProjectConfig).overlay);
  const declaresIdentity = Object.keys(declared).some((key) => EMBEDDING_IDENTITY_KEYS.has(key));
  const childMode: ProjectEnvMode = child ? mode : "rebuild";
  let inherited =
    child === undefined && !declaresIdentity
      ? withParentIdentity(parentProjectConfig, parentEnv)
      : (parentProjectConfig ?? { env: {}, sourceOf: {} });
  let ownStamp = child;
  let declarationEnv = { ...collectionTypeFlagEnv(type), ...declared };

  const typeBinding = collectionTypeBindingEnv(type, declared, {
    parentEnv,
    childEnv: () =>
      overlayOnto(
        ambient,
        resolveProjectEnv(child ?? parentStamp, ambient, childMode, layered(inherited, declarationEnv)).overlay,
      ),
  });
  if (Object.keys(typeBinding).length > 0) {
    if (childMode === "rebuild") {
      declarationEnv = { ...typeBinding, ...declarationEnv };
      if (child && !declaresIdentity && collectionTypeOwnsRuntime(type)) {
        inherited = withParentIdentity(parentProjectConfig, parentEnv);
        ownStamp = stampWithoutEmbeddingBinding(child);
      }
    } else if (child && collectionTypeOwnsRuntime(type)) {
      inherited = withoutContradictedBinding(inherited, child);
    }
  }

  // The ambient env this run lets in: an ambient endpoint serving a model other
  // than the child's is dropped with the parent's below.
  let outer = ambient;
  let resolved = resolveProjectEnv(ownStamp ?? parentStamp, outer, childMode, layered(inherited, declarationEnv));
  const childModel = embeddingModelOf(overlayOnto(outer, resolved.overlay));
  if (childModel !== embeddingModelOf(parentEnv)) {
    if (embeddingModelOf(ambient) !== childModel) outer = withoutModelBoundEnv(ambient);
    const stamp = ownStamp ?? stampWithoutModelBoundEnv(parentStamp);
    const config = { env: withoutModelBoundEnv(inherited.env), sourceOf: inherited.sourceOf };
    resolved = resolveProjectEnv(stamp, outer, childMode, layered(config, declarationEnv));
  }

  // Relative to `outer`: a dropped ambient endpoint only happens when the
  // child's model differs from the ambient one, so the overlay is never empty then.
  const overlay = withoutAmbientValues(resolved.overlay, outer);
  const identityDrift = resolved.identityDrift.map((drift) =>
    drift.source !== "env" && drift.key in declared ? { ...drift, source: "collections.yml" as const } : drift,
  );
  return { overlay, env: overlayOnto(outer, overlay), identityDrift };
}

/**
 * The project config a live reader of `entry` lays over its stamp. Its own for
 * every entry but a sub-collection whose type owns its runtime (`recipes`):
 * there, what the project's config says against the stamped binding is about the
 * project, so it is left out instead of being held and reported as drift.
 */
export function projectConfigForEntry(
  entry: CollectionEntry,
  projectConfig: ProjectConfigEnv | undefined,
): ProjectConfigEnv | undefined {
  if (!projectConfig || !isChildEntry(entry) || !collectionTypeOwnsRuntime(entry.collectionType)) return projectConfig;
  return withoutContradictedBinding(projectConfig, entry);
}

/** `config` without the identity, endpoints and managed marker a live run of `entry` holds its stamp against. */
function withoutContradictedBinding(config: ProjectConfigEnv, entry: CollectionEntry): ProjectConfigEnv {
  const stamp = registryStampOf(entry);
  const { overlay: env } = applyProjectConfigEnv({ overlay: {}, projectConfig: config, stamp, mode: "live" });
  if (layerForeignEmbeddingProvider(stamp) !== undefined) delete env[LLAMA_SERVER_MANAGED_KEY];
  return { env, sourceOf: config.sourceOf };
}

/** `config` with its identity and model-bound groups replaced by the values the parent's run resolved. */
function withParentIdentity(config: ProjectConfigEnv | undefined, parentEnv: Record<string, string>): ProjectConfigEnv {
  const env = { ...config?.env };
  // The marker travels with the binding it decides, and a group the parent's
  // run cleared (an ambient endpoint under its marker) stays cleared for the
  // child instead of re-entering from the ambient env (bd tea-rags-mcp-irq65).
  for (const key of [...EMBEDDING_IDENTITY_KEYS, ...EMBEDDING_MODEL_BOUND_KEYS, LLAMA_SERVER_MANAGED_KEY]) {
    const members = registryEnvGroupMembers(key);
    for (const member of members) delete env[member];
    const value = firstSetValue(parentEnv, members);
    if (value !== undefined) env[key] = value;
    else if (members.some((member) => parentEnv[member] === "")) env[key] = "";
  }
  return { env, sourceOf: { ...config?.sourceOf } };
}

/** `declarationEnv` laid over `config` as its outermost layer. */
function layered(config: ProjectConfigEnv, declarationEnv: Record<string, string>): ProjectConfigEnv {
  const env = { ...config.env };
  const sourceOf = { ...config.sourceOf };
  // A declaration naming its own server outranks the marker it would inherit.
  if (!layerSetsLlamaServerMarker(declarationEnv) && layerDeclaresUnmanagedBinding(declarationEnv)) {
    delete env[LLAMA_SERVER_MANAGED_KEY];
    delete sourceOf[LLAMA_SERVER_MANAGED_KEY];
  }
  for (const [key, value] of Object.entries(declarationEnv)) {
    for (const member of registryEnvGroupMembers(key)) {
      delete env[member];
      delete sourceOf[member];
    }
    env[key] = value;
  }
  return { env, sourceOf };
}

const embeddingModelOf = (env: Readonly<Record<string, string | undefined>>): string | undefined =>
  firstSetValue(env, registryEnvGroupMembers("EMBEDDING_MODEL"));

const isModelBoundEmbeddingKey = (key: string): boolean =>
  registryEnvGroupMembers(key).some((member) => EMBEDDING_MODEL_BOUND_KEYS.has(member));

function withoutModelBoundEnv<T extends string | undefined>(env: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !isModelBoundEmbeddingKey(key)));
}

function stampWithoutModelBoundEnv(entry: CollectionEntry): CollectionEntry {
  return {
    ...entry,
    embeddingBaseUrl: undefined,
    embeddingFallbackUrl: undefined,
    env: entry.env && withoutModelBoundEnv(entry.env),
    tuning: entry.tuning && withoutModelBoundEnv(entry.tuning),
  };
}

/** `entry` without anything its stamp says about how it was embedded: model, provider, marker and what is bound to them. */
function stampWithoutEmbeddingBinding(entry: CollectionEntry): CollectionEntry {
  const bare = stampWithoutModelBoundEnv(entry);
  const withoutBinding = (env: Record<string, string>): Record<string, string> =>
    Object.fromEntries(
      Object.entries(env).filter(([key]) => !EMBEDDING_IDENTITY_KEYS.has(key) && key !== LLAMA_SERVER_MANAGED_KEY),
    );
  return {
    ...bare,
    embeddingModel: "",
    env: bare.env && withoutBinding(bare.env),
    tuning: bare.tuning && withoutBinding(bare.tuning),
  };
}

/**
 * `overlay` without the keys the ambient env already sets to the same value
 * under the same spelling and under no other spelling of its group. Merging
 * such a key changes nothing the config parser reads, so keeping it would only
 * build a second facade identical to the process one (the CLI worker, whose env
 * the parent already resolved, project config included). A key whose group the
 * ambient env also spells differently stays: merging it removes that spelling.
 */
export function withoutAmbientValues(
  overlay: Record<string, string>,
  ambient: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const alreadyAmbient = (key: string, value: string): boolean =>
    ambient[key] === value &&
    registryEnvGroupMembers(key).every((member) => member === key || ambient[member] === undefined);
  return Object.fromEntries(Object.entries(overlay).filter(([key, value]) => !alreadyAmbient(key, value)));
}

/**
 * `overlay` merged over `ambient` by alias GROUP, not by key. A live
 * overlay can carry a group the ambient env also sets under another spelling
 * (a legacy `CODE_CHUNK_OVERLAP` stamp against a canonical
 * `INGEST_CHUNK_OVERLAP`), and the config parser prefers the canonical one, so
 * a key-level spread would let the ambient value win after all. For an
 * rebuild overlay this is a no-op — replay never emits a group the ambient
 * env sets.
 */
export function overlayOnto(
  ambient: Readonly<Record<string, string | undefined>>,
  overlay: Record<string, string>,
): Record<string, string> {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(ambient)) {
    if (value !== undefined) base[key] = value;
  }
  for (const key of Object.keys(overlay)) {
    for (const member of registryEnvGroupMembers(key)) delete base[member];
  }
  return { ...base, ...overlay };
}
