import { effectiveEmbeddingProvider } from "../../core/contracts/embedding-provider.js";
import { ConfigValueInvalidError, ConfigValueMissingError } from "../../core/primitives/errors/index.js";
import {
  codegraphSchema,
  coreSchema,
  embeddingSchema,
  fileClassificationSchema,
  ingestSchema,
  qdrantTuneSchema,
  trajectoryGitSchema,
  vcsSchema,
  type CodegraphConfig,
  type CoreConfig,
  type EmbeddingConfig,
  type FileClassificationConfig,
  type IngestConfig,
  type QdrantTuneConfig,
  type TrajectoryGitConfig,
  type VcsConfig,
} from "./schemas.js";
import {
  createEnvReader,
  describeDeprecation,
  type DeprecationNotice,
  type EnvReader,
  type EnvSource,
} from "./utils.js";

/**
 * Env vars a release removed outright. Setting one changes nothing; it is
 * reported once through the deprecation notices, without a replacement.
 *
 * The squash-aware session pair went in a BREAKING release: a future-bug-fix
 * backtest on two corpora showed no consistent gain, files carry 1.02–1.17
 * commits per session, and session-unit percentiles were not comparable across
 * indexes. An index built with it on reports env drift instead
 * (`TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS` in `REGISTRY_ENV_GROUPS`).
 */
const REMOVED_ENV_VARS = ["TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS", "TRAJECTORY_GIT_SESSION_GAP_MINUTES"] as const;

function validateSchema<T>(
  schema: {
    safeParse: (
      input: unknown,
    ) => { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
  },
  input: unknown,
  section: string,
): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const { issues } = result.error;
    const summary = issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    // Name the FIRST failing field and the value the env gave it — the section
    // alone ("embedding") left the operator guessing which knob is wrong (bd
    // tea-rags-mcp-ov19c). Every issue stays listed in the hint.
    const [first] = issues;
    const field = first && first.path.length > 0 ? `${section}.${first.path.join(".")}` : section;
    throw new ConfigValueInvalidError(field, renderConfigInputValue(first?.path ?? [], input), summary);
  }
  return result.data;
}

/** The raw env-sourced value at `path` of a section's input, as text; "invalid" when it is not a scalar. */
function renderConfigInputValue(path: readonly PropertyKey[], input: unknown): string {
  let value: unknown = input;
  for (const key of path) {
    if (typeof value !== "object" || value === null) return "invalid";
    value = (value as Record<PropertyKey, unknown>)[key];
  }
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "invalid";
}

/**
 * LLAMA_SERVER_MANAGED closes the provider choice on a managed llama-server
 * pool (bd tea-rags-mcp-t1f10): the provider becomes llama-server and every
 * configured endpoint goes, so no auto-detect probe and no inherited external
 * URL can route the texts elsewhere. Beside another explicit provider the
 * marker contradicts the config and is refused.
 */
function closeOnLlamaServerManagedMarker(config: EmbeddingConfig): void {
  if (config.llamaServerManaged !== true) return;
  if (config.provider !== undefined && config.provider !== "llama-server") {
    throw new ConfigValueInvalidError(
      "embedding",
      "invalid",
      `llamaServerManaged: LLAMA_SERVER_MANAGED marks a managed llama-server pool, but EMBEDDING_PROVIDER is "${config.provider}"`,
    );
  }
  config.provider = "llama-server";
  delete config.baseUrl;
  delete config.fallbackBaseUrl;
}

function validateApiKey(embedding: EmbeddingConfig): void {
  const provider = effectiveEmbeddingProvider(embedding);
  // EMBEDDING_API_KEY is optional for llama-server: a loopback server needs none.
  if (provider === "ollama" || provider === "onnx" || provider === "llama-server") return;

  const keyMap: Record<string, keyof EmbeddingConfig> = {
    openai: "openaiApiKey",
    cohere: "cohereApiKey",
    voyage: "voyageApiKey",
  };
  const envMap: Record<string, string> = {
    openai: "OPENAI_API_KEY",
    cohere: "COHERE_API_KEY",
    voyage: "VOYAGE_API_KEY",
  };
  const keyField = keyMap[provider];
  if (keyField && !embedding[keyField]) {
    throw new ConfigValueMissingError(keyField, envMap[provider]);
  }
}

