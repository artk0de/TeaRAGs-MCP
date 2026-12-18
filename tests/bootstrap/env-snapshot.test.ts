/**
 * buildRegistryEnvSnapshot — the full effective env set for the registry.
 *
 * Spec (tea-rags-mcp-9vpnz, user-confirmed): the project registry persists
 * ABSOLUTELY ALL envs the indexing run effectively lived with — identity,
 * operating modes, codegraph, trajectory, tuning — code defaults
 * MATERIALIZED, not just "actually set" keys — so a bare-env reindex
 * reproduces the last run's configuration exactly. Built from the PARSED zod
 * config (single source of truth for defaults), keys normalized to CANONICAL
 * spellings. The only kinds outside the mechanism: secrets and
 * server/process knobs.
 *
 * Deliberate gaps: DEDICATED_FIELD_ENV_KEYS live in dedicated
 * CollectionEntry fields (composed back at replay); ADAPTIVE_DEFAULT_ENV_KEYS
 * are materialized only when user-set; optional keys with no default are
 * skipped while unset.
 */

import { describe, expect, it } from "vitest";

import { buildPinnedRegistryEnvSnapshot, buildRegistryEnvSnapshot } from "../../src/bootstrap/config/env-snapshot.js";
import { parseAppConfigZod } from "../../src/bootstrap/config/parse.js";
import { resolveRegistryEnvCodeDefaults } from "../../src/bootstrap/config/registry-env-code-defaults.js";
import {
  codegraphSchema,
  embeddingSchema,
  ingestSchema,
  qdrantTuneSchema,
  trajectoryGitSchema,
  vcsSchema,
} from "../../src/bootstrap/config/schemas.js";
import { resolveDomainEnvCodeDefaults } from "../../src/core/api/internal/domain-env-code-defaults.js";
import {
  ADAPTIVE_DEFAULT_ENV_KEYS,
  DEDICATED_FIELD_ENV_KEYS,
  REGISTRY_ENV_GROUPS,
} from "../../src/core/domains/maintenance/registry/env-groups.js";
import { replayRegistryEnv } from "../../src/core/domains/maintenance/registry/env-replay.js";

const bareFlags = {
  userSetBatchSize: false,
  userSetChunkSize: false,
  userSetDeleteBatchSize: false,
  userSetDeleteConcurrency: false,
};

const bareConfig = () => ({
  vcs: vcsSchema.parse({}),
  trajectoryGit: trajectoryGitSchema.parse({}),
  ingest: ingestSchema.parse({ tune: {} }),
  embedding: embeddingSchema.parse({ tune: {} }),
  codegraph: codegraphSchema.parse({}),
  qdrantTune: qdrantTuneSchema.parse({}),
  flags: { ...bareFlags },
});

