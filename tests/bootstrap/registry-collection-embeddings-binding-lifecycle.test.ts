/**
 * Lifecycle of the registry-built embedding bindings (bd tea-rags-mcp-qveqf).
 *
 * - A2b: a stamp that exists but does not parse is never a silent fallback to
 *   the process default — it is announced once per collection + stamp, kept as
 *   a typed reason the status surface can read, and a stamp carrying
 *   LLAMA_SERVER_MANAGED fails instead (a managed project must not quietly
 *   embed through whatever endpoint the process happens to have).
 * - A5: an auto-detected provider choice is dropped together with its binding
 *   when the binding cannot start, and re-probed when its endpoint is reported
 *   down after the choice was made. Explicit configs never re-probe.
 * - A6: a collection whose stamp moves to a new identity releases the binding
 *   of the old one, unless another collection or the ambient binding still
 *   uses it.
 *
 * Every collaborator is a fake: the parser maps a flat env onto a config.
 */

import { describe, expect, it, vi } from "vitest";

import {
  CollectionEmbeddingStampInvalidError,
  RegistryCollectionEmbeddingsResolver,
  type PreparedCollectionEmbeddingBinding,
  type RegistryCollectionEmbeddingsResolverDeps,
} from "../../src/bootstrap/registry-collection-embeddings-resolver.js";
import type { EmbeddingProvider } from "../../src/core/adapters/embeddings/base.js";
import type { CollectionEmbeddingBinding } from "../../src/core/api/internal/collection-embeddings.js";
import type { EmbeddingConfig } from "../../src/core/contracts/types/config.js";
import type { CollectionEntry } from "../../src/core/contracts/types/registry.js";

const AMBIENT_CONFIG: EmbeddingConfig = { provider: "ollama", model: "ambient-model" } as EmbeddingConfig;
const EXTERNAL_URL = "http://localhost:8080";

function entry(collectionName: string, env: Record<string, string>): CollectionEntry {
  const stamped = {
    collectionName,
    path: `/repo/${collectionName}`,
    name: null,
    embeddingModel: env.EMBEDDING_MODEL ?? "stamp-model",
    embeddingDimensions: 768,
    qdrantUrl: "http://127.0.0.1:6333",
    indexedAt: "2026-12-01T00:00:00Z",
    teaRagsVersion: "1.53.0",
    chunksCount: 10,
    // The fake envForEntry reads the stamp from here.
    env,
  };
  return stamped;
}

function fakeBinding(label: string): CollectionEmbeddingBinding {
  return {
    embeddings: { getModel: () => label } as unknown as EmbeddingProvider,
    modelGuard: { assertCompatible: vi.fn() } as unknown as CollectionEmbeddingBinding["modelGuard"],
  };
}

interface Harness {
  resolver: RegistryCollectionEmbeddingsResolver;
  entries: Map<string, CollectionEntry>;
  built: EmbeddingConfig[];
  released: EmbeddingConfig[];
  lines: string[];
  choose: ReturnType<typeof vi.fn>;
  downSince: Map<string, number>;
  clock: { now: number };
  failReady: Set<string>;
}

function harness(
  over: Partial<RegistryCollectionEmbeddingsResolverDeps> & { chooseTo?: (c: EmbeddingConfig) => EmbeddingConfig } = {},
): Harness {
  const entries = new Map<string, CollectionEntry>();
  const built: EmbeddingConfig[] = [];
  const released: EmbeddingConfig[] = [];
  const lines: string[] = [];
  const downSince = new Map<string, number>();
  const clock = { now: 1_000 };
  const failReady = new Set<string>();
  const choose = vi.fn(
    async (config: EmbeddingConfig): Promise<EmbeddingConfig> =>
      over.chooseTo ? over.chooseTo(config) : { ...config, provider: "llama-server", baseUrl: EXTERNAL_URL },
  );
  const resolver = new RegistryCollectionEmbeddingsResolver({
    registry: { get: (name) => entries.get(name) ?? null },
    envForEntry: (e) => (e as unknown as { env: Record<string, string> }).env,
    parseEmbeddingConfig: (env) => {
      if (env.BROKEN) throw new Error(`EMBEDDING_TUNE_BATCH_SIZE: ${env.BROKEN}`);
      return {
        model: env.EMBEDDING_MODEL,
        ...(env.EMBEDDING_PROVIDER ? { provider: env.EMBEDDING_PROVIDER } : {}),
        ...(env.LLAMA_SERVER_IDLE_SECONDS ? { llamaServerIdleSeconds: Number(env.LLAMA_SERVER_IDLE_SECONDS) } : {}),
      } as EmbeddingConfig;
    },
    buildBinding: (config): PreparedCollectionEmbeddingBinding => {
      built.push(config);
      const ready = failReady.has(config.model ?? "")
        ? Promise.reject(new Error(`cannot start ${config.model}`))
        : Promise.resolve();
      return {
        binding: fakeBinding(`${config.model}@${config.baseUrl ?? config.provider ?? "open"}`),
        ready,
        release: () => released.push(config),
      };
    },
    ambient: { config: AMBIENT_CONFIG, binding: fakeBinding("ambient") },
    chooseEmbeddingProvider: choose,
    endpointDownSince: (url) => downSince.get(url),
    now: () => clock.now,
    log: (line) => lines.push(line),
    ...over,
  });
  return { resolver, entries, built, released, lines, choose, downSince, clock, failReady };
}

