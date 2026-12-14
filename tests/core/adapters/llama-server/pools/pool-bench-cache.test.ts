import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  readCachedPoolInstances,
  writeCachedPoolInstances,
  type LlamaServerPoolBenchCacheKey,
} from "../../../../../src/core/adapters/llama-server/pools/pool-bench-cache.js";

const KEY: LlamaServerPoolBenchCacheKey = { model: "nomic-ai/CodeRankEmbed", backend: "metal", build: "b6000" };
const MEASURED_AT = new Date("2026-12-14T10:00:00.000Z");

describe("llama-server pool bench cache", () => {
  let dataDir: string;
  let benchPath: string;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "pool-bench-cache-"));
    benchPath = join(dataDir, "llama-server", "bench.json");
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("misses when bench.json does not exist", async () => {
    await expect(readCachedPoolInstances(dataDir, KEY)).resolves.toBeUndefined();
  });

  it("reads back the instance count written for the same key", async () => {
    await writeCachedPoolInstances(dataDir, KEY, 3, () => MEASURED_AT);

    await expect(readCachedPoolInstances(dataDir, KEY)).resolves.toBe(3);
    expect(JSON.parse(readFileSync(benchPath, "utf8"))).toEqual({
      entries: [{ ...KEY, chosenInstances: 3, measuredAt: "2026-12-14T10:00:00.000Z" }],
    });
  });

  it("misses when only the backend differs", async () => {
    await writeCachedPoolInstances(dataDir, KEY, 3);

    await expect(readCachedPoolInstances(dataDir, { ...KEY, backend: "cpu" })).resolves.toBeUndefined();
  });

  it("misses when only the llama.cpp build differs", async () => {
    await writeCachedPoolInstances(dataDir, KEY, 3);

    await expect(readCachedPoolInstances(dataDir, { ...KEY, build: "b6001" })).resolves.toBeUndefined();
  });

  it("replaces the entry of a rewritten key instead of duplicating it", async () => {
    const other: LlamaServerPoolBenchCacheKey = { ...KEY, model: "jinaai/jina-embeddings-v2-base-code" };
    await writeCachedPoolInstances(dataDir, KEY, 3);
    await writeCachedPoolInstances(dataDir, other, 2);
    await writeCachedPoolInstances(dataDir, KEY, 4);

    await expect(readCachedPoolInstances(dataDir, KEY)).resolves.toBe(4);
    await expect(readCachedPoolInstances(dataDir, other)).resolves.toBe(2);
    const file = JSON.parse(readFileSync(benchPath, "utf8")) as { entries: unknown[] };
    expect(file.entries).toHaveLength(2);
  });

  it("reads a corrupt bench.json as empty and overwrites it on the next write", async () => {
    mkdirSync(join(dataDir, "llama-server"), { recursive: true });
    writeFileSync(benchPath, "{ not json", "utf8");

    await expect(readCachedPoolInstances(dataDir, KEY)).resolves.toBeUndefined();

    await writeCachedPoolInstances(dataDir, KEY, 2);
    await expect(readCachedPoolInstances(dataDir, KEY)).resolves.toBe(2);
  });
});
