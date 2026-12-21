/**
 * llama-server managed mode with NO injected dispatcher: the factory builds the
 * production pool dispatcher over `paths.dataDir`, lazily, on the first read.
 * factory.test.ts pins the injected-dispatcher paths; this pins that a health
 * probe over a data dir with no recorded pool reads the real dispatcher,
 * adopts no serving endpoints, and never starts a pool.
 */

import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EmbeddingConfig } from "../../../../src/bootstrap/config/index.js";
import { EmbeddingProviderFactory } from "../../../../src/core/adapters/embeddings/factory.js";
import { LlamaServerEmbeddings } from "../../../../src/core/adapters/embeddings/llama-server/provider.js";

function makeConfig(overrides: Partial<EmbeddingConfig> = {}): EmbeddingConfig {
  return {
    provider: "llama-server",
    device: "cpu",
    ollamaLegacyApi: false,
    ollamaNumGpu: 999,
    ollamaQuantization: "off",
    autoPull: false,
    tune: {
      batchSize: 1024,
      batchTimeoutMs: 2000,
      retryAttempts: 1,
      retryDelayMs: 1,
      healthCheckRetryAttempts: 1,
      healthCheckRetryDelayMs: 1,
      unavailableRetryMaxWaitMs: 0,
      unavailableRetryBaseDelayMs: 1,
      failoverConsecutiveFailures: 0,
      static: false,
    },
    ...overrides,
  };
}

describe("EmbeddingProviderFactory — managed llama-server over the production dispatcher", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "factory-managed-dispatcher-"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("a health probe with no recorded pool reports unhealthy without provisioning anything", async () => {
    const fetched: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      fetched.push(input instanceof Request ? input.url : String(input));
      throw Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
      });
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const provider = EmbeddingProviderFactory.create(
      makeConfig({ llamaServerManaged: true, llamaServerInstances: 1, llamaServerIdleSeconds: 30 }),
      { models: "/m", daemonSocket: "/s", daemonPid: "/p", dataDir },
    );

    expect(provider).toBeInstanceOf(LlamaServerEmbeddings);
    expect(await provider.checkHealth()).toBe(false);
    // The read-only serving probe never downloads a binary or weights.
    expect(fetched.every((url) => url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost"))).toBe(true);
    expect(readdirSync(dataDir).filter((name) => name.endsWith(".gguf"))).toEqual([]);
  });

  it("an external (unmanaged) pool with a data dir builds a provider that can revive it", () => {
    const provider = EmbeddingProviderFactory.create(makeConfig({ baseUrl: "http://127.0.0.1:1" }), {
      models: "/m",
      daemonSocket: "/s",
      daemonPid: "/p",
      dataDir,
    });

    expect(provider).toBeInstanceOf(LlamaServerEmbeddings);
    expect(provider.getProviderName()).toBe("llama-server");
  });
});
