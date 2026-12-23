/**
 * RegistryCollectionEmbeddingsResolver — the embedding provider a collection is
 * embedded with, built from that collection's REGISTRY entry rather than from
 * the serving process's env (bd tea-rags-mcp-b91f5).
 *
 * A long-lived MCP server is spawned with one env for every project it serves.
 * Index runs already replay each project's registry stamp over it
 * (`ProjectIngestFactory`), but the query path embedded with the process
 * provider only, so a project indexed with another model was unsearchable —
 * the model guard rejected it. This resolver closes that gap with the SAME
 * resolution an index run uses: the entry's env replayed over the ambient env
 * in `live` mode with project config on top (`ProjectIngestFactory#envForEntry`), parsed
 * by the same config parser, and the provider built by the same construction
 * path the process provider was (`buildEmbeddingBinding`).
 *
 * Bindings are cached by the parsed embedding config — provider kind, model,
 * endpoints and tuning — so every query of a project, and every project that
 * shares a configuration, reuses one provider with its endpoint pool and tuner.
 * The process binding is pre-seeded under its own identity: a project whose
 * stamp resolves to the server's config never gets a second provider.
 */

import type {
  CollectionEmbeddingBinding,
  CollectionEmbeddingsRequest,
  CollectionEmbeddingsResolver,
} from "../core/api/index.js";
import type { CollectionEntry } from "../core/api/public/index.js";
import type { EmbeddingConfig } from "../core/contracts/types/config.js";
import { ConfigError } from "../core/primitives/errors/index.js";
import { embeddingProviderChoiceIsOpen } from "./embedding-provider-choice.js";

/** A binding as constructed: usable at once, ready to embed once `ready` settles. */
export interface PreparedCollectionEmbeddingBinding {
  binding: CollectionEmbeddingBinding;
  /** Model preparation (eager init, model-parameter discovery). Rejects when the provider cannot start. */
  ready: Promise<void>;
  /**
   * Called once when the resolver drops the binding (its identity is no longer
   * used by any collection, or its auto-detected choice went stale). Absent →
   * the binding owns nothing to stop and dropping the reference is the release.
   */
  release?: () => void;
}

/**
 * A collection's registry stamp exists but does not resolve to an embedding
 * config (bd tea-rags-mcp-qveqf). Recorded for the status surface; thrown only
 * when the stamp carries LLAMA_SERVER_MANAGED, where the process default would
 * be a silent switch to another route.
 */
export class CollectionEmbeddingStampInvalidError extends ConfigError {
  constructor(
    readonly collectionName: string,
    readonly reason: string,
    readonly managed: boolean,
  ) {
    super({
      code: "CONFIG_VALUE_INVALID",
      message: managed
        ? `${collectionName}: the registry stamp marks a managed llama-server pool (LLAMA_SERVER_MANAGED) ` +
          `but does not resolve — ${reason}`
        : `${collectionName}: the registry stamp does not resolve, searching with the process default embedding — ${reason}`,
      hint:
        `Fix the value named above in the project's registry env or .tea-rags config ` +
        `(tea-rags projects / index-codebase re-stamps it).`,
    });
  }
}

