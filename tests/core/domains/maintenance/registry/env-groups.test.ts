/**
 * REGISTRY_ENV_GROUPS — canonical/alias vocabulary of the FULL env surface
 * persisted to and replayed from the project registry (tea-rags-mcp-9vpnz).
 *
 * ONE general rule (`outer env > project registry env > code default`), one
 * mechanism, no "tuning" category. Groups mirror the alias families of
 * bootstrap/config/parse.ts so that:
 * - the snapshot builder (bootstrap/config/env-snapshot.ts) emits one
 *   CANONICAL key per group at its parsed effective value, and
 * - replay (cli/registry-env-replay.ts) can skip a whole group when ANY
 *   spelling is set in the ambient env.
 *
 * DEDICATED_FIELD_ENV_KEYS marks identity keys stored in dedicated
 * CollectionEntry fields; ADAPTIVE_DEFAULT_ENV_KEYS marks the groups whose
 * code default is runtime-adaptive (materialized only when user-set). The
 * only env kinds outside the mechanism: secrets and server/process knobs.
 */

import { describe, expect, it } from "vitest";

import {
  ADAPTIVE_DEFAULT_ENV_KEYS,
  DEDICATED_FIELD_ENV_KEYS,
  isBackendRegistryEnvKey,
  REGISTRY_ENV_ALLOWLIST,
  REGISTRY_ENV_GROUPS,
} from "../../../../../src/core/domains/maintenance/registry/env-groups.js";

