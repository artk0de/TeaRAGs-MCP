import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { OllamaRegistryGgufSource } from "../../../../../src/core/adapters/embeddings/ollama-registry/gguf-source.js";
import {
  LlamaServerPoolProvisioner,
  type LlamaServerPoolProvisionerDeps,
  type LlamaServerPoolProvisionEvent,
} from "../../../../../src/core/adapters/llama-server/pools/pool-provisioner.js";

const DATA_DIR = "/data/tea-rags";
const BINARY = "/data/tea-rags/llama.cpp/b1-metal/llama-server";
const GGUF_DIR = join(DATA_DIR, "models", "gguf");
const REFERENCE = "unclemusclez/jina-embeddings-v2-base-code:latest";
const CACHED_PATH = join(GGUF_DIR, "jina-embeddings-v2-base-code@latest-33a8a1b6a1cb.gguf");
const SOURCE: OllamaRegistryGgufSource = {
  reference: REFERENCE,
  blobUrl: "https://registry.ollama.ai/v2/unclemusclez/jina-embeddings-v2-base-code/blobs/sha256:ab",
  sha256: "ab".repeat(32),
  size: 1,
  fileName: "jina-embeddings-v2-base-code@latest-abababababab.gguf",
};

function deps(overrides: Partial<LlamaServerPoolProvisionerDeps> = {}): LlamaServerPoolProvisionerDeps {
  return {
    dataDir: DATA_DIR,
    platform: "darwin",
    arch: "arm64",
    resolveBinary: () => BINARY,
    installBinary: vi.fn(async () => BINARY),
    detectBackend: () => "metal",
    downloadCatalogGguf: vi.fn(async () => {
      throw new Error("downloadCatalogGguf must not run");
    }),
    resolveOllamaGguf: vi.fn(async () => SOURCE),
    downloadOllamaGguf: vi.fn(async (src: OllamaRegistryGgufSource, dir: string) => join(dir, src.fileName)),
    readContextLength: vi.fn(async () => 8192),
    findLocalImport: vi.fn(async () => undefined),
    sleep: vi.fn(async () => {}),
    catalog: [],
    ...overrides,
  };
}

describe("LlamaServerPoolProvisioner — cached Ollama GGUF", () => {
  it("serves a cached Ollama GGUF without the registry, its window read from the cached file", async () => {
    const events: LlamaServerPoolProvisionEvent[] = [];
    const findCachedOllamaGguf = vi.fn(async () => CACHED_PATH);
    const d = deps({ findCachedOllamaGguf, onEvent: (e) => events.push(e) });

    const provisioned = await new LlamaServerPoolProvisioner(d).provision(REFERENCE);

    expect(provisioned.gguf).toEqual({ path: CACHED_PATH, window: 8192 });
    expect(findCachedOllamaGguf).toHaveBeenCalledWith(REFERENCE, GGUF_DIR);
    expect(d.resolveOllamaGguf).not.toHaveBeenCalled();
    expect(d.downloadOllamaGguf).not.toHaveBeenCalled();
    expect(d.readContextLength).toHaveBeenCalledWith(CACHED_PATH);
    expect(events.map((e) => e.phase)).not.toContain("downloading");
  });

  it("negative: with no cached file the registry resolve and download run unchanged", async () => {
    const d = deps({ findCachedOllamaGguf: vi.fn(async () => undefined) });

    const provisioned = await new LlamaServerPoolProvisioner(d).provision(REFERENCE);

    expect(provisioned.gguf).toEqual({ path: join(GGUF_DIR, SOURCE.fileName), window: 8192 });
    expect(d.resolveOllamaGguf).toHaveBeenCalledWith(REFERENCE);
    expect(d.downloadOllamaGguf).toHaveBeenCalledWith(SOURCE, GGUF_DIR);
  });

  it("negative: a local import still wins over a cached Ollama GGUF", async () => {
    const findCachedOllamaGguf = vi.fn(async () => CACHED_PATH);
    const d = deps({
      findCachedOllamaGguf,
      findLocalImport: async () => ({ path: join(GGUF_DIR, "jina@local-0123456789ab.gguf"), window: 512 }),
    });

    const provisioned = await new LlamaServerPoolProvisioner(d).provision(REFERENCE);

    expect(provisioned.gguf.path).toBe(join(GGUF_DIR, "jina@local-0123456789ab.gguf"));
    expect(findCachedOllamaGguf).not.toHaveBeenCalled();
  });

  it("negative: a catalog id never consults the Ollama cache", async () => {
    const findCachedOllamaGguf = vi.fn(async () => CACHED_PATH);
    const d = deps({
      findCachedOllamaGguf,
      downloadCatalogGguf: vi.fn(async (_entry, dir: string) => join(dir, "crk.gguf")),
      catalog: [
        {
          id: "nomic-ai/CodeRankEmbed",
          gguf: { repo: "nomic-ai/crk", file: "crk.gguf", revision: "r", sha256: "b".repeat(64), bytes: 1 },
          dimensions: 768,
          window: 2048,
          trainedLanguages: [],
        },
      ],
    });

    const provisioned = await new LlamaServerPoolProvisioner(d).provision("nomic-ai/CodeRankEmbed");

    expect(provisioned.gguf).toEqual({ path: join(DATA_DIR, "models", "crk.gguf"), window: 2048 });
    expect(findCachedOllamaGguf).not.toHaveBeenCalled();
  });
});
