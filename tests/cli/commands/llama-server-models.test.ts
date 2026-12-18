import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  runLlamaServerModelsList,
  runLlamaServerModelsPull,
  runLlamaServerModelsRm,
  runLlamaServerModelsUsage,
  type LlamaServerModelsCommandDeps,
} from "../../../src/cli/commands/llama-server-models.js";
import { LlamaServerModelInUseError } from "../../../src/core/adapters/llama-server/index.js";
import type { CollectionEntry, LlamaServerPoolRecord } from "../../../src/core/api/index.js";
import { InvalidParameterError } from "../../../src/core/api/public/index.js";

const CATALOG_SHA = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
const CATALOG = [
  {
    id: "org/CatalogModel",
    gguf: {
      repo: "org/CatalogModel-GGUF",
      file: "catalog-model-q8_0.gguf",
      revision: "r",
      sha256: CATALOG_SHA,
      bytes: 5,
    },
    dimensions: 768,
    window: 2048,
    trainedLanguages: [],
  },
];
const OLLAMA_FILE = "nomic-embed-text@latest-0123456789ab.gguf";
const UNKNOWN_FILE = "Muninn-small-f16.gguf";
const DEFAULT_MODEL = "unclemusclez/jina-embeddings-v2-base-code:latest";

let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "llama-models-"));
  await mkdir(join(dataDir, "models", "gguf"), { recursive: true });
  await writeFile(join(dataDir, "models", "catalog-model-q8_0.gguf"), "12345");
  await writeFile(join(dataDir, "models", "gguf", OLLAMA_FILE), "123");
  await writeFile(join(dataDir, "models", "gguf", UNKNOWN_FILE), "1");
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

function poolRecord(model: string, ggufPath: string, ports: number[], pidBase = 100): LlamaServerPoolRecord {
  return {
    model,
    ggufPath,
    binary: "/bin/llama-server",
    instances: ports.map((port, i) => ({ pid: pidBase + i, port, logPath: `/logs/${port}.log` })),
    args: ["-np", "4"],
    startedAt: "2026-12-14T00:00:00.000Z",
  };
}

function project(name: string, env: Record<string, string>): CollectionEntry {
  return {
    collectionName: `code_${name}`,
    path: `/src/${name}`,
    name,
    embeddingModel: env.EMBEDDING_MODEL ?? "",
    embeddingDimensions: 768,
    qdrantUrl: "http://localhost:6333",
    env: Object.fromEntries(Object.entries(env).filter(([key]) => key !== "EMBEDDING_MODEL")),
    indexedAt: "2026-12-14T00:00:00.000Z",
    teaRagsVersion: "1.53.0",
    chunksCount: 1,
  };
}

function fakeDeps(o: { records?: LlamaServerPoolRecord[]; alivePids?: number[]; projects?: CollectionEntry[] } = {}) {
  const lines: string[] = [];
  const records = o.records ?? [];
  const alive = new Set(o.alivePids ?? []);
  const provision = vi.fn(async (model: string) => ({
    model,
    binary: "/bin/llama-server",
    backend: "metal" as const,
    gguf: { path: join(dataDir, "models", "gguf", "x.gguf"), window: 8192 },
  }));
  const deps: LlamaServerModelsCommandDeps = {
    dataDir,
    catalog: CATALOG,
    defaultModel: DEFAULT_MODEL,
    readPoolRecords: async () => records,
    pools: {
      status: async () =>
        records.map((record) => ({
          model: record.model,
          slots: 4,
          instances: record.instances.map(({ pid, port }) => ({ pid, port, alive: alive.has(pid) })),
        })),
      endpointsFor: (record) => record.instances.map((i) => `http://127.0.0.1:${i.port}`),
    },
    provisioner: { provision },
    listProjects: () => o.projects ?? [],
    removeFile: async (path) => rm(path),
    out: (line) => lines.push(line),
  };
  return { deps, lines, provision };
}

function lastJson(lines: string[]): unknown {
  return JSON.parse(lines.at(-1) ?? "");
}