export interface RegistryCollectionEmbeddingsResolverDeps {
  /** Registry entry of a collection, by its (alias) collection name. */
  registry: { get: (collectionName: string) => CollectionEntry | null };
  /** The env an index run of the entry's project resolves to — the one precedence rule. */
  envForEntry: (entry: CollectionEntry) => Record<string, string>;
  /** The embedding section of the config that env parses to. Throws on an unparseable env. */
  parseEmbeddingConfig: (env: Record<string, string>) => EmbeddingConfig;
  /** The one provider-construction path, shared with the process provider. */
  buildBinding: (config: EmbeddingConfig) => PreparedCollectionEmbeddingBinding;
  /**
   * The process binding and the config it was built from, captured BEFORE any
   * adaptive adjustment wrote into that config — a project parsing the same
   * env must land on the same identity.
   */
  ambient: { config: EmbeddingConfig; binding: CollectionEmbeddingBinding };
  /**
   * Provider auto-detect for a config that leaves the provider open
   * (`embeddingProviderChoiceIsOpen`). The decision feeds the provider only —
   * it is never written back to the registry, so a zero-config project keeps
   * auto-detecting. Absent → an open config is built as parsed.
   */
  chooseEmbeddingProvider?: (config: EmbeddingConfig) => Promise<EmbeddingConfig>;
  /**
   * Epoch ms an endpoint was last reported down (the cross-process
   * endpoint-down verdicts), or undefined. An auto-detected choice of that
   * endpoint made before the verdict is re-probed. Absent → never re-probed.
   */
  endpointDownSince?: (url: string) => number | undefined;
  /** Clock for the choice timestamps. Default `Date.now`. */
  now?: () => number;
  /** Operator-facing line sink. Default: stderr. */
  log?: (line: string) => void;
}

interface CachedCollectionEmbeddingBinding {
  binding: CollectionEmbeddingBinding;
  ready: Promise<void>;
  release?: () => void;
}

interface SettledEmbeddingProviderChoice {
  config: EmbeddingConfig;
  /** When the auto-detect decided — a down verdict older than this was already seen by the probe. */
  settledAt: number;
}

/** What a collection's registry entry says about its embedding. */
type CollectionEmbeddingStamp = { kind: "processDefault" } | { kind: "stamp"; config: EmbeddingConfig };

export class RegistryCollectionEmbeddingsResolver implements CollectionEmbeddingsResolver {
  private readonly byIdentity = new Map<string, CachedCollectionEmbeddingBinding>();
  /**
   * The auto-detect of each open config, keyed by the identity of the config
   * AS PARSED — the key its binding is cached under — so one config probes
   * once per process however many queries and ingest slices ask for it.
   */
  private readonly providerChoiceByIdentity = new Map<string, Promise<EmbeddingConfig>>();
  private readonly settledProviderChoiceByIdentity = new Map<string, SettledEmbeddingProviderChoice>();
  /** The identity each collection was last resolved to — what decides whether an old identity is still used. */
  private readonly identityByCollection = new Map<string, string>();
  private readonly stampFailureByCollection = new Map<string, CollectionEmbeddingStampInvalidError>();
  /** `collection + reason` pairs already announced, so a broken stamp is one line, not one per search. */
  private readonly announcedStampFailures = new Set<string>();
  private readonly ambientIdentity: string;

  constructor(private readonly deps: RegistryCollectionEmbeddingsResolverDeps) {
    this.ambientIdentity = embeddingIdentityOf(deps.ambient.config);
    this.byIdentity.set(this.ambientIdentity, {
      binding: deps.ambient.binding,
      ready: Promise.resolve(),
    });
  }

  async forCollection(
    collectionName: string,
    request?: CollectionEmbeddingsRequest,
  ): Promise<CollectionEmbeddingBinding> {
    const stamp = this.stampOfCollection(collectionName);
    if (stamp.kind === "processDefault") {
      this.trackCollectionIdentity(collectionName, this.ambientIdentity);
      return this.deps.ambient.binding;
    }
    const { config } = stamp;
    const identity = embeddingIdentityOf(config);
    this.dropStaleProviderChoice(identity);
    const cached = this.cachedOrBuilt(identity, await this.chosenConfig(identity, config));
    this.trackCollectionIdentity(collectionName, identity);
    // A name-only caller reads the guard's model name, which the provider knew
    // at construction; preparation keeps running for the next caller that embeds.
    if (request?.embeds === false) return cached.binding;
    try {
      await cached.ready;
    } catch (error) {
      // A provider that could not start is not remembered, and neither is the
      // auto-detect that picked it: the next query probes and builds again.
      if (this.byIdentity.get(identity) === cached) this.releaseIdentity(identity);
      throw error;
    }
    return cached.binding;
  }

