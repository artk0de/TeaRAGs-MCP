/**
 * Replay a project registry env snapshot into an env map with the ONE general
 * precedence rule — `outer env > project registry env > code default` —
 * ALIAS-GROUP aware: a snapshot key is skipped when ANY spelling of its alias
 * family (canonical or deprecated — see REGISTRY_ENV_GROUPS) is already set
 * to a non-empty value in the ambient env or the target. Without the group
 * check, a canonical registry key (INGEST_PIPELINE_CONCURRENCY,
 * EMBEDDING_BASE_URL) would survive the later `{...registryEnv,
 * ...process.env}` merge and SHADOW an externally-passed deprecated alias
 * (EMBEDDING_CONCURRENCY, OLLAMA_URL) because envWithFallback prefers the
 * canonical spelling — the external override would silently lose.
 *
 * Empty-string values count as unset on both sides (matching envWithFallback):
 * an empty target/ambient value does not block replay, and empty snapshot
 * values (hand-edited registry) are skipped so they don't poison the env.
 * Snapshot keys outside every known group (written by a newer tea-rags)
 * degrade to same-key checks and replay verbatim.
 *
 * Shared by `index-codebase` (worker env seeding via resolveProjectEnv, with
 * ambient process.env), `prime` (process.env before parseAppConfig), `tune`
 * (process.env before the benchmark script spawns), and the MCP server's
 * per-request `ProjectIngestFactory` (registry env over the fixed server env,
 * into a request-scoped map — never into process.env).
 *
 * "Outer env" is what the ambient env is ALLOWED to override, and that depends
 * on the run: a rebuild's env overrides everything, a live run's only the
 * runtime groups of a project's own stamp. `outerEnvForProjectStamp` below
 * draws that line; callers replay against its result (tea-rags-mcp-o0qsw).
 */

import {
  isLlamaServerManagedMarkerValue,
  layerEmbeddingEndpointKey,
  layerSetsLlamaServerMarker,
  LLAMA_SERVER_MANAGED_KEY,
} from "../../../contracts/llama-server-marker.js";
import type { EmbeddingIdentityDrift, ProjectConfigEnv } from "../../../contracts/types/project-config.js";
import { REGISTRY_ENV_GROUPS, registryEnvGroupMembers } from "./env-groups.js";

const isSet = (env: NodeJS.ProcessEnv | Readonly<Record<string, string>>, key: string): boolean => {
  const value = env[key];
  return value !== undefined && value !== "";
};

export function replayRegistryEnv(
  snapshot: Record<string, string> | undefined,
  target: NodeJS.ProcessEnv | Record<string, string>,
  ambient: NodeJS.ProcessEnv | Record<string, string> = target,
): void {
  for (const [key, value] of Object.entries(snapshot ?? {})) {
    if (value === "") continue;
    // A shared alias (CODE_BATCH_SIZE sits in both the embedding-batch and
    // qdrant-upsert families) replayed from a legacy snapshot would affect both
    // groups at once, so an external override in either family blocks it.
    const members = registryEnvGroupMembers(key);
    const shadowed = members.some((member) => isSet(ambient, member) || isSet(target, member));
    if (!shadowed) target[key] = value;
  }
}

/**
 * What kind of run resolves a project's env (bd tea-rags-mcp-fl2q.1.2), which
 * decides whether the ambient env may re-shape the index.
 *
 * - `rebuild` — the first index of a collection, `--force` / `forceReindex`:
 *   nothing indexed yet to stay consistent with, so env applies.
 * - `live` — everything else (incremental runs, searches, the drift axis): the
 *   stamp holds against the ambient env for every index-shaping group, which
 *   keeps outranking it for `runtime` groups only — those decide how a run
 *   executes, never what it writes.
 *
 * The mode is a property of the RUN, never of where the process env came from:
 * a server spawn env and a shell export are treated alike (bd tea-rags-mcp-fl2q.1.5).
 */
export type ProjectEnvMode = "live" | "rebuild";

/**
 * The part of `ambient` that `replayRegistryEnv` must treat as the OUTER env
 * when it replays `stamp` — a registered project's own snapshot, identity keys
 * included.
 *
 * A rebuild env is returned whole. A live env loses every spelling of
 * each index-shaping group (`chunk-set`, `enrichment:*`) that the stamp pins to
 * a DIFFERENT value, so replay writes the stamped one instead. Without that, a
 * server spawned with `CODE_CHUNK_SIZE=2000` re-chunks a project stamped at
 * 4500 on its next incremental run, and the env drift axis — which resolves
 * the same way — reports a finding whose remedy, run from a shell, re-stamps
 * 4500 and can never clear it.
 *
 * A group the server sets to the stamped value is kept: nothing differs, and an
 * overlay that stays empty is what lets `ProjectIngestFactory` hand back the
 * process-wide facade. A group the stamp does not pin is kept too — there is no
 * index shape to stay consistent with. Whole groups go, not single keys: a
 * legacy stamp spelled `CODE_CHUNK_OVERLAP` must not lose to a canonical
 * `INGEST_CHUNK_OVERLAP` the parser prefers.
 *
 * Never mutates `ambient`, and returns `ambient` itself when nothing was
 * dropped — identity is how a caller tells a server env that overrides nothing
 * (the auto-update spawner then lets its child inherit as before).
 */
