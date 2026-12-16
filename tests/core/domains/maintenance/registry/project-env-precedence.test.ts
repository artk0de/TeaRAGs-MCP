/**
 * Run-mode precedence matrix (bd tea-rags-mcp-fl2q.1.2, spec §2).
 *
 * live    — index-shaping groups: config.local > config > registry stamp > default
 *           (env never beats a stamp that pins a differing value); identity is held
 *           at the stamp even over project config, the differing declaration is
 *           reported as drift.
 * rebuild — config.local > config > env > registry.
 * runtime — config > env > registry in both modes.
 *
 * "Winner" is the value the run sees: the resolved overlay laid over the ambient
 * env the way `ProjectIngestFactory` lays it (whole alias groups replaced).
 */

import { describe, expect, it } from "vitest";

import type { ProjectConfigEnv } from "../../../../../src/core/contracts/types/project-config.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import { registryEnvGroupMembers } from "../../../../../src/core/domains/maintenance/registry/env-groups.js";
import { resolveProjectEnv } from "../../../../../src/core/domains/maintenance/registry/env-resolution.js";

const URL_A = "http://model-a:8080";
const URL_ENV = "http://env-host:8080";
const URL_CONFIG = "http://config-host:8080";

function entry(over: Partial<CollectionEntry>): CollectionEntry {
  return {
    collectionName: "code_x",
    path: "/repo",
    name: null,
    embeddingModel: "model-a",
    embeddingDimensions: 768,
    qdrantUrl: "http://127.0.0.1:6333",
    indexedAt: "2026-06-01T00:00:00Z",
    teaRagsVersion: "1.31.1",
    chunksCount: 10,
    ...over,
  };
}

function config(
  env: Record<string, string>,
  source: "config.yml" | "config.local.yml" = "config.yml",
): ProjectConfigEnv {
  return { env, sourceOf: Object.fromEntries(Object.keys(env).map((key) => [key, source])) };
}

/** The env the run sees: overlay over ambient, each overlay key replacing its whole alias group. */
function effective(ambient: Record<string, string>, overlay: Record<string, string>): Record<string, string> {
  const base = { ...ambient };
  for (const key of Object.keys(overlay)) {
    for (const member of registryEnvGroupMembers(key)) delete base[member];
  }
  return { ...base, ...overlay };
}

const CHUNK_STAMP = entry({ env: { INGEST_CHUNK_SIZE: "4500" } });
const CONC_STAMP = entry({
  env: { INGEST_PIPELINE_CONCURRENCY: "4" },
  operatorPinnedEnvKeys: ["INGEST_PIPELINE_CONCURRENCY"],
});
const MODEL_STAMP = entry({ embeddingModel: "model-a", embeddingBaseUrl: URL_A });