describe("REGISTRY_ENV_GROUPS", () => {
  it("mirrors the alias families of bootstrap/config/parse.ts", () => {
    const byCanonical = new Map(REGISTRY_ENV_GROUPS.map((g) => [g.canonical, [...g.aliases]]));
    expect(byCanonical.get("GIT_ADAPTER")).toEqual([]);
    expect(byCanonical.get("EMBEDDING_BASE_URL")).toEqual(["OLLAMA_URL"]);
    expect(byCanonical.get("EMBEDDING_FALLBACK_URL")).toEqual(["OLLAMA_FALLBACK_URL"]);
    expect(byCanonical.get("TRAJECTORY_GIT_ENABLED")).toEqual(["CODE_ENABLE_GIT_METADATA"]);
    expect(byCanonical.get("TRAJECTORY_GIT_CHUNK_CONCURRENCY")).toEqual(["GIT_CHUNK_CONCURRENCY"]);
    expect(byCanonical.get("INGEST_ENABLE_AST")).toEqual(["CODE_ENABLE_AST"]);
    expect(byCanonical.get("INGEST_ENABLE_HYBRID")).toEqual(["CODE_ENABLE_HYBRID"]);
    expect(byCanonical.get("INGEST_PIPELINE_CONCURRENCY")).toEqual([
      "EMBEDDING_TUNE_CONCURRENCY",
      "EMBEDDING_CONCURRENCY",
    ]);
    expect(byCanonical.get("INGEST_TUNE_CHUNKER_POOL_SIZE")).toEqual(["CHUNKER_POOL_SIZE"]);
    expect(byCanonical.get("INGEST_CHUNK_SIZE")).toEqual(["CODE_CHUNK_SIZE"]);
    expect(byCanonical.get("EMBEDDING_TUNE_BATCH_SIZE")).toEqual(["EMBEDDING_BATCH_SIZE", "CODE_BATCH_SIZE"]);
    // CODE_BATCH_SIZE is deliberately a member of TWO groups (parse.ts feeds it
    // into both embedding batchSize and qdrant upsertBatchSize).
    expect(byCanonical.get("QDRANT_TUNE_UPSERT_BATCH_SIZE")).toEqual(["QDRANT_UPSERT_BATCH_SIZE", "CODE_BATCH_SIZE"]);
    expect(byCanonical.get("QDRANT_TUNE_DELETE_BATCH_SIZE")).toEqual(["QDRANT_DELETE_BATCH_SIZE", "DELETE_BATCH_SIZE"]);
  });

  it("has unique canonical keys", () => {
    const canonicals = REGISTRY_ENV_GROUPS.map((g) => g.canonical);
    expect(new Set(canonicals).size).toBe(canonicals.length);
  });

  it("covers the FULL indexing env surface: identity, modes, trajectory, ingest, codegraph, tuning", () => {
    const canonicals = new Set(REGISTRY_ENV_GROUPS.map((g) => g.canonical));
    for (const key of [
      // vcs
      "GIT_ADAPTER",
      // embedding identity (dedicated fields, same replay rule)
      "EMBEDDING_MODEL",
      "EMBEDDING_BASE_URL",
      "EMBEDDING_FALLBACK_URL",
      "QDRANT_URL",
      "CODEGRAPH_ENABLED",
      // embedding operating modes
      "EMBEDDING_PROVIDER",
      "EMBEDDING_DIMENSIONS",
      "EMBEDDING_DEVICE",
      "OLLAMA_LEGACY_API",
      "OLLAMA_NUM_GPU",
      "EMBEDDING_AUTO_PULL",
      // trajectoryGit
      "TRAJECTORY_GIT_ENABLED",
      "TRAJECTORY_GIT_CHUNK_CONCURRENCY",
      "TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS",
      "TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS",
      // ingest modes + tune + chunking
      "INGEST_ENABLE_AST",
      "INGEST_ENABLE_HYBRID",
      "CODE_TEST_PATHS",
      "INGEST_PIPELINE_CONCURRENCY",
      "INGEST_TUNE_CHUNKER_POOL_SIZE",
      "INGEST_TUNE_FILE_CONCURRENCY",
      "INGEST_TUNE_IO_CONCURRENCY",
      "INGEST_TUNE_ENRICHMENT_POOL_SIZE",
      "INGEST_CHUNK_SIZE",
      "INGEST_CHUNK_OVERLAP",
      // codegraph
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
      "CODEGRAPH_RESIDUAL_KEV_URL",
      "CODEGRAPH_RESIDUAL_KEV_THRESHOLD",
      "CODEGRAPH_RESIDUAL_CONCURRENCY",
      "CODEGRAPH_RESIDUAL_MENU_LIMIT",
      "CODEGRAPH_RESIDUAL_MIN_MENU",
      "CODEGRAPH_RESIDUAL_NONE_THRESHOLD",
      "CODEGRAPH_RESIDUAL_VERDICT_RETENTION_DAYS",
      "CODEGRAPH_RESIDUAL_KEV_SESSION_URL",
      // embedding.tune
      "EMBEDDING_TUNE_BATCH_SIZE",
      "EMBEDDING_TUNE_BATCH_TIMEOUT_MS",
      "EMBEDDING_TUNE_UNAVAILABLE_RETRY_MAX_WAIT_MS",
      "EMBEDDING_TUNE_FAILOVER_CONSECUTIVE_FAILURES",
      "EMBEDDING_TUNE_STATIC",
      // qdrantTune
      "QDRANT_TUNE_UPSERT_BATCH_SIZE",
      "QDRANT_TUNE_DELETE_CONCURRENCY",
      "QDRANT_QUANTIZATION_SCALAR",
      "QDRANT_TURBO_QUANT",
      "QDRANT_LOW_MEMORY",
    ]) {
      expect(canonicals).toContain(key);
    }
  });

  it("excludes secrets and server/process knobs — the only env kinds outside the mechanism", () => {
    for (const key of [
      "QDRANT_API_KEY",
      "OPENAI_API_KEY",
      "COHERE_API_KEY",
      "VOYAGE_API_KEY",
      "EMBEDDING_API_KEY",
      "CODEGRAPH_RESIDUAL_KEV_SESSION_TOKEN",
      "DEBUG",
      "SERVER_TRANSPORT",
      "SERVER_HTTP_PORT",
      "SERVER_HTTP_TIMEOUT_MS",
      "SERVER_PROMPTS_FILE",
    ]) {
      expect(REGISTRY_ENV_ALLOWLIST).not.toContain(key);
    }
  });
});