export function outerEnvForProjectStamp(
  stamp: Readonly<Record<string, string>> | undefined,
  ambient: NodeJS.ProcessEnv | Record<string, string>,
  mode: ProjectEnvMode,
): NodeJS.ProcessEnv | Record<string, string> {
  if (mode === "rebuild") return ambient;
  let outer: NodeJS.ProcessEnv | undefined;
  const drop = (members: readonly string[]): void => {
    outer ??= { ...ambient };
    for (const member of members) delete outer[member];
  };
  const differs = (members: readonly string[]): boolean => {
    const stamped = firstSetValue(stamp ?? {}, members);
    if (stamped === undefined) return false;
    const current = firstSetValue(ambient, members);
    return current !== undefined && current !== stamped;
  };
  let identityDiffers = false;
  for (const group of REGISTRY_ENV_GROUPS) {
    if (group.consequence === "runtime") continue;
    const members = [group.canonical, ...group.aliases];
    if (!differs(members)) continue;
    if (EMBEDDING_IDENTITY_KEYS.has(group.canonical)) identityDiffers = true;
    drop(members);
  }
  // An endpoint is where ONE model is served. A server endpoint for a model the
  // stamp does not use would send this project's texts to the wrong model, so
  // it goes with the identity it belongs to (bd tea-rags-mcp-b91f5). Only an
  // endpoint the stamp pins is dropped — otherwise there is nothing to replace it.
  if (identityDiffers) {
    for (const group of REGISTRY_ENV_GROUPS) {
      if (!EMBEDDING_ENDPOINT_KEYS.has(group.canonical)) continue;
      const members = [group.canonical, ...group.aliases];
      if (firstSetValue(stamp ?? {}, members) !== undefined) drop(members);
    }
  }
  // "Managed" used to be the ABSENCE of an endpoint in the stamp, and an absent
  // key never beats an ambient one: a server spawned with EMBEDDING_BASE_URL
  // kept sending a switched project's texts there until it restarted (bd
  // tea-rags-mcp-t1f10). The explicit marker says the pool serves the model, so
  // every ambient endpoint spelling goes, and so does an ambient provider that
  // is not the pool's.
  if (stampMarksLlamaServerManaged(stamp)) {
    for (const group of REGISTRY_ENV_GROUPS) {
      const members = [group.canonical, ...group.aliases];
      if (EMBEDDING_ENDPOINT_KEYS.has(group.canonical) && firstSetValue(ambient, members) !== undefined) drop(members);
      if (group.canonical !== "EMBEDDING_PROVIDER") continue;
      const provider = firstSetValue(ambient, members);
      if (provider !== undefined && provider !== "llama-server") drop(members);
    }
  }
  // The marker belongs to the binding, not to the process (bd tea-rags-mcp-irq65):
  // a stamp that records a binding — the marker either way, an endpoint or a
  // provider — decides it, so an ambient marker that says otherwise goes. A
  // stamp recording none leaves the process marker in charge, as before.
  if (stampRecordsEmbeddingBinding(stamp)) {
    const stamped = stamp?.[LLAMA_SERVER_MANAGED_KEY];
    const current = firstSetValue(ambient, [LLAMA_SERVER_MANAGED_KEY]);
    if (current !== undefined && current !== stamped) drop([LLAMA_SERVER_MANAGED_KEY]);
  }
  return outer ?? ambient;
}

/** Whether a stamp carries the explicit LLAMA_SERVER_MANAGED marker (`true` / `1`, as the config parser reads it). */
export function stampMarksLlamaServerManaged(stamp: Readonly<Record<string, string>> | undefined): boolean {
  return isLlamaServerManagedMarkerValue(stamp?.[LLAMA_SERVER_MANAGED_KEY]);
}

/** The stamp names how its model is reached: the marker (any value), an endpoint, or a provider. */
function stampRecordsEmbeddingBinding(stamp: Readonly<Record<string, string>> | undefined): boolean {
  if (stamp === undefined) return false;
  return (
    layerSetsLlamaServerMarker(stamp) ||
    layerEmbeddingEndpointKey(stamp) !== undefined ||
    firstSetValue(stamp, ["EMBEDDING_PROVIDER"]) !== undefined
  );
}

/** The groups that say WHICH model embeds: provider kind and model name. */
export const EMBEDDING_IDENTITY_KEYS: ReadonlySet<string> = new Set(["EMBEDDING_PROVIDER", "EMBEDDING_MODEL"]);

