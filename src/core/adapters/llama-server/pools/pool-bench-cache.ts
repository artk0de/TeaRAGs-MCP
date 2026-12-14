// Copyright (c) 2026 Arthur Korochansky
// SPDX-License-Identifier: MIT

/**
 * `<dataDir>/llama-server/bench.json` — the instance count a pool bench chose,
 * per model × backend × llama.cpp build. A new build or backend measures again;
 * the cache is only a shortcut, so a corrupt file reads as empty and is
 * overwritten on the next write.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { LlamaServerBackend } from "../install/llama-cpp-assets.js";
import { llamaServerPoolsDir } from "./pool-registry.js";

export interface LlamaServerPoolBenchCacheKey {
  /** Catalog id — the EMBEDDING_MODEL value. */
  model: string;
  backend: LlamaServerBackend;
  /** llama.cpp release tag the bench ran on. */
  build: string;
}

interface LlamaServerPoolBenchCacheEntry extends LlamaServerPoolBenchCacheKey {
  chosenInstances: number;
  measuredAt: string;
}

interface LlamaServerPoolBenchCacheFile {
  entries: LlamaServerPoolBenchCacheEntry[];
}

function llamaServerPoolBenchCachePath(dataDir: string): string {
  return join(llamaServerPoolsDir(dataDir), "bench.json");
}

function sameKey(entry: LlamaServerPoolBenchCacheKey, key: LlamaServerPoolBenchCacheKey): boolean {
  return entry.model === key.model && entry.backend === key.backend && entry.build === key.build;
}

/** Every cached entry; none when `bench.json` is missing or unreadable. */
async function readEntries(dataDir: string): Promise<LlamaServerPoolBenchCacheEntry[]> {
  let text: string;
  try {
    text = await readFile(llamaServerPoolBenchCachePath(dataDir), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  try {
    const { entries } = JSON.parse(text) as Partial<LlamaServerPoolBenchCacheFile>;
    return Array.isArray(entries) ? entries : [];
  } catch {
    return [];
  }
}

/** The instance count cached for exactly this model, backend and build; `undefined` on a miss. */
export async function readCachedPoolInstances(
  dataDir: string,
  key: LlamaServerPoolBenchCacheKey,
): Promise<number | undefined> {
  const entries = await readEntries(dataDir);
  return entries.find((entry) => sameKey(entry, key))?.chosenInstances;
}

/** Record the bench's choice for `key`, replacing an earlier entry; written atomically (temp file + rename). */
export async function writeCachedPoolInstances(
  dataDir: string,
  key: LlamaServerPoolBenchCacheKey,
  chosenInstances: number,
  now: () => Date = () => new Date(),
): Promise<void> {
  const others = (await readEntries(dataDir)).filter((entry) => !sameKey(entry, key));
  const file: LlamaServerPoolBenchCacheFile = {
    entries: [
      ...others,
      { model: key.model, backend: key.backend, build: key.build, chosenInstances, measuredAt: now().toISOString() },
    ],
  };
  const path = llamaServerPoolBenchCachePath(dataDir);
  await mkdir(dirname(path), { recursive: true });
  const partial = `${path}.partial`;
  await writeFile(partial, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  await rename(partial, path);
}
