import { describe, expect, it } from "vitest";

import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import type { ProjectEnvMode } from "../../../../../src/core/domains/maintenance/registry/env-replay.js";
import {
  outerEnvForRegistryEntry,
  pickRegistryEntry,
  pickRegistryEnvSeed,
  resolveProjectEnv,
} from "../../../../../src/core/domains/maintenance/registry/env-resolution.js";
import { RegistryQdrantBackendUnresolvedError } from "../../../../../src/core/domains/maintenance/registry/errors.js";

function entry(over: Partial<CollectionEntry>): CollectionEntry {
  return {
    collectionName: "code_x",
    path: "/repo",
    name: null,
    embeddingModel: "jina-v2",
    embeddingDimensions: 768,
    qdrantUrl: "http://127.0.0.1:6333",
    indexedAt: "2026-06-01T00:00:00Z",
    teaRagsVersion: "1.31.1",
    chunksCount: 10,
    ...over,
  };
}

interface FakeRegistry {
  findByName: (n: string) => CollectionEntry | null;
  findByPath: (p: string) => CollectionEntry | null;
  list: () => CollectionEntry[];
  get: (collectionName: string) => CollectionEntry | null;
}

/**
 * `resolveProjectEnv`'s overlay. Defaults are those of the retired role shim
 * `resolveRegistryEnv` these pins were written against (bd tea-rags-mcp-fl2q.1.5):
 * `process.env` ambient, `rebuild` mode (the former `invocation` role).
 */
function overlayOf(
  e: CollectionEntry | null,
  ambient: NodeJS.ProcessEnv | Record<string, string> = process.env,
  mode: ProjectEnvMode = "rebuild",
): Record<string, string> {
  return resolveProjectEnv(e, ambient, mode).overlay;
}

