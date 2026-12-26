import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { spawnDetachedUpdater } from "../../bootstrap/auto-update/spawner.js";
import {
  AutoUpdateTrigger,
  type AutoUpdateTriggerDeps,
  type AutoUpdateTriggerOutcome,
} from "../../bootstrap/auto-update/trigger.js";
import { autoUpdateLogPath, closeAutoUpdateLog, openAutoUpdateLog } from "../../bootstrap/auto-update/updater-log.js";
import { parseAppConfig } from "../../bootstrap/config/index.js";
import type { InProcessToolSession } from "../../bootstrap/transport/in-memory.js";
import { TeaRagsError, type App, type CollectionEntry, type RegistryLookup } from "../../core/api/public/index.js";
import { readClientAutoUpdateSetting } from "../client-update/settings.js";
import { spawnDetachedClientUpdate } from "../client-update/spawner.js";
import { clientUpdateStatePath, ClientUpdateStateStore } from "../client-update/state-store.js";
import { ClientUpdateTrigger } from "../client-update/trigger.js";
import { FileCacheStore } from "../update-check/cache-store.js";
import { UpdateCheckService } from "../update-check/check-service.js";
import { NpmRegistryClient } from "../update-check/registry-client.js";
import { PackageJsonVersionSource } from "../update-check/version-source.js";
import { formatPrime } from "./format.js";
import { discoverQdrantUrl } from "./qdrant-discovery.js";
import { pingQdrant } from "./qdrant-ping.js";
import type { PrimeFailureReason, PrimeOutput } from "./types.js";

function buildUpdateService(): UpdateCheckService {
  return new UpdateCheckService(new PackageJsonVersionSource(), new NpmRegistryClient(), new FileCacheStore());
}

export function resolveDataDir(): string {
  return process.env.TEA_RAGS_DATA_DIR ?? join(homedir(), ".tea-rags");
}

function buildClientUpdateTrigger(dataDir: string): ClientUpdateTrigger {
  return new ClientUpdateTrigger({
    setting: () => readClientAutoUpdateSetting(dataDir, process.env),
    store: new ClientUpdateStateStore(clientUpdateStatePath(dataDir)),
    spawn: () => {
      spawnDetachedClientUpdate({ dataDir });
    },
    clock: () => Date.now(),
  });
}

/**
 * The registry runtime the `prime` command injects (k7kmu C3, the nkstp
 * playbook extended): the leaf constructs no api runtime itself — the registry
 * class and the env/backend replay functions live on the assembly barrel now
 * that the contract barrel re-exports no domain runtime, and
 * `prime/registry-runtime.ts` (the flow's composition fragment) builds this
 * bundle.
 */
export interface PrimeRegistryRuntime {
  /** A fresh registry over the user's data dir — per call, so a project registered mid-process is seen. */
  openRegistry: () => RegistryLookup;
  /** The freshness check the default auto-update trigger consults. */
  createFreshness: () => AutoUpdateTriggerDeps["freshness"];
  /**
   * The entry's external Qdrant URL, or undefined when discovery must answer
   * (embedded/unaddressed backend, or records that contradict each other).
   */
  externalQdrantUrlOf: (entry: CollectionEntry) => string | undefined;
  /** Seed `env` from the entry's registry env; explicit outer values win. */
  replayEntryEnv: (entry: CollectionEntry | null, env: NodeJS.ProcessEnv) => void;
}

/**
 * Look up a registry entry by project name (alias) or by path. Project alias
 * wins when both are provided. Returns null when the registry has no matching
 * entry — caller falls back to heuristic discovery.
 *
 * The path→collection capability arrives as an injection typed by the App
 * method (bd tea-rags-mcp-nkstp — the 89k7k.9 playbook): this module is a leaf
 * and holds no edge onto the api assembly barrel; the `prime` command passes
 * the shared resolver, and a wired App satisfies the same type directly.
 */
