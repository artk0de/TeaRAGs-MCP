import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  runLlamaServerModelsAdd,
  runLlamaServerModelsList,
  runLlamaServerModelsRm,
  runLlamaServerModelsUsage,
  type LlamaServerModelsCommandDeps,
} from "../../../src/cli/commands/llama-server-models.js";
import {
  LlamaServerLocalGgufInvalidError,
  LlamaServerModelInUseError,
} from "../../../src/core/adapters/llama-server/index.js";
import { readLlamaServerLocalGgufImports } from "../../../src/core/adapters/llama-server/pools/local-gguf-imports.js";
import type { CollectionEntry, LlamaServerPoolRecord } from "../../../src/core/api/index.js";
import { writeFakeGguf } from "../../core/adapters/llama-server/pools/fixtures/fake-gguf.js";

const REFERENCE = "brokkai/Muninn-small";
const CATALOG = [{ id: REFERENCE, gguf: null, dimensions: 384, window: 2048, trainedLanguages: [] }];

let dataDir: string;
let sourceDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "llama-models-add-"));
  sourceDir = await mkdtemp(join(tmpdir(), "llama-models-add-src-"));
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
  await rm(sourceDir, { recursive: true, force: true });
});

function poolRecord(model: string, ggufPath: string, port: number, pid: number): LlamaServerPoolRecord {
  return {
    model,
    ggufPath,
    binary: "/bin/llama-server",
    instances: [{ pid, port, logPath: `/logs/${port}.log` }],
    args: ["-np", "4"],
    startedAt: "2026-12-15T00:00:00.000Z",
  };
}

function project(name: string, model: string): CollectionEntry {
  return {
    collectionName: `code_${name}`,
    path: `/src/${name}`,
    name,
    embeddingModel: model,
    embeddingDimensions: 384,
    qdrantUrl: "http://localhost:6333",
    env: { EMBEDDING_PROVIDER: "llama-server" },
    indexedAt: "2026-12-15T00:00:00.000Z",
    teaRagsVersion: "1.53.0",
    chunksCount: 1,
  };
}

function fakeDeps(o: { records?: () => LlamaServerPoolRecord[]; alivePids?: number[]; projects?: CollectionEntry[] }) {
  const lines: string[] = [];
  const notes: string[] = [];
  const records = o.records ?? (() => []);
  const alive = new Set(o.alivePids ?? []);
  const deps: LlamaServerModelsCommandDeps = {
    dataDir,
    catalog: CATALOG,
    defaultModel: "unclemusclez/jina-embeddings-v2-base-code:latest",
    readPoolRecords: async () => records(),
    pools: {
      status: async () =>
        records().map((record) => ({
          model: record.model,
          slots: 4,
          instances: record.instances.map(({ pid, port }) => ({ pid, port, alive: alive.has(pid) })),
        })),
      endpointsFor: (record) => record.instances.map((i) => `http://127.0.0.1:${i.port}`),
    },
    provisioner: { provision: vi.fn() },
    listProjects: () => o.projects ?? [],
    removeFile: async (path) => rm(path),
    out: (line) => lines.push(line),
    err: (line) => notes.push(line),
  };
  return { deps, lines, notes };
}

function lastJson(lines: string[]): unknown {
  return JSON.parse(lines.at(-1) ?? "");
}

