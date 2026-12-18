/**
 * LLAMA_SERVER_MANAGED precedence (bd tea-rags-mcp-irq65) — what the COMPOSED
 * env holds, i.e. `overlayOnto(ambient, overlay)` exactly as every caller
 * builds it, never only the intermediate outer env:
 *
 * - every key the marker drops from the ambient env stays dropped (A1);
 * - in a live run the stamp owns the marker, never the process (A3); a
 *   rebuild lets an ambient binding outrank the stamp's marker;
 * - an endpoint (or a non-llama provider) declared at a higher layer than the
 *   marker clears it — config over stamp, declaration over parent (A4).
 */
import { describe, expect, it } from "vitest";

import type { ProjectConfigEnv } from "../../../../../src/core/contracts/types/project-config.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import { firstSetValue } from "../../../../../src/core/domains/maintenance/registry/env-replay.js";
import {
  overlayOnto,
  resolveChildCollectionEnv,
  resolveProjectEnv,
} from "../../../../../src/core/domains/maintenance/registry/env-resolution.js";

const EXTERNAL = "http://192.168.1.71:8091";
const CONFIG_URL = "http://config-host:8091";
const CHILD_URL = "http://child-host:8091";

function entry(over: Partial<CollectionEntry>): CollectionEntry {
  return {
    collectionName: "code_x",
    path: "/repo",
    name: "repo",
    embeddingModel: "model-a",
    embeddingDimensions: 768,
    qdrantUrl: "http://127.0.0.1:6333",
    indexedAt: "2026-12-01T00:00:00Z",
    teaRagsVersion: "1.53.0",
    chunksCount: 10,
    ...over,
  };
}

function config(env: Record<string, string>): ProjectConfigEnv {
  return { env, sourceOf: Object.fromEntries(Object.keys(env).map((key) => [key, "config.yml"])) };
}

const MARKED = entry({ env: { LLAMA_SERVER_MANAGED: "true" } });
const EXTERNAL_STAMP = entry({ embeddingBaseUrl: EXTERNAL });
const UNBOUND = entry({ env: { INGEST_CHUNK_SIZE: "4500" } });

function composed(
  stamp: CollectionEntry,
  ambient: Record<string, string>,
  mode: "live" | "rebuild",
  projectConfig?: ProjectConfigEnv,
): Record<string, string> {
  return overlayOnto(ambient, resolveProjectEnv(stamp, ambient, mode, projectConfig).overlay);
}

const read = (env: Record<string, string>, ...members: string[]): string | undefined => firstSetValue(env, members);
const marker = (env: Record<string, string>): string | undefined => read(env, "LLAMA_SERVER_MANAGED");
const baseUrl = (env: Record<string, string>): string | undefined => read(env, "EMBEDDING_BASE_URL", "OLLAMA_URL");
const provider = (env: Record<string, string>): string | undefined => read(env, "EMBEDDING_PROVIDER");

describe("A1 — every key the marker drops reaches the composed env", () => {
  it("live: an ambient EMBEDDING_PROVIDER=ollama stays dropped under a stamp marker", () => {
    const env = composed(MARKED, { EMBEDDING_PROVIDER: "ollama", EMBEDDING_BASE_URL: EXTERNAL }, "live");
    expect(provider(env)).toBeUndefined();
    expect(baseUrl(env)).toBeUndefined();
    expect(marker(env)).toBe("true");
  });

  it("live: every spelling of the ambient endpoints stays dropped", () => {
    const env = composed(
      MARKED,
      { OLLAMA_URL: EXTERNAL, OLLAMA_FALLBACK_URL: EXTERNAL, EMBEDDING_FALLBACK_URL: EXTERNAL },
      "live",
    );
    expect(baseUrl(env)).toBeUndefined();
    expect(read(env, "EMBEDDING_FALLBACK_URL", "OLLAMA_FALLBACK_URL")).toBeUndefined();
  });

  it("live: an ambient EMBEDDING_PROVIDER=llama-server agrees with the marker and stays", () => {
    expect(provider(composed(MARKED, { EMBEDDING_PROVIDER: "llama-server" }, "live"))).toBe("llama-server");
  });

  it("negative: an unmarked stamp keeps the ambient provider and endpoint exactly as before", () => {
    const ambient = { EMBEDDING_PROVIDER: "ollama", EMBEDDING_BASE_URL: EXTERNAL };
    const { overlay } = resolveProjectEnv(UNBOUND, ambient, "live");
    expect(overlay).not.toHaveProperty("EMBEDDING_PROVIDER");
    expect(overlay).not.toHaveProperty("EMBEDDING_BASE_URL");
    expect(provider(overlayOnto(ambient, overlay))).toBe("ollama");
    expect(baseUrl(overlayOnto(ambient, overlay))).toBe(EXTERNAL);
  });
});

