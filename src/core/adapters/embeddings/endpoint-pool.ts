/**
 * Provider-agnostic health tracking for a set of embedding endpoints that serve
 * the same model.
 *
 * Endpoints come in two tiers: PEERS (the remote endpoints a provider spreads
 * load across) and FALLBACKS (served only while every peer has failed). An
 * endpoint fails immediately on a refused connection, or after
 * `failoverConsecutiveFailures` consecutive transient failures. Failed
 * endpoints are re-admitted by `probeFailed()`; the pool owns no timer — the
 * provider schedules the probe at `probeIntervalMs`.
 *
 * Each endpoint also carries an EWMA throughput in chars/s, which the batch
 * fan-out uses as its split weight.
 *
 * An endpoint the provider finds unfit to serve at all (e.g. it loaded another
 * model) is RETIRED: out of the active tier for the pool's lifetime, never
 * probed, never re-admitted, never counted as up by a health check.
 */

export type EmbeddingEndpointTier = "peer" | "fallback";

export interface EmbeddingEndpointState {
  url: string;
  tier: EmbeddingEndpointTier;
  healthy: boolean;
  consecutiveFailures: number;
  /** Why the last probe failed; set only while a probe is the thing that failed it. */
  probeFailureReason?: string;
  /** EWMA of measured throughput; undefined until the first timed success. */
  charsPerSecond?: number;
}

export interface EmbeddingEndpointPoolConfig {
  peers: string[];
  fallbacks: string[];
  /** Consecutive transient failures that fail an endpoint; 0 disables count-based failover. */
  failoverConsecutiveFailures: number;
  /** Minimum gap between two probes of the same failed endpoint. */
  probeIntervalMs: number;
  /** Health check for one endpoint (e.g. GET /health). A throw counts as a failed probe; its message is the reported reason. */
  probe: (url: string) => Promise<boolean>;
  now?: () => number;
  /** EWMA smoothing factor for throughput samples. Default 0.3. */
  ewmaAlpha?: number;
}

const DEFAULT_EWMA_ALPHA = 0.3;
const NO_EXCLUSIONS: ReadonlySet<string> = new Set();

interface TrackedEmbeddingEndpoint extends EmbeddingEndpointState {
  /** Timestamp of the last probe while failed; cleared when the endpoint fails anew. */
  lastProbeAt?: number;
  /** Set by `retire`; a retired endpoint never serves again. */
  retired?: boolean;
}

const BARE_PORT = /^:?(\d+)$/;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Split a comma-separated endpoint list: trim, drop empties, strip trailing "/".
 * Shorthand for several servers on one host: a bare port (`8082` or `:8082`)
 * reuses the scheme and host of the nearest preceding URL
 * (`http://box:8081,8082` → two endpoints); with no preceding URL it means
 * `http://localhost`. A `host:port` entry without a scheme gets `http://`.
 */
export function parseEmbeddingEndpointList(value: string | undefined): string[] {
  if (!value) return [];
  const endpoints: string[] = [];
  let base = "http://localhost";
  for (const raw of value.split(",")) {
    const entry = raw.trim().replace(/\/+$/, "");
    if (entry.length === 0) continue;
    const port = BARE_PORT.exec(entry);
    if (port) {
      endpoints.push(`${base}:${port[1]}`);
      continue;
    }
    const url = HAS_SCHEME.test(entry) ? entry : `http://${entry}`;
    endpoints.push(url);
    base = url.replace(/:\d+$/, "");
  }
  return endpoints;
}

export class EmbeddingEndpointPool {
  private readonly endpoints: TrackedEmbeddingEndpoint[];
  private peers: readonly string[];
  private readonly fallbacks: readonly string[];
  private readonly failoverConsecutiveFailures: number;
  private readonly probeIntervalMs: number;
  private readonly probe: (url: string) => Promise<boolean>;
  private readonly now: () => number;
  private readonly ewmaAlpha: number;
  private readonly tierProbesInFlight = new Map<string, Promise<boolean>>();

  constructor(config: EmbeddingEndpointPoolConfig) {
    this.peers = [...config.peers];
    this.fallbacks = [...config.fallbacks];
    this.failoverConsecutiveFailures = config.failoverConsecutiveFailures;
    this.probeIntervalMs = config.probeIntervalMs;
    this.probe = config.probe;
    this.now = config.now ?? Date.now;
    this.ewmaAlpha = config.ewmaAlpha ?? DEFAULT_EWMA_ALPHA;
    this.endpoints = [
      ...this.peers.map((url) => newEndpoint(url, "peer")),
      ...this.fallbacks.map((url) => newEndpoint(url, "fallback")),
    ];
  }