async function addMuninn(deps: LlamaServerModelsCommandDeps, salt = "a", link = false) {
  const source = join(sourceDir, `Muninn-small-f16-${salt}.gguf`);
  const bytes = await writeFakeGguf(source, { contextLength: 2048, salt });
  await runLlamaServerModelsAdd({ reference: REFERENCE, file: source, link }, deps);
  return { source, bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

describe("llama-server models add", () => {
  it("prints one JSON document { reference, path, sha256, bytes, window } and records the import", async () => {
    const { deps, lines } = fakeDeps({});

    const { bytes, sha256 } = await addMuninn(deps);

    const path = join(dataDir, "models", "gguf", `Muninn-small@local-${sha256.slice(0, 12)}.gguf`);
    expect(lines).toHaveLength(1);
    expect(lastJson(lines)).toEqual({ reference: REFERENCE, path, sha256, bytes: bytes.length, window: 2048 });
    expect(existsSync(path)).toBe(true);
    expect((await readLlamaServerLocalGgufImports(dataDir)).map((i) => i.reference)).toEqual([REFERENCE]);
  });

  it("--link hardlinks the file instead of copying it", async () => {
    const { deps, lines } = fakeDeps({});

    const { source } = await addMuninn(deps, "a", true);

    const { path } = lastJson(lines) as { path: string };
    expect((await stat(path)).ino).toBe((await stat(source)).ino);
  });

  it("re-import replaces the entry and notes old → new sha256 on stderr", async () => {
    const { deps, lines, notes } = fakeDeps({});
    const first = await addMuninn(deps, "a");

    const second = await addMuninn(deps, "b");

    expect((lastJson(lines) as { sha256: string }).sha256).toBe(second.sha256);
    expect(notes.join("\n")).toContain(`${first.sha256} → ${second.sha256}`);
    expect(await readLlamaServerLocalGgufImports(dataDir)).toHaveLength(1);
  });

  it("re-import is refused while a recorded pool serves the old file, which stays in place", async () => {
    let records: LlamaServerPoolRecord[] = [];
    const { deps } = fakeDeps({ records: () => records });
    const first = await addMuninn(deps, "a");
    const [oldImport] = await readLlamaServerLocalGgufImports(dataDir);
    records = [poolRecord(REFERENCE, oldImport.path, 23000, 300)];

    const source = join(sourceDir, "next.gguf");
    await writeFakeGguf(source, { contextLength: 2048, salt: "b" });
    const error = await runLlamaServerModelsAdd({ reference: REFERENCE, file: source }, deps).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LlamaServerModelInUseError);
    expect((error as LlamaServerModelInUseError).pools).toEqual([REFERENCE]);
    expect(existsSync(oldImport.path)).toBe(true);
    expect((await readLlamaServerLocalGgufImports(dataDir)).map((i) => i.sha256)).toEqual([first.sha256]);
  });

  it("negative: a file that is not a GGUF is rejected and prints nothing", async () => {
    const { deps, lines } = fakeDeps({});
    const source = join(sourceDir, "model.bin");
    await writeFile(source, "plain bytes");

    await expect(runLlamaServerModelsAdd({ reference: REFERENCE, file: source }, deps)).rejects.toBeInstanceOf(
      LlamaServerLocalGgufInvalidError,
    );
    expect(lines).toEqual([]);
  });
});

describe("llama-server models list / usage / rm — local imports", () => {
  it("list shows the import with origin local under its reference, and a hand-placed file stays unknown", async () => {
    const { deps, lines } = fakeDeps({});
    const { sha256 } = await addMuninn(deps);
    await mkdir(join(dataDir, "models", "gguf"), { recursive: true });
    await writeFile(join(dataDir, "models", "gguf", "Muninn-small-f16.gguf"), "1");

    await runLlamaServerModelsList(deps);

    const { models } = lastJson(lines) as { models: { reference: string; origin: string; sha256Prefix: string }[] };
    expect(models).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reference: REFERENCE, origin: "local", sha256Prefix: sha256.slice(0, 12) }),
        expect.objectContaining({ reference: "Muninn-small-f16", origin: "unknown" }),
      ]),
    );
  });

  it("usage maps a project on the catalog id to the local import's pool", async () => {
    let records: LlamaServerPoolRecord[] = [];
    const { deps, lines } = fakeDeps({
      records: () => records,
      alivePids: [400],
      projects: [project("tea", REFERENCE)],
    });
    await addMuninn(deps);
    const [localImport] = await readLlamaServerLocalGgufImports(dataDir);
    records = [poolRecord(REFERENCE, localImport.path, 24000, 400)];

    await runLlamaServerModelsUsage(deps);

    expect(lastJson(lines)).toEqual({
      models: [
        {
          reference: REFERENCE,
          pool: { state: "running", instances: 1, ports: [24000] },
          projects: [{ alias: "tea", path: "/src/tea", provider: "llama-server", binding: "managed" }],
        },
      ],
      externalOnly: [],
    });
  });

  it("rm of a local import removes the file and the manifest entry", async () => {
    const { deps, lines } = fakeDeps({});
    await addMuninn(deps);
    const [localImport] = await readLlamaServerLocalGgufImports(dataDir);

    await runLlamaServerModelsRm({ reference: REFERENCE }, deps);

    expect(existsSync(localImport.path)).toBe(false);
    expect(await readLlamaServerLocalGgufImports(dataDir)).toEqual([]);
    expect(lastJson(lines)).toEqual({ reference: REFERENCE, removed: [localImport.path] });
  });

  it("rm of a local import is refused while a recorded pool serves it; file and entry stay", async () => {
    let records: LlamaServerPoolRecord[] = [];
    const { deps } = fakeDeps({ records: () => records });
    await addMuninn(deps);
    const [localImport] = await readLlamaServerLocalGgufImports(dataDir);
    records = [poolRecord(REFERENCE, localImport.path, 25000, 500)];

    await expect(runLlamaServerModelsRm({ reference: REFERENCE }, deps)).rejects.toBeInstanceOf(
      LlamaServerModelInUseError,
    );
    expect(existsSync(localImport.path)).toBe(true);
    expect(await readLlamaServerLocalGgufImports(dataDir)).toHaveLength(1);
  });

  it("rm of a local import is refused while a registered project resolves to it", async () => {
    const { deps } = fakeDeps({ projects: [project("tea", REFERENCE)] });
    await addMuninn(deps);

    const error = await runLlamaServerModelsRm({ reference: REFERENCE }, deps).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(LlamaServerModelInUseError);
    expect((error as LlamaServerModelInUseError).projects).toEqual(["tea"]);
    expect(await readLlamaServerLocalGgufImports(dataDir)).toHaveLength(1);
  });
});