  /**
   * Why the collection's registry stamp is not what it embeds with, when the
   * last resolution found a stamp that does not resolve; undefined otherwise.
   */
  readCollectionEmbeddingStampFailure(collectionName: string): CollectionEmbeddingStampInvalidError | undefined {
    return this.stampFailureByCollection.get(collectionName);
  }

  /**
   * The binding for an already-parsed embedding config — an ingest slice built
   * from a project's resolved env. Synchronous: the slice is built on the
   * request path, and the provider prepares itself in the background exactly
   * as the process provider's lazy parts do.
   *
   * Never probes: a config whose provider is still open must have been chosen
   * first (`forEmbeddingConfigWithProviderChoice`, or a `forCollection` of the
   * same config) — building it as parsed would pin the pre-auto-detect default
   * under the identity every later query reads.
   */
  forEmbeddingConfig(config: EmbeddingConfig): CollectionEmbeddingBinding {
    const identity = embeddingIdentityOf(config);
    const cached = this.byIdentity.get(identity);
    if (cached) return cached.binding;
    const chosen = this.settledProviderChoiceByIdentity.get(identity);
    if (chosen) return this.cachedOrBuilt(identity, chosen.config).binding;
    if (this.deps.chooseEmbeddingProvider && embeddingProviderChoiceIsOpen(config)) {
      throw new Error(
        "forEmbeddingConfig: the embedding provider of this config is not chosen yet — " +
          "use forEmbeddingConfigWithProviderChoice",
      );
    }
    return this.cachedOrBuilt(identity, config).binding;
  }

  /**
   * `forEmbeddingConfig` for a config that may leave the provider open: the
   * auto-detect runs first (once per config per process, again once its chosen
   * endpoint is reported down), then the binding is cached under the config's
   * own identity. An explicit provider and a config equal to the ambient one
   * never probe.
   */
  async forEmbeddingConfigWithProviderChoice(config: EmbeddingConfig): Promise<CollectionEmbeddingBinding> {
    const identity = embeddingIdentityOf(config);
    this.dropStaleProviderChoice(identity);
    return this.cachedOrBuilt(identity, await this.chosenConfig(identity, config)).binding;
  }

  /**
   * The config a binding of `identity` is built from: as parsed when a binding
   * already exists, no auto-detect is wired, or the provider is explicit;
   * otherwise the (single-flight, cached) auto-detect's decision. A failed
   * auto-detect is not remembered.
   */
  private async chosenConfig(identity: string, config: EmbeddingConfig): Promise<EmbeddingConfig> {
    const choose = this.deps.chooseEmbeddingProvider;
    if (this.byIdentity.has(identity) || !choose || !embeddingProviderChoiceIsOpen(config)) return config;
    const settled = this.settledProviderChoiceByIdentity.get(identity);
    if (settled) return settled.config;
    let inFlightChoice = this.providerChoiceByIdentity.get(identity);
    if (!inFlightChoice) {
      const choice = choose(config).then(
        (chosen) => {
          // A release while the probe ran supersedes it: only the current probe settles.
          if (this.providerChoiceByIdentity.get(identity) === choice) {
            this.settledProviderChoiceByIdentity.set(identity, { config: chosen, settledAt: this.now() });
          }
          return chosen;
        },
        (error: unknown) => {
          if (this.providerChoiceByIdentity.get(identity) === choice) this.providerChoiceByIdentity.delete(identity);
          throw error;
        },
      );
      inFlightChoice = choice;
      this.providerChoiceByIdentity.set(identity, inFlightChoice);
    }
    return inFlightChoice;
  }

  /**
   * An auto-detected choice of an endpoint that was reported down AFTER the
   * choice was made is dropped with its binding, so the next call probes
   * again. Only auto-detected choices live in the settled map — an explicit
   * provider is never re-probed — and a choice without an endpoint (a managed
   * pool, Ollama's default) has no verdict to go stale on.
   */
  private dropStaleProviderChoice(identity: string): void {
    const settled = this.settledProviderChoiceByIdentity.get(identity);
    const url = settled?.config.baseUrl;
    if (!settled || url === undefined) return;
    const downSince = this.deps.endpointDownSince?.(url);
    if (downSince === undefined || downSince < settled.settledAt) return;
    this.log(`[Embeddings] auto-detected endpoint ${url} was reported down — choosing the embedding provider again`);
    this.releaseIdentity(identity);
  }