async function lookupRegistryEntry(
  input: { path?: string; project?: string },
  createPathCollectionResolver: App["createPathCollectionResolver"],
  openRegistry: PrimeRegistryRuntime["openRegistry"],
  resolveBaseIndexEntry?: App["resolveBaseIndexEntry"],
): Promise<CollectionEntry | null> {
  const registry = openRegistry();
  if (input.project) {
    return registry.findByName(input.project);
  }
  if (input.path) {
    // Through the shared resolver: the entry that CLAIMS the path wins, and the
    // path hash is only its fallback. Hashing here printed "not indexed" for a
    // project whose directory had moved, while its index sat under the
    // collection the entry recorded (bd tea-rags-mcp-dxa9w).
    const entry = registry.get(await createPathCollectionResolver(registry)(input.path));
    if (entry || !resolveBaseIndexEntry) return entry;
    // A linked worktree resolves to its repository's base index, as
    // call/resource/project do (bd tea-rags-mcp-sx13r).
    return resolveBaseIndexEntry(registry, input.path);
  }
  return null;
}

/**
 * Registry-first Qdrant address: the external Qdrant the project was indexed
 * against, or undefined when discovery (daemon.port) must answer instead.
 *
 * The entry's backend is `resolveRegistryQdrantBackend`'s call, not a local
 * reading of `qdrantUrl`. An embedded entry names no durable address — the
 * daemon rebinds an ephemeral port per lifetime, and a pre-sentinel entry still
 * stores the frozen one. Pinging that reported a live daemon as cold, and prime
 * then bailed before the auto-update trigger whose index run rewrites the entry
 * (bd tea-rags-mcp-lzynm). An entry that contradicts itself degrades to
 * discovery as well: prime never fails.
 */
function registryExternalQdrantUrl(
  entry: CollectionEntry | null,
  externalQdrantUrlOf: PrimeRegistryRuntime["externalQdrantUrlOf"],
): string | undefined {
  if (!entry) return undefined;
  return externalQdrantUrlOf(entry);
}

/**
 * Run prime: emit a markdown digest of index state to stdout.
 * Always exits 0 — degrades to placeholder when path missing or Qdrant cold.
 *
 * Resolution priority for path + Qdrant URL:
 *   1. Registered project entry (lookup by --project alias or --path).
 *      Uses entry.path for path and the entry's external Qdrant, if any
 *      (registryExternalQdrantUrl).
 *   2. Heuristic: discoverQdrantUrl + the provided --path.
 */
/**
 * Default auto-update trigger for prime (hpg2): freshness check + detached
 * spawn with the per-project log fd. Constructed only when a registry entry
 * matched. The spawn is fire-and-forget (~10 ms) — SessionStart latency stays
 * untouched; the parent's log fd is closed right after the child inherits it.
 */
function buildPrimeAutoUpdateTrigger(
  entry: CollectionEntry,
  dataDir: string,
  registryRuntime: PrimeRegistryRuntime,
): AutoUpdateTrigger {
  const label = entry.name ?? entry.collectionName;
  return new AutoUpdateTrigger({
    registry: registryRuntime.openRegistry(),
    freshness: registryRuntime.createFreshness(),
    spawn: (project) => {
      const log = openAutoUpdateLog(dataDir, label);
      spawnDetachedUpdater({ project, logFd: log.fd });
      closeAutoUpdateLog(log);
    },
    clock: () => Date.now(),
  });
}

/**
 * The placeholder for a status read that failed. Only a cold Qdrant is "warm-up
 * pending"; anything else — a locked alias, a broken payload, a bug — is shown
 * with its own message, code and hint, so the digest never hides the real
 * error behind a warm-up story (bd tea-rags-mcp-zqg1i).
 *
 * The predicate loads lazily: it lives on the assembly barrel, which this leaf
 * never imports statically.
 */
async function statusFailure(path: string, reason: unknown): Promise<PrimeFailureReason> {
  const { isQdrantColdError } = await import("../../core/api/index.js");
  if (isQdrantColdError(reason)) return { kind: "qdrant-cold", path };
  if (reason instanceof TeaRagsError) {
    return { kind: "status-failed", path, message: reason.message, code: reason.code, hint: reason.hint };
  }
  return { kind: "status-failed", path, message: reason instanceof Error ? reason.message : String(reason) };
}