describe("llama-server models list", () => {
  it("maps catalog, Ollama and unknown GGUFs to references with their pool state", async () => {
    const catalogPath = join(dataDir, "models", "catalog-model-q8_0.gguf");
    const ollamaPath = join(dataDir, "models", "gguf", OLLAMA_FILE);
    const { deps, lines } = fakeDeps({
      records: [
        poolRecord("org/CatalogModel", catalogPath, [21000, 21001]),
        poolRecord("nomic-embed-text", ollamaPath, [22000], 200),
      ],
      alivePids: [100, 101],
    });

    await runLlamaServerModelsList(deps);

    expect(lastJson(lines)).toEqual({
      models: [
        {
          reference: "Muninn-small-f16",
          origin: "unknown",
          path: join(dataDir, "models", "gguf", UNKNOWN_FILE),
          bytes: 1,
          sha256Prefix: null,
          pool: { state: "none", instances: 0, ports: [] },
        },
        {
          reference: "nomic-embed-text:latest",
          origin: "ollama",
          path: ollamaPath,
          bytes: 3,
          sha256Prefix: "0123456789ab",
          pool: { state: "down", instances: 1, ports: [22000] },
        },
        {
          reference: "org/CatalogModel",
          origin: "catalog",
          path: catalogPath,
          bytes: 5,
          sha256Prefix: CATALOG_SHA.slice(0, 12),
          pool: { state: "running", instances: 2, ports: [21000, 21001] },
        },
      ],
    });
  });

  it("skips partial downloads and non-GGUF entries", async () => {
    await writeFile(join(dataDir, "models", "gguf", "mxbai@latest-819c2adf5ce6.gguf.partial"), "x");
    await mkdir(join(dataDir, "models", "jinaai"), { recursive: true });
    const { deps, lines } = fakeDeps();

    await runLlamaServerModelsList(deps);

    const refs = (lastJson(lines) as { models: { reference: string }[] }).models.map((m) => m.reference);
    expect(refs).toEqual(["Muninn-small-f16", "nomic-embed-text:latest", "org/CatalogModel"]);
  });

  it("lists nothing when the models directory does not exist", async () => {
    await rm(join(dataDir, "models"), { recursive: true, force: true });
    const { deps, lines } = fakeDeps();

    await runLlamaServerModelsList(deps);

    expect(lastJson(lines)).toEqual({ models: [] });
  });
});

describe("llama-server models pull", () => {
  it("provisions the model without starting a pool and prints its path and window", async () => {
    const { deps, lines, provision } = fakeDeps();

    await runLlamaServerModelsPull({ reference: "nomic-embed-text" }, deps);

    expect(provision).toHaveBeenCalledWith("nomic-embed-text");
    expect(lastJson(lines)).toEqual({
      reference: "nomic-embed-text",
      path: join(dataDir, "models", "gguf", "x.gguf"),
      window: 8192,
    });
  });
});

describe("llama-server models rm", () => {
  it("refuses while a pool serves the GGUF and leaves the file in place", async () => {
    const ollamaPath = join(dataDir, "models", "gguf", OLLAMA_FILE);
    const { deps } = fakeDeps({ records: [poolRecord("nomic-embed-text", ollamaPath, [22000])] });

    const error = await runLlamaServerModelsRm({ reference: "nomic-embed-text" }, deps).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LlamaServerModelInUseError);
    expect((error as Error).message).toContain("nomic-embed-text");
    expect((error as LlamaServerModelInUseError).hint).toContain("tea-rags llama-server stop --model nomic-embed-text");
    expect(existsSync(ollamaPath)).toBe(true);
  });

  it("refuses while a registered project resolves to the model and names the projects", async () => {
    const catalogPath = join(dataDir, "models", "catalog-model-q8_0.gguf");
    const { deps } = fakeDeps({
      projects: [
        project("alpha", { EMBEDDING_PROVIDER: "llama-server", EMBEDDING_MODEL: "org/CatalogModel" }),
        project("beta", { EMBEDDING_MODEL: "org/CatalogModel" }),
      ],
    });

    const error = await runLlamaServerModelsRm({ reference: "org/CatalogModel" }, deps).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LlamaServerModelInUseError);
    expect((error as Error).message).toContain("alpha");
    expect((error as Error).message).toContain("beta");
    expect(existsSync(catalogPath)).toBe(true);
  });

  it("deletes the file when no pool and no llama-server project uses it", async () => {
    const ollamaPath = join(dataDir, "models", "gguf", OLLAMA_FILE);
    const { deps, lines } = fakeDeps({
      projects: [project("gamma", { EMBEDDING_PROVIDER: "ollama", EMBEDDING_MODEL: "nomic-embed-text" })],
    });

    await runLlamaServerModelsRm({ reference: "nomic-embed-text:latest" }, deps);

    expect(existsSync(ollamaPath)).toBe(false);
    expect(lastJson(lines)).toEqual({ reference: "nomic-embed-text:latest", removed: [ollamaPath] });
  });

  it("rejects a reference with no downloaded GGUF", async () => {
    const { deps } = fakeDeps();

    await expect(runLlamaServerModelsRm({ reference: "absent-model" }, deps)).rejects.toBeInstanceOf(
      InvalidParameterError,
    );
  });
});

