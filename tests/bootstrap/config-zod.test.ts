import os from "node:os";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defaultChunkerPoolSize } from "../../src/core/domains/ingest/pipeline/index.js";
import { defaultBlamePoolSize } from "../../src/core/domains/trajectory/git/index.js";

// Helper: dynamic import with cache-busting to get fresh module state per test
async function freshImport() {
  vi.resetModules();
  return await import("../../src/bootstrap/config/index.js");
}

describe("parseAppConfigZod", () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
    // Clear all env vars that affect config
    const keysToDelete = [
      "DEBUG",
      "QDRANT_URL",
      "QDRANT_API_KEY",
      "SERVER_TRANSPORT",
      "TRANSPORT_MODE",
      "SERVER_HTTP_PORT",
      "HTTP_PORT",
      "SERVER_HTTP_TIMEOUT_MS",
      "HTTP_REQUEST_TIMEOUT_MS",
      "SERVER_PROMPTS_FILE",
      "PROMPTS_CONFIG_FILE",
      "EMBEDDING_PROVIDER",
      "EMBEDDING_MODEL",
      "OLLAMA_QUANTIZATION",
      "EMBEDDING_OLLAMA_QUANTIZATION",
      "EMBEDDING_AUTO_PULL",
      "EMBEDDING_DIMENSIONS",
      "EMBEDDING_BASE_URL",
      "OLLAMA_LEGACY_API",
      "OLLAMA_NUM_GPU",
      "OPENAI_API_KEY",
      "COHERE_API_KEY",
      "VOYAGE_API_KEY",
      "EMBEDDING_API_KEY",
      "EMBEDDING_FALLBACK_URL",
      "EMBEDDING_TUNE_BATCH_SIZE",
      "EMBEDDING_BATCH_SIZE",
      "CODE_BATCH_SIZE",
      "EMBEDDING_TUNE_MIN_BATCH_SIZE",
      "MIN_BATCH_SIZE",
      "EMBEDDING_TUNE_BATCH_TIMEOUT_MS",
      "BATCH_FORMATION_TIMEOUT_MS",
      "EMBEDDING_TUNE_MAX_REQUESTS_PER_MINUTE",
      "EMBEDDING_MAX_REQUESTS_PER_MINUTE",
      "EMBEDDING_TUNE_RETRY_ATTEMPTS",
      "EMBEDDING_RETRY_ATTEMPTS",
      "EMBEDDING_TUNE_RETRY_DELAY_MS",
      "EMBEDDING_RETRY_DELAY",
      // ingest
      "INGEST_CHUNK_SIZE",
      "CODE_CHUNK_SIZE",
      "INGEST_CHUNK_OVERLAP",
      "CODE_CHUNK_OVERLAP",
      "INGEST_ENABLE_AST",
      "CODE_ENABLE_AST",
      "INGEST_ENABLE_HYBRID",
      "CODE_ENABLE_HYBRID",
      "INGEST_DEFAULT_SEARCH_LIMIT",
      "CODE_SEARCH_LIMIT",
      "INGEST_PIPELINE_CONCURRENCY",
      "EMBEDDING_TUNE_CONCURRENCY",
      "EMBEDDING_CONCURRENCY",
      "INGEST_TUNE_CHUNKER_POOL_SIZE",
      "CHUNKER_POOL_SIZE",
      "INGEST_TUNE_FILE_CONCURRENCY",
      "FILE_PROCESSING_CONCURRENCY",
      "INGEST_TUNE_IO_CONCURRENCY",
      "MAX_IO_CONCURRENCY",
      // trajectoryGit
      "TRAJECTORY_GIT_ENABLED",
      "CODE_ENABLE_GIT_METADATA",
      "TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS",
      "GIT_LOG_MAX_AGE_MONTHS",
      "TRAJECTORY_GIT_LOG_TIMEOUT_MS",
      "GIT_LOG_TIMEOUT_MS",
      "TRAJECTORY_GIT_CHUNK_CONCURRENCY",
      "GIT_CHUNK_CONCURRENCY",
      "TRAJECTORY_GIT_CHUNK_MAX_AGE_MONTHS",
      "GIT_CHUNK_MAX_AGE_MONTHS",
      "TRAJECTORY_GIT_CHUNK_TIMEOUT_MS",
      "GIT_CHUNK_TIMEOUT_MS",
      "TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES",
      "GIT_CHUNK_MAX_FILE_LINES",
      "TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS",
      "TRAJECTORY_GIT_SESSION_GAP_MINUTES",
      "TRAJECTORY_GIT_ANCHOR",
      // qdrantTune
      "QDRANT_TUNE_UPSERT_BATCH_SIZE",
      "QDRANT_UPSERT_BATCH_SIZE",
      "QDRANT_TUNE_UPSERT_FLUSH_INTERVAL_MS",
      "QDRANT_FLUSH_INTERVAL_MS",
      "QDRANT_TUNE_UPSERT_ORDERING",
      "QDRANT_BATCH_ORDERING",
      "QDRANT_TUNE_DELETE_BATCH_SIZE",
      "QDRANT_DELETE_BATCH_SIZE",
      "DELETE_BATCH_SIZE",
      "QDRANT_TUNE_DELETE_CONCURRENCY",
      "QDRANT_DELETE_CONCURRENCY",
      "DELETE_CONCURRENCY",
      "QDRANT_TUNE_DELETE_FLUSH_TIMEOUT_MS",
      "DELETE_FLUSH_TIMEOUT_MS",
      // mcp server
      "MCP_SERVER_INSTRUCTIONS",
      "EXPERIMENTAL_LOCATE_ENABLE",
      // vcs
      "GIT_ADAPTER",
      // codegraph
      "CODEGRAPH_ENABLED",
      "CODEGRAPH_DB_PATH",
      "CODEGRAPH_DB_MEMORY_LIMIT",
      "CODEGRAPH_DB_MEMORY_LIMIT_MAX",
      "CODEGRAPH_DB_THREADS",
      "CODEGRAPH_CUSTOM_EXCLUDE",
      "CODEGRAPH_AMBIGUOUS_RESOLVE_MODE",
      "CODEGRAPH_RUST_DRIVER",
      "CODEGRAPH_RUST_DRIVER_PATH",
      "CODEGRAPH_RUST_DRIVER_JOBS",
      "CODEGRAPH_RUST_DRIVER_TIMEOUT_SEC",
      "CODEGRAPH_RUST_DRIVER_MAX_RSS_MB",
    ];
    for (const key of keysToDelete) {
      delete process.env[key];
    }
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe("EXPERIMENTAL_LOCATE_ENABLE", () => {
    it("is off when unset", async () => {
      const { parseAppConfigZod } = await freshImport();
      expect(parseAppConfigZod().core.experimentalLocateEnable).toBe(false);
    });

    it.each([
      ["true", true],
      ["1", true],
      ["false", false],
      ["0", false],
    ])("parses %s as %s", async (raw, expected) => {
      process.env.EXPERIMENTAL_LOCATE_ENABLE = raw;
      const { parseAppConfigZod } = await freshImport();
      expect(parseAppConfigZod().core.experimentalLocateEnable).toBe(expected);
    });
  });

  describe("core defaults", () => {
    it("returns correct defaults when no env vars set", async () => {
      const { parseAppConfigZod } = await freshImport();
      const { core } = parseAppConfigZod();

      expect(core.debug).toBe(false);
      expect(core.qdrantUrl).toBeUndefined();
      expect(core.qdrantApiKey).toBeUndefined();
      expect(core.transportMode).toBe("stdio");
      expect(core.httpPort).toBe(3000);
      expect(core.requestTimeoutMs).toBe(300000);
      expect(core.promptsConfigFile).toMatch(/prompts\.json$/);
    });
  });

  describe("codegraph defaults", () => {
    it("is enabled by default", async () => {
      const { parseAppConfigZod } = await freshImport();
      const { codegraph } = parseAppConfigZod();

      expect(codegraph.enabled).toBe(true);
      expect(codegraph.dbMemoryLimit).toBe("2GB");
      expect(codegraph.dbMemoryLimitMax).toBe("4GB");
      expect(codegraph.dbThreads).toBe(2);
      expect(codegraph.ambiguousResolveMode).toBe("strict");
    });

    it("CODEGRAPH_DB_MEMORY_LIMIT_MAX overrides the governor ceiling", async () => {
      process.env.CODEGRAPH_DB_MEMORY_LIMIT_MAX = "8GB";
      const { parseAppConfigZod } = await freshImport();
      const { codegraph } = parseAppConfigZod();

      expect(codegraph.dbMemoryLimitMax).toBe("8GB");
      // The base/idle limit is independent — MAX never leaks into it.
      expect(codegraph.dbMemoryLimit).toBe("2GB");
    });

    it("rustc driver defaults: on, 1 h wall, 12 GB RSS, jobs and path left to the runner", async () => {
      const { parseAppConfigZod } = await freshImport();
      const { codegraph } = parseAppConfigZod();

      expect(codegraph.rustDriver).toEqual({ enabled: true, timeoutSec: 3600, maxRssMb: 12_288 });
    });

    it("CODEGRAPH_RUST_DRIVER_* override the rustc driver slot", async () => {
      process.env.CODEGRAPH_RUST_DRIVER = "off";
      process.env.CODEGRAPH_RUST_DRIVER_PATH = "/opt/drv/tea-rags-rustc-driver";
      process.env.CODEGRAPH_RUST_DRIVER_JOBS = "3";
      process.env.CODEGRAPH_RUST_DRIVER_TIMEOUT_SEC = "600";
      process.env.CODEGRAPH_RUST_DRIVER_MAX_RSS_MB = "2048";
      const { parseAppConfigZod } = await freshImport();
      const { codegraph } = parseAppConfigZod();

      expect(codegraph.rustDriver).toEqual({
        enabled: false,
        path: "/opt/drv/tea-rags-rustc-driver",
        jobs: 3,
        timeoutSec: 600,
        maxRssMb: 2048,
      });
    });

    it("CODEGRAPH_ENABLED=false opts out", async () => {
      process.env.CODEGRAPH_ENABLED = "false";
      const { parseAppConfigZod } = await freshImport();
      const { codegraph } = parseAppConfigZod();

      expect(codegraph.enabled).toBe(false);
    });
  });

  describe("vcs (GIT_ADAPTER)", () => {
    it("defaults adapter to git when GIT_ADAPTER is unset", async () => {
      const { parseAppConfigZod } = await freshImport();
      const { vcs } = parseAppConfigZod();

      expect(vcs.adapter).toBe("git");
    });

    it("GIT_ADAPTER=es-git selects the es-git adapter", async () => {
      process.env.GIT_ADAPTER = "es-git";
      const { parseAppConfigZod } = await freshImport();
      const { vcs } = parseAppConfigZod();

      expect(vcs.adapter).toBe("es-git");
    });

    it("throws readable error for an unknown adapter value", async () => {
      process.env.GIT_ADAPTER = "svn";
      const { parseAppConfigZod } = await freshImport();

      expect(() => parseAppConfigZod()).toThrow(/Invalid value.*for configuration field "vcs\./i);
    });
  });

  describe("embedding defaults", () => {
    it("returns correct defaults when no env vars set", async () => {
      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.provider).toBeUndefined();
      expect(embedding.model).toBeUndefined();
      expect(embedding.dimensions).toBeUndefined();
      expect(embedding.baseUrl).toBeUndefined();
      expect(embedding.ollamaLegacyApi).toBe(false);
      expect(embedding.ollamaNumGpu).toBe(999);
      expect(embedding.ollamaQuantization).toBe("off");
      expect(embedding.openaiApiKey).toBeUndefined();
      expect(embedding.cohereApiKey).toBeUndefined();
      expect(embedding.voyageApiKey).toBeUndefined();
      expect(embedding.tune.batchSize).toBe(1024);
      expect(embedding.tune.minBatchSize).toBeUndefined();
      expect(embedding.tune.batchTimeoutMs).toBe(2000);
      expect(embedding.tune.maxRequestsPerMinute).toBeUndefined();
      expect(embedding.tune.retryAttempts).toBe(3);
      expect(embedding.tune.retryDelayMs).toBe(1000);
      expect(embedding.tune.healthCheckRetryAttempts).toBe(3);
      expect(embedding.tune.healthCheckRetryDelayMs).toBe(250);
    });

    it("reads health-check retry overrides from env", async () => {
      process.env.EMBEDDING_TUNE_HEALTH_CHECK_RETRY_ATTEMPTS = "5";
      process.env.EMBEDDING_TUNE_HEALTH_CHECK_RETRY_DELAY_MS = "100";
      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.tune.healthCheckRetryAttempts).toBe(5);
      expect(embedding.tune.healthCheckRetryDelayMs).toBe(100);

      delete process.env.EMBEDDING_TUNE_HEALTH_CHECK_RETRY_ATTEMPTS;
      delete process.env.EMBEDDING_TUNE_HEALTH_CHECK_RETRY_DELAY_MS;
    });

    it("defaults connection-recovery wait to 4 minutes with 2s base backoff", async () => {
      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.tune.unavailableRetryMaxWaitMs).toBe(240_000);
      expect(embedding.tune.unavailableRetryBaseDelayMs).toBe(2000);
    });

    it("reads connection-recovery overrides from env", async () => {
      process.env.EMBEDDING_TUNE_UNAVAILABLE_RETRY_MAX_WAIT_MS = "120000";
      process.env.EMBEDDING_TUNE_UNAVAILABLE_RETRY_BASE_DELAY_MS = "1500";
      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.tune.unavailableRetryMaxWaitMs).toBe(120_000);
      expect(embedding.tune.unavailableRetryBaseDelayMs).toBe(1500);

      delete process.env.EMBEDDING_TUNE_UNAVAILABLE_RETRY_MAX_WAIT_MS;
      delete process.env.EMBEDDING_TUNE_UNAVAILABLE_RETRY_BASE_DELAY_MS;
    });

    it("auto-pulls a missing Ollama model unless EMBEDDING_AUTO_PULL=false", async () => {
      const { parseAppConfigZod } = await freshImport();
      expect(parseAppConfigZod().embedding.autoPull).toBe(true);

      process.env.EMBEDDING_AUTO_PULL = "false";
      const fresh = await freshImport();
      expect(fresh.parseAppConfigZod().embedding.autoPull).toBe(false);

      delete process.env.EMBEDDING_AUTO_PULL;
    });

    it("adapts embedding batch size and concurrency unless EMBEDDING_TUNE_STATIC pins them", async () => {
      const { parseAppConfigZod } = await freshImport();
      expect(parseAppConfigZod().embedding.tune.static).toBe(false);

      process.env.EMBEDDING_TUNE_STATIC = "true";
      const fresh = await freshImport();
      expect(fresh.parseAppConfigZod().embedding.tune.static).toBe(true);

      delete process.env.EMBEDDING_TUNE_STATIC;
    });

    it("defaults embed-failure failover to 3 consecutive failures", async () => {
      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.tune.failoverConsecutiveFailures).toBe(3);
    });

    it("reads the embed-failure failover threshold from env, 0 included", async () => {
      process.env.EMBEDDING_TUNE_FAILOVER_CONSECUTIVE_FAILURES = "0";
      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.tune.failoverConsecutiveFailures).toBe(0);

      delete process.env.EMBEDDING_TUNE_FAILOVER_CONSECUTIVE_FAILURES;
    });
  });

  describe("provider-specific batch size defaults", () => {
    it("ollama gets batchSize=1024 when not explicitly set", async () => {
      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.provider).toBeUndefined();
      expect(embedding.tune.batchSize).toBe(1024);
    });

    it("onnx gets batchSize=32 when not explicitly set", async () => {
      process.env.EMBEDDING_PROVIDER = "onnx";
      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.tune.batchSize).toBe(32);
    });

    it("openai gets batchSize=2048 when not explicitly set", async () => {
      process.env.EMBEDDING_PROVIDER = "openai";
      process.env.OPENAI_API_KEY = "sk-test";
      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.tune.batchSize).toBe(2048);
    });

    it("cohere gets batchSize=96 when not explicitly set", async () => {
      process.env.EMBEDDING_PROVIDER = "cohere";
      process.env.COHERE_API_KEY = "test-key";
      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.tune.batchSize).toBe(96);
    });

    it("voyage gets batchSize=128 when not explicitly set", async () => {
      process.env.EMBEDDING_PROVIDER = "voyage";
      process.env.VOYAGE_API_KEY = "test-key";
      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.tune.batchSize).toBe(128);
    });

    it("explicit EMBEDDING_TUNE_BATCH_SIZE overrides provider default", async () => {
      process.env.EMBEDDING_PROVIDER = "onnx";
      process.env.EMBEDDING_TUNE_BATCH_SIZE = "256";
      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.tune.batchSize).toBe(256);
    });
  });

  describe("removed env vars", () => {
    it("ignores TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS and TRAJECTORY_GIT_SESSION_GAP_MINUTES with one removal notice each", async () => {
      process.env.TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS = "true";
      process.env.TRAJECTORY_GIT_SESSION_GAP_MINUTES = "45";
      const { parseAppConfigZod } = await freshImport();
      const { trajectoryGit, deprecations, flags } = parseAppConfigZod();

      expect(trajectoryGit).not.toHaveProperty("squashAwareSessions");
      expect(trajectoryGit).not.toHaveProperty("sessionGapMinutes");
      expect(deprecations.filter((d) => d.oldName.startsWith("TRAJECTORY_GIT_S"))).toEqual([
        { oldName: "TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS" },
        { oldName: "TRAJECTORY_GIT_SESSION_GAP_MINUTES" },
      ]);
      // An ignored variable is no operator decision — never pinned into a registry stamp.
      expect(flags.explicitEnvKeys).not.toContain("TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS");
      expect(flags.explicitEnvKeys).not.toContain("TRAJECTORY_GIT_SESSION_GAP_MINUTES");
    });

    it("raises no removal notice when the removed variables are unset", async () => {
      const { parseAppConfigZod } = await freshImport();
      const { deprecations } = parseAppConfigZod();

      expect(deprecations.filter((d) => d.newName === undefined)).toEqual([]);
    });

    it("describes a removed variable as ignored and a renamed one by its replacement", async () => {
      const { describeDeprecation } = await freshImport();

      expect(describeDeprecation({ oldName: "TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS" })).toBe(
        "TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS was removed and is ignored",
      );
      expect(describeDeprecation({ oldName: "TRANSPORT_MODE", newName: "SERVER_TRANSPORT" })).toBe(
        "TRANSPORT_MODE -> use SERVER_TRANSPORT",
      );
    });
  });

  describe("fallback chains", () => {
    it("TRANSPORT_MODE (old name) falls back correctly", async () => {
      process.env.TRANSPORT_MODE = "http";
      const { parseAppConfigZod } = await freshImport();
      const { core, deprecations } = parseAppConfigZod();

      expect(core.transportMode).toBe("http");
      expect(deprecations).toContainEqual({
        oldName: "TRANSPORT_MODE",
        newName: "SERVER_TRANSPORT",
      });
    });

    it("HTTP_PORT (old name) falls back correctly", async () => {
      process.env.HTTP_PORT = "8080";
      const { parseAppConfigZod } = await freshImport();
      const { core, deprecations } = parseAppConfigZod();

      expect(core.httpPort).toBe(8080);
      expect(deprecations).toContainEqual({
        oldName: "HTTP_PORT",
        newName: "SERVER_HTTP_PORT",
      });
    });

    it("EMBEDDING_CONCURRENCY (old name) falls back to ingest.tune.pipelineConcurrency", async () => {
      process.env.EMBEDDING_CONCURRENCY = "4";
      const { parseAppConfigZod } = await freshImport();
      const { ingest, deprecations } = parseAppConfigZod();

      expect(ingest.tune.pipelineConcurrency).toBe(4);
      expect(deprecations).toContainEqual({
        oldName: "EMBEDDING_CONCURRENCY",
        newName: "INGEST_PIPELINE_CONCURRENCY",
      });
    });

    it("CODE_BATCH_SIZE falls back as third option for tune.batchSize", async () => {
      process.env.CODE_BATCH_SIZE = "512";
      const { parseAppConfigZod } = await freshImport();
      const { embedding, deprecations } = parseAppConfigZod();

      expect(embedding.tune.batchSize).toBe(512);
      expect(deprecations).toContainEqual({
        oldName: "CODE_BATCH_SIZE",
        newName: "EMBEDDING_TUNE_BATCH_SIZE",
      });
    });
  });

  describe("new name takes priority over old name", () => {
    it("SERVER_TRANSPORT overrides TRANSPORT_MODE", async () => {
      process.env.SERVER_TRANSPORT = "http";
      process.env.TRANSPORT_MODE = "stdio";
      const { parseAppConfigZod } = await freshImport();
      const { core, deprecations } = parseAppConfigZod();

      expect(core.transportMode).toBe("http");
      // No deprecation notice when new name is used
      expect(deprecations.filter((d) => d.oldName === "TRANSPORT_MODE")).toHaveLength(0);
    });

    it("INGEST_PIPELINE_CONCURRENCY overrides EMBEDDING_TUNE_CONCURRENCY", async () => {
      process.env.INGEST_PIPELINE_CONCURRENCY = "8";
      process.env.EMBEDDING_TUNE_CONCURRENCY = "2";
      const { parseAppConfigZod } = await freshImport();
      const { ingest, deprecations } = parseAppConfigZod();

      expect(ingest.tune.pipelineConcurrency).toBe(8);
      expect(deprecations.filter((d) => d.oldName === "EMBEDDING_TUNE_CONCURRENCY")).toHaveLength(0);
    });
  });

  describe("delete-tune userSet flags", () => {
    it("flags.userSetDeleteBatchSize is false when no env is set", async () => {
      const { parseAppConfigZod } = await freshImport();
      const { flags } = parseAppConfigZod();

      expect(flags.userSetDeleteBatchSize).toBe(false);
      expect(flags.userSetDeleteConcurrency).toBe(false);
    });

    it("flags.userSetDeleteBatchSize is true when QDRANT_TUNE_DELETE_BATCH_SIZE is set", async () => {
      process.env.QDRANT_TUNE_DELETE_BATCH_SIZE = "500";
      const { parseAppConfigZod } = await freshImport();
      const { flags } = parseAppConfigZod();

      expect(flags.userSetDeleteBatchSize).toBe(true);
    });

    it("flags.userSetDeleteConcurrency is true when legacy DELETE_CONCURRENCY is set", async () => {
      process.env.DELETE_CONCURRENCY = "4";
      const { parseAppConfigZod } = await freshImport();
      const { flags } = parseAppConfigZod();

      expect(flags.userSetDeleteConcurrency).toBe(true);
    });
  });

  describe("pipeline-concurrency userSet flag", () => {
    it("flags.userSetPipelineConcurrency is false when no spelling is set, the value still 1", async () => {
      const { parseAppConfigZod } = await freshImport();
      const { flags, ingest } = parseAppConfigZod();

      expect(flags.userSetPipelineConcurrency).toBe(false);
      expect(ingest.tune.pipelineConcurrency).toBe(1);
    });

    it("flags.userSetPipelineConcurrency is true for an explicit 1 — explicit is not the same as non-default", async () => {
      process.env.INGEST_PIPELINE_CONCURRENCY = "1";
      const { parseAppConfigZod } = await freshImport();

      expect(parseAppConfigZod().flags.userSetPipelineConcurrency).toBe(true);
    });

    it("flags.userSetPipelineConcurrency is true when the legacy EMBEDDING_CONCURRENCY alias is set", async () => {
      process.env.EMBEDDING_CONCURRENCY = "2";
      const { parseAppConfigZod } = await freshImport();

      expect(parseAppConfigZod().flags.userSetPipelineConcurrency).toBe(true);
    });
  });

  describe("validation errors", () => {
    it("throws readable error for invalid transport mode", async () => {
      process.env.SERVER_TRANSPORT = "grpc";
      const { parseAppConfigZod } = await freshImport();

      expect(() => parseAppConfigZod()).toThrow(/Invalid value.*for configuration field "core\./i);
    });

    it("throws readable error for invalid port (non-numeric)", async () => {
      process.env.SERVER_HTTP_PORT = "abc";
      const { parseAppConfigZod } = await freshImport();

      expect(() => parseAppConfigZod()).toThrow();
    });

    it("throws readable error for invalid embedding provider", async () => {
      process.env.EMBEDDING_PROVIDER = "invalid";
      const { parseAppConfigZod } = await freshImport();

      expect(() => parseAppConfigZod()).toThrow(/Invalid value.*for configuration field "embedding\./i);
    });

    it("throws readable error for invalid ingest config (non-numeric chunk size)", async () => {
      process.env.INGEST_CHUNK_SIZE = "abc";
      const { parseAppConfigZod } = await freshImport();

      expect(() => parseAppConfigZod()).toThrow(/Invalid value.*for configuration field "ingest\./i);
    });

    it("throws readable error for invalid trajectoryGit config (non-numeric timeout)", async () => {
      process.env.TRAJECTORY_GIT_LOG_TIMEOUT_MS = "abc";
      const { parseAppConfigZod } = await freshImport();

      expect(() => parseAppConfigZod()).toThrow(/Invalid value.*for configuration field "trajectoryGit\./i);
    });

    it("names the failing field path and its value, keeping CONFIG_VALUE_INVALID (bd tea-rags-mcp-ov19c)", async () => {
      process.env.EMBEDDING_DIMENSIONS = "abc";
      const { parseAppConfigZod } = await freshImport();

      let caught: unknown;
      try {
        parseAppConfigZod();
      } catch (err) {
        caught = err;
      }

      expect(caught).toMatchObject({
        code: "CONFIG_VALUE_INVALID",
        message: 'Invalid value "abc" for configuration field "embedding.dimensions"',
      });
      expect((caught as { hint: string }).hint).toContain("dimensions:");
    });

    it("names the first failing field when one section holds several bad values", async () => {
      process.env.INGEST_CHUNK_SIZE = "abc";
      process.env.INGEST_CHUNK_OVERLAP = "xyz";
      const { parseAppConfigZod } = await freshImport();

      expect(() => parseAppConfigZod()).toThrow(/^Invalid value "(abc|xyz)" for configuration field "ingest\.chunk/);
    });
  });

  describe("API key validation", () => {
    it("throws when openai provider has no API key", async () => {
      process.env.EMBEDDING_PROVIDER = "openai";
      delete process.env.OPENAI_API_KEY;
      const { parseAppConfigZod } = await freshImport();

      expect(() => parseAppConfigZod()).toThrow(/Required configuration field "openaiApiKey"/i);
    });

    it("throws when cohere provider has no API key", async () => {
      process.env.EMBEDDING_PROVIDER = "cohere";
      delete process.env.COHERE_API_KEY;
      const { parseAppConfigZod } = await freshImport();

      expect(() => parseAppConfigZod()).toThrow(/Required configuration field "cohereApiKey"/i);
    });

    it("throws when voyage provider has no API key", async () => {
      process.env.EMBEDDING_PROVIDER = "voyage";
      delete process.env.VOYAGE_API_KEY;
      const { parseAppConfigZod } = await freshImport();

      expect(() => parseAppConfigZod()).toThrow(/Required configuration field "voyageApiKey"/i);
    });

    it("does not throw when openai provider has API key", async () => {
      process.env.EMBEDDING_PROVIDER = "openai";
      process.env.OPENAI_API_KEY = "sk-test";
      const { parseAppConfigZod } = await freshImport();

      expect(() => parseAppConfigZod()).not.toThrow();
    });

    it("does not throw for ollama (no key required)", async () => {
      process.env.EMBEDDING_PROVIDER = "ollama";
      const { parseAppConfigZod } = await freshImport();

      expect(() => parseAppConfigZod()).not.toThrow();
    });
  });

  describe("debug parsing", () => {
    it('parses "true" as true', async () => {
      process.env.DEBUG = "true";
      const { parseAppConfigZod } = await freshImport();
      expect(parseAppConfigZod().core.debug).toBe(true);
    });

    it('parses "1" as true', async () => {
      process.env.DEBUG = "1";
      const { parseAppConfigZod } = await freshImport();
      expect(parseAppConfigZod().core.debug).toBe(true);
    });

    it('parses "false" as false', async () => {
      process.env.DEBUG = "false";
      const { parseAppConfigZod } = await freshImport();
      expect(parseAppConfigZod().core.debug).toBe(false);
    });

    it("parses empty/undefined as false", async () => {
      delete process.env.DEBUG;
      const { parseAppConfigZod } = await freshImport();
      expect(parseAppConfigZod().core.debug).toBe(false);
    });
  });

  describe("embedding provider values", () => {
    it("parses the llama-server provider with EMBEDDING_API_KEY and endpoint lists", async () => {
      process.env.EMBEDDING_PROVIDER = "llama-server";
      process.env.EMBEDDING_API_KEY = "lan-key";
      process.env.EMBEDDING_BASE_URL = "http://gpu:8081,http://gpu:8082";
      process.env.EMBEDDING_FALLBACK_URL = "http://127.0.0.1:8080";

      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.provider).toBe("llama-server");
      expect(embedding.apiKey).toBe("lan-key");
      expect(embedding.baseUrl).toBe("http://gpu:8081,http://gpu:8082");
      expect(embedding.fallbackBaseUrl).toBe("http://127.0.0.1:8080");
    });

    it("does not require an API key for llama-server", async () => {
      process.env.EMBEDDING_PROVIDER = "llama-server";

      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.apiKey).toBeUndefined();
      expect(embedding.tune.batchSize).toBe(256);
    });

    it("keeps a single ollama EMBEDDING_BASE_URL unchanged", async () => {
      process.env.EMBEDDING_BASE_URL = "http://box:11434";

      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.provider).toBeUndefined();
      expect(embedding.baseUrl).toBe("http://box:11434");
    });

    it("parses custom env vars for embedding", async () => {
      process.env.EMBEDDING_PROVIDER = "openai";
      process.env.EMBEDDING_MODEL = "text-embedding-3-small";
      process.env.EMBEDDING_DIMENSIONS = "1536";
      process.env.EMBEDDING_BASE_URL = "https://api.openai.com";
      process.env.OPENAI_API_KEY = "sk-test";

      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod();

      expect(embedding.provider).toBe("openai");
      expect(embedding.model).toBe("text-embedding-3-small");
      expect(embedding.dimensions).toBe(1536);
      expect(embedding.baseUrl).toBe("https://api.openai.com");
      expect(embedding.openaiApiKey).toBe("sk-test");
    });
  });
});