describe("resolveProjectEnv — run-mode precedence matrix", () => {
  it("row 1: live — the stamp's chunk size beats env", () => {
    const ambient = { INGEST_CHUNK_SIZE: "2000" };
    const { overlay, identityDrift } = resolveProjectEnv(CHUNK_STAMP, ambient, "live");
    expect(effective(ambient, overlay).INGEST_CHUNK_SIZE).toBe("4500");
    expect(identityDrift).toEqual([]);
  });

  it("row 2: rebuild — env beats the stamp's chunk size", () => {
    const ambient = { INGEST_CHUNK_SIZE: "2000" };
    const { overlay, identityDrift } = resolveProjectEnv(CHUNK_STAMP, ambient, "rebuild");
    expect(effective(ambient, overlay).INGEST_CHUNK_SIZE).toBe("2000");
    expect(identityDrift).toEqual([]);
  });

  it("row 3: live — project config beats the stamp and env", () => {
    const ambient = { INGEST_CHUNK_SIZE: "2000" };
    const { overlay, identityDrift } = resolveProjectEnv(
      CHUNK_STAMP,
      ambient,
      "live",
      config({ INGEST_CHUNK_SIZE: "3000" }),
    );
    expect(effective(ambient, overlay).INGEST_CHUNK_SIZE).toBe("3000");
    expect(identityDrift).toEqual([]);
  });

  it("row 4: live — config.local beats config.yml", () => {
    const ambient = {};
    // ProjectConfigDir already merged the overlay: config.yml 3000, config.local.yml 3500.
    const { overlay, identityDrift } = resolveProjectEnv(
      CHUNK_STAMP,
      ambient,
      "live",
      config({ INGEST_CHUNK_SIZE: "3500" }, "config.local.yml"),
    );
    expect(effective(ambient, overlay).INGEST_CHUNK_SIZE).toBe("3500");
    expect(identityDrift).toEqual([]);
  });

  it("row 5: rebuild — project config beats env", () => {
    const ambient = { INGEST_CHUNK_SIZE: "2000" };
    const { overlay, identityDrift } = resolveProjectEnv(
      CHUNK_STAMP,
      ambient,
      "rebuild",
      config({ INGEST_CHUNK_SIZE: "3000" }),
    );
    expect(effective(ambient, overlay).INGEST_CHUNK_SIZE).toBe("3000");
    expect(identityDrift).toEqual([]);
  });

  it("row 6: live — a runtime group keeps env over the stamp", () => {
    const ambient = { INGEST_PIPELINE_CONCURRENCY: "8" };
    const { overlay, identityDrift } = resolveProjectEnv(CONC_STAMP, ambient, "live");
    expect(effective(ambient, overlay).INGEST_PIPELINE_CONCURRENCY).toBe("8");
    expect(identityDrift).toEqual([]);
  });

  it("row 7: live — a runtime group takes project config over env", () => {
    const ambient = { INGEST_PIPELINE_CONCURRENCY: "8" };
    const { overlay, identityDrift } = resolveProjectEnv(
      CONC_STAMP,
      ambient,
      "live",
      config({ INGEST_PIPELINE_CONCURRENCY: "6" }),
    );
    expect(effective(ambient, overlay).INGEST_PIPELINE_CONCURRENCY).toBe("6");
    expect(identityDrift).toEqual([]);
  });

  it("row 8: live — an env model is held at the stamp, its endpoint dropped, drift reported from env", () => {
    const ambient = { EMBEDDING_MODEL: "model-b", EMBEDDING_BASE_URL: URL_ENV };
    const { overlay, identityDrift } = resolveProjectEnv(MODEL_STAMP, ambient, "live");
    const env = effective(ambient, overlay);
    expect(env.EMBEDDING_MODEL).toBe("model-a");
    expect(env.EMBEDDING_BASE_URL).toBe(URL_A);
    expect(identityDrift).toEqual([{ key: "EMBEDDING_MODEL", declared: "model-b", indexed: "model-a", source: "env" }]);
  });

  it("row 9: live — a config model is held at the stamp, its endpoint dropped, drift reported from config", () => {
    const ambient = {};
    const { overlay, identityDrift } = resolveProjectEnv(
      MODEL_STAMP,
      ambient,
      "live",
      config({ EMBEDDING_MODEL: "model-b", EMBEDDING_BASE_URL: URL_CONFIG }),
    );
    const env = effective(ambient, overlay);
    expect(env.EMBEDDING_MODEL).toBe("model-a");
    expect(env.EMBEDDING_BASE_URL).toBe(URL_A);
    expect(identityDrift).toEqual([
      { key: "EMBEDDING_MODEL", declared: "model-b", indexed: "model-a", source: "config.yml" },
    ]);
  });

  it("row 10: rebuild — an env model replaces the stamped one", () => {
    const ambient = { EMBEDDING_MODEL: "model-b" };
    const { overlay, identityDrift } = resolveProjectEnv(MODEL_STAMP, ambient, "rebuild");
    expect(effective(ambient, overlay).EMBEDDING_MODEL).toBe("model-b");
    expect(identityDrift).toEqual([]);
  });

  it("row 11: rebuild — a config model beats env and the stamp", () => {
    const ambient = { EMBEDDING_MODEL: "model-b" };
    const { overlay, identityDrift } = resolveProjectEnv(
      MODEL_STAMP,
      ambient,
      "rebuild",
      config({ EMBEDDING_MODEL: "model-c" }),
    );
    expect(effective(ambient, overlay).EMBEDDING_MODEL).toBe("model-c");
    expect(identityDrift).toEqual([]);
  });

  it("row 12: live — a model equal to the stamp is no drift, and the config endpoint applies", () => {
    const ambient = { EMBEDDING_MODEL: "model-a" };
    const { overlay, identityDrift } = resolveProjectEnv(
      MODEL_STAMP,
      ambient,
      "live",
      config({ EMBEDDING_MODEL: "model-a", EMBEDDING_BASE_URL: URL_CONFIG }),
    );
    const env = effective(ambient, overlay);
    expect(env.EMBEDDING_MODEL).toBe("model-a");
    expect(env.EMBEDDING_BASE_URL).toBe(URL_CONFIG);
    expect(identityDrift).toEqual([]);
  });

  it("row 13: live — with no entry nothing is stamped, so env applies", () => {
    const ambient = { INGEST_CHUNK_SIZE: "2000" };
    const { overlay, identityDrift } = resolveProjectEnv(null, ambient, "live");
    expect(effective(ambient, overlay).INGEST_CHUNK_SIZE).toBe("2000");
    expect(identityDrift).toEqual([]);
  });

  it("row 14: live — a deprecated alias in env loses to the stamp, its whole group dropped", () => {
    const ambient = { CODE_CHUNK_SIZE: "2000" };
    const { overlay, identityDrift } = resolveProjectEnv(CHUNK_STAMP, ambient, "live");
    const env = effective(ambient, overlay);
    expect(env.INGEST_CHUNK_SIZE).toBe("4500");
    expect(env.CODE_CHUNK_SIZE).toBeUndefined();
    expect(identityDrift).toEqual([]);
  });
});