describe("resolveProjectEnv", () => {
  it("maps registry fields to embedding + codegraph env vars", () => {
    const env = overlayOf(
      entry({
        embeddingModel: "m1",
        embeddingBaseUrl: "http://host:11434",
        embeddingFallbackUrl: "http://localhost:11434",
        codegraphEnabled: true,
      }),
    );
    expect(env).toEqual({
      EMBEDDING_MODEL: "m1",
      EMBEDDING_BASE_URL: "http://host:11434",
      EMBEDDING_FALLBACK_URL: "http://localhost:11434",
      QDRANT_URL: "http://127.0.0.1:6333",
      CODEGRAPH_ENABLED: "true",
    });
  });

  it("replays a recorded codegraph opt-out ahead of the default-on flag", () => {
    const env = overlayOf(entry({ codegraphEnabled: false }), {});
    expect(env.CODEGRAPH_ENABLED).toBe("false");
  });

  it("omits keys the entry does not carry", () => {
    const env = overlayOf(entry({ embeddingBaseUrl: undefined, embeddingFallbackUrl: undefined }));
    expect(env).toEqual({ EMBEDDING_MODEL: "jina-v2", QDRANT_URL: "http://127.0.0.1:6333" });
    expect("CODEGRAPH_ENABLED" in env).toBe(false);
  });

  it("returns an empty object for a null entry (empty registry)", () => {
    expect(overlayOf(null)).toEqual({});
  });

  it("injects the tuning snapshot keys verbatim so the worker runs with index-time tuning", () => {
    const env = overlayOf(
      entry({
        tuning: {
          TRAJECTORY_GIT_CHUNK_CONCURRENCY: "5",
          INGEST_TUNE_FILE_CONCURRENCY: "25",
          QDRANT_TUNE_UPSERT_BATCH_SIZE: "512",
        },
      }),
    );
    expect(env.TRAJECTORY_GIT_CHUNK_CONCURRENCY).toBe("5");
    expect(env.INGEST_TUNE_FILE_CONCURRENCY).toBe("25");
    expect(env.QDRANT_TUNE_UPSERT_BATCH_SIZE).toBe("512");
  });

  it("adds no tuning keys when the entry has no tuning snapshot (legacy entry)", () => {
    const env = overlayOf(entry({ embeddingBaseUrl: undefined, embeddingFallbackUrl: undefined }));
    expect(env).toEqual({ EMBEDDING_MODEL: "jina-v2", QDRANT_URL: "http://127.0.0.1:6333" });
  });

  it("skips empty-string tuning values (hand-edited registry) so they don't poison the env", () => {
    const env = overlayOf(entry({ tuning: { TRAJECTORY_GIT_CHUNK_CONCURRENCY: "" } }));
    expect("TRAJECTORY_GIT_CHUNK_CONCURRENCY" in env).toBe(false);
  });

  it("maps qdrantUrl to a QDRANT_URL env var so the worker reuses the last backend", () => {
    const env = overlayOf(entry({ qdrantUrl: "http://192.168.1.71:6333" }));
    expect(env.QDRANT_URL).toBe("http://192.168.1.71:6333");
  });

  it("omits QDRANT_URL when qdrantUrl is an empty string (recovered stub)", () => {
    const env = overlayOf(entry({ qdrantUrl: "" }));
    expect("QDRANT_URL" in env).toBe(false);
  });

  it("seeds the embedded marker (not the frozen port) for an embedded entry so the worker re-resolves the daemon", () => {
    const env = overlayOf(entry({ qdrantUrl: "http://127.0.0.1:57331", qdrantEmbedded: true }));
    expect(env.QDRANT_URL).toBe("embedded");
  });

  it("seeds the literal qdrantUrl for an external (non-embedded) entry", () => {
    const env = overlayOf(entry({ qdrantUrl: "http://remote-host:6333", qdrantEmbedded: false }));
    expect(env.QDRANT_URL).toBe("http://remote-host:6333");
  });

  it("seeds the embedded marker for a legacy entry (no qdrantEmbedded flag) on a 127.0.0.1 ephemeral port", () => {
    // Pre-flag registry entry: qdrantEmbedded absent, qdrantUrl frozen at the
    // embedded daemon's old ephemeral port. The daemon rebinds on restart, so
    // pinning the frozen port fails with "not reachable". Re-seed the marker.
    const env = overlayOf(entry({ qdrantUrl: "http://127.0.0.1:57331", qdrantEmbedded: undefined }));
    expect(env.QDRANT_URL).toBe("embedded");
  });

  it("keeps 127.0.0.1:6333 literal for a legacy entry (external Docker default, not the embedded daemon)", () => {
    const env = overlayOf(entry({ qdrantUrl: "http://127.0.0.1:6333", qdrantEmbedded: undefined }));
    expect(env.QDRANT_URL).toBe("http://127.0.0.1:6333");
  });

  it("keeps a loopback ephemeral port literal when qdrantEmbedded is explicitly false (flag wins over heuristic)", () => {
    const env = overlayOf(entry({ qdrantUrl: "http://127.0.0.1:6334", qdrantEmbedded: false }));
    expect(env.QDRANT_URL).toBe("http://127.0.0.1:6334");
  });

  it("keeps localhost (non-127.0.0.1) literal for a legacy entry — shim is scoped to the daemon's 127.0.0.1 shape", () => {
    const env = overlayOf(entry({ qdrantUrl: "http://localhost:6334", qdrantEmbedded: undefined }));
    expect(env.QDRANT_URL).toBe("http://localhost:6334");
  });
});