describe("parseAppConfigZod — llama-server pool env", () => {
  let originalEnv: NodeJS.ProcessEnv;
  beforeEach(() => {
    originalEnv = { ...process.env };
    for (const key of ["EMBEDDING_PROVIDER", "LLAMA_SERVER_INSTANCES", "LLAMA_SERVER_IDLE_SECONDS"]) {
      delete process.env[key];
    }
  });
  afterEach(() => {
    process.env = originalEnv;
  });

  it("leaves the provider undefined when EMBEDDING_PROVIDER is unset (auto-detect decides)", async () => {
    const { parseAppConfigZod } = await freshImport();
    expect(parseAppConfigZod().embedding.provider).toBeUndefined();
  });

  it("defaults LLAMA_SERVER_INSTANCES to auto and LLAMA_SERVER_IDLE_SECONDS to 300", async () => {
    const { parseAppConfigZod } = await freshImport();
    const { embedding } = parseAppConfigZod();
    expect(embedding.llamaServerInstances).toBe("auto");
    expect(embedding.llamaServerIdleSeconds).toBe(300);
  });

  it("accepts LLAMA_SERVER_INSTANCES=auto and an integer of at least 2", async () => {
    process.env.LLAMA_SERVER_INSTANCES = "auto";
    let { parseAppConfigZod } = await freshImport();
    expect(parseAppConfigZod().embedding.llamaServerInstances).toBe("auto");

    process.env.LLAMA_SERVER_INSTANCES = "3";
    ({ parseAppConfigZod } = await freshImport());
    expect(parseAppConfigZod().embedding.llamaServerInstances).toBe(3);
  });

  it.each(["0", "1", "-2", "two", "2.5"])("rejects LLAMA_SERVER_INSTANCES=%s", async (value) => {
    process.env.LLAMA_SERVER_INSTANCES = value;
    const { parseAppConfigZod } = await freshImport();
    expect(() => parseAppConfigZod()).toThrow(/Invalid value.*for configuration field "embedding\./i);
  });

  it("accepts LLAMA_SERVER_IDLE_SECONDS=-1 (idle sleep disabled) and a positive integer", async () => {
    process.env.LLAMA_SERVER_IDLE_SECONDS = "-1";
    let { parseAppConfigZod } = await freshImport();
    expect(parseAppConfigZod().embedding.llamaServerIdleSeconds).toBe(-1);

    process.env.LLAMA_SERVER_IDLE_SECONDS = "60";
    ({ parseAppConfigZod } = await freshImport());
    expect(parseAppConfigZod().embedding.llamaServerIdleSeconds).toBe(60);
  });

  it.each(["-2", "abc", "1.5"])("rejects LLAMA_SERVER_IDLE_SECONDS=%s", async (value) => {
    process.env.LLAMA_SERVER_IDLE_SECONDS = value;
    const { parseAppConfigZod } = await freshImport();
    expect(() => parseAppConfigZod()).toThrow(/Invalid value.*for configuration field "embedding\./i);
  });
});

describe("parseAppConfigZod — ingest", () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
    for (const key of Object.keys(process.env)) {
      if (
        key.startsWith("INGEST_") ||
        key.startsWith("CODE_") ||
        key === "CHUNKER_POOL_SIZE" ||
        key === "FILE_PROCESSING_CONCURRENCY" ||
        key === "MAX_IO_CONCURRENCY"
      ) {
        delete process.env[key];
      }
    }
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("returns correct defaults", async () => {
    const { parseAppConfigZod } = await freshImport();
    const { ingest } = parseAppConfigZod();

    expect(ingest.chunkSize).toBe(2500);
    expect(ingest.chunkOverlap).toBe(300);
    expect(ingest.enableAST).toBe(true);
    expect(ingest.enableHybrid).toBe(true);
    expect(ingest.tune.pipelineConcurrency).toBe(1);
    // process isolation (yl9tv): parallel parse is safe, default is min(4, cpus-1).
    // Config passes the unset value raw; the pipeline owns the default (umixb).
    expect(ingest.tune.chunkerPoolSize).toBeUndefined();
    expect(defaultChunkerPoolSize()).toBe(Math.max(1, Math.min(4, os.cpus().length - 1)));
    expect(ingest.tune.fileConcurrency).toBe(50);
    expect(ingest.tune.ioConcurrency).toBe(50);
  });

  it("INGEST_CHUNK_SIZE falls back from CODE_CHUNK_SIZE", async () => {
    process.env.CODE_CHUNK_SIZE = "1500";
    const { parseAppConfigZod } = await freshImport();
    const { ingest, deprecations } = parseAppConfigZod();

    expect(ingest.chunkSize).toBe(1500);
    expect(deprecations).toContainEqual({
      oldName: "CODE_CHUNK_SIZE",
      newName: "INGEST_CHUNK_SIZE",
    });
  });

  it("INGEST_ENABLE_AST falls back from CODE_ENABLE_AST", async () => {
    process.env.CODE_ENABLE_AST = "false";
    const { parseAppConfigZod } = await freshImport();
    const { ingest, deprecations } = parseAppConfigZod();

    expect(ingest.enableAST).toBe(false);
    expect(deprecations).toContainEqual({
      oldName: "CODE_ENABLE_AST",
      newName: "INGEST_ENABLE_AST",
    });
  });

  it("enableAST defaults to true (not false like other booleans)", async () => {
    const { parseAppConfigZod } = await freshImport();
    const { ingest } = parseAppConfigZod();
    expect(ingest.enableAST).toBe(true);
  });

  it("INGEST_TUNE_CHUNKER_POOL_SIZE falls back from CHUNKER_POOL_SIZE", async () => {
    process.env.CHUNKER_POOL_SIZE = "8";
    const { parseAppConfigZod } = await freshImport();
    const { ingest, deprecations } = parseAppConfigZod();

    expect(ingest.tune.chunkerPoolSize).toBe(8);
    expect(deprecations).toContainEqual({
      oldName: "CHUNKER_POOL_SIZE",
      newName: "INGEST_TUNE_CHUNKER_POOL_SIZE",
    });
  });

  it("INGEST_TUNE_FILE_CONCURRENCY falls back from FILE_PROCESSING_CONCURRENCY", async () => {
    process.env.FILE_PROCESSING_CONCURRENCY = "100";
    const { parseAppConfigZod } = await freshImport();
    const { ingest, deprecations } = parseAppConfigZod();

    expect(ingest.tune.fileConcurrency).toBe(100);
    expect(deprecations).toContainEqual({
      oldName: "FILE_PROCESSING_CONCURRENCY",
      newName: "INGEST_TUNE_FILE_CONCURRENCY",
    });
  });

  it("INGEST_TUNE_IO_CONCURRENCY falls back from MAX_IO_CONCURRENCY", async () => {
    process.env.MAX_IO_CONCURRENCY = "25";
    const { parseAppConfigZod } = await freshImport();
    const { ingest, deprecations } = parseAppConfigZod();

    expect(ingest.tune.ioConcurrency).toBe(25);
    expect(deprecations).toContainEqual({
      oldName: "MAX_IO_CONCURRENCY",
      newName: "INGEST_TUNE_IO_CONCURRENCY",
    });
  });

  it("new name takes priority over old name", async () => {
    process.env.INGEST_CHUNK_SIZE = "3000";
    process.env.CODE_CHUNK_SIZE = "1500";
    const { parseAppConfigZod } = await freshImport();
    const { ingest, deprecations } = parseAppConfigZod();

    expect(ingest.chunkSize).toBe(3000);
    expect(deprecations.filter((d) => d.oldName === "CODE_CHUNK_SIZE")).toHaveLength(0);
  });
});

describe("parseAppConfigZod — trajectoryGit", () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("TRAJECTORY_GIT_") || key.startsWith("GIT_") || key === "CODE_ENABLE_GIT_METADATA") {
        delete process.env[key];
      }
    }
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("returns correct defaults", async () => {
    const { parseAppConfigZod } = await freshImport();
    const { trajectoryGit } = parseAppConfigZod();

    expect(trajectoryGit.enabled).toBe(true);
    expect(trajectoryGit.logMaxAgeMonths).toBe(12);
    expect(trajectoryGit.logTimeoutMs).toBe(60000);
    expect(trajectoryGit.chunkConcurrency).toBe(10);
    expect(trajectoryGit.chunkMaxAgeMonths).toBe(6);
    expect(trajectoryGit.chunkTimeoutMs).toBe(120000);
    expect(trajectoryGit.chunkMaxFileLines).toBe(5000);
    // Config passes the unset value raw; the git provider owns the default (umixb).
    expect(trajectoryGit.blamePoolSize).toBeUndefined();
    expect(defaultBlamePoolSize()).toBeGreaterThanOrEqual(1);
    expect(defaultBlamePoolSize()).toBeLessThanOrEqual(10);
  });

  it("blamePoolSize default is the git trajectory's defaultBlamePoolSize, one source of truth (bd tea-rags-mcp-89k7k.40, umixb)", async () => {
    vi.resetModules();
    const leaf = "../../src/core/domains/trajectory/git/infra/churn-walk/blame-pool-defaults.js";
    vi.doMock(leaf, () => ({ defaultBlamePoolSize: () => 42 }));
    try {
      const { buildAppConfig, parseAppConfigZod } = await import("../../src/bootstrap/config/index.js");
      const { GitEnrichmentProvider } = await import("../../src/core/domains/trajectory/git/index.js");
      const provider = new GitEnrichmentProvider(buildAppConfig(parseAppConfigZod()).trajectoryIngest.trajectoryGit);
      expect((provider as unknown as { config: { blamePoolSize: number } }).config.blamePoolSize).toBe(42);
    } finally {
      vi.doUnmock(leaf);
    }
  });

  it("TRAJECTORY_GIT_ANCHOR defaults to now, accepts head, and rejects anything else (bd tea-rags-mcp-i6tkc)", async () => {
    const { parseAppConfigZod } = await freshImport();
    expect(parseAppConfigZod().trajectoryGit.anchor).toBe("now");

    process.env.TRAJECTORY_GIT_ANCHOR = "head";
    expect((await freshImport()).parseAppConfigZod().trajectoryGit.anchor).toBe("head");

    process.env.TRAJECTORY_GIT_ANCHOR = "yesterday";
    const { parseAppConfigZod: parseInvalid } = await freshImport();
    expect(() => parseInvalid()).toThrow(/trajectoryGit/);
  });

  it("TRAJECTORY_GIT_BLAME_POOL_SIZE overrides the blame worker-pool size", async () => {
    process.env.TRAJECTORY_GIT_BLAME_POOL_SIZE = "8";
    const { parseAppConfigZod } = await freshImport();
    expect(parseAppConfigZod().trajectoryGit.blamePoolSize).toBe(8);
  });

  it("TRAJECTORY_GIT_ENABLED falls back from CODE_ENABLE_GIT_METADATA", async () => {
    process.env.CODE_ENABLE_GIT_METADATA = "true";
    const { parseAppConfigZod } = await freshImport();
    const { trajectoryGit, deprecations } = parseAppConfigZod();

    expect(trajectoryGit.enabled).toBe(true);
    expect(deprecations).toContainEqual({
      oldName: "CODE_ENABLE_GIT_METADATA",
      newName: "TRAJECTORY_GIT_ENABLED",
    });
  });

  it("TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS falls back from GIT_LOG_MAX_AGE_MONTHS", async () => {
    process.env.GIT_LOG_MAX_AGE_MONTHS = "24";
    const { parseAppConfigZod } = await freshImport();
    const { trajectoryGit, deprecations } = parseAppConfigZod();

    expect(trajectoryGit.logMaxAgeMonths).toBe(24);
    expect(deprecations).toContainEqual({
      oldName: "GIT_LOG_MAX_AGE_MONTHS",
      newName: "TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS",
    });
  });

  it("TRAJECTORY_GIT_CHUNK_CONCURRENCY falls back from GIT_CHUNK_CONCURRENCY", async () => {
    process.env.GIT_CHUNK_CONCURRENCY = "20";
    const { parseAppConfigZod } = await freshImport();
    const { trajectoryGit, deprecations } = parseAppConfigZod();

    expect(trajectoryGit.chunkConcurrency).toBe(20);
    expect(deprecations).toContainEqual({
      oldName: "GIT_CHUNK_CONCURRENCY",
      newName: "TRAJECTORY_GIT_CHUNK_CONCURRENCY",
    });
  });

  it("TRAJECTORY_GIT_CHUNK_CONCURRENCY is taken directly — sub-default values are respected (no floor)", async () => {
    // The env is authoritative in BOTH directions: the old Math.max(v,10) floor
    // silently ignored a lowered value, so a project could not bound git-blame
    // parallelism (e.g. to cap memory on a deep-history monolith) — the tuned
    // registry value now applies verbatim.
    process.env.TRAJECTORY_GIT_CHUNK_CONCURRENCY = "2";
    const { parseAppConfigZod } = await freshImport();
    expect(parseAppConfigZod().trajectoryGit.chunkConcurrency).toBe(2);
  });

  it("new name takes priority over old name", async () => {
    process.env.TRAJECTORY_GIT_ENABLED = "true";
    process.env.CODE_ENABLE_GIT_METADATA = "false";
    const { parseAppConfigZod } = await freshImport();
    const { trajectoryGit, deprecations } = parseAppConfigZod();

    expect(trajectoryGit.enabled).toBe(true);
    expect(deprecations.filter((d) => d.oldName === "CODE_ENABLE_GIT_METADATA")).toHaveLength(0);
  });

  it("logMaxAgeMonths accepts float values", async () => {
    process.env.TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS = "6.5";
    const { parseAppConfigZod } = await freshImport();
    const { trajectoryGit } = parseAppConfigZod();

    expect(trajectoryGit.logMaxAgeMonths).toBe(6.5);
  });
});

