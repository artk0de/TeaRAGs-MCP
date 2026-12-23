// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

export interface EmbeddingResult {
  embedding: number[];
  dimensions: number;
}

export interface RateLimitConfig {
  maxRequestsPerMinute?: number;
  retryAttempts?: number;
  retryDelayMs?: number;
  /**
   * Bounded wall-clock budget (ms) to keep retrying a connection-level
   * "provider not reachable" failure while the host recovers, before aborting.
   * A remote embedding host under sustained load can flap (crash/restart →
   * briefly unreachable → recover when idle); waiting rather than aborting on
   * the first failure keeps a long index alive. 0 disables the wait (abort on
   * first connection failure — the backward-compatible default). Ollama-only.
   */
  unavailableRetryMaxWaitMs?: number;
  /** Base backoff (ms) between connection-recovery attempts; exponential, capped. Ollama-only. */
  unavailableRetryBaseDelayMs?: number;
  /**
   * Consecutive failed embed calls on the primary (transport error, timeout,
   * 5xx, malformed response — never a caller-side 4xx) after which the provider
   * fails over to its configured fallback endpoint, even while the primary
   * still passes its health probe. 0 disables. Ollama-only; default 3.
   */
  failoverConsecutiveFailures?: number;
  /**
   * Requested server-side model quantization for Ollama: `turbo` (most
   * aggressive), a concrete gguf level (`q4_K_M`, `q5_K_M`, `q8_0`), or
   * `off`. The provider provisions the quantized model copy over /api/create
   * and embeds against it; a server that cannot quantize warns and keeps the
   * unquantized model. Undefined at the class level (off) — the product
   * default lives in the config schema so directly-constructed instances
   * never touch the network for provisioning. Ollama-only.
   */
  ollamaQuantization?: string;
  /**
   * Pull the model over /api/pull at startup when /api/show reports it
   * missing (EMBEDDING_AUTO_PULL). Undefined at the class level (off) for the
   * same reason as `ollamaQuantization`; the product default (on) lives in
   * the config schema. Ollama-only.
   */
  ollamaAutoPull?: boolean;
}

/**
 * Per-call limits on one embed. The configured recovery wait
 * (`RateLimitConfig#unavailableRetryMaxWaitMs`) is sized for a long index run,
 * where a GPU host restarting must not kill the run; a caller that answers an
 * agent cannot sit that out, so it narrows the wait for its own call.
 */
export interface EmbeddingCallOptions {
  /**
   * Upper bound (ms) on this call's wait for an unreachable provider to come
   * back; the effective wait is the smaller of this and the configured budget.
   * 0 = one direct attempt (an endpoint that is actually back still answers),
   * then the provider's typed unavailable error. Absent = the configured budget.
   * Providers without a recovery wait ignore it.
   */
  maxRecoveryWaitMs?: number;
}

/**
 * Recovery wait of an embed on the READ path (search queries, the model guard's
 * canary on a search): none. A read answers an agent now or fails fast; a
 * search that can do without the dense leg (hybrid_search's BM25) still answers.
 */
export const READ_PATH_EMBEDDING_RECOVERY_WAIT_MS = 0;

/** The call's recovery budget: the smaller of the configured one and the call's own bound. */
export function effectiveRecoveryWaitMs(configuredMs: number, options?: EmbeddingCallOptions): number {
  const bound = options?.maxRecoveryWaitMs;
  return bound === undefined ? configuredMs : Math.max(0, Math.min(configuredMs, bound));
}