describe("resolveProjectEnv — live vs rebuild (tea-rags-mcp-o0qsw)", () => {
  const taxdome = entry({
    embeddingModel: "jina-v2",
    env: { INGEST_CHUNK_SIZE: "4500", INGEST_TUNE_CHUNKER_POOL_SIZE: "4" },
  });
  const serverEnv = { CODE_CHUNK_SIZE: "2000", INGEST_TUNE_CHUNKER_POOL_SIZE: "8", EMBEDDING_MODEL: "nomic" };

  it("lets the env win on a rebuild — the former invocation precedence", () => {
    const env = overlayOf(taxdome, serverEnv);

    expect(env.INGEST_CHUNK_SIZE).toBeUndefined();
    expect(env.EMBEDDING_MODEL).toBeUndefined();
  });

  it("replays the stamped index shape over a live env that sets it differently", () => {
    const env = overlayOf(taxdome, serverEnv, "live");

    expect(env.INGEST_CHUNK_SIZE).toBe("4500");
    expect(env.INGEST_TUNE_CHUNKER_POOL_SIZE).toBeUndefined();
  });

  it("reaches the identity keys composed from dedicated entry fields too", () => {
    expect(overlayOf(taxdome, serverEnv, "live").EMBEDDING_MODEL).toBe("jina-v2");
  });
});

describe("outerEnvForRegistryEntry (tea-rags-mcp-o0qsw)", () => {
  // A process a server detaches to index a project — the auto-update run —
  // replays as an invocation, so it must inherit the server env the way the
  // server itself would treat it, not the raw spawn env.
  const taxdome = entry({
    embeddingModel: "jina-v2",
    env: { INGEST_CHUNK_SIZE: "4500", INGEST_TUNE_CHUNKER_POOL_SIZE: "4" },
  });
  const serverEnv = { CODE_CHUNK_SIZE: "2000", INGEST_TUNE_CHUNKER_POOL_SIZE: "8", EMBEDDING_MODEL: "nomic" };

  it("drops the index-shaping groups the entry stamps differently, identity keys included", () => {
    expect(outerEnvForRegistryEntry(taxdome, serverEnv, "live")).toEqual({ INGEST_TUNE_CHUNKER_POOL_SIZE: "8" });
  });

  it("never reads the Qdrant backend — an entry whose backend cannot resolve still yields its env", () => {
    const contradictory = entry({
      qdrantUrl: "http://192.168.1.71:6333",
      qdrantEmbedded: true,
      teaRagsVersion: "1.33.0",
      env: { INGEST_CHUNK_SIZE: "4500" },
    });
    expect(() => overlayOf(contradictory, serverEnv, "live")).toThrow(RegistryQdrantBackendUnresolvedError);

    expect(outerEnvForRegistryEntry(contradictory, serverEnv, "live").CODE_CHUNK_SIZE).toBeUndefined();
  });

  it("hands the ambient env back unchanged for a missing entry", () => {
    expect(outerEnvForRegistryEntry(null, serverEnv, "live")).toBe(serverEnv);
  });
});