describe("parseAppConfigZod — qdrantTune", () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
    for (const key of Object.keys(process.env)) {
      if (
        key.startsWith("QDRANT_TUNE_") ||
        key.startsWith("QDRANT_UPSERT_") ||
        key.startsWith("QDRANT_DELETE_") ||
        key.startsWith("QDRANT_BATCH_") ||
        key.startsWith("QDRANT_FLUSH_") ||
        key === "CODE_BATCH_SIZE" ||
        key === "DELETE_BATCH_SIZE" ||
        key === "DELETE_CONCURRENCY" ||
        key === "DELETE_FLUSH_TIMEOUT_MS"
      ) {
        delete process.env[key];
      }
    }
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("returns correct defaults", async () => {
    const { parseAppConfigZod } = await freshImport();
    const { qdrantTune } = parseAppConfigZod();

    expect(qdrantTune.upsertBatchSize).toBe(100);
    expect(qdrantTune.upsertFlushIntervalMs).toBe(500);
    expect(qdrantTune.upsertOrdering).toBe("weak");
    expect(qdrantTune.deleteBatchSize).toBe(500);
    expect(qdrantTune.deleteConcurrency).toBe(8);
    expect(qdrantTune.deleteFlushTimeoutMs).toBe(1000);
  });

  // bd tea-rags-mcp-yf4je — the payload-write barrier's total budget.
  it("QDRANT_TUNE_WRITE_BARRIER_BUDGET_MS defaults to ten minutes and is overridable", async () => {
    const { parseAppConfigZod } = await freshImport();
    expect(parseAppConfigZod().qdrantTune.writeBarrierBudgetMs).toBe(600_000);

    process.env.QDRANT_TUNE_WRITE_BARRIER_BUDGET_MS = "120000";
    const fresh = await freshImport();
    expect(fresh.parseAppConfigZod().qdrantTune.writeBarrierBudgetMs).toBe(120_000);
  });

  it("QDRANT_TUNE_UPSERT_BATCH_SIZE falls back through QDRANT_UPSERT_BATCH_SIZE then CODE_BATCH_SIZE", async () => {
    process.env.CODE_BATCH_SIZE = "200";
    const { parseAppConfigZod } = await freshImport();
    const { qdrantTune, deprecations } = parseAppConfigZod();

    expect(qdrantTune.upsertBatchSize).toBe(200);
    expect(deprecations).toContainEqual({
      oldName: "CODE_BATCH_SIZE",
      newName: "QDRANT_TUNE_UPSERT_BATCH_SIZE",
    });
  });

  it("QDRANT_TUNE_UPSERT_BATCH_SIZE falls back through QDRANT_UPSERT_BATCH_SIZE", async () => {
    process.env.QDRANT_UPSERT_BATCH_SIZE = "150";
    process.env.CODE_BATCH_SIZE = "200";
    const { parseAppConfigZod } = await freshImport();
    const { qdrantTune, deprecations } = parseAppConfigZod();

    expect(qdrantTune.upsertBatchSize).toBe(150);
    expect(deprecations).toContainEqual({
      oldName: "QDRANT_UPSERT_BATCH_SIZE",
      newName: "QDRANT_TUNE_UPSERT_BATCH_SIZE",
    });
  });

  it("QDRANT_TUNE_DELETE_BATCH_SIZE falls back through QDRANT_DELETE_BATCH_SIZE then DELETE_BATCH_SIZE", async () => {
    process.env.DELETE_BATCH_SIZE = "1000";
    const { parseAppConfigZod } = await freshImport();
    const { qdrantTune, deprecations } = parseAppConfigZod();

    expect(qdrantTune.deleteBatchSize).toBe(1000);
    expect(deprecations).toContainEqual({
      oldName: "DELETE_BATCH_SIZE",
      newName: "QDRANT_TUNE_DELETE_BATCH_SIZE",
    });
  });

  it("upsertOrdering validates enum values", async () => {
    process.env.QDRANT_TUNE_UPSERT_ORDERING = "strong";
    const { parseAppConfigZod } = await freshImport();
    const { qdrantTune } = parseAppConfigZod();

    expect(qdrantTune.upsertOrdering).toBe("strong");
  });

  it("upsertOrdering rejects invalid values", async () => {
    process.env.QDRANT_TUNE_UPSERT_ORDERING = "invalid";
    const { parseAppConfigZod } = await freshImport();

    expect(() => parseAppConfigZod()).toThrow(/qdrantTune/i);
  });

  it("QDRANT_TUNE_DELETE_CONCURRENCY falls back through QDRANT_DELETE_CONCURRENCY then DELETE_CONCURRENCY", async () => {
    process.env.DELETE_CONCURRENCY = "16";
    const { parseAppConfigZod } = await freshImport();
    const { qdrantTune, deprecations } = parseAppConfigZod();

    expect(qdrantTune.deleteConcurrency).toBe(16);
    expect(deprecations).toContainEqual({
      oldName: "DELETE_CONCURRENCY",
      newName: "QDRANT_TUNE_DELETE_CONCURRENCY",
    });
  });

  it("new name takes priority over old names", async () => {
    process.env.QDRANT_TUNE_UPSERT_BATCH_SIZE = "300";
    process.env.QDRANT_UPSERT_BATCH_SIZE = "150";
    process.env.CODE_BATCH_SIZE = "200";
    const { parseAppConfigZod } = await freshImport();
    const { qdrantTune, deprecations } = parseAppConfigZod();

    expect(qdrantTune.upsertBatchSize).toBe(300);
    expect(deprecations.filter((d) => d.oldName === "QDRANT_UPSERT_BATCH_SIZE")).toHaveLength(0);
    expect(
      deprecations.filter((d) => d.oldName === "CODE_BATCH_SIZE" && d.newName === "QDRANT_TUNE_UPSERT_BATCH_SIZE"),
    ).toHaveLength(0);
  });
});

