import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { EmbeddingModelCatalogEntry } from "../../../../../src/core/adapters/embeddings/model-catalog.js";
import { OllamaRegistryManifestMissingError } from "../../../../../src/core/adapters/embeddings/ollama-registry/errors.js";
import type { OllamaRegistryGgufSource } from "../../../../../src/core/adapters/embeddings/ollama-registry/gguf-source.js";
import { LlamaServerPoolProvisionError } from "../../../../../src/core/adapters/llama-server/pools/errors.js";
import {
  LlamaServerPoolProvisioner,
  type LlamaServerPoolProvisionerDeps,
  type LlamaServerPoolProvisionEvent,
} from "../../../../../src/core/adapters/llama-server/pools/pool-provisioner.js";
import {
  NativeAssetDownloadError,
  NativeAssetIntegrityError,
} from "../../../../../src/core/adapters/native-assets/errors.js";

const DATA_DIR = "/data/tea-rags";
const CATALOG_ID = "jinaai/jina-embeddings-v2-base-code";
const OTHER_CATALOG_ID = "nomic-ai/CodeRankEmbed";
const DEFAULT_REFERENCE = "unclemusclez/jina-embeddings-v2-base-code:latest";
const BINARY = "/data/tea-rags/llama.cpp/b1-metal/llama-server";

const CATALOG: readonly EmbeddingModelCatalogEntry[] = [
  {
    id: CATALOG_ID,
    gguf: { repo: "ggml-org/jina", file: "jina-q8_0.gguf", revision: "r", sha256: "a".repeat(64), bytes: 1 },
    dimensions: 768,
    window: 8192,
    trainedLanguages: [],
  },
  {
    id: OTHER_CATALOG_ID,
    gguf: { repo: "nomic-ai/crk", file: "crk.gguf", revision: "r", sha256: "b".repeat(64), bytes: 1 },
    dimensions: 768,
    window: 2048,
    trainedLanguages: [],
  },
];

const OLLAMA_SOURCE: OllamaRegistryGgufSource = {
  reference: DEFAULT_REFERENCE,
  blobUrl: "https://registry.ollama.ai/v2/unclemusclez/jina/blobs/sha256:c",
  sha256: "c".repeat(64),
  size: 1,
  fileName: "jina-embeddings-v2-base-code@latest-cccccccccccc.gguf",
};

function errnoError(code: string): Error {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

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
    resolveOllamaGguf: vi.fn(async () => OLLAMA_SOURCE),
    downloadOllamaGguf: vi.fn(async (src: OllamaRegistryGgufSource, dir: string) => join(dir, src.fileName)),
    readContextLength: vi.fn(async () => 8192),
    sleep: vi.fn(async () => {}),
    catalog: CATALOG,
    ...overrides,
  };
}

async function provisionError(
  d: LlamaServerPoolProvisionerDeps,
  model: string,
): Promise<LlamaServerPoolProvisionError> {
  const error = await new LlamaServerPoolProvisioner(d).provision(model).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(LlamaServerPoolProvisionError);
  return error as LlamaServerPoolProvisionError;
}

describe("LlamaServerPoolProvisioner#provision — model resolution", () => {
  it("downloads a catalog id into <dataDir>/models and takes the window from the catalog entry", async () => {
    const d = deps();
    const result = await new LlamaServerPoolProvisioner(d).provision(OTHER_CATALOG_ID);

    expect(d.downloadCatalogGguf).toHaveBeenCalledWith(CATALOG[1], join(DATA_DIR, "models"));
    expect(d.resolveOllamaGguf).not.toHaveBeenCalled();
    expect(d.readContextLength).not.toHaveBeenCalled();
    expect(result).toEqual({
      model: OTHER_CATALOG_ID,
      binary: BINARY,
      backend: "metal",
      gguf: { path: join(DATA_DIR, "models", "crk.gguf"), window: 2048 },
    });
  });

  it("sends the default Ollama reference through the registry, not the catalog, and reads the window from the GGUF", async () => {
    const d = deps({ readContextLength: vi.fn(async () => 4096) });
    const result = await new LlamaServerPoolProvisioner(d).provision(DEFAULT_REFERENCE);

    expect(d.downloadCatalogGguf).not.toHaveBeenCalled();
    expect(d.resolveOllamaGguf).toHaveBeenCalledWith(DEFAULT_REFERENCE);
    const ggufPath = join(DATA_DIR, "models", "gguf", OLLAMA_SOURCE.fileName);
    expect(d.downloadOllamaGguf).toHaveBeenCalledWith(OLLAMA_SOURCE, join(DATA_DIR, "models", "gguf"));
    expect(d.readContextLength).toHaveBeenCalledWith(ggufPath);
    expect(result.gguf).toEqual({ path: ggufPath, window: 4096 });
  });

  it("fails with no-context-length when the Ollama GGUF declares no context length", async () => {
    const error = await provisionError(deps({ readContextLength: vi.fn(async () => undefined) }), DEFAULT_REFERENCE);

    expect(error.failure).toBe("no-context-length");
    expect(error.model).toBe(DEFAULT_REFERENCE);
  });
});