const PROVIDER_BATCH_DEFAULTS: Record<string, number> = {
  onnx: 32,
  ollama: 1024,
  openai: 2048,
  cohere: 96,
  voyage: 128,
  // One batch fans out across every GPU endpoint and its -np slots: 256 over
  // two GPUs at -np 4 is 8 parallel requests of ~32 texts. The throughput
  // tuner moves it from there.
  "llama-server": 256,
};

function buildEnvInputs(env: EnvReader) {
  const userSetBatchSize = env("EMBEDDING_TUNE_BATCH_SIZE", "EMBEDDING_BATCH_SIZE", "CODE_BATCH_SIZE");

  const core = {
    debug: env("DEBUG"),
    qdrantUrl: env("QDRANT_URL"),
    qdrantApiKey: env("QDRANT_API_KEY"),
    transportMode: env("SERVER_TRANSPORT", "TRANSPORT_MODE") ?? "stdio",
    httpPort: env("SERVER_HTTP_PORT", "HTTP_PORT"),
    requestTimeoutMs: env("SERVER_HTTP_TIMEOUT_MS", "HTTP_REQUEST_TIMEOUT_MS"),
    promptsConfigFile: env("SERVER_PROMPTS_FILE", "PROMPTS_CONFIG_FILE"),
    serverInstructions: env("MCP_SERVER_INSTRUCTIONS"),
    experimentalLocateEnable: env("EXPERIMENTAL_LOCATE_ENABLE"),
  };

  const embeddingTune = {
    batchSize: userSetBatchSize,
    minBatchSize: env("EMBEDDING_TUNE_MIN_BATCH_SIZE", "MIN_BATCH_SIZE"),
    batchTimeoutMs: env("EMBEDDING_TUNE_BATCH_TIMEOUT_MS", "BATCH_FORMATION_TIMEOUT_MS"),
    maxRequestsPerMinute: env("EMBEDDING_TUNE_MAX_REQUESTS_PER_MINUTE", "EMBEDDING_MAX_REQUESTS_PER_MINUTE"),
    retryAttempts: env("EMBEDDING_TUNE_RETRY_ATTEMPTS", "EMBEDDING_RETRY_ATTEMPTS"),
    retryDelayMs: env("EMBEDDING_TUNE_RETRY_DELAY_MS", "EMBEDDING_RETRY_DELAY"),
    healthCheckRetryAttempts: env(
      "EMBEDDING_TUNE_HEALTH_CHECK_RETRY_ATTEMPTS",
      "EMBEDDING_HEALTH_CHECK_RETRY_ATTEMPTS",
    ),
    healthCheckRetryDelayMs: env("EMBEDDING_TUNE_HEALTH_CHECK_RETRY_DELAY_MS", "EMBEDDING_HEALTH_CHECK_RETRY_DELAY_MS"),
    unavailableRetryMaxWaitMs: env(
      "EMBEDDING_TUNE_UNAVAILABLE_RETRY_MAX_WAIT_MS",
      "EMBEDDING_UNAVAILABLE_RETRY_MAX_WAIT_MS",
    ),
    unavailableRetryBaseDelayMs: env(
      "EMBEDDING_TUNE_UNAVAILABLE_RETRY_BASE_DELAY_MS",
      "EMBEDDING_UNAVAILABLE_RETRY_BASE_DELAY_MS",
    ),
    failoverConsecutiveFailures: env("EMBEDDING_TUNE_FAILOVER_CONSECUTIVE_FAILURES"),
    static: env("EMBEDDING_TUNE_STATIC"),
  };

  const embedding = {
    provider: env("EMBEDDING_PROVIDER"),
    model: env("EMBEDDING_MODEL"),
    dimensions: env("EMBEDDING_DIMENSIONS"),
    device: env("EMBEDDING_DEVICE"),
    pooling: env("EMBEDDING_POOLING"),
    queryPrefix: env("EMBEDDING_QUERY_PREFIX"),
    documentPrefix: env("EMBEDDING_DOCUMENT_PREFIX"),
    baseUrl: env("EMBEDDING_BASE_URL", "OLLAMA_URL"),
    fallbackBaseUrl: env("EMBEDDING_FALLBACK_URL", "OLLAMA_FALLBACK_URL"),
    ollamaLegacyApi: env("OLLAMA_LEGACY_API"),
    ollamaNumGpu: env("OLLAMA_NUM_GPU"),
    ollamaQuantization: env("OLLAMA_QUANTIZATION", "EMBEDDING_OLLAMA_QUANTIZATION"),
    autoPull: env("EMBEDDING_AUTO_PULL"),
    openaiApiKey: env("OPENAI_API_KEY"),
    cohereApiKey: env("COHERE_API_KEY"),
    voyageApiKey: env("VOYAGE_API_KEY"),
    apiKey: env("EMBEDDING_API_KEY"),
    llamaServerManaged: env("LLAMA_SERVER_MANAGED"),
    llamaServerInstances: env("LLAMA_SERVER_INSTANCES"),
    llamaServerIdleSeconds: env("LLAMA_SERVER_IDLE_SECONDS"),
    tune: embeddingTune,
  };

  const ingestTune = {
    pipelineConcurrency: env("INGEST_PIPELINE_CONCURRENCY", "EMBEDDING_TUNE_CONCURRENCY", "EMBEDDING_CONCURRENCY"),
    chunkerPoolSize: env("INGEST_TUNE_CHUNKER_POOL_SIZE", "CHUNKER_POOL_SIZE"),
    fileConcurrency: env("INGEST_TUNE_FILE_CONCURRENCY", "FILE_PROCESSING_CONCURRENCY"),
    ioConcurrency: env("INGEST_TUNE_IO_CONCURRENCY", "MAX_IO_CONCURRENCY"),
    enrichmentPoolSize: env("INGEST_TUNE_ENRICHMENT_POOL_SIZE", "ENRICHMENT_POOL_SIZE"),
    enrichmentFilesPerThread: env("INGEST_TUNE_ENRICHMENT_FILES_PER_THREAD"),
  };

  const ingest = {
    chunkSize: env("INGEST_CHUNK_SIZE", "CODE_CHUNK_SIZE"),
    chunkOverlap: env("INGEST_CHUNK_OVERLAP", "CODE_CHUNK_OVERLAP"),
    enableAST: env("INGEST_ENABLE_AST", "CODE_ENABLE_AST"),
    enableHybrid: env("INGEST_ENABLE_HYBRID", "CODE_ENABLE_HYBRID"),
    testPaths: env("CODE_TEST_PATHS"),
    tune: ingestTune,
  };

  const trajectoryGit = {
    enabled: env("TRAJECTORY_GIT_ENABLED", "CODE_ENABLE_GIT_METADATA"),
    logMaxAgeMonths: env("TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS", "GIT_LOG_MAX_AGE_MONTHS"),
    logTimeoutMs: env("TRAJECTORY_GIT_LOG_TIMEOUT_MS", "GIT_LOG_TIMEOUT_MS"),
    chunkConcurrency: env("TRAJECTORY_GIT_CHUNK_CONCURRENCY", "GIT_CHUNK_CONCURRENCY"),
    blamePoolSize: env("TRAJECTORY_GIT_BLAME_POOL_SIZE"),
    chunkMaxAgeMonths: env("TRAJECTORY_GIT_CHUNK_MAX_AGE_MONTHS", "GIT_CHUNK_MAX_AGE_MONTHS"),
    chunkTimeoutMs: env("TRAJECTORY_GIT_CHUNK_TIMEOUT_MS", "GIT_CHUNK_TIMEOUT_MS"),
    chunkMaxFileLines: env("TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES", "GIT_CHUNK_MAX_FILE_LINES"),
    anchor: env("TRAJECTORY_GIT_ANCHOR"),
  };

  const vcs = {
    adapter: env("GIT_ADAPTER"),
  };

  const codegraph = {
    enabled: env("CODEGRAPH_ENABLED"),
    dbPath: env("CODEGRAPH_DB_PATH"),
    dbMemoryLimit: env("CODEGRAPH_DB_MEMORY_LIMIT"),
    dbMemoryLimitMax: env("CODEGRAPH_DB_MEMORY_LIMIT_MAX"),
    dbThreads: env("CODEGRAPH_DB_THREADS"),
    customExcludePatterns: env("CODEGRAPH_CUSTOM_EXCLUDE"),
    ambiguousResolveMode: env("CODEGRAPH_AMBIGUOUS_RESOLVE_MODE"),
    rustDriver: {
      enabled: env("CODEGRAPH_RUST_DRIVER"),
      path: env("CODEGRAPH_RUST_DRIVER_PATH"),
      jobs: env("CODEGRAPH_RUST_DRIVER_JOBS"),
      timeoutSec: env("CODEGRAPH_RUST_DRIVER_TIMEOUT_SEC"),
      maxRssMb: env("CODEGRAPH_RUST_DRIVER_MAX_RSS_MB"),
    },
    residual: {
      kevUrls: env("CODEGRAPH_RESIDUAL_KEV_URL"),
      kevThreshold: env("CODEGRAPH_RESIDUAL_KEV_THRESHOLD"),
      concurrency: env("CODEGRAPH_RESIDUAL_CONCURRENCY"),
      requestTimeoutSec: env("CODEGRAPH_RESIDUAL_REQUEST_TIMEOUT_SEC"),
      maxQuestionsPerRequest: env("CODEGRAPH_RESIDUAL_MAX_QUESTIONS_PER_REQUEST"),
      maxCriteriaPerRequest: env("CODEGRAPH_RESIDUAL_MAX_CRITERIA_PER_REQUEST"),
      menuLimit: env("CODEGRAPH_RESIDUAL_MENU_LIMIT"),
      minMenu: env("CODEGRAPH_RESIDUAL_MIN_MENU"),
      noneThreshold: env("CODEGRAPH_RESIDUAL_NONE_THRESHOLD"),
      tournamentFloor: env("CODEGRAPH_RESIDUAL_TOURNAMENT_FLOOR"),
      tournamentBudget: env("CODEGRAPH_RESIDUAL_TOURNAMENT_BUDGET"),
      fanoutFloor: env("CODEGRAPH_RESIDUAL_FANOUT_FLOOR"),
      confirmStage: env("CODEGRAPH_RESIDUAL_CONFIRM_STAGE"),
      originContext: env("CODEGRAPH_RESIDUAL_ORIGIN_CONTEXT"),
      autoCalibrate: env("CODEGRAPH_RESIDUAL_AUTO_CALIBRATE"),
      namePriorAcceptThreshold: env("CODEGRAPH_RESIDUAL_NAME_PRIOR_ACCEPT_THRESHOLD"),
      retentionDays: env("CODEGRAPH_RESIDUAL_VERDICT_RETENTION_DAYS"),
      kevSessionUrl: env("CODEGRAPH_RESIDUAL_KEV_SESSION_URL"),
      kevSessionToken: env("CODEGRAPH_RESIDUAL_KEV_SESSION_TOKEN"),
    },
  };

  const qdrantTune = {
    upsertBatchSize: env("QDRANT_TUNE_UPSERT_BATCH_SIZE", "QDRANT_UPSERT_BATCH_SIZE", "CODE_BATCH_SIZE"),
    upsertFlushIntervalMs: env("QDRANT_TUNE_UPSERT_FLUSH_INTERVAL_MS", "QDRANT_FLUSH_INTERVAL_MS"),
    upsertOrdering: env("QDRANT_TUNE_UPSERT_ORDERING", "QDRANT_BATCH_ORDERING") ?? "weak",
    deleteBatchSize: env("QDRANT_TUNE_DELETE_BATCH_SIZE", "QDRANT_DELETE_BATCH_SIZE", "DELETE_BATCH_SIZE"),
    deleteConcurrency: env("QDRANT_TUNE_DELETE_CONCURRENCY", "QDRANT_DELETE_CONCURRENCY", "DELETE_CONCURRENCY"),
    deleteFlushTimeoutMs: env("QDRANT_TUNE_DELETE_FLUSH_TIMEOUT_MS", "DELETE_FLUSH_TIMEOUT_MS"),
    writeBarrierBudgetMs: env("QDRANT_TUNE_WRITE_BARRIER_BUDGET_MS"),
    quantizationScalar: env("QDRANT_QUANTIZATION_SCALAR"),
    turboQuant: env("QDRANT_TURBO_QUANT"),
    maxResidentMemoryPercent: env("QDRANT_MAX_RESIDENT_MEMORY_PERCENT"),
    searchMaxBatchsize: env("QDRANT_SEARCH_MAX_BATCHSIZE"),
    lowMemory: env("QDRANT_LOW_MEMORY"),
  };

  const userSetChunkSize = ingest.chunkSize;
  const userSetDeleteBatchSize = qdrantTune.deleteBatchSize;
  const userSetDeleteConcurrency = qdrantTune.deleteConcurrency;
  const userSetPipelineConcurrency = ingestTune.pipelineConcurrency;

  return {
    core,
    embedding,
    ingest,
    trajectoryGit,
    vcs,
    codegraph,
    qdrantTune,
    userSetBatchSize,
    userSetChunkSize,
    userSetDeleteBatchSize,
    userSetDeleteConcurrency,
    userSetPipelineConcurrency,
  };
}