describe("RegistryCollectionEmbeddingsResolver — unparseable stamp (A2b)", () => {
  it("keeps the process default for an entry that never recorded a model, silently", async () => {
    const h = harness();
    h.entries.set("code_a", { ...entry("code_a", {}), embeddingModel: null } as unknown as CollectionEntry);

    const binding = await h.resolver.forCollection("code_a");

    expect(binding.embeddings.getModel()).toBe("ambient");
    expect(h.lines).toEqual([]);
    expect(h.resolver.readCollectionEmbeddingStampFailure("code_a")).toBeUndefined();
  });

  it("announces a stamp that does not parse once per collection and stamp, and records a typed reason", async () => {
    const h = harness();
    h.entries.set("code_a", entry("code_a", { EMBEDDING_MODEL: "m", BROKEN: "abc" }));

    const first = await h.resolver.forCollection("code_a");
    await h.resolver.forCollection("code_a");

    expect(first.embeddings.getModel()).toBe("ambient");
    expect(h.lines).toHaveLength(1);
    expect(h.lines[0]).toContain("code_a");
    expect(h.lines[0]).toContain("EMBEDDING_TUNE_BATCH_SIZE: abc");
    const failure = h.resolver.readCollectionEmbeddingStampFailure("code_a");
    expect(failure).toBeInstanceOf(CollectionEmbeddingStampInvalidError);
    expect(failure?.collectionName).toBe("code_a");

    // A different broken stamp of the same collection is a new notice.
    h.entries.set("code_a", entry("code_a", { EMBEDDING_MODEL: "m", BROKEN: "xyz" }));
    await h.resolver.forCollection("code_a");
    expect(h.lines).toHaveLength(2);
  });

  it("forgets the recorded failure once the stamp parses again", async () => {
    const h = harness();
    h.entries.set("code_a", entry("code_a", { EMBEDDING_MODEL: "m", BROKEN: "abc" }));
    await h.resolver.forCollection("code_a");
    h.entries.set("code_a", entry("code_a", { EMBEDDING_MODEL: "m", EMBEDDING_PROVIDER: "ollama" }));

    await h.resolver.forCollection("code_a");

    expect(h.resolver.readCollectionEmbeddingStampFailure("code_a")).toBeUndefined();
  });

  it("fails a managed stamp that does not parse instead of embedding through the process default", async () => {
    const h = harness();
    h.entries.set("code_m", entry("code_m", { EMBEDDING_MODEL: "m", LLAMA_SERVER_MANAGED: "true", BROKEN: "abc" }));

    await expect(h.resolver.forCollection("code_m")).rejects.toBeInstanceOf(CollectionEmbeddingStampInvalidError);
    await expect(h.resolver.forCollection("code_m")).rejects.toThrow(/LLAMA_SERVER_MANAGED/);
    expect(h.built).toEqual([]);
  });

  it("does not fail a stamp whose managed marker is off", async () => {
    const h = harness();
    h.entries.set("code_m", entry("code_m", { EMBEDDING_MODEL: "m", LLAMA_SERVER_MANAGED: "false", BROKEN: "abc" }));

    const binding = await h.resolver.forCollection("code_m");

    expect(binding.embeddings.getModel()).toBe("ambient");
  });
});