describe("buildRegistryEnvSnapshot", () => {
  it("materializes code defaults for every statically-defaulted canonical key (bare config)", () => {
    const snapshot = buildRegistryEnvSnapshot(bareConfig(), resolveDomainEnvCodeDefaults());
    expect(snapshot).toMatchObject({
      GIT_ADAPTER: "git",
      EMBEDDING_DEVICE: "auto",
      OLLAMA_LEGACY_API: "false",
      OLLAMA_NUM_GPU: "999",
      EMBEDDING_AUTO_PULL: "true",
      TRAJECTORY_GIT_ENABLED: "true",
      TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS: "12",
      TRAJECTORY_GIT_LOG_TIMEOUT_MS: "60000",
      TRAJECTORY_GIT_CHUNK_CONCURRENCY: "10",
      TRAJECTORY_GIT_CHUNK_MAX_AGE_MONTHS: "6",
      TRAJECTORY_GIT_CHUNK_TIMEOUT_MS: "120000",
      TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES: "5000",
      TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS: "false",
      TRAJECTORY_GIT_ANCHOR: "now",
      INGEST_ENABLE_AST: "true",
      INGEST_ENABLE_HYBRID: "true",
      INGEST_PIPELINE_CONCURRENCY: "1",
      INGEST_TUNE_FILE_CONCURRENCY: "50",
      INGEST_TUNE_IO_CONCURRENCY: "50",
      INGEST_TUNE_ENRICHMENT_POOL_SIZE: "4",
      INGEST_CHUNK_OVERLAP: "300",
      CODEGRAPH_DB_MEMORY_LIMIT: "2GB",
      CODEGRAPH_DB_MEMORY_LIMIT_MAX: "4GB",
      CODEGRAPH_DB_THREADS: "2",
      CODEGRAPH_AMBIGUOUS_RESOLVE_MODE: "strict",
      CODEGRAPH_RUST_DRIVER: "true",
      CODEGRAPH_RUST_DRIVER_TIMEOUT_SEC: "3600",
      CODEGRAPH_RUST_DRIVER_MAX_RSS_MB: "12288",
      EMBEDDING_TUNE_BATCH_TIMEOUT_MS: "2000",
      EMBEDDING_TUNE_RETRY_ATTEMPTS: "3",
      EMBEDDING_TUNE_RETRY_DELAY_MS: "1000",
      EMBEDDING_TUNE_HEALTH_CHECK_RETRY_ATTEMPTS: "3",
      EMBEDDING_TUNE_HEALTH_CHECK_RETRY_DELAY_MS: "250",
      EMBEDDING_TUNE_UNAVAILABLE_RETRY_MAX_WAIT_MS: "240000",
      EMBEDDING_TUNE_UNAVAILABLE_RETRY_BASE_DELAY_MS: "2000",
      EMBEDDING_TUNE_FAILOVER_CONSECUTIVE_FAILURES: "3",
      EMBEDDING_TUNE_STATIC: "false",
      QDRANT_TUNE_UPSERT_BATCH_SIZE: "100",
      QDRANT_TUNE_UPSERT_FLUSH_INTERVAL_MS: "500",
      QDRANT_TUNE_UPSERT_ORDERING: "weak",
      QDRANT_TUNE_DELETE_FLUSH_TIMEOUT_MS: "1000",
      QDRANT_QUANTIZATION_SCALAR: "false",
      QDRANT_TURBO_QUANT: "true",
      QDRANT_LOW_MEMORY: "false",
    });
    // Machine-adaptive but registry is machine-local: chunker pool size is
    // materialized at its resolved value (min(4, cpus-1) on this machine).
    expect(snapshot.INGEST_TUNE_CHUNKER_POOL_SIZE).toMatch(/^\d+$/);
  });

  it("never emits identity keys — they live in dedicated CollectionEntry fields", () => {
    const snapshot = buildRegistryEnvSnapshot(bareConfig(), resolveDomainEnvCodeDefaults());
    for (const key of DEDICATED_FIELD_ENV_KEYS) {
      expect(snapshot).not.toHaveProperty(key);
    }
  });

  it("omits runtime-adaptive keys when the user did not set them (flags false)", () => {
    const snapshot = buildRegistryEnvSnapshot(bareConfig(), resolveDomainEnvCodeDefaults());
    for (const key of ADAPTIVE_DEFAULT_ENV_KEYS) {
      expect(snapshot).not.toHaveProperty(key);
    }
  });

  it("materializes runtime-adaptive keys at their config values when user-set (flags true)", () => {
    const cfg = bareConfig();
    cfg.flags = {
      userSetBatchSize: true,
      userSetChunkSize: true,
      userSetDeleteBatchSize: true,
      userSetDeleteConcurrency: true,
    };
    const snapshot = buildRegistryEnvSnapshot(cfg, resolveDomainEnvCodeDefaults());
    expect(snapshot.EMBEDDING_TUNE_BATCH_SIZE).toBe("1024");
    expect(snapshot.INGEST_CHUNK_SIZE).toBe("2500");
    expect(snapshot.QDRANT_TUNE_DELETE_BATCH_SIZE).toBe("500");
    expect(snapshot.QDRANT_TUNE_DELETE_CONCURRENCY).toBe("8");
  });

  it("omits optional no-default keys while unset, includes them when set", () => {
    const bare = buildRegistryEnvSnapshot(bareConfig(), resolveDomainEnvCodeDefaults());
    for (const key of [
      "EMBEDDING_DIMENSIONS",
      "EMBEDDING_TUNE_MIN_BATCH_SIZE",
      "EMBEDDING_TUNE_MAX_REQUESTS_PER_MINUTE",
      "CODE_TEST_PATHS",
      "CODEGRAPH_DB_PATH",
      "CODEGRAPH_CUSTOM_EXCLUDE",
      "CODEGRAPH_RUST_DRIVER_PATH",
      "CODEGRAPH_RUST_DRIVER_JOBS",
      "QDRANT_MAX_RESIDENT_MEMORY_PERCENT",
      "QDRANT_SEARCH_MAX_BATCHSIZE",
    ]) {
      expect(bare).not.toHaveProperty(key);
    }

    const cfg = bareConfig();
    cfg.embedding = embeddingSchema.parse({
      dimensions: "768",
      tune: { minBatchSize: "8", maxRequestsPerMinute: "600" },
    });
    cfg.ingest = ingestSchema.parse({ testPaths: "spec/,test/", tune: {} });
    cfg.codegraph = codegraphSchema.parse({
      dbPath: "/tmp/cg",
      customExcludePatterns: "vendor/**,generated/**",
      rustDriver: { path: "/opt/drv/tea-rags-rustc-driver", jobs: "3" },
    });
    cfg.qdrantTune = qdrantTuneSchema.parse({ maxResidentMemoryPercent: "80", searchMaxBatchsize: "64" });
    const set = buildRegistryEnvSnapshot(cfg, resolveDomainEnvCodeDefaults());
    expect(set.CODEGRAPH_RUST_DRIVER_PATH).toBe("/opt/drv/tea-rags-rustc-driver");
    expect(set.CODEGRAPH_RUST_DRIVER_JOBS).toBe("3");
    expect(set.EMBEDDING_DIMENSIONS).toBe("768");
    expect(set.EMBEDDING_TUNE_MIN_BATCH_SIZE).toBe("8");
    expect(set.EMBEDDING_TUNE_MAX_REQUESTS_PER_MINUTE).toBe("600");
    expect(set.CODE_TEST_PATHS).toBe("spec/,test/");
    expect(set.CODEGRAPH_DB_PATH).toBe("/tmp/cg");
    expect(set.CODEGRAPH_CUSTOM_EXCLUDE).toBe("vendor/**,generated/**");
    expect(set.QDRANT_MAX_RESIDENT_MEMORY_PERCENT).toBe("80");
    expect(set.QDRANT_SEARCH_MAX_BATCHSIZE).toBe("64");
  });

  it("reflects explicit config values, not defaults (env-tuned run persists its env)", () => {
    const cfg = bareConfig();
    cfg.vcs = vcsSchema.parse({ adapter: "es-git" });
    cfg.trajectoryGit = trajectoryGitSchema.parse({ chunkConcurrency: "20", enabled: "false" });
    cfg.ingest = ingestSchema.parse({ enableHybrid: "false", tune: { pipelineConcurrency: "8" } });
    cfg.codegraph = codegraphSchema.parse({ ambiguousResolveMode: "first" });
    const snapshot = buildRegistryEnvSnapshot(cfg, resolveDomainEnvCodeDefaults());
    expect(snapshot.GIT_ADAPTER).toBe("es-git");
    expect(snapshot.TRAJECTORY_GIT_CHUNK_CONCURRENCY).toBe("20");
    expect(snapshot.TRAJECTORY_GIT_ENABLED).toBe("false");
    expect(snapshot.INGEST_ENABLE_HYBRID).toBe("false");
    expect(snapshot.INGEST_PIPELINE_CONCURRENCY).toBe("8");
    expect(snapshot.CODEGRAPH_AMBIGUOUS_RESOLVE_MODE).toBe("first");
  });

  it("covers EVERY non-dedicated canonical group key exactly when everything is set (drift guard)", () => {
    // A fully-pinned config (adaptive flags on, optionals set) must produce a
    // snapshot whose key set is exactly the canonical key set of
    // REGISTRY_ENV_GROUPS minus the dedicated-field identity keys — a new
    // group without a builder mapping (or vice versa) fails here instead of
    // silently dropping the key.
    const cfg = bareConfig();
    cfg.flags = {
      userSetBatchSize: true,
      userSetChunkSize: true,
      userSetDeleteBatchSize: true,
      userSetDeleteConcurrency: true,
    };
    cfg.embedding = embeddingSchema.parse({
      provider: "ollama",
      dimensions: "768",
      tune: { minBatchSize: "8", maxRequestsPerMinute: "600" },
    });
    cfg.ingest = ingestSchema.parse({ testPaths: "spec/", tune: {} });
    cfg.codegraph = codegraphSchema.parse({
      dbPath: "/tmp/cg",
      customExcludePatterns: "vendor/**",
      rustDriver: { path: "/opt/drv/tea-rags-rustc-driver", jobs: "2" },
      residual: {
        kevUrls: "http://gpu:8090",
        kevSessionUrl: "http://gpu:8008",
        kevSessionToken: "s3cret",
        namePriorAcceptThreshold: "0.55",
      },
    });
    cfg.qdrantTune = qdrantTuneSchema.parse({ maxResidentMemoryPercent: "80", searchMaxBatchsize: "64" });
    const snapshot = buildRegistryEnvSnapshot(cfg, resolveDomainEnvCodeDefaults());
    const expected = REGISTRY_ENV_GROUPS.map((g) => g.canonical)
      .filter((key) => !DEDICATED_FIELD_ENV_KEYS.has(key))
      .sort();
    expect(Object.keys(snapshot).sort()).toEqual(expected);
  });

  it("records the Kev session broker URL but never its token", () => {
    const cfg = bareConfig();
    cfg.codegraph = codegraphSchema.parse({
      residual: { kevSessionUrl: "http://gpu:8008", kevSessionToken: "s3cret" },
    });

    const snapshot = buildRegistryEnvSnapshot(cfg, resolveDomainEnvCodeDefaults());

    expect(snapshot.CODEGRAPH_RESIDUAL_KEV_SESSION_URL).toBe("http://gpu:8008");
    expect(JSON.stringify(snapshot)).not.toContain("s3cret");
  });

  it("emits only canonical keys — deprecated alias spellings never appear", () => {
    const snapshot = buildRegistryEnvSnapshot(bareConfig(), resolveDomainEnvCodeDefaults());
    const aliases = new Set(REGISTRY_ENV_GROUPS.flatMap((g) => [...g.aliases]));
    for (const key of Object.keys(snapshot)) {
      expect(aliases.has(key)).toBe(false);
    }
  });
});