describe("LlamaServerPoolProvisioner#provision — binary", () => {
  it("reuses a resolved binary and never installs", async () => {
    const d = deps();
    const result = await new LlamaServerPoolProvisioner(d).provision(CATALOG_ID);

    expect(d.installBinary).not.toHaveBeenCalled();
    expect(result.binary).toBe(BINARY);
  });

  it("installs the binary with the detected backend when none resolves", async () => {
    const installed = "/data/tea-rags/llama.cpp/b1-vulkan/llama-server";
    const d = deps({
      platform: "linux",
      arch: "x64",
      resolveBinary: () => null,
      detectBackend: () => "vulkan",
      installBinary: vi.fn(async () => installed),
    });
    const result = await new LlamaServerPoolProvisioner(d).provision(CATALOG_ID);

    expect(d.installBinary).toHaveBeenCalledWith({
      dataDir: DATA_DIR,
      platform: "linux",
      arch: "x64",
      backend: "vulkan",
    });
    expect(result.binary).toBe(installed);
    expect(result.backend).toBe("vulkan");
  });

  it("fails with no-asset and a LLAMA_SERVER_PATH hint when no release binary exists for the platform", async () => {
    const { ConfigValueInvalidError } = await import("../../../../../src/core/primitives/errors/index.js");
    const d = deps({
      resolveBinary: () => null,
      installBinary: vi.fn(async () => {
        throw new ConfigValueInvalidError("llama-server backend", "freebsd-x64 cpu", "darwin-arm64 metal");
      }),
    });
    const error = await provisionError(d, CATALOG_ID);

    expect(error.failure).toBe("no-asset");
    expect(error.hint).toContain("LLAMA_SERVER_PATH");
    expect(d.installBinary).toHaveBeenCalledTimes(1);
  });
});