describe("llama-server models usage", () => {
  it("ties each llama-server project to its model and pool by provider, model and endpoint", async () => {
    const catalogPath = join(dataDir, "models", "catalog-model-q8_0.gguf");
    const { deps, lines } = fakeDeps({
      records: [poolRecord("org/CatalogModel", catalogPath, [21000, 21001])],
      alivePids: [100, 101],
      projects: [
        project("pooled", {
          EMBEDDING_PROVIDER: "llama-server",
          EMBEDDING_MODEL: "org/CatalogModel",
          EMBEDDING_BASE_URL: "http://127.0.0.1:21000,http://127.0.0.1:21001",
        }),
        project("autodetect", { EMBEDDING_MODEL: "org/CatalogModel" }),
        project("remote", {
          EMBEDDING_PROVIDER: "llama-server",
          EMBEDDING_MODEL: "org/CatalogModel",
          EMBEDDING_BASE_URL: "http://gpu-host:8080",
        }),
        project("other-model", { EMBEDDING_PROVIDER: "llama-server", EMBEDDING_MODEL: "nomic-embed-text:v1.5" }),
        project("ollama-user", { EMBEDDING_PROVIDER: "ollama", EMBEDDING_MODEL: "org/CatalogModel" }),
      ],
    });

    await runLlamaServerModelsUsage(deps);

    const report = lastJson(lines) as {
      models: { reference: string; pool: unknown; projects: { alias: string }[] }[];
      externalOnly: unknown[];
    };
    const catalog = report.models.find((m) => m.reference === "org/CatalogModel");
    expect(catalog).toEqual({
      reference: "org/CatalogModel",
      pool: { state: "running", instances: 2, ports: [21000, 21001] },
      projects: [
        { alias: "autodetect", path: "/src/autodetect", provider: "auto", binding: "auto" },
        { alias: "pooled", path: "/src/pooled", provider: "llama-server", binding: "managed-pool" },
        {
          alias: "remote",
          path: "/src/remote",
          provider: "llama-server",
          binding: "external",
          url: "http://gpu-host:8080",
        },
      ],
    });
    const ollama = report.models.find((m) => m.reference === "nomic-embed-text:latest");
    expect(ollama).toEqual({ reference: "nomic-embed-text:latest", pool: null, projects: [] });
    expect(report.externalOnly).toEqual([
      {
        alias: "other-model",
        path: "/src/other-model",
        model: "nomic-embed-text:v1.5",
        provider: "llama-server",
        binding: "managed",
      },
    ]);
  });

  it("counts a project with no model set against the default model", async () => {
    const { deps, lines } = fakeDeps({ projects: [project("bare", { EMBEDDING_PROVIDER: "llama-server" })] });

    await runLlamaServerModelsUsage(deps);

    expect((lastJson(lines) as { externalOnly: unknown[] }).externalOnly).toEqual([
      { alias: "bare", path: "/src/bare", model: DEFAULT_MODEL, provider: "llama-server", binding: "managed" },
    ]);
  });
});

