import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { EmbeddingModelCatalogEntry } from "../../../../../src/core/adapters/embeddings/model-catalog.js";
import {
  LlamaServerPoolProvisioner,
  type LlamaServerPoolProvisionerDeps,
  type LlamaServerPoolProvisionEvent,
} from "../../../../../src/core/adapters/llama-server/pools/pool-provisioner.js";

const DATA_DIR = "/data/tea-rags";
const BINARY = "/data/tea-rags/llama.cpp/b1-metal/llama-server";
const UNPUBLISHED_ID = "brokkai/Muninn-small";
const PUBLISHED_ID = "nomic-ai/CodeRankEmbed";
const LOCAL_PATH = "/data/tea-rags/models/gguf/Muninn-small@local-0123456789ab.gguf";

const CATALOG: readonly EmbeddingModelCatalogEntry[] = [
  { id: UNPUBLISHED_ID, gguf: null, dimensions: 384, window: 2048, trainedLanguages: [] },
  {
    id: PUBLISHED_ID,
    gguf: { repo: "nomic-ai/crk", file: "crk.gguf", revision: "r", sha256: "b".repeat(64), bytes: 1 },
    dimensions: 768,
    window: 2048,
    trainedLanguages: [],
  },
];

function deps(overrides: Partial<LlamaServerPoolProvisionerDeps> = {}): LlamaServerPoolProvisionerDeps {
  return {
    dataDir: DATA_DIR,
    platform: "darwin",
    arch: "arm64",
    resolveBinary: () => BINARY,
    installBinary: vi.fn(async () => BINARY),
    detectBackend: () => "metal",
    downloadCatalogGguf: vi.fn(async (entry: EmbeddingModelCatalogEntry, dir: string) =>
      join(dir, entry.gguf?.file ?? "missing.gguf"),
    ),
    resolveOllamaGguf: vi.fn(async () => {
      throw new Error("resolveOllamaGguf must not run");
    }),
    downloadOllamaGguf: vi.fn(async () => {
      throw new Error("downloadOllamaGguf must not run");
    }),
    readContextLength: vi.fn(async () => 8192),
    sleep: vi.fn(async () => {}),
    catalog: CATALOG,
    ...overrides,
  };
}

describe("LlamaServerPoolProvisioner — local GGUF imports", () => {
  it("serves a local import of a catalog id first, carrying the catalog dimensions, and never downloads", async () => {
    const events: LlamaServerPoolProvisionEvent[] = [];
    const findLocalImport = vi.fn(async (reference: string) =>
      reference === UNPUBLISHED_ID ? { path: LOCAL_PATH, window: 1024 } : undefined,
    );
    const d = deps({ findLocalImport, onEvent: (e) => events.push(e) });

    const provisioned = await new LlamaServerPoolProvisioner(d).provision(UNPUBLISHED_ID);

    expect(provisioned.gguf).toEqual({ path: LOCAL_PATH, window: 2048, dimensions: 384 });
    expect(findLocalImport).toHaveBeenCalledWith(UNPUBLISHED_ID);
    expect(d.downloadCatalogGguf).not.toHaveBeenCalled();
    expect(d.resolveOllamaGguf).not.toHaveBeenCalled();
    expect(d.downloadOllamaGguf).not.toHaveBeenCalled();
    expect(d.readContextLength).not.toHaveBeenCalled();
    expect(events.map((e) => e.phase)).not.toContain("downloading");
  });

  it("prefers the local import over a published catalog GGUF", async () => {
    const d = deps({ findLocalImport: async () => ({ path: LOCAL_PATH, window: 2048 }) });

    const provisioned = await new LlamaServerPoolProvisioner(d).provision(PUBLISHED_ID);

    expect(provisioned.gguf).toEqual({ path: LOCAL_PATH, window: 2048, dimensions: 768 });
    expect(d.downloadCatalogGguf).not.toHaveBeenCalled();
  });

  it("serves a local import of a non-catalog reference without dimensions and without the Ollama registry", async () => {
    const d = deps({ findLocalImport: async () => ({ path: LOCAL_PATH, window: 512 }) });

    const provisioned = await new LlamaServerPoolProvisioner(d).provision("custom-embedder");

    expect(provisioned.gguf).toEqual({ path: LOCAL_PATH, window: 512 });
    expect(d.resolveOllamaGguf).not.toHaveBeenCalled();
    expect(d.downloadOllamaGguf).not.toHaveBeenCalled();
  });

  it("a local import of a catalog id keeps the catalog window, not the GGUF header's", async () => {
    const d = deps({ findLocalImport: async () => ({ path: LOCAL_PATH, window: 8192 }) });

    const provisioned = await new LlamaServerPoolProvisioner(d).provision(UNPUBLISHED_ID);

    expect(provisioned.gguf.window).toBe(2048);
  });

  it("negative: a local import of a non-catalog reference serves its GGUF header window", async () => {
    const d = deps({ findLocalImport: async () => ({ path: LOCAL_PATH, window: 8192 }) });

    const provisioned = await new LlamaServerPoolProvisioner(d).provision("custom-embedder");

    expect(provisioned.gguf.window).toBe(8192);
  });

  it("negative: with no import the catalog download runs unchanged and carries no dimensions", async () => {
    const findLocalImport = vi.fn(async () => undefined);
    const d = deps({ findLocalImport });

    const provisioned = await new LlamaServerPoolProvisioner(d).provision(PUBLISHED_ID);

    expect(provisioned.gguf).toEqual({ path: join(DATA_DIR, "models", "crk.gguf"), window: 2048 });
    expect(d.downloadCatalogGguf).toHaveBeenCalledOnce();
  });
});