/**
 * INGEST_PIPELINE_CONCURRENCY explicit-vs-unset across the registry: unset
 * lets the embed concurrency climb to an implicit ceiling, explicit is a hard
 * cap — so a registry round trip must never turn one into the other.
 */
describe("buildRegistryEnvSnapshot — provider auto-detect and llama-server pool env", () => {
  it("omits EMBEDDING_PROVIDER when the provider is unset, so the registry never pins an auto-detect", () => {
    const snapshot = buildRegistryEnvSnapshot(bareConfig(), resolveDomainEnvCodeDefaults());
    expect(snapshot).not.toHaveProperty("EMBEDDING_PROVIDER");
  });

  it("records an explicitly configured provider", () => {
    const cfg = bareConfig();
    cfg.embedding = embeddingSchema.parse({ provider: "llama-server", tune: {} });
    const snapshot = buildRegistryEnvSnapshot(cfg, resolveDomainEnvCodeDefaults());
    expect(snapshot.EMBEDDING_PROVIDER).toBe("llama-server");
  });

  it("emits LLAMA_SERVER_INSTANCES and LLAMA_SERVER_IDLE_SECONDS when set", () => {
    const cfg = bareConfig();
    cfg.embedding = embeddingSchema.parse({ llamaServerInstances: "4", llamaServerIdleSeconds: "-1", tune: {} });
    const snapshot = buildRegistryEnvSnapshot(cfg, resolveDomainEnvCodeDefaults());
    expect(snapshot.LLAMA_SERVER_INSTANCES).toBe("4");
    expect(snapshot.LLAMA_SERVER_IDLE_SECONDS).toBe("-1");
  });
});