describe("REGISTRY_ENV_ALLOWLIST", () => {
  it("is derived from the groups — every canonical and alias spelling, nothing else", () => {
    const expected = new Set(REGISTRY_ENV_GROUPS.flatMap((g) => [g.canonical, ...g.aliases]));
    expect(new Set(REGISTRY_ENV_ALLOWLIST)).toEqual(expected);
  });
});

describe("DEDICATED_FIELD_ENV_KEYS", () => {
  it("marks exactly the identity keys stored in dedicated CollectionEntry fields", () => {
    expect([...DEDICATED_FIELD_ENV_KEYS].sort()).toEqual([
      "CODEGRAPH_ENABLED",
      "EMBEDDING_BASE_URL",
      "EMBEDDING_FALLBACK_URL",
      "EMBEDDING_MODEL",
      "QDRANT_URL",
    ]);
  });

  it("every dedicated key is a canonical group key (same replay rule applies)", () => {
    const canonicals = new Set(REGISTRY_ENV_GROUPS.map((g) => g.canonical));
    for (const key of DEDICATED_FIELD_ENV_KEYS) {
      expect(canonicals).toContain(key);
    }
  });
});

describe("ADAPTIVE_DEFAULT_ENV_KEYS", () => {
  it("marks exactly the four runtime-adaptive groups (matching the userSet* config flags)", () => {
    expect([...ADAPTIVE_DEFAULT_ENV_KEYS].sort()).toEqual([
      "EMBEDDING_TUNE_BATCH_SIZE",
      "INGEST_CHUNK_SIZE",
      "QDRANT_TUNE_DELETE_BATCH_SIZE",
      "QDRANT_TUNE_DELETE_CONCURRENCY",
    ]);
  });

  it("every adaptive key is a canonical group key", () => {
    const canonicals = new Set(REGISTRY_ENV_GROUPS.map((g) => g.canonical));
    for (const key of ADAPTIVE_DEFAULT_ENV_KEYS) {
      expect(canonicals).toContain(key);
    }
  });
});