describe("A3 — in a live run the stamp owns the marker, not the process", () => {
  it("an ambient LLAMA_SERVER_MANAGED=false does not shadow a stamp marker", () => {
    expect(marker(composed(MARKED, { LLAMA_SERVER_MANAGED: "false" }, "live"))).toBe("true");
  });

  it("an ambient LLAMA_SERVER_MANAGED=true does not drop a project's stamped external URL", () => {
    const env = composed(EXTERNAL_STAMP, { LLAMA_SERVER_MANAGED: "true" }, "live");
    expect(marker(env)).toBeUndefined();
    expect(baseUrl(env)).toBe(EXTERNAL);
  });

  it("a stamp LLAMA_SERVER_MANAGED=false outranks an ambient true", () => {
    const stamp = entry({ embeddingBaseUrl: EXTERNAL, env: { LLAMA_SERVER_MANAGED: "false" } });
    expect(marker(composed(stamp, { LLAMA_SERVER_MANAGED: "true" }, "live"))).toBe("false");
  });

  it("negative: a stamp recording no binding leaves the process marker in charge, as before", () => {
    const ambient = { LLAMA_SERVER_MANAGED: "true" };
    const { overlay } = resolveProjectEnv(UNBOUND, ambient, "live");
    expect(overlay).not.toHaveProperty("LLAMA_SERVER_MANAGED");
    expect(marker(overlayOnto(ambient, overlay))).toBe("true");
  });

  it("rebuild: an ambient endpoint outranks the stamp marker — the rebuild env re-binds", () => {
    const env = composed(MARKED, { EMBEDDING_BASE_URL: EXTERNAL }, "rebuild");
    expect(marker(env)).toBeUndefined();
    expect(baseUrl(env)).toBe(EXTERNAL);
  });

  it("rebuild: an ambient non-llama provider outranks the stamp marker", () => {
    const env = composed(MARKED, { EMBEDDING_PROVIDER: "ollama" }, "rebuild");
    expect(marker(env)).toBeUndefined();
    expect(provider(env)).toBe("ollama");
  });

  it("rebuild: an ambient marker outranks the stamp's either way", () => {
    expect(marker(composed(MARKED, { LLAMA_SERVER_MANAGED: "false" }, "rebuild"))).toBe("false");
    expect(marker(composed(EXTERNAL_STAMP, { LLAMA_SERVER_MANAGED: "true" }, "rebuild"))).toBe("true");
  });

  it("rebuild negative: an ambient env without a binding keeps the stamp marker", () => {
    expect(marker(composed(MARKED, { INGEST_CHUNK_SIZE: "2000" }, "rebuild"))).toBe("true");
  });
});

describe("A4 — an endpoint declared above the marker clears it", () => {
  it("live: config.yml EMBEDDING_BASE_URL beside a stamp marker routes to the declared endpoint", () => {
    const env = composed(MARKED, {}, "live", config({ EMBEDDING_BASE_URL: CONFIG_URL }));
    expect(marker(env)).toBeUndefined();
    expect(baseUrl(env)).toBe(CONFIG_URL);
  });

  it("live: config.yml endpoint also clears an ambient marker the stamp left in charge", () => {
    const env = composed(UNBOUND, { LLAMA_SERVER_MANAGED: "true" }, "live", config({ EMBEDDING_BASE_URL: CONFIG_URL }));
    expect(marker(env)).toBeUndefined();
    expect(baseUrl(env)).toBe(CONFIG_URL);
  });

  it("live: config.yml naming another provider than the marker's is held at the stamp and reported", () => {
    const resolved = resolveProjectEnv(MARKED, {}, "live", config({ EMBEDDING_PROVIDER: "ollama" }));
    const env = overlayOnto({}, resolved.overlay);
    expect(provider(env)).not.toBe("ollama");
    expect(marker(env)).toBe("true");
    expect(resolved.identityDrift).toEqual([
      { key: "EMBEDDING_PROVIDER", declared: "ollama", indexed: "llama-server", source: "config.yml" },
    ]);
  });

  it("negative: config.yml without an endpoint keeps the stamp marker", () => {
    expect(marker(composed(MARKED, {}, "live", config({ INGEST_CHUNK_SIZE: "2000" })))).toBe("true");
  });

  it("negative: config.yml declaring the marker beside nothing else keeps it", () => {
    expect(marker(composed(UNBOUND, {}, "live", config({ LLAMA_SERVER_MANAGED: "true" })))).toBe("true");
  });

  describe("sub-collection declaration under a marked parent", () => {
    const base = { parentProjectConfig: undefined, parentStamp: MARKED, ambient: {}, mode: "live" as const };

    it("a child with its own model and endpoint drops the inherited marker and uses its server", () => {
      const { env } = resolveChildCollectionEnv({
        ...base,
        child: undefined,
        declarationEnv: { EMBEDDING_MODEL: "model-docs", EMBEDDING_BASE_URL: CHILD_URL },
      });
      expect(marker(env)).toBeUndefined();
      expect(baseUrl(env)).toBe(CHILD_URL);
      expect(env.EMBEDDING_MODEL).toBe("model-docs");
    });

    it("a child declaring only an endpoint (parent's model) drops the inherited marker too", () => {
      const { env } = resolveChildCollectionEnv({
        ...base,
        child: undefined,
        declarationEnv: { EMBEDDING_BASE_URL: CHILD_URL },
      });
      expect(marker(env)).toBeUndefined();
      expect(baseUrl(env)).toBe(CHILD_URL);
    });

    it("negative: a child declaring only another model stays on the managed pool", () => {
      const { env } = resolveChildCollectionEnv({
        ...base,
        child: undefined,
        declarationEnv: { EMBEDDING_MODEL: "model-docs" },
      });
      expect(marker(env)).toBe("true");
      expect(baseUrl(env)).toBeUndefined();
    });

    it("an ambient endpoint dropped by the parent's marker does not leak into the child", () => {
      const { env } = resolveChildCollectionEnv({
        ...base,
        ambient: { EMBEDDING_BASE_URL: EXTERNAL },
        child: undefined,
        declarationEnv: {},
      });
      expect(marker(env)).toBe("true");
      expect(baseUrl(env)).toBeUndefined();
    });
  });
});