  /**
   * Healthy endpoints of the globally active tier: peers if any are healthy,
   * else fallbacks. `excluded` removes endpoints for this caller only; it never
   * changes the tier selected by the pool's global health state.
   */
  activeEndpoints(excluded: ReadonlySet<string> = NO_EXCLUSIONS): EmbeddingEndpointState[] {
    const tier = this.activeTier();
    if (!tier) return [];
    return this.endpoints.filter((e) => e.tier === tier && isServing(e) && !excluded.has(e.url)).map(toState);
  }

  /** Healthy fallbacks for an explicit in-call failover, without changing global tier selection. */
  activeFallbackEndpoints(excluded: ReadonlySet<string> = NO_EXCLUSIONS): EmbeddingEndpointState[] {
    return this.endpoints.filter((e) => e.tier === "fallback" && isServing(e) && !excluded.has(e.url)).map(toState);
  }

  /** Tier serving once `excluded` is set aside; undefined when no other endpoint is healthy. */
  activeTier(excluded: ReadonlySet<string> = NO_EXCLUSIONS): EmbeddingEndpointTier | undefined {
    const serves = (tier: EmbeddingEndpointTier) =>
      this.endpoints.some((e) => e.tier === tier && isServing(e) && !excluded.has(e.url));
    if (serves("peer")) return "peer";
    if (serves("fallback")) return "fallback";
    return undefined;
  }

  /** Take an endpoint out of service for the pool's lifetime. */
  retire(url: string): void {
    const endpoint = this.find(url);
    if (endpoint) endpoint.retired = true;
  }

  /**
   * Swap the peer tier for `urls` (a managed pool that was started or
   * restarted on other ports). The new peers start healthy with no history;
   * the fallback tier keeps its state.
   */
  replacePeers(urls: readonly string[]): void {
    this.peers = [...urls];
    const fallbacks = this.endpoints.filter((e) => e.tier === "fallback");
    this.endpoints.splice(0, this.endpoints.length, ...this.peers.map((url) => newEndpoint(url, "peer")), ...fallbacks);
  }

  /** First healthy active endpoint, else the first configured peer. */
  primaryUrl(): string {
    return this.activeEndpoints()[0]?.url ?? this.peers[0];
  }

  configuredPeersLabel(): string {
    return this.peers.join(",");
  }

  configuredFallbacksLabel(): string | undefined {
    return this.fallbacks.length > 0 ? this.fallbacks.join(",") : undefined;
  }

  /**
   * The configured tier `url` belongs to, as a label — or, without `url`, the
   * tier serving now (peers when nothing is healthy). An unknown URL is its own
   * label.
   */
  configuredTierLabel(url?: string): string {
    const tier = url === undefined ? (this.activeTier() ?? "peer") : this.find(url)?.tier;
    if (tier === undefined) return url ?? this.configuredPeersLabel();
    return tier === "peer" ? this.configuredPeersLabel() : this.fallbacks.join(",");
  }

  /** A success resets the failure counter and feeds the throughput EWMA. */
  recordSuccess(url: string, chars: number, durationMs: number): void {
    const endpoint = this.find(url);
    if (!endpoint) return;
    endpoint.consecutiveFailures = 0;
    if (durationMs <= 0) return;
    const sample = (chars * 1000) / durationMs;
    endpoint.charsPerSecond =
      endpoint.charsPerSecond === undefined
        ? sample
        : this.ewmaAlpha * sample + (1 - this.ewmaAlpha) * endpoint.charsPerSecond;
  }

  /** "refused" fails the endpoint immediately; "transient" counts toward the threshold. */
  recordEndpointFailure(url: string, kind: "refused" | "transient"): void {
    const endpoint = this.find(url);
    if (!endpoint || endpoint.retired) return;
    endpoint.consecutiveFailures += 1;
    const thresholdReached =
      this.failoverConsecutiveFailures > 0 && endpoint.consecutiveFailures >= this.failoverConsecutiveFailures;
    if (kind === "refused" || thresholdReached) this.markFailed(endpoint);
  }

  /**
   * Re-probe failed endpoints and re-admit those whose probe succeeds. An
   * endpoint probed less than `probeIntervalMs` ago is skipped, so the call is
   * safe from both the provider's timer and an opportunistic caller.
   */
  async probeFailed(): Promise<void> {
    const now = this.now();
    const due = this.endpoints.filter(
      (e) => !e.healthy && !e.retired && (e.lastProbeAt === undefined || now - e.lastProbeAt >= this.probeIntervalMs),
    );
    await Promise.all(
      due.map(async (endpoint) => {
        endpoint.lastProbeAt = now;
        if (await this.safeProbe(endpoint)) this.markHealthy(endpoint);
      }),
    );
  }

  /**
   * Probe every peer, update its health; true when at least one peer is up.
   * A peer in `cachedDownReasons` (url → probe-failure reason) is not probed:
   * it is marked failed with that reason (bd sm1ow).
   */
  async checkPeersHealth(cachedDownReasons?: ReadonlyMap<string, string>): Promise<boolean> {
    return this.checkTierHealth("peer", cachedDownReasons);
  }