describe("LLAMA_SERVER_MANAGED through the registry snapshot (bd tea-rags-mcp-t1f10)", () => {
  const bareEnv = (): Record<string, string> => ({ HOME: "/tmp/tea-rags-env-snapshot-test" });

  it("pins an explicit marker, so the next run's record() keeps the project managed", () => {
    const pinned = buildPinnedRegistryEnvSnapshot(
      parseAppConfigZod({ ...bareEnv(), LLAMA_SERVER_MANAGED: "true" }),
      resolveDomainEnvCodeDefaults(),
    );
    expect(pinned.LLAMA_SERVER_MANAGED).toBe("true");
  });

  it("a run that did not set the marker materializes its default and pins nothing", () => {
    const config = parseAppConfigZod(bareEnv());
    expect(buildRegistryEnvSnapshot(config, resolveDomainEnvCodeDefaults()).LLAMA_SERVER_MANAGED).toBe("false");
    expect(buildPinnedRegistryEnvSnapshot(config, resolveDomainEnvCodeDefaults())).not.toHaveProperty(
      "LLAMA_SERVER_MANAGED",
    );
  });
});

describe("INGEST_PIPELINE_CONCURRENCY through the registry", () => {
  const bareEnv = (): Record<string, string> => ({ HOME: "/tmp/tea-rags-env-snapshot-test" });

  it("an unset run pins nothing, so its replay stays unset", () => {
    const pinned = buildPinnedRegistryEnvSnapshot(parseAppConfigZod(bareEnv()), resolveDomainEnvCodeDefaults());
    expect(pinned).not.toHaveProperty("INGEST_PIPELINE_CONCURRENCY");

    const env = bareEnv();
    replayRegistryEnv(pinned, env);
    expect(parseAppConfigZod(env).flags.userSetPipelineConcurrency).toBe(false);
  });

  it("an explicit run pins its value under the canonical key, and the replay stays explicit", () => {
    const pinned = buildPinnedRegistryEnvSnapshot(
      parseAppConfigZod({ ...bareEnv(), EMBEDDING_CONCURRENCY: "1" }),
      resolveDomainEnvCodeDefaults(),
    );
    expect(pinned).toMatchObject({ INGEST_PIPELINE_CONCURRENCY: "1" });

    const env = bareEnv();
    replayRegistryEnv(pinned, env);
    const replayed = parseAppConfigZod(env);
    expect(replayed.flags.userSetPipelineConcurrency).toBe(true);
    expect(replayed.ingest.tune.pipelineConcurrency).toBe(1);
  });

  it("keeps the code default '1' in the default snapshot, so the env-pin migration drops pre-h4l6k frozen pins", () => {
    expect(resolveRegistryEnvCodeDefaults(resolveDomainEnvCodeDefaults(), bareEnv())).toMatchObject({
      INGEST_PIPELINE_CONCURRENCY: "1",
    });
  });
});