describe("RegistryCollectionEmbeddingsResolver — auto-detect memo (A5)", () => {
  it("re-probes after a binding of an auto-detected choice failed to start", async () => {
    const h = harness();
    h.entries.set("code_z", entry("code_z", { EMBEDDING_MODEL: "dead" }));
    h.failReady.add("dead");

    await expect(h.resolver.forCollection("code_z")).rejects.toThrow(/cannot start/);
    h.failReady.clear();
    await h.resolver.forCollection("code_z");

    expect(h.choose).toHaveBeenCalledTimes(2);
  });

  it("re-probes an auto-detected external choice whose endpoint was reported down after the choice", async () => {
    const h = harness();
    h.entries.set("code_z", entry("code_z", { EMBEDDING_MODEL: "m" }));
    const first = await h.resolver.forCollection("code_z");

    h.clock.now = 2_000;
    h.downSince.set(EXTERNAL_URL, 1_500);
    const second = await h.resolver.forCollection("code_z");

    expect(h.choose).toHaveBeenCalledTimes(2);
    expect(second).not.toBe(first);
    expect(h.released).toHaveLength(1);
    expect(h.lines.some((l) => l.includes(EXTERNAL_URL))).toBe(true);
  });

  it("does not re-probe for a down verdict older than the choice", async () => {
    const h = harness();
    h.downSince.set(EXTERNAL_URL, 500);
    h.entries.set("code_z", entry("code_z", { EMBEDDING_MODEL: "m" }));
    const first = await h.resolver.forCollection("code_z");

    const second = await h.resolver.forCollection("code_z");

    expect(h.choose).toHaveBeenCalledTimes(1);
    expect(second).toBe(first);
  });

  it("never re-probes an explicit provider, whatever its endpoint's verdict", async () => {
    const h = harness();
    h.entries.set("code_x", entry("code_x", { EMBEDDING_MODEL: "m", EMBEDDING_PROVIDER: "ollama" }));
    const first = await h.resolver.forCollection("code_x");
    h.downSince.set(EXTERNAL_URL, 5_000);
    h.downSince.set("http://localhost:11434", 5_000);
    h.clock.now = 6_000;

    const second = await h.resolver.forCollection("code_x");

    expect(h.choose).not.toHaveBeenCalled();
    expect(second).toBe(first);
    expect(h.built).toHaveLength(1);
  });

  it("re-probes through forEmbeddingConfigWithProviderChoice as well", async () => {
    const h = harness();
    const open = { model: "m" } as EmbeddingConfig;
    await h.resolver.forEmbeddingConfigWithProviderChoice(open);
    h.clock.now = 2_000;
    h.downSince.set(EXTERNAL_URL, 1_500);

    await h.resolver.forEmbeddingConfigWithProviderChoice(open);

    expect(h.choose).toHaveBeenCalledTimes(2);
  });
});

describe("RegistryCollectionEmbeddingsResolver — stale identities (A6)", () => {
  it("keeps the binding instance of an unchanged collection", async () => {
    const h = harness();
    h.entries.set("code_x", entry("code_x", { EMBEDDING_MODEL: "m", EMBEDDING_PROVIDER: "ollama" }));

    const first = await h.resolver.forCollection("code_x");
    const second = await h.resolver.forCollection("code_x");

    expect(second).toBe(first);
    expect(h.built).toHaveLength(1);
    expect(h.released).toEqual([]);
  });

  it("releases the previous identity's binding when a collection's stamp changes a runtime knob", async () => {
    const h = harness();
    h.entries.set(
      "code_x",
      entry("code_x", { EMBEDDING_MODEL: "m", EMBEDDING_PROVIDER: "ollama", LLAMA_SERVER_IDLE_SECONDS: "300" }),
    );
    await h.resolver.forCollection("code_x");
    h.entries.set(
      "code_x",
      entry("code_x", { EMBEDDING_MODEL: "m", EMBEDDING_PROVIDER: "ollama", LLAMA_SERVER_IDLE_SECONDS: "600" }),
    );

    await h.resolver.forCollection("code_x");

    expect(h.built).toHaveLength(2);
    expect(h.released).toHaveLength(1);
    expect(h.released[0]?.llamaServerIdleSeconds).toBe(300);

    // The released identity is rebuilt when a collection asks for it again.
    h.entries.set(
      "code_y",
      entry("code_y", { EMBEDDING_MODEL: "m", EMBEDDING_PROVIDER: "ollama", LLAMA_SERVER_IDLE_SECONDS: "300" }),
    );
    await h.resolver.forCollection("code_y");
    expect(h.built).toHaveLength(3);
  });

  it("keeps the previous identity while another collection still uses it", async () => {
    const h = harness();
    const shared = { EMBEDDING_MODEL: "m", EMBEDDING_PROVIDER: "ollama" };
    h.entries.set("code_x", entry("code_x", shared));
    h.entries.set("code_y", entry("code_y", shared));
    const sharedBinding = await h.resolver.forCollection("code_x");
    await h.resolver.forCollection("code_y");
    h.entries.set("code_x", entry("code_x", { ...shared, LLAMA_SERVER_IDLE_SECONDS: "600" }));

    await h.resolver.forCollection("code_x");

    expect(h.released).toEqual([]);
    expect(await h.resolver.forCollection("code_y")).toBe(sharedBinding);
  });

  it("never releases the ambient binding when a collection moves off it", async () => {
    const h = harness();
    h.entries.set("code_x", entry("code_x", { EMBEDDING_MODEL: "ambient-model", EMBEDDING_PROVIDER: "ollama" }));
    const ambient = await h.resolver.forCollection("code_x");
    expect(ambient.embeddings.getModel()).toBe("ambient");
    h.entries.set("code_x", entry("code_x", { EMBEDDING_MODEL: "m", EMBEDDING_PROVIDER: "ollama" }));

    await h.resolver.forCollection("code_x");

    expect(h.released).toEqual([]);
    h.entries.set("code_y", entry("code_y", { EMBEDDING_MODEL: "ambient-model", EMBEDDING_PROVIDER: "ollama" }));
    expect(await h.resolver.forCollection("code_y")).toBe(ambient);
  });
});
