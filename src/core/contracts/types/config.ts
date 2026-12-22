export interface EmbeddingTuneConfig {
  batchSize: number;
  minBatchSize?: number;
  batchTimeoutMs: number;
  maxRequestsPerMinute?: number;
  retryAttempts: number;
  retryDelayMs: number;
  /** Attempts for the pre-indexing embedding health probe (resilient against event-loop starvation). */
  healthCheckRetryAttempts: number;
  /** Pause between health-probe attempts (ms) — yields the event loop. */
  healthCheckRetryDelayMs: number;
  /**
   * Bounded wall-clock budget (ms) to keep retrying a connection-level
   * "provider not reachable" failure while the host recovers, before aborting
   * the index. A remote embedding host under sustained load can flap; waiting
   * rather than aborting on the first failure keeps a long index alive.
   */
  unavailableRetryMaxWaitMs: number;
  /** Base backoff (ms) between connection-recovery attempts; exponential, capped. */
  unavailableRetryBaseDelayMs: number;
  /**
   * Consecutive failed embed calls on the Ollama primary after which the
   * provider fails over to the configured fallback URL while the primary still
   * passes its health probe. 0 disables.
   */
  failoverConsecutiveFailures: number;
  /**
   * EMBEDDING_TUNE_STATIC: pin the configured batch size and concurrency for
   * the whole run instead of letting the ingest throughput tuner adapt them.
   */
  static: boolean;
}

/** The embedding backends tea-rags can talk to. */
export type EmbeddingProviderType = "openai" | "cohere" | "voyage" | "ollama" | "onnx" | "llama-server";

/** How token vectors become one vector. */
export type EmbeddingPooling = "mean" | "cls";

export interface EmbeddingConfig {
  /**
   * EMBEDDING_PROVIDER. Undefined when the operator left it unset: the
   * provider auto-detect (`resolveEmbeddingProviderChoice`) decides, and
   * readers that need a concrete backend before that use
   * `effectiveEmbeddingProvider`.
   */
  provider?: EmbeddingProviderType;
  model?: string;
  dimensions?: number;
  device: string;
  /** EMBEDDING_POOLING: for a model whose catalog entry states no pooling. Read by the ONNX provider. */
  pooling?: EmbeddingPooling;
  /** EMBEDDING_QUERY_PREFIX: put before a search query ahead of embedding. */
  queryPrefix?: string;
  /** EMBEDDING_DOCUMENT_PREFIX: put before an indexed text ahead of embedding. */
  documentPrefix?: string;
  baseUrl?: string;
  fallbackBaseUrl?: string;
  ollamaLegacyApi: boolean;
  ollamaNumGpu: number;
  /** Requested server-side model quantization: `turbo` | `q4_K_M` | `q5_K_M` | `q8_0` | `off`. Ollama-only. */
  ollamaQuantization: string;
  /** EMBEDDING_AUTO_PULL: pull a model the Ollama server lacks at startup. Ollama-only. */
  autoPull: boolean;
  openaiApiKey?: string;
  cohereApiKey?: string;
  voyageApiKey?: string;
  /** EMBEDDING_API_KEY: sent as `Authorization: Bearer <key>` to every endpoint. llama-server-only (`--api-key`). */
  apiKey?: string;
  /**
   * tea-rags starts and owns the llama-server pool instead of talking to an
   * operator-run server. Set by the provider auto-detect, or by the explicit
   * LLAMA_SERVER_MANAGED marker, which closes the choice (bd tea-rags-mcp-t1f10).
   */
  llamaServerManaged?: boolean;
  /** LLAMA_SERVER_INSTANCES: managed pool size — `auto` or an integer ≥ 2. */
  llamaServerInstances?: number | "auto";
  /** LLAMA_SERVER_IDLE_SECONDS: idle seconds before a managed instance sleeps; -1 disables. */
  llamaServerIdleSeconds?: number;
  tune: EmbeddingTuneConfig;
}

/**
 * The code defaults the owning domains apply to config values bootstrap passes
 * through raw — `undefined` when the env leaves them unset (bd
 * tea-rags-mcp-umixb). Built by the core composition root
 * (`resolveDomainEnvCodeDefaults`) and injected wherever bootstrap has to STATE
 * a default it does not own: the registry env snapshot materializes the
 * effective value of every key it holds.
 */
export interface DomainEnvCodeDefaults {
  /** `INGEST_TUNE_CHUNKER_POOL_SIZE` — owned by the ingest pipeline. */
  chunkerPoolSize: number;
  /** `INGEST_TUNE_ENRICHMENT_FILES_PER_THREAD` — owned by the ingest pipeline. */
  enrichmentFilesPerThread: number;
  /** `TRAJECTORY_GIT_BLAME_POOL_SIZE` — owned by the git trajectory. */
  blamePoolSize: number;
}

export interface TrajectoryGitConfig {
  enabled: boolean;
  logMaxAgeMonths: number;
  logTimeoutMs: number;
  chunkConcurrency: number;
  chunkMaxAgeMonths: number;
  chunkTimeoutMs: number;
  chunkMaxFileLines: number;
  /**
   * FILE-phase off-main-thread blame worker-pool size (bd tea-rags-mcp-dog1v).
   * Unset = the git provider applies its own `defaultBlamePoolSize` (bd
   * tea-rags-mcp-umixb).
   */
  blamePoolSize?: number;
  /**
   * The instant every git window and age is measured from: "now" = the wall
   * clock, "head" = the HEAD commit's committer time, resolved once per run
   * (TRAJECTORY_GIT_ANCHOR, bd tea-rags-mcp-i6tkc).
   */
  anchor: "now" | "head";
}

/**
 * VCS history-access adapter selection (GIT_ADAPTER env var).
 * Literal union kept inline — contracts/ imports nothing from core/;
 * `GitAdapterKind` in adapters/vcs stays assignable via structural typing.
 */
export interface VcsConfig {
  /** "git" = CLI subprocess adapter (default), "es-git" = in-process libgit2. */
  adapter: "git" | "es-git";
}

export interface QdrantTuneConfig {
  upsertBatchSize: number;
  upsertFlushIntervalMs: number;
  upsertOrdering: "weak" | "medium" | "strong";
  deleteBatchSize: number;
  deleteConcurrency: number;
  deleteFlushTimeoutMs: number;
  /**
   * Total budget (ms) for the enrichment payload-write barrier
   * (`QDRANT_TUNE_WRITE_BARRIER_BUDGET_MS`); default
   * `DEFAULT_PAYLOAD_WRITE_BARRIER_BUDGET_MS` in `contracts/constants.ts`,
   * which also applies when absent.
   */
  writeBarrierBudgetMs?: number;
  quantizationScalar: boolean;
  /** Enable Qdrant 1.18 TurboQuant 8x dense quantization (default true). */
  turboQuant: boolean;
  /** Reject memory-consuming writes above N% resident RAM (1-100). Unset = off. */
  maxResidentMemoryPercent?: number;
  /** Cap batch-search query size. Unset = no cap. */
  searchMaxBatchsize?: number;
  /** Force the embedded daemon to keep storage on disk to minimize RAM (default false). */
  lowMemory: boolean;
}
