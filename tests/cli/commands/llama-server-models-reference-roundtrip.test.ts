import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  runLlamaServerModelsList,
  type LlamaServerModelsCommandDeps,
} from "../../../src/cli/commands/llama-server-models.js";
import { findCachedOllamaGguf } from "../../../src/core/adapters/embeddings/ollama-registry/gguf-source.js";
import {
  LlamaServerPoolProvisioner,
  type LlamaServerPoolProvisionerDeps,
} from "../../../src/core/adapters/llama-server/pools/pool-provisioner.js";

const JINA_FILE = "jina-embeddings-v2-base-code@latest-33a8a1b6a1cb.gguf";

let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "llama-models-roundtrip-"));
  await mkdir(join(dataDir, "models", "gguf"), { recursive: true });
  await writeFile(join(dataDir, "models", "gguf", JINA_FILE), "gguf");
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

function listDeps(lines: string[]): LlamaServerModelsCommandDeps {
  return {
    dataDir,
    catalog: [],
    defaultModel: "unclemusclez/jina-embeddings-v2-base-code:latest",
    readPoolRecords: async () => [],
    pools: { status: async () => [], endpointsFor: () => [] },
    provisioner: {
      provision: async () => {
        throw new Error("provision must not run");
      },
    },
    listProjects: () => [],
    removeFile: async () => {},
    out: (line) => lines.push(line),
  };
}

function offlineProvisionerDeps(): LlamaServerPoolProvisionerDeps {
  return {
    dataDir,
    platform: "darwin",
    arch: "arm64",
    resolveBinary: () => "/bin/llama-server",
    installBinary: vi.fn(async () => "/bin/llama-server"),
    detectBackend: () => "metal",
    downloadCatalogGguf: vi.fn(async () => {
      throw new Error("downloadCatalogGguf must not run");
    }),
    resolveOllamaGguf: vi.fn(async (ref: string) => {
      throw new Error(`registry is offline: ${ref}`);
    }),
    downloadOllamaGguf: vi.fn(async () => {
      throw new Error("downloadOllamaGguf must not run");
    }),
    readContextLength: vi.fn(async () => 8192),
    findCachedOllamaGguf,
    sleep: vi.fn(async () => {}),
    catalog: [],
  };
}

describe("llama-server models list — reference round-trip", () => {
  it("the reference models list prints for a downloaded Ollama GGUF provisions that file with the registry offline", async () => {
    const lines: string[] = [];
    await runLlamaServerModelsList(listDeps(lines));
    const listed = (JSON.parse(lines.at(-1) ?? "") as { models: { reference: string; origin: string; path: string }[] })
      .models;
    const [jina] = listed.filter((model) => model.origin === "ollama");
    expect(jina?.reference).toBe("jina-embeddings-v2-base-code:latest");

    const d = offlineProvisionerDeps();
    const provisioned = await new LlamaServerPoolProvisioner(d).provision(jina?.reference ?? "");

    expect(provisioned.gguf).toEqual({ path: jina?.path, window: 8192 });
    expect(d.resolveOllamaGguf).not.toHaveBeenCalled();
  });
});