describe("RegistryEnvGroup.consequence", () => {
  it("classifies every group by what a change to it invalidates", () => {
    const byCanonical = new Map(REGISTRY_ENV_GROUPS.map((g) => [g.canonical, g.consequence]));
    for (const g of REGISTRY_ENV_GROUPS) expect(g.consequence, g.canonical).toBeDefined();
    expect(byCanonical.get("INGEST_CHUNK_SIZE")).toBe("chunk-set");
    expect(byCanonical.get("CODE_TEST_PATHS")).toBe("chunk-set");
    expect(byCanonical.get("EMBEDDING_MODEL")).toBe("chunk-set");
    expect(byCanonical.get("TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS")).toBe("enrichment:git");
    expect(byCanonical.get("CODEGRAPH_AMBIGUOUS_RESOLVE_MODE")).toBe("enrichment:codegraph");
    // rustc call-site driver (bd s3i8m T8): where the driver lives, its parallelism and
    // budgets are runtime; whether the slot runs decides the Rust edges.
    expect(byCanonical.get("CODEGRAPH_RUST_DRIVER_PATH")).toBe("runtime");
    expect(byCanonical.get("CODEGRAPH_RUST_DRIVER_JOBS")).toBe("runtime");
    expect(byCanonical.get("CODEGRAPH_RUST_DRIVER_TIMEOUT_SEC")).toBe("runtime");
    expect(byCanonical.get("CODEGRAPH_RUST_DRIVER_MAX_RSS_MB")).toBe("runtime");
    expect(byCanonical.get("INGEST_TUNE_CHUNKER_POOL_SIZE")).toBe("runtime");
    expect(byCanonical.get("QDRANT_TURBO_QUANT")).toBe("runtime");
  });

  it("keeps the non-runtime classes to exactly the keys that change what lands in the index", () => {
    const classified = REGISTRY_ENV_GROUPS.filter((g) => g.consequence !== "runtime")
      .map((g) => `${g.consequence} ${g.canonical}`)
      .sort();
    expect(classified).toEqual([
      "chunk-set CODE_TEST_PATHS",
      "chunk-set EMBEDDING_DIMENSIONS",
      "chunk-set EMBEDDING_DOCUMENT_PREFIX",
      "chunk-set EMBEDDING_MODEL",
      "chunk-set EMBEDDING_POOLING",
      "chunk-set EMBEDDING_PROVIDER",
      "chunk-set INGEST_CHUNK_OVERLAP",
      "chunk-set INGEST_CHUNK_SIZE",
      "chunk-set INGEST_ENABLE_AST",
      "chunk-set INGEST_ENABLE_HYBRID",
      "chunk-set OLLAMA_QUANTIZATION",
      "enrichment:codegraph CODEGRAPH_AMBIGUOUS_RESOLVE_MODE",
      "enrichment:codegraph CODEGRAPH_CUSTOM_EXCLUDE",
      "enrichment:codegraph CODEGRAPH_ENABLED",
      "enrichment:codegraph CODEGRAPH_RUST_DRIVER",
      // Moves every window and age the git trajectory stamps (bd tea-rags-mcp-i6tkc).
      "enrichment:git TRAJECTORY_GIT_ANCHOR",
      "enrichment:git TRAJECTORY_GIT_CHUNK_MAX_AGE_MONTHS",
      "enrichment:git TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES",
      "enrichment:git TRAJECTORY_GIT_ENABLED",
      "enrichment:git TRAJECTORY_GIT_LOG_MAX_AGE_MONTHS",
      "enrichment:git TRAJECTORY_GIT_SQUASH_AWARE_SESSIONS",
    ]);
  });
});

describe("llama-server pool env groups", () => {
  it("declares LLAMA_SERVER_INSTANCES and LLAMA_SERVER_IDLE_SECONDS as runtime groups", () => {
    const byCanonical = new Map(REGISTRY_ENV_GROUPS.map((g) => [g.canonical, g]));
    expect(byCanonical.get("LLAMA_SERVER_INSTANCES")).toEqual({
      canonical: "LLAMA_SERVER_INSTANCES",
      aliases: [],
      consequence: "runtime",
    });
    expect(byCanonical.get("LLAMA_SERVER_IDLE_SECONDS")).toEqual({
      canonical: "LLAMA_SERVER_IDLE_SECONDS",
      aliases: [],
      consequence: "runtime",
    });
  });

  it("counts the llama-server pool keys as backend settings a new project may borrow", () => {
    expect(isBackendRegistryEnvKey("LLAMA_SERVER_IDLE_SECONDS")).toBe(true);
    expect(isBackendRegistryEnvKey("LLAMA_SERVER_INSTANCES")).toBe(true);
    expect(isBackendRegistryEnvKey("TRAJECTORY_GIT_ENABLED")).toBe(false);
  });
});

describe("LLAMA_SERVER_MANAGED env group (bd tea-rags-mcp-t1f10)", () => {
  it("declares the managed marker as a runtime group: it picks who serves the model, never which vectors", () => {
    const byCanonical = new Map(REGISTRY_ENV_GROUPS.map((g) => [g.canonical, g]));
    expect(byCanonical.get("LLAMA_SERVER_MANAGED")).toEqual({
      canonical: "LLAMA_SERVER_MANAGED",
      aliases: [],
      consequence: "runtime",
    });
  });

  it("counts the marker as a backend setting", () => {
    expect(isBackendRegistryEnvKey("LLAMA_SERVER_MANAGED")).toBe(true);
  });
});