  /** Probe every fallback, update its health; undefined when none is configured. `cachedDownReasons` as for peers. */
  async checkFallbacksHealth(cachedDownReasons?: ReadonlyMap<string, string>): Promise<boolean | undefined> {
    if (this.fallbacks.length === 0) return undefined;
    return this.checkTierHealth("fallback", cachedDownReasons);
  }

  snapshot(): EmbeddingEndpointState[] {
    return this.endpoints.map(toState);
  }

  /**
   * One probe round per tier at a time: a status read checks the active tier and
   * each configured tier side by side, and a round against an unreachable host
   * waits out the probe timeout — concurrent askers share it (bd o4p5l).
   */
  private async checkTierHealth(
    tier: EmbeddingEndpointTier,
    cachedDownReasons: ReadonlyMap<string, string> = new Map(),
  ): Promise<boolean> {
    // A round that reads cached verdicts never answers a caller that asked for a real probe.
    const key = cachedDownReasons.size > 0 ? `${tier}:cached` : tier;
    const inFlight = this.tierProbesInFlight.get(key);
    if (inFlight) return inFlight;
    const round = this.probeTier(tier, cachedDownReasons).finally(() => this.tierProbesInFlight.delete(key));
    this.tierProbesInFlight.set(key, round);
    return round;
  }

  private async probeTier(
    tier: EmbeddingEndpointTier,
    cachedDownReasons: ReadonlyMap<string, string>,
  ): Promise<boolean> {
    const members = this.endpoints.filter((e) => e.tier === tier && !e.retired);
    const results = await Promise.all(
      members.map(async (endpoint) => {
        const cachedReason = cachedDownReasons.get(endpoint.url);
        if (cachedReason !== undefined) {
          endpoint.probeFailureReason = cachedReason;
          this.markFailed(endpoint);
          return false;
        }
        const ok = await this.safeProbe(endpoint);
        if (ok) this.markHealthy(endpoint);
        else this.markFailed(endpoint);
        return ok;
      }),
    );
    return results.some(Boolean);
  }

  private async safeProbe(endpoint: TrackedEmbeddingEndpoint): Promise<boolean> {
    try {
      const ok = await this.probe(endpoint.url);
      endpoint.probeFailureReason = undefined;
      return ok;
    } catch (error) {
      endpoint.probeFailureReason = error instanceof Error ? error.message : String(error);
      return false;
    }
  }

  /** Probe-failure reasons of the unhealthy members of one tier; `url: reason` once the tier has several members. */
  unavailableReason(tier: EmbeddingEndpointTier): string | undefined {
    const members = this.endpoints.filter((e) => e.tier === tier);
    const reasons = members
      .filter((e) => !e.healthy && e.probeFailureReason !== undefined)
      .map((e) => (members.length > 1 ? `${e.url}: ${e.probeFailureReason}` : e.probeFailureReason));
    return reasons.length > 0 ? reasons.join("; ") : undefined;
  }

  private markFailed(endpoint: TrackedEmbeddingEndpoint): void {
    if (endpoint.healthy) endpoint.lastProbeAt = undefined;
    endpoint.healthy = false;
  }

  /**
   * A passing probe proves the endpoint is LIVE, not that it serves: a
   * re-admitted endpoint starts with a clean failure count, but one that never
   * left service keeps the count its requests earned (bd hgghf).
   */
  private markHealthy(endpoint: TrackedEmbeddingEndpoint): void {
    if (!endpoint.healthy) endpoint.consecutiveFailures = 0;
    endpoint.healthy = true;
    endpoint.lastProbeAt = undefined;
  }

  private find(url: string): TrackedEmbeddingEndpoint | undefined {
    return this.endpoints.find((e) => e.url === url);
  }
}

function isServing(endpoint: TrackedEmbeddingEndpoint): boolean {
  return endpoint.healthy && endpoint.retired !== true;
}

function newEndpoint(url: string, tier: EmbeddingEndpointTier): TrackedEmbeddingEndpoint {
  return { url, tier, healthy: true, consecutiveFailures: 0 };
}

function toState(endpoint: TrackedEmbeddingEndpoint): EmbeddingEndpointState {
  const state: EmbeddingEndpointState = {
    url: endpoint.url,
    tier: endpoint.tier,
    healthy: endpoint.healthy,
    consecutiveFailures: endpoint.consecutiveFailures,
  };
  if (endpoint.probeFailureReason !== undefined) state.probeFailureReason = endpoint.probeFailureReason;
  if (endpoint.charsPerSecond !== undefined) state.charsPerSecond = endpoint.charsPerSecond;
  return state;
}