export interface EmbeddingProvider {
  embed: (text: string, options?: EmbeddingCallOptions) => Promise<EmbeddingResult>;
  embedBatch: (texts: string[], options?: EmbeddingCallOptions) => Promise<EmbeddingResult[]>;
  /**
   * The same provider for the query side of a search. `embed` / `embedBatch`
   * are the document side: indexed text, and everything compared as if it were
   * (the model guard's canary, a find_similar code block). Present only when a
   * query or document prefix is configured; read through `queryEmbeddingProvider`.
   */
  forQueries?: () => EmbeddingProvider;
  getDimensions: () => number;
  getModel: () => string;
  /**
   * The configured settings, besides the model, that change the document-side
   * vectors: pooling, document prefix, dimensions. Whoever keeps vectors keyed
   * by model adds it to the key. Absent when none is configured. Set by
   * `EmbeddingProviderFactory.create`.
   */
  vectorSettings?: string;
  /** Lightweight health check — returns true if provider is reachable. */
  checkHealth: () => Promise<boolean>;
  /** Provider identifier (e.g. "ollama", "onnx", "openai"). */
  getProviderName: () => string;
  /**
   * Currently-active base URL for remote providers. Reflects the runtime
   * failover state (Ollama: when usingFallback, returns the fallback URL).
   * Undefined for local providers (e.g. ONNX).
   */
  getBaseUrl?: () => string;
  /**
   * Configured PRIMARY base URL — what the operator wired up at startup.
   * Ignores runtime failover state. Used by display/persistence contexts
   * (prime CLI infraHealth, registry write, doctor) that want what was
   * CONFIGURED, not "which URL we happen to be using right now". Undefined
   * when nothing is configured — a managed pool's endpoints are never
   * configuration (bd tea-rags-mcp-lfs8e.16). Persistence reads it through
   * `configuredEmbeddingBaseUrl`.
   */
  getPrimaryBaseUrl?: () => string | undefined;
  /**
   * Configured fallback base URL (Ollama with EMBEDDING_FALLBACK_URL).
   * Returns undefined when none configured or N/A. Surfaced via
   * IndexStatus.infraHealth.embedding.fallbackUrl so the prime CLI digest
   * can show both endpoints — symmetric with QDRANT_URL tracking.
   */
  getFallbackBaseUrl?: () => string | undefined;
  /**
   * The endpoint identity the embedding throughput tuner keys a batch's
   * measurement and its stored optimum on (bd tea-rags-mcp-y1ynz). For a
   * provider that fans ONE batch out over a set of endpoints it is that whole
   * set — the batch shape is a property of the set, and a grown or shrunk set
   * must re-measure. `endpointUrl` names one member (a failure event's
   * endpoint) and resolves to the set it belongs to; omitted, the set serving
   * now. Absent on a provider that sends a batch to one endpoint, where the
   * caller keys on `getBaseUrl()` / the event's URL as is.
   */
  getThroughputTuneEndpointUrl?: (endpointUrl?: string) => string;
  /**
   * Live reachability probe of the configured fallback endpoint, independent of
   * runtime failover state. Returns undefined when no fallback is configured (or
   * the provider has no fallback concept). Surfaced via
   * IndexStatus.infraHealth.embedding.fallbackAvailable so the prime CLI digest
   * shows whether the backup endpoint is up — `checkHealth` only probes the
   * active endpoint and never touches the fallback while the primary is alive.
   */
  checkFallbackHealth?: () => Promise<boolean | undefined>;
  /**
   * Live reachability probe of the CONFIGURED primary endpoint, independent of
   * runtime failover state. Symmetric with `checkFallbackHealth`: `checkHealth`
   * probes whichever endpoint is currently active (the fallback once failover
   * flips), so under failover it can no longer report the primary's health.
   * This probe always targets the configured primary. Returns undefined when
   * the provider has no primary/active distinction (callers then fall back to
   * `checkHealth`). Surfaced via IndexStatus.infraHealth.embedding.primaryAvailable
   * so the prime CLI digest shows BOTH endpoints' health, not just the active one.
   */
  checkPrimaryHealth?: () => Promise<boolean | undefined>;
  /**
   * Why the configured primary endpoint read unavailable at the last probe
   * (a named errno cause, or a foreign process on the port). Undefined when it
   * is up or the provider keeps no reason. Surfaced via
   * IndexStatus.infraHealth.embedding.primaryUnavailableReason.
   */
  getPrimaryUnavailableReason?: () => string | undefined;
  /** Same for the configured fallback endpoint (`fallbackUnavailableReason`). */
  getFallbackUnavailableReason?: () => string | undefined;
  /** Resolve model capabilities (context length, dimensions) from provider API. */
  resolveModelInfo?: () => Promise<{ model: string; contextLength: number; dimensions: number } | undefined>;
  /**
   * Decide, once, which endpoint the embeds go to — a provider with failover
   * probes its primary here. Lazy: nothing decides at construction, so a
   * process that never embeds never pays the probe; the first embed, model-info
   * request or health check decides it. Idempotent. Absent on providers whose
   * endpoint is fixed.
   */
  resolveEndpoint?: () => Promise<void>;
  /**
   * Run `hook` once the endpoint is decided (at once if it already is). Lets the
   * composition root attach work that must follow the decision — model info —
   * without forcing it. Absent on providers whose endpoint is fixed.
   */
  whenEndpointResolved?: (hook: () => void) => void;
  /**
   * Watch the batches the SERVER fails on their size and the provider retries
   * in halves internally — invisible to the caller otherwise, because the call
   * still succeeds. While an observer is attached the provider keeps no
   * run-long batch ceiling of its own; the observer owns the working size.
   * Returns the detach. Absent on providers that never split a batch.
   */
  observeServerBatchFailures?: (observer: (event: EmbeddingServerBatchFailure) => void) => () => void;
  /**
   * Watch the requests an ENDPOINT failed — refused, timed out, a 5xx unrelated
   * to size, a malformed body — that the provider moves to another endpoint or
   * retries after its recovery wait. Invisible to the caller otherwise, because
   * the call still succeeds while any endpoint is left. Returns the detach.
   * Absent on providers that keep no endpoint-level failure handling.
   */
  observeEndpointFailures?: (observer: (event: EmbeddingEndpointFailure) => void) => () => void;
}