export async function runPrime(input: {
  path?: string;
  project?: string;
  /**
   * The shared path→collection resolver, injected by the `prime` command (bd
   * tea-rags-mcp-nkstp) — this module is a leaf and constructs no api runtime
   * itself.
   */
  createPathCollectionResolver: App["createPathCollectionResolver"];
  /** Maps a linked worktree path to its repository's base index entry, injected by the `prime` command. */
  resolveBaseIndexEntry?: App["resolveBaseIndexEntry"];
  /**
   * The registry runtime, injected by the `prime` command (k7kmu C3) —
   * `prime/registry-runtime.ts` constructs it from the assembly barrel; this
   * leaf constructs no api runtime itself.
   */
  registryRuntime: PrimeRegistryRuntime;
  /**
   * Opens the in-process MCP session the digest is read through, injected by
   * the `prime` command — this leaf constructs no server itself.
   */
  openSession: () => Promise<InProcessToolSession>;
  /** `--full`: append the metrics resource (thresholds, labelMap, resolve) after the digest. */
  full?: boolean;
  /**
   * `--agent` (SessionStart hooks): the agent digest alone — addressing,
   * actionable freshness. Default = the full human digest.
   */
  agent?: boolean;
  /** Test seam — production checks npm through buildUpdateService. */
  updateService?: Pick<UpdateCheckService, "checkForUpdate">;
  /** Test seam — production builds the real trigger via buildPrimeAutoUpdateTrigger. */
  autoUpdateTrigger?: { maybeSpawn: (collectionName: string) => AutoUpdateTriggerOutcome };
  /** Test seam — production builds the real client-update trigger via buildClientUpdateTrigger. */
  clientUpdateTrigger?: Pick<ClientUpdateTrigger, "maybeSpawn" | "manualUpdateHint">;
}): Promise<void> {
  // Path resolution priority: explicit --path, then --project alias (via
  // registry), then the current working directory. The cwd fallback covers
  // hooks whose $CLAUDE_PROJECT_DIR expanded empty (`prime ""`): prime then
  // resolves the cwd's registered project instead of erroring "no path
  // provided". An explicit but unregistered --project keeps its own error —
  // cwd would mask the caller's stated intent.
  // Client self-update (c2dr6): fired first, so every prime outcome — cold
  // Qdrant, unregistered path — still gets the daily check; detached, never awaited.
  const clientUpdate = input.clientUpdateTrigger ?? buildClientUpdateTrigger(resolveDataDir());
  clientUpdate.maybeSpawn();
  // Every output path — digest or early-exit placeholder — carries the refused-step hint (5o5af).
  const writePrime = (output: PrimeOutput): void => {
    process.stdout.write(formatPrime({ ...output, clientUpdateHint: clientUpdate.manualUpdateHint() }));
  };

  const hasExplicitPath = typeof input.path === "string" && input.path.length > 0;
  const requestedPath = hasExplicitPath ? input.path : input.project ? undefined : process.cwd();

  const registryEntry = await lookupRegistryEntry(
    { path: requestedPath, project: input.project },
    input.createPathCollectionResolver,
    input.registryRuntime.openRegistry,
    input.resolveBaseIndexEntry,
  );
  const path = registryEntry?.path ?? requestedPath;

  if (!path) {
    // Only reachable when --project was given but is absent from the registry;
    // a missing path with no project resolved to cwd above.
    writePrime({ kind: "path-not-found", path: `(project '${input.project}' not registered)` });
    return;
  }

  if (!existsSync(path)) {
    writePrime({ kind: "path-not-found", path });
    return;
  }

  // Registry-first for embedding identity and endpoints: when the project was
  // indexed with a provider, model, and remote endpoints, reuse that complete
  // binding instead of letting the current shell select an incompatible model
  // or provider. This is symmetric with qdrantUrl below. Legacy entries that
  // pre-date a field leave that field untouched.
  //
  // Set process.env BEFORE parseAppConfig so parseAppConfigZod picks up the
  // registry binding and caches it into _lastZodConfig. createAppContext reads
  // embedding settings from getZodConfig() (not the AppConfig returned by
  // parseAppConfig), so the env channel is the propagation seam. runPrime is a
  // CLI single-shot; the mutation lasts only for this process.
  const registryEmbeddingProvider = registryEntry?.env?.EMBEDDING_PROVIDER ?? registryEntry?.tuning?.EMBEDDING_PROVIDER;
  if (registryEmbeddingProvider) {
    process.env.EMBEDDING_PROVIDER = registryEmbeddingProvider;
  }
  if (registryEntry?.embeddingModel) {
    process.env.EMBEDDING_MODEL = registryEntry.embeddingModel;
  }
  if (registryEntry?.embeddingBaseUrl) {
    process.env.EMBEDDING_BASE_URL = registryEntry.embeddingBaseUrl;
  }
  if (registryEntry?.embeddingFallbackUrl) {
    process.env.EMBEDDING_FALLBACK_URL = registryEntry.embeddingFallbackUrl;
  }
  // Codegraph is gated by CODEGRAPH_ENABLED, read from env at parseAppConfig
  // time. Re-apply the recorded value so the prime composition declares
  // exactly the codegraph signal descriptors the index holds: `true` avoids a
  // phantom "removed fields" drift, `false` a phantom "missing codegraph.*"
  // one under the default-on flag. Symmetric with the embedding URL overrides
  // above; entries with no recorded value keep the shell's env untouched.
  if (registryEntry?.codegraphEnabled !== undefined) {
    process.env.CODEGRAPH_ENABLED = String(registryEntry.codegraphEnabled);
  }
  // Registry env re-apply (same seam as CODEGRAPH_ENABLED above): the project
  // was indexed with this env set in the indexing process (typically the MCP
  // server's env block), but prime runs in a fresh shell without it. Unlike
  // the embedding URL overrides, explicit shell env WINS over the stored
  // value — only unset alias groups are seeded (outer env > registry env >
  // code default). Empty-string env values count as unset, matching
  // envWithFallback. Legacy entries fall back to the deprecated `tuning` map.
  // An unpinned throughput-tuned stamp is left out: in process.env it would read
  // as an explicit setting to everything prime spawns (bd tea-rags-mcp-y1ynz).
  input.registryRuntime.replayEntryEnv(registryEntry, process.env);
  const config = parseAppConfig();
  const qdrantUrl =
    registryExternalQdrantUrl(registryEntry, input.registryRuntime.externalQdrantUrlOf) ?? discoverQdrantUrl(config);
  const reachable = await pingQdrant(qdrantUrl);
  if (!reachable) {
    writePrime({ kind: "qdrant-cold", path, registry: registryEntry });
    return;
  }

  if (!registryEntry) {
    writePrime({ kind: "not-registered", path });
    return;
  }
  const alias = registryEntry.name ?? registryEntry.collectionName;

  // Started before the server opens so the npm round-trip overlaps bootstrap;
  // a rejected check just drops the update notice.
  const updateRequest = (input.updateService ?? buildUpdateService())
    .checkForUpdate({ allowNetwork: true, timeoutMs: 1500, preferCache: true })
    .catch(() => null);

  // Bootstrap reads Qdrant too (version check, alias reconcile). A rejection
  // here must still print the error — never an empty digest.
  let session: InProcessToolSession;
  try {
    session = await input.openSession();
  } catch (error) {
    writePrime({ ...(await statusFailure(path, error)), registry: registryEntry });
    return;
  }

  try {
    const [digest, metrics] = await Promise.all([
      readText(session, `tea-rags://project/${alias}/digest${input.agent === true ? "" : "?view=full"}`),
      input.full === true ? readText(session, `tea-rags://project/${alias}/metrics`) : undefined,
    ]);

    // Auto-update trigger (hpg2): the eligible-path spawn is detached fire-and-forget.
    const autoUpdateOutcome = (
      input.autoUpdateTrigger ?? buildPrimeAutoUpdateTrigger(registryEntry, resolveDataDir(), input.registryRuntime)
    ).maybeSpawn(registryEntry.collectionName);

    writePrime({
      digest,
      ...(metrics !== undefined ? { metrics } : {}),
      registry: registryEntry,
      update: await updateRequest,
      autoUpdateOutcome,
      autoUpdateLogPath: autoUpdateLogPath(resolveDataDir(), alias),
      ...(input.agent === true ? { agent: true } : {}),
    });
  } catch (error) {
    writePrime({ ...(await statusFailure(path, error)), registry: registryEntry });
  } finally {
    // Best-effort teardown, not awaited: the guaranteed reap is process.exit(0)
    // in the prime command handler, which releases the DuckDB file lock and
    // keep-alive sockets that otherwise hang the SessionStart hook.
    void session.close().catch(() => undefined);
  }
}

/** The text of a `text/markdown` resource; a binary-only answer reads as empty. */
async function readText(session: InProcessToolSession, uri: string): Promise<string> {
  const { contents } = await session.readResource(uri);
  return contents
    .map((content) => ("text" in content && typeof content.text === "string" ? content.text : ""))
    .join("");
}