describe("resolveProjectEnv — qdrantEmbedded trust by writer version", () => {
  // 1.34.0 is the first release whose write path derives BOTH qdrantUrl and
  // qdrantEmbedded from one `isEmbedded` read (pipeline/base.ts), so the pair
  // always agrees. 1.33.0 wrote them independently: on 2026-06-27 it stored
  // `false` for octokit and `true` for bench-graphql-ruby against the SAME
  // embedded daemon URL. Below 1.34.0 the flag is evidence of nothing.

  it("re-seeds the embedded marker for a 1.33.0 entry whose qdrantEmbedded=false froze the daemon's ephemeral port", () => {
    const env = overlayOf(
      entry({ name: "octokit", teaRagsVersion: "1.33.0", qdrantUrl: "http://127.0.0.1:51269", qdrantEmbedded: false }),
    );
    expect(env.QDRANT_URL).toBe("embedded");
  });

  it("re-seeds the embedded marker for a 1.33.0 entry whose qdrantEmbedded=true agrees with the daemon's shape", () => {
    const env = overlayOf(
      entry({ teaRagsVersion: "1.33.0", qdrantUrl: "http://127.0.0.1:51269", qdrantEmbedded: true }),
    );
    expect(env.QDRANT_URL).toBe("embedded");
  });

  it("keeps a published docker loopback port literal for a 1.38.1 entry — a trusted writer's false is believed", () => {
    // `docker run -p 7000:6333`: external Qdrant on loopback. The current write
    // path stored `false` from the same read that stored the URL, so it holds.
    const env = overlayOf(
      entry({ teaRagsVersion: "1.38.1", qdrantUrl: "http://127.0.0.1:7000", qdrantEmbedded: false }),
    );
    expect(env.QDRANT_URL).toBe("http://127.0.0.1:7000");
  });

  it("keeps a published docker loopback port literal even for a 1.33.0 entry — 7000 is below the OS ephemeral range", () => {
    const env = overlayOf(
      entry({ teaRagsVersion: "1.33.0", qdrantUrl: "http://127.0.0.1:7000", qdrantEmbedded: false }),
    );
    expect(env.QDRANT_URL).toBe("http://127.0.0.1:7000");
  });

  it("believes qdrantEmbedded=true from a trusted writer even when the entry froze a concrete URL", () => {
    const env = overlayOf(
      entry({ teaRagsVersion: "1.34.0", qdrantUrl: "http://127.0.0.1:51269", qdrantEmbedded: true }),
    );
    expect(env.QDRANT_URL).toBe("embedded");
  });

  it("falls back to the loopback heuristic when teaRagsVersion is absent (pre-1.31.1 entry)", () => {
    const legacy = entry({ qdrantUrl: "http://127.0.0.1:57331" });
    delete (legacy as Partial<CollectionEntry>).teaRagsVersion;
    expect(overlayOf(legacy).QDRANT_URL).toBe("embedded");
  });

  it("falls back to the loopback heuristic when teaRagsVersion is unparseable", () => {
    const env = overlayOf(entry({ teaRagsVersion: "dev", qdrantUrl: "http://127.0.0.1:57331" }));
    expect(env.QDRANT_URL).toBe("embedded");
  });
});

describe("resolveProjectEnv — unresolvable backend", () => {
  const contradictory = (over: Partial<CollectionEntry> = {}): CollectionEntry =>
    entry({
      name: "legacy-remote",
      teaRagsVersion: "1.33.0",
      qdrantUrl: "http://192.168.1.71:6333",
      qdrantEmbedded: true,
      ...over,
    });

  it("raises a typed failure instead of seeding an address the entry itself contradicts", () => {
    expect(() => overlayOf(contradictory())).toThrow(RegistryQdrantBackendUnresolvedError);
  });

  it("names the project and both contradicting facts so the operator can act", () => {
    try {
      overlayOf(contradictory());
      expect.unreachable("expected an unresolvable-backend failure");
    } catch (err) {
      expect(err).toBeInstanceOf(RegistryQdrantBackendUnresolvedError);
      const typed = err as RegistryQdrantBackendUnresolvedError;
      expect(typed.code).toBe("INFRA_REGISTRY_QDRANT_BACKEND_UNRESOLVED");
      expect(typed.message).toContain("legacy-remote");
      expect(typed.message).toContain("1.33.0");
      expect(typed.message).toContain("http://192.168.1.71:6333");
      expect(typed.hint).toMatch(/index-codebase .*--name legacy-remote/);
    }
  });

  it("falls back to the collection name when the entry carries no alias", () => {
    try {
      overlayOf(contradictory({ name: null, collectionName: "code_deadbeef" }));
      expect.unreachable("expected an unresolvable-backend failure");
    } catch (err) {
      expect((err as RegistryQdrantBackendUnresolvedError).message).toContain("code_deadbeef");
    }
  });

  it("never fires for a trusted writer — a modern entry always has an agreeing pair", () => {
    expect(() => overlayOf(contradictory({ teaRagsVersion: "1.38.1" }))).not.toThrow();
  });
});