describe("LlamaServerPoolProvisioner#provision — download failures", () => {
  it("retries a network error twice with 1 s / 4 s backoff, warning before each retry, then succeeds", async () => {
    const warnings: unknown[] = [];
    const download = vi
      .fn()
      .mockRejectedValueOnce(errnoError("ECONNRESET"))
      .mockRejectedValueOnce(errnoError("ETIMEDOUT"))
      .mockResolvedValueOnce(join(DATA_DIR, "models", "jina-q8_0.gguf"));
    const d = deps({ downloadCatalogGguf: download, onWarning: (w) => warnings.push(w) });
    const result = await new LlamaServerPoolProvisioner(d).provision(CATALOG_ID);

    expect(result.gguf.path).toBe(join(DATA_DIR, "models", "jina-q8_0.gguf"));
    expect(warnings).toEqual([
      { model: CATALOG_ID, attempt: 1, maxAttempts: 3, cause: "ECONNRESET: simulated" },
      { model: CATALOG_ID, attempt: 2, maxAttempts: 3, cause: "ETIMEDOUT: simulated" },
    ]);
    expect(vi.mocked(d.sleep).mock.calls).toEqual([[1000], [4000]]);
  });

  it("fails with network after three failed attempts, hint naming fetch-model", async () => {
    const download = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const d = deps({ downloadCatalogGguf: download });
    const error = await provisionError(d, CATALOG_ID);

    expect(error.failure).toBe("network");
    expect(error.hint).toContain(`tea-rags llama-server fetch-model ${CATALOG_ID}`);
    expect(download).toHaveBeenCalledTimes(3);
  });

  it("retries a binary install network error and names tea-rags llama-server install when exhausted", async () => {
    const install = vi.fn(async () => {
      throw errnoError("ENOTFOUND");
    });
    const error = await provisionError(deps({ resolveBinary: () => null, installBinary: install }), CATALOG_ID);

    expect(error.failure).toBe("network");
    expect(error.hint).toContain("tea-rags llama-server install");
    expect(install).toHaveBeenCalledTimes(3);
  });

  it("fails at once with checksum on a sha256 mismatch — no retry", async () => {
    const download = vi.fn(async () => {
      throw new NativeAssetIntegrityError({ fileName: "jina-q8_0.gguf", url: "u", expected: "a", actual: "b" });
    });
    const d = deps({ downloadCatalogGguf: download });
    const error = await provisionError(d, CATALOG_ID);

    expect(error.failure).toBe("checksum");
    expect(download).toHaveBeenCalledTimes(1);
    expect(d.sleep).not.toHaveBeenCalled();
  });

  it("fails with unknown-model on a registry 404, hint listing the catalog ids", async () => {
    const resolve = vi.fn(async () => {
      throw new OllamaRegistryManifestMissingError("someone/missing:latest", 404);
    });
    const error = await provisionError(deps({ resolveOllamaGguf: resolve }), "someone/missing:latest");

    expect(error.failure).toBe("unknown-model");
    expect(error.hint).toContain(CATALOG_ID);
    expect(error.hint).toContain(OTHER_CATALOG_ID);
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("fails with disk-full on ENOSPC — no retry", async () => {
    const download = vi.fn(async () => {
      throw errnoError("ENOSPC");
    });
    const error = await provisionError(deps({ downloadOllamaGguf: download }), DEFAULT_REFERENCE);

    expect(error.failure).toBe("disk-full");
    expect(error.hint).toContain(join(DATA_DIR, "models", "gguf"));
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("retries a 5xx download answer and an interrupted transfer as network; a 404 download is rethrown at once", async () => {
    const flaky = vi
      .fn()
      .mockRejectedValueOnce(new NativeAssetDownloadError("u", "status 503", undefined, 503))
      .mockRejectedValueOnce(new NativeAssetDownloadError("u", "transfer interrupted", errnoError("ECONNRESET")))
      .mockResolvedValueOnce(join(DATA_DIR, "models", "jina-q8_0.gguf"));
    await new LlamaServerPoolProvisioner(deps({ downloadCatalogGguf: flaky })).provision(CATALOG_ID);
    expect(flaky).toHaveBeenCalledTimes(3);

    const missing = new NativeAssetDownloadError("u", "status 404", undefined, 404);
    const gone = vi.fn(async () => {
      throw missing;
    });
    const error = await new LlamaServerPoolProvisioner(deps({ downloadCatalogGguf: gone }))
      .provision(CATALOG_ID)
      .catch((e: unknown) => e);
    expect(error).toBe(missing);
    expect(gone).toHaveBeenCalledTimes(1);
  });

  it("treats a registry 5xx as network (retried), not as an unknown model", async () => {
    const resolve = vi
      .fn()
      .mockRejectedValueOnce(new OllamaRegistryManifestMissingError(DEFAULT_REFERENCE, 502))
      .mockResolvedValueOnce(OLLAMA_SOURCE);
    const result = await new LlamaServerPoolProvisioner(deps({ resolveOllamaGguf: resolve })).provision(
      DEFAULT_REFERENCE,
    );

    expect(resolve).toHaveBeenCalledTimes(2);
    expect(result.gguf.path).toBe(join(DATA_DIR, "models", "gguf", OLLAMA_SOURCE.fileName));
  });

  it("classifies ENOSPC wrapped inside an interrupted download as disk-full, not network", async () => {
    const download = vi.fn(async () => {
      throw new NativeAssetDownloadError("u", "transfer interrupted", errnoError("ENOSPC"));
    });
    const error = await provisionError(deps({ downloadCatalogGguf: download }), CATALOG_ID);

    expect(error.failure).toBe("disk-full");
    expect(error.hint).toContain(join(DATA_DIR, "models"));
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("rethrows an unclassified error unchanged and does not retry it", async () => {
    const boom = new Error("boom");
    const download = vi.fn(async () => {
      throw boom;
    });
    const d = deps({ downloadCatalogGguf: download });
    const error = await new LlamaServerPoolProvisioner(d).provision(CATALOG_ID).catch((e: unknown) => e);

    expect(error).toBe(boom);
    expect(download).toHaveBeenCalledTimes(1);
    expect(d.sleep).not.toHaveBeenCalled();
  });

  it("keeps the original error as the cause of a provision error", async () => {
    const integrity = new NativeAssetIntegrityError({ fileName: "f", url: "u", expected: "a", actual: "b" });
    const error = await provisionError(
      deps({
        downloadCatalogGguf: vi.fn(async () => {
          throw integrity;
        }),
      }),
      CATALOG_ID,
    );

    expect(error.cause).toBe(integrity);
  });
});

describe("LlamaServerPoolProvisioner#provision — events", () => {
  it("emits installing → downloading → ready when the binary is installed", async () => {
    const events: LlamaServerPoolProvisionEvent[] = [];
    const d = deps({ resolveBinary: () => null, onEvent: (e) => events.push(e) });
    await new LlamaServerPoolProvisioner(d).provision(CATALOG_ID);

    expect(events.map((e) => e.phase)).toEqual(["installing", "downloading", "ready"]);
    expect(events.every((e) => e.model === CATALOG_ID)).toBe(true);
  });

  it("skips installing when the binary is already present", async () => {
    const events: LlamaServerPoolProvisionEvent[] = [];
    await new LlamaServerPoolProvisioner(deps({ onEvent: (e) => events.push(e) })).provision(DEFAULT_REFERENCE);

    expect(events.map((e) => e.phase)).toEqual(["downloading", "ready"]);
  });
});