describe("llama-server models usage — the LLAMA_SERVER_MANAGED marker (bd tea-rags-mcp-t1f10)", () => {
  it("reports a marked project as a managed llama-server project, even beside a stale recorded URL", async () => {
    const { deps, lines } = fakeDeps({
      projects: [
        project("switched", {
          EMBEDDING_MODEL: "org/CatalogModel",
          EMBEDDING_BASE_URL: "http://gpu-host:8080",
          LLAMA_SERVER_MANAGED: "true",
        }),
      ],
    });

    await runLlamaServerModelsUsage(deps);

    const report = lastJson(lines) as { models: { reference: string; projects: unknown[] }[] };
    expect(report.models.find((m) => m.reference === "org/CatalogModel")?.projects).toEqual([
      { alias: "switched", path: "/src/switched", provider: "llama-server", binding: "managed" },
    ]);
  });

  it("an unmarked project with a recorded URL stays external", async () => {
    const { deps, lines } = fakeDeps({
      projects: [
        project("remote", {
          EMBEDDING_PROVIDER: "llama-server",
          EMBEDDING_MODEL: "org/CatalogModel",
          EMBEDDING_BASE_URL: "http://gpu-host:8080",
          LLAMA_SERVER_MANAGED: "false",
        }),
      ],
    });

    await runLlamaServerModelsUsage(deps);

    const report = lastJson(lines) as { models: { reference: string; projects: unknown[] }[] };
    expect(report.models.find((m) => m.reference === "org/CatalogModel")?.projects).toEqual([
      {
        alias: "remote",
        path: "/src/remote",
        provider: "llama-server",
        binding: "external",
        url: "http://gpu-host:8080",
      },
    ]);
  });
});

describe("llama-server models usage — binding honesty (bd tea-rags-mcp-irq65)", () => {
  const usageOf = (lines: string[]) =>
    (lastJson(lines) as { models: { reference: string; projects: unknown[] }[] }).models.find(
      (m) => m.reference === "org/CatalogModel",
    )?.projects;

  it("reports a provider-open project with no URL and no marker as auto, not managed", async () => {
    const { deps, lines } = fakeDeps({ projects: [project("open", { EMBEDDING_MODEL: "org/CatalogModel" })] });

    await runLlamaServerModelsUsage(deps);

    expect(usageOf(lines)).toEqual([{ alias: "open", path: "/src/open", provider: "auto", binding: "auto" }]);
  });

  it("reads the project config: a config.yml marker makes the project managed", async () => {
    const { deps, lines } = fakeDeps({ projects: [project("cfg", { EMBEDDING_MODEL: "org/CatalogModel" })] });
    deps.projectConfigOf = (root) => {
      expect(root).toBe("/src/cfg");
      return { env: { LLAMA_SERVER_MANAGED: "true" }, sourceOf: { LLAMA_SERVER_MANAGED: "config.yml" } };
    };

    await runLlamaServerModelsUsage(deps);

    expect(usageOf(lines)).toEqual([{ alias: "cfg", path: "/src/cfg", provider: "llama-server", binding: "managed" }]);
  });

  it("reads the project config: a config.yml endpoint outranks a stamp marker", async () => {
    const { deps, lines } = fakeDeps({
      projects: [project("cfg", { EMBEDDING_MODEL: "org/CatalogModel", LLAMA_SERVER_MANAGED: "true" })],
    });
    deps.projectConfigOf = () => ({
      env: { EMBEDDING_BASE_URL: "http://gpu-host:8080" },
      sourceOf: { EMBEDDING_BASE_URL: "config.yml" },
    });

    await runLlamaServerModelsUsage(deps);

    expect(usageOf(lines)).toEqual([
      { alias: "cfg", path: "/src/cfg", provider: "auto", binding: "external", url: "http://gpu-host:8080" },
    ]);
  });

  it("negative: an unreadable project config falls back to the stamp alone", async () => {
    const { deps, lines } = fakeDeps({
      projects: [project("broken", { EMBEDDING_MODEL: "org/CatalogModel", LLAMA_SERVER_MANAGED: "true" })],
    });
    deps.projectConfigOf = () => {
      throw new InvalidParameterError("config", "broken");
    };

    await runLlamaServerModelsUsage(deps);

    expect(usageOf(lines)).toEqual([
      { alias: "broken", path: "/src/broken", provider: "llama-server", binding: "managed" },
    ]);
  });
});