describe("pickRegistryEntry", () => {
  const named = entry({ name: "alpha", path: "/a" });
  const byPath = entry({ name: "beta", path: "/b" });
  const older = entry({ name: "old", path: "/old", indexedAt: "2026-01-01T00:00:00Z" });
  const newer = entry({ name: "new", path: "/new", indexedAt: "2026-06-20T00:00:00Z" });

  const registry: FakeRegistry = {
    findByName: (n) => (n === "alpha" ? named : null),
    findByPath: (p) => (p === "/b" ? byPath : null),
    list: () => [older, newer],
    get: () => null,
  };

  it("resolves by project name when given", () => {
    expect(pickRegistryEntry(registry, { project: "alpha", path: "/whatever" })).toBe(named);
  });

  it("resolves a known path", () => {
    expect(pickRegistryEntry(registry, { path: "/b" })).toBe(byPath);
  });

  it("falls back to the most recently indexed project for a new path", () => {
    expect(pickRegistryEntry(registry, { path: "/unknown-new-project" })).toBe(newer);
  });

  it("returns null when the registry is empty and the path is unknown", () => {
    const empty: FakeRegistry = { findByName: () => null, findByPath: () => null, list: () => [], get: () => null };
    expect(pickRegistryEntry(empty, { path: "/x" })).toBeNull();
  });
});

// bd tea-rags-mcp-h4l6k — a new project borrowed the WHOLE stamp of whatever was
// indexed last, so one repo's TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES=777 became
// every next project's limit and was pinned into its entry.
describe("pickRegistryEnvSeed", () => {
  const stamp = {
    TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES: "777",
    INGEST_ENABLE_AST: "false",
    CODEGRAPH_CUSTOM_EXCLUDE: "vendor/**",
    GIT_ADAPTER: "cli",
    EMBEDDING_PROVIDER: "onnx",
    EMBEDDING_DIMENSIONS: "768",
    OLLAMA_LEGACY_API: "true",
    QDRANT_TUNE_UPSERT_BATCH_SIZE: "64",
  };
  const own = entry({ name: "own", path: "/own", env: stamp });
  const foreign = entry({ name: "foreign", path: "/foreign", env: stamp, embeddingBaseUrl: "http://gpu:11434" });
  const registry: FakeRegistry = {
    findByName: (n) => (n === "own" ? own : null),
    findByPath: (p) => (p === "/own" ? own : null),
    list: () => [foreign],
    get: () => null,
  };

  it("keeps a project's own stamp whole, by name or by path", () => {
    expect(pickRegistryEnvSeed(registry, { project: "own" })?.env).toEqual(stamp);
    expect(pickRegistryEnvSeed(registry, { path: "/own" })?.env).toEqual(stamp);
  });

  it("narrows an unrelated repository's stamp to the embedding and Qdrant backends", () => {
    const seed = pickRegistryEnvSeed(registry, { path: "/brand-new" });

    expect(seed?.env).toEqual({
      EMBEDDING_PROVIDER: "onnx",
      EMBEDDING_DIMENSIONS: "768",
      OLLAMA_LEGACY_API: "true",
      QDRANT_TUNE_UPSERT_BATCH_SIZE: "64",
    });
    expect(seed).toMatchObject({ embeddingModel: "jina-v2", embeddingBaseUrl: "http://gpu:11434" });
  });

  it("narrows a legacy `tuning` stamp the same way and drops the legacy field", () => {
    const legacy = entry({
      path: "/legacy",
      tuning: { TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES: "777", EMBEDDING_PROVIDER: "onnx" },
    });
    const seed = pickRegistryEnvSeed(
      { findByName: () => null, findByPath: () => null, list: () => [legacy], get: () => null },
      {
        path: "/brand-new",
      },
    );

    expect(seed?.env).toEqual({ EMBEDDING_PROVIDER: "onnx" });
    expect(seed).not.toHaveProperty("tuning");
  });

  it("never touches the registry's own entry object", () => {
    pickRegistryEnvSeed(registry, { path: "/brand-new" });
    expect(foreign.env).toEqual(stamp);
  });

  it("replays to no indexing key for the new project", () => {
    const env = overlayOf(pickRegistryEnvSeed(registry, { path: "/brand-new" }), {});
    expect(env).not.toHaveProperty("TRAJECTORY_GIT_CHUNK_MAX_FILE_LINES");
    expect(env.EMBEDDING_PROVIDER).toBe("onnx");
  });
});
