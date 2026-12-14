/**
 * `tea-rags doctor` with a managed llama-server pool (bd tea-rags-mcp-lfs8e.8):
 * the default deps carry the data dir and the process pool dispatcher, so a
 * zero-config run that auto-detects the managed pool builds its provider
 * instead of throwing `ConfigValueMissingError`.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import type * as ConfigModule from "../../../src/bootstrap/config/index.js";
import { doctorDefaultDeps } from "../../../src/cli/commands/doctor.js";
import type * as PublicApiModule from "../../../src/core/api/public/index.js";

vi.mock("../../../src/bootstrap/config/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof ConfigModule>();
  return {
    ...actual,
    parseAppConfig: vi.fn(() => ({
      paths: {
        appData: "/tmp/tea-rags-doctor-test",
        models: "/tmp/tea-rags-doctor-test/models",
        daemonSocket: "/tmp/tea-rags-doctor-test/onnx.sock",
        daemonPid: "/tmp/tea-rags-doctor-test/onnx-daemon.pid",
        embeddingEndpointHealth: "/tmp/tea-rags-doctor-test/embedding-endpoint-health.json",
      },
    })),
    // EMBEDDING_PROVIDER unset: the auto-detect decides.
    getZodConfig: vi.fn(() => ({ embedding: { model: "model-b", tune: {} } })),
  };
});

vi.mock("../../../src/core/api/public/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof PublicApiModule>()),
  resolveQdrantUrl: vi.fn(async () => ({ mode: "external", url: "http://127.0.0.1:6333" })),
}));

describe("doctor default deps with a managed llama-server pool", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("builds the managed provider instead of throwing ConfigValueMissingError", async () => {
    // Nothing serves the model: no llama-server on 8080, no Ollama.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }) as unknown as Response),
    );

    const deps = await doctorDefaultDeps();

    expect(deps.embeddings.getProviderName()).toBe("llama-server");
    expect((deps.embeddings as unknown as { getModel: () => string }).getModel()).toBe("model-b");
  });
});