/**
 * Parse the full config from `source` (the process env by default). An explicit
 * source is what lets the long-lived MCP server derive a request-scoped config
 * from a project's registry env without touching process.env.
 */
export function parseAppConfigZod(source: EnvSource = process.env): {
  core: CoreConfig;
  embedding: EmbeddingConfig;
  ingest: IngestConfig;
  trajectoryGit: TrajectoryGitConfig;
  vcs: VcsConfig;
  codegraph: CodegraphConfig;
  qdrantTune: QdrantTuneConfig;
  fileClassification: FileClassificationConfig;
  deprecations: DeprecationNotice[];
  flags: {
    userSetBatchSize: boolean;
    userSetChunkSize: boolean;
    userSetDeleteBatchSize: boolean;
    userSetDeleteConcurrency: boolean;
    /**
     * INGEST_PIPELINE_CONCURRENCY set under any spelling — even to 1. Unset,
     * the value stays 1 for every consumer except the embedding throughput
     * tuner's concurrency climb, whose ceiling becomes
     * IMPLICIT_EMBEDDING_CONCURRENCY_CEILING.
     */
    userSetPipelineConcurrency: boolean;
    /**
     * Canonical names of the env families `source` set explicitly, under any
     * spelling — what an index run may pin into its registry entry
     * (`buildPinnedRegistryEnvSnapshot`, bd tea-rags-mcp-h4l6k).
     */
    explicitEnvKeys: readonly string[];
  };
} {
  const deprecations: DeprecationNotice[] = [];
  // Read from `source` directly, not through the recording reader: an ignored
  // variable is no operator decision and must not reach `explicitEnvKeys`.
  for (const removed of REMOVED_ENV_VARS) {
    const value = source[removed];
    if (value !== undefined && value !== "") deprecations.push({ oldName: removed });
  }
  const read = createEnvReader(deprecations, source);
  const explicitEnvKeys = new Set<string>();
  const inputs = buildEnvInputs((newName, ...oldNames) => {
    const value = read(newName, ...oldNames);
    if (value !== undefined) explicitEnvKeys.add(newName);
    return value;
  });

  const core = validateSchema(coreSchema, inputs.core, "core");
  const embedding = validateSchema(embeddingSchema, inputs.embedding, "embedding");
  const ingest = validateSchema(ingestSchema, inputs.ingest, "ingest");
  const trajectoryGit = validateSchema(trajectoryGitSchema, inputs.trajectoryGit, "trajectoryGit");
  const vcs = validateSchema(vcsSchema, inputs.vcs, "vcs");
  const codegraph = validateSchema(codegraphSchema, inputs.codegraph, "codegraph");
  const qdrantTune = validateSchema(qdrantTuneSchema, inputs.qdrantTune, "qdrantTune");
  // Read from `source` directly, not through the recording reader: these knobs
  // are process-owned and must not reach `explicitEnvKeys` (registry pinning).
  const fileClassification = validateSchema(
    fileClassificationSchema,
    {
      userGeneratedPatterns: source.TEA_RAGS_GENERATED_PATTERNS,
      minifiedLineLength: source.TEA_RAGS_MINIFIED_LINE_THRESHOLD,
    },
    "fileClassification",
  );

  closeOnLlamaServerManagedMarker(embedding);
  validateApiKey(embedding);

  if (!inputs.userSetBatchSize) {
    embedding.tune.batchSize = PROVIDER_BATCH_DEFAULTS[effectiveEmbeddingProvider(embedding)] ?? 1024;
  }

  return {
    core,
    embedding,
    ingest,
    trajectoryGit,
    vcs,
    codegraph,
    qdrantTune,
    fileClassification,
    deprecations,
    flags: {
      userSetBatchSize: !!inputs.userSetBatchSize,
      userSetChunkSize: !!inputs.userSetChunkSize,
      userSetDeleteBatchSize: !!inputs.userSetDeleteBatchSize,
      userSetDeleteConcurrency: !!inputs.userSetDeleteConcurrency,
      userSetPipelineConcurrency: !!inputs.userSetPipelineConcurrency,
      explicitEnvKeys: [...explicitEnvKeys],
    },
  };
}

/**
 * Refuse a per-project env value the config schema would reject when the
 * project's next index run replays it (bd tea-rags-mcp-5uk75). Parses the key
 * in isolation — every other key at its default — through the same
 * `parseAppConfigZod` the run uses, so there is no second value schema.
 *
 * A missing API key is not the value's fault: secrets are never persisted per
 * project, and the run supplies them from its own env.
 *
 * @throws ConfigValueInvalidError when the schema refuses the value.
 */
export function assertRegistryEnvValueParses(key: string, value: string): void {
  try {
    parseAppConfigZod({ [key]: value });
  } catch (err) {
    if (err instanceof ConfigValueMissingError) return;
    throw err;
  }
}

export function printDeprecationWarnings(notices: DeprecationNotice[]): void {
  if (notices.length === 0) return;
  const lines = notices.map((n) => `  - ${describeDeprecation(n)}`).join("\n");
  process.stderr.write(`[tea-rags] Deprecated env vars detected:\n${lines}\n`);
}

export function getConfigDump(config: object): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  function flatten(obj: object, prefix: string): void {
    for (const [key, value] of Object.entries(obj)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        flatten(value as object, path);
      } else {
        result[path] = value;
      }
    }
  }

  flatten(config, "");
  return result;
}