  private cachedOrBuilt(identity: string, config: EmbeddingConfig): CachedCollectionEmbeddingBinding {
    const cached = this.byIdentity.get(identity);
    if (cached) return cached;
    const prepared = this.deps.buildBinding(config);
    const entry: CachedCollectionEmbeddingBinding = {
      binding: { ...prepared.binding, identityKey: identity },
      ready: prepared.ready,
      ...(prepared.release ? { release: prepared.release } : {}),
    };
    // A background failure (ingest path) must not surface as an unhandled
    // rejection; `forCollection` still observes it through `entry.ready`.
    prepared.ready.catch(() => undefined);
    this.byIdentity.set(identity, entry);
    return entry;
  }

  /**
   * Record the identity the collection now resolves to; the identity it
   * resolved to before is released when nothing else uses it — no other
   * collection, and it is not the ambient binding. Each stamp edit of a runtime
   * knob otherwise left one provider (and its failback timers) per old value.
   */
  private trackCollectionIdentity(collectionName: string, identity: string): void {
    const previous = this.identityByCollection.get(collectionName);
    this.identityByCollection.set(collectionName, identity);
    if (previous === undefined || previous === identity || previous === this.ambientIdentity) return;
    for (const used of this.identityByCollection.values()) if (used === previous) return;
    this.releaseIdentity(previous);
  }

  /** Forget a binding and the auto-detect that chose it. The ambient binding is never released. */
  private releaseIdentity(identity: string): void {
    if (identity === this.ambientIdentity) return;
    const cached = this.byIdentity.get(identity);
    this.byIdentity.delete(identity);
    this.settledProviderChoiceByIdentity.delete(identity);
    this.providerChoiceByIdentity.delete(identity);
    cached?.release?.();
  }

  /**
   * What the collection's registry entry says: the process default for no
   * entry or an entry that never recorded its model; otherwise the stamp's
   * config. A stamp that does not resolve or parse is NOT silent: it is
   * announced once per collection and reason and kept for the status surface,
   * then degrades to the process default (this runs behind every search, and
   * the model guard still refuses a collection the default model did not
   * build) — except when the stamp marks a managed pool, where the default
   * would be another route entirely, so the search fails instead.
   */
  private stampOfCollection(collectionName: string): CollectionEmbeddingStamp {
    const entry = this.deps.registry.get(collectionName);
    if (!entry?.embeddingModel) {
      this.stampFailureByCollection.delete(collectionName);
      return { kind: "processDefault" };
    }
    let env: Record<string, string> | undefined;
    try {
      env = this.deps.envForEntry(entry);
      const config = this.deps.parseEmbeddingConfig(env);
      this.stampFailureByCollection.delete(collectionName);
      return { kind: "stamp", config };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const managed = env?.LLAMA_SERVER_MANAGED === "true" || env?.LLAMA_SERVER_MANAGED === "1";
      const failure = new CollectionEmbeddingStampInvalidError(collectionName, reason, managed);
      this.stampFailureByCollection.set(collectionName, failure);
      const announcementKey = JSON.stringify([collectionName, reason]);
      if (!this.announcedStampFailures.has(announcementKey)) {
        this.announcedStampFailures.add(announcementKey);
        this.log(`[Embeddings] ${failure.message}`);
      }
      if (managed) throw failure;
      return { kind: "processDefault" };
    }
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private log(line: string): void {
    if (this.deps.log) this.deps.log(line);
    else process.stderr.write(`${line}\n`);
  }
}

/** Order-independent identity of a parsed embedding config. */
export function embeddingIdentityOf(config: EmbeddingConfig): string {
  return JSON.stringify(sortKeys(config));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => [k, sortKeys(v)]),
  );
}