describe("getConfigDump", () => {
  it("returns flat key-value map", async () => {
    const { getConfigDump } = await freshImport();

    const dump = getConfigDump({
      core: { debug: false, qdrantUrl: "http://localhost:6333" },
      embedding: { provider: "ollama", tune: { batchSize: 1024 } },
      ingest: { tune: { pipelineConcurrency: 1 } },
    });

    expect(dump).toEqual({
      "core.debug": false,
      "core.qdrantUrl": "http://localhost:6333",
      "embedding.provider": "ollama",
      "embedding.tune.batchSize": 1024,
      "ingest.tune.pipelineConcurrency": 1,
    });
  });
});

describe("printDeprecationWarnings", () => {
  it("outputs to stderr when there are deprecation notices", async () => {
    const { printDeprecationWarnings } = await freshImport();
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    printDeprecationWarnings([{ oldName: "TRANSPORT_MODE", newName: "SERVER_TRANSPORT" }]);

    expect(stderrSpy).toHaveBeenCalled();
    const output = stderrSpy.mock.calls.map((c) => String(c[0])).join("");
    expect(output).toContain("TRANSPORT_MODE");
    expect(output).toContain("SERVER_TRANSPORT");

    stderrSpy.mockRestore();
  });

  it("does nothing when notices array is empty", async () => {
    const { printDeprecationWarnings } = await freshImport();
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    printDeprecationWarnings([]);

    expect(stderrSpy).not.toHaveBeenCalled();

    stderrSpy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// Explicit env source. A long-lived MCP server parses a request-scoped config
// from a per-project env map, so the parse cannot read process.env for that
// caller — reading the global would be the race (tea-rags-mcp-pmfm4).
// ---------------------------------------------------------------------------

describe("parseAppConfigZod with an explicit env source", () => {
  it("reads values from the supplied map instead of process.env", async () => {
    const { parseAppConfigZod } = await freshImport();
    process.env.INGEST_CHUNK_OVERLAP = "300";

    const config = parseAppConfigZod({ INGEST_CHUNK_OVERLAP: "450", INGEST_PIPELINE_CONCURRENCY: "6" });

    expect(config.ingest.chunkOverlap).toBe(450);
    expect(config.ingest.tune.pipelineConcurrency).toBe(6);
  });

  it("resolves deprecated spellings from the supplied map too", async () => {
    const { parseAppConfigZod } = await freshImport();

    const config = parseAppConfigZod({ CODE_CHUNK_OVERLAP: "111" });

    expect(config.ingest.chunkOverlap).toBe(111);
    expect(config.deprecations.map((d) => d.oldName)).toContain("CODE_CHUNK_OVERLAP");
  });

  it("still reads process.env when no source is supplied", async () => {
    const { parseAppConfigZod } = await freshImport();
    process.env.INGEST_CHUNK_OVERLAP = "222";

    expect(parseAppConfigZod().ingest.chunkOverlap).toBe(222);
  });
});

describe("parseAppConfigZod — LLAMA_SERVER_MANAGED marker (bd tea-rags-mcp-t1f10)", () => {
  const EXTERNAL = {
    EMBEDDING_BASE_URL: "http://192.168.1.71:8091",
    EMBEDDING_FALLBACK_URL: "http://192.168.1.71:8092",
  };

  it.each(["true", "1"])("LLAMA_SERVER_MANAGED=%s closes the choice on a managed llama-server pool", async (value) => {
    const { parseAppConfigZod } = await freshImport();
    const { embedding, flags } = parseAppConfigZod({ ...EXTERNAL, LLAMA_SERVER_MANAGED: value });
    expect(embedding.provider).toBe("llama-server");
    expect(embedding.llamaServerManaged).toBe(true);
    expect(embedding.baseUrl).toBeUndefined();
    expect(embedding.fallbackBaseUrl).toBeUndefined();
    expect(flags.explicitEnvKeys).toContain("LLAMA_SERVER_MANAGED");
  });

  it("the marker keeps an explicit EMBEDDING_PROVIDER=llama-server", async () => {
    const { parseAppConfigZod } = await freshImport();
    const { embedding } = parseAppConfigZod({ EMBEDDING_PROVIDER: "llama-server", LLAMA_SERVER_MANAGED: "true" });
    expect(embedding.provider).toBe("llama-server");
    expect(embedding.llamaServerManaged).toBe(true);
  });

  it("rejects the marker beside another explicit provider", async () => {
    const { parseAppConfigZod } = await freshImport();
    expect(() => parseAppConfigZod({ EMBEDDING_PROVIDER: "ollama", LLAMA_SERVER_MANAGED: "true" })).toThrow(
      /Invalid value.*for configuration field "embedding"/i,
    );
  });

  it("rejects a marker value that is not a boolean", async () => {
    const { parseAppConfigZod } = await freshImport();
    expect(() => parseAppConfigZod({ LLAMA_SERVER_MANAGED: "yes" })).toThrow(
      /Invalid value.*for configuration field "embedding\./i,
    );
  });

  it.each(["false", "0"])(
    "LLAMA_SERVER_MANAGED=%s leaves today's config: endpoints kept, nothing marked",
    async (value) => {
      const { parseAppConfigZod } = await freshImport();
      const { embedding } = parseAppConfigZod({ ...EXTERNAL, LLAMA_SERVER_MANAGED: value });
      expect(embedding.provider).toBeUndefined();
      expect(embedding.llamaServerManaged).toBeUndefined();
      expect(embedding.baseUrl).toBe(EXTERNAL.EMBEDDING_BASE_URL);
      expect(embedding.fallbackBaseUrl).toBe(EXTERNAL.EMBEDDING_FALLBACK_URL);
    },
  );

  it("without the marker the config is unchanged: no managed flag, endpoints kept", async () => {
    const { parseAppConfigZod } = await freshImport();
    const { embedding } = parseAppConfigZod({ ...EXTERNAL });
    expect(embedding.llamaServerManaged).toBeUndefined();
    expect(embedding.baseUrl).toBe(EXTERNAL.EMBEDDING_BASE_URL);
  });
});