/** Runtime groups bound to the embedding identity: where that model is served. */
export const EMBEDDING_ENDPOINT_KEYS: ReadonlySet<string> = new Set(["EMBEDDING_BASE_URL", "EMBEDDING_FALLBACK_URL"]);

/**
 * Every group that belongs to ONE model: where it is served, the size of its
 * vectors, how its token vectors are pooled, the prefixes it was trained with.
 * A sub-collection on another model inherits none of them.
 */
export const EMBEDDING_MODEL_BOUND_KEYS: ReadonlySet<string> = new Set([
  ...EMBEDDING_ENDPOINT_KEYS,
  "EMBEDDING_DIMENSIONS",
  "EMBEDDING_POOLING",
  "EMBEDDING_QUERY_PREFIX",
  "EMBEDDING_DOCUMENT_PREFIX",
]);

/**
 * A key (any spelling) of the embedding BINDING — provider, endpoints, the
 * LLAMA_SERVER_MANAGED marker. The query side re-resolves a project's binding
 * from the registry on its next request (the registry watcher), so an edit of
 * one of these takes effect before any index run does (bd tea-rags-mcp-irq65).
 */
export function isEmbeddingBindingEnvKey(key: string): boolean {
  return registryEnvGroupMembers(key).some(
    (member) =>
      member === LLAMA_SERVER_MANAGED_KEY || member === "EMBEDDING_PROVIDER" || EMBEDDING_ENDPOINT_KEYS.has(member),
  );
}

/** The value a group resolves to in `env` — first set spelling, canonical first, as the config parser reads it. */
export function firstSetValue(
  env: NodeJS.ProcessEnv | Readonly<Record<string, string>>,
  members: readonly string[],
): string | undefined {
  const spelling = members.find((member) => isSet(env, member));
  return spelling === undefined ? undefined : env[spelling];
}

export interface ApplyProjectConfigEnvInput {
  /** The registry overlay already resolved for this run (the stamp replayed under `mode`). */
  overlay: Record<string, string>;
  projectConfig: ProjectConfigEnv;
  /** The project's own stamp — what the index was built with. */
  stamp: Readonly<Record<string, string>>;
  mode: ProjectEnvMode;
}

/**
 * Lay a project's config (`.tea-rags/<name>.yml`, local overlay applied) over a
 * resolved registry overlay. Project config outranks env and stamp for every
 * group, each key replacing its whole alias family — with one exception: in
 * `live` mode an embedding identity the config declares DIFFERENTLY from the
 * stamp is not applied, together with the config's endpoints (an endpoint
 * serves one model), and the disagreement is reported. Re-embedding under a
 * new model is a rebuild decision; a live run that silently swapped models
 * would mix vectors the model guard then rejects.
 */
export function applyProjectConfigEnv({ overlay, projectConfig, stamp, mode }: ApplyProjectConfigEnvInput): {
  overlay: Record<string, string>;
  identityDrift: EmbeddingIdentityDrift[];
} {
  const out = { ...overlay };
  const identityDrift: EmbeddingIdentityDrift[] = [];
  const identityHeld =
    mode === "live" &&
    [...EMBEDDING_IDENTITY_KEYS].some((key) => {
      const declared = projectConfig.env[key];
      // The marker names the pool's provider even when the stamp spells none.
      const indexed =
        stamp[key] ??
        (key === "EMBEDDING_PROVIDER" && stampMarksLlamaServerManaged(stamp) ? "llama-server" : undefined);
      if (declared === undefined || indexed === undefined || declared === indexed) return false;
      identityDrift.push({ key, declared, indexed, source: projectConfig.sourceOf[key] ?? "config.yml" });
      return true;
    });
  for (const [key, value] of Object.entries(projectConfig.env)) {
    if (identityHeld && (EMBEDDING_IDENTITY_KEYS.has(key) || EMBEDDING_ENDPOINT_KEYS.has(key))) continue;
    for (const member of registryEnvGroupMembers(key)) delete out[member];
    out[key] = value;
  }
  return { overlay: out, identityDrift };
}

/**
 * The embedding identity groups `ambient` sets to a value other than the one
 * `stamp` pins — reported with `source: "env"`. A live run holds the stamp over
 * them (`outerEnvForProjectStamp`); this names what was held.
 */
export function ambientIdentityDrift(
  stamp: Readonly<Record<string, string>>,
  ambient: NodeJS.ProcessEnv | Record<string, string>,
): EmbeddingIdentityDrift[] {
  const drift: EmbeddingIdentityDrift[] = [];
  for (const key of EMBEDDING_IDENTITY_KEYS) {
    const members = registryEnvGroupMembers(key);
    const indexed = firstSetValue(stamp, members);
    const declared = firstSetValue(ambient, members);
    if (indexed === undefined || declared === undefined || declared === indexed) continue;
    drift.push({ key, declared, indexed, source: "env" });
  }
  return drift;
}