/** A native batch the embedding server failed on its SIZE (bd tea-rags-mcp-7ju66). */
export interface EmbeddingServerBatchFailure {
  /** Texts in the batch that failed. */
  failedSize: number;
  /** Size the provider retries the batch's slices at. */
  retrySize: number;
  /** Endpoint the batch went to. */
  endpointUrl?: string;
  /** What the server answered: an HTTP status with a body excerpt, or the socket error of a dropped connection. */
  cause?: string;
}

/** A request an embedding endpoint failed, as opposed to its size (see `EmbeddingServerBatchFailure`). */
export interface EmbeddingEndpointFailure {
  /** Endpoint the request went to. */
  endpointUrl: string;
  /** `refused` = the connection itself was refused; `transient` = any other endpoint-side failure. */
  kind: "refused" | "transient";
  /** What failed: an HTTP status with a body excerpt, an errno code, a timeout, a malformed response. */
  reason: string;
  /** How long the failed request ran on the wire, when known. */
  elapsedMs?: number;
}

export interface ProviderConfig {
  model?: string;
  dimensions?: number;
  rateLimitConfig?: RateLimitConfig;
  apiKey?: string;
  baseUrl?: string;
}

/**
 * The embedding base URL a registry entry records: what was CONFIGURED. A
 * provider exposing `getPrimaryBaseUrl` is authoritative — `undefined` there
 * means nothing is configured (a managed llama-server pool), never "use the
 * serving endpoint". `getBaseUrl` answers only for a provider without that
 * accessor (bd tea-rags-mcp-lfs8e.16).
 */
export function configuredEmbeddingBaseUrl(
  provider: Pick<EmbeddingProvider, "getBaseUrl" | "getPrimaryBaseUrl">,
): string | undefined {
  return provider.getPrimaryBaseUrl !== undefined ? provider.getPrimaryBaseUrl() : provider.getBaseUrl?.();
}

/**
 * The provider that embeds search queries. A model trained with separate query
 * and document prefixes needs the two sides told apart; every other provider
 * embeds both alike and is returned as is.
 */
export function queryEmbeddingProvider(embeddings: EmbeddingProvider): EmbeddingProvider {
  return embeddings.forQueries?.() ?? embeddings;
}
