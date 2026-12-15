/**
 * The registry-driven managed-pool set (bd tea-rags-mcp-lfs8e.8): which models
 * the registered projects embed through a managed llama-server pool, and the
 * MCP server's background start of exactly those pools — never the ambient model.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  listRegisteredLlamaServerManagedModels,
  startRegisteredLlamaServerPools,
} from "../../src/bootstrap/llama-server-managed-models.js";
import { CollectionRegistry } from "../../src/core/api/index.js";

const CODERANK = "nomic-ai/CodeRankEmbed";

function recordProject(dataDir: string, name: string, env: Record<string, string>): void {
  new CollectionRegistry(dataDir).record({
    collectionName: `code_${name}`,
    path: `/repo/${name}`,
    embeddingModel: env.EMBEDDING_MODEL ?? "jina",
    embeddingDimensions: 768,
    qdrantUrl: "http://localhost:6333",
    indexedAt: "2026-12-15T00:00:00.000Z",
    teaRagsVersion: "0.1.0",
    chunksCount: 10,
    env,
  });
}

describe("listRegisteredLlamaServerManagedModels", () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "lfs8e8-models-"));
  });
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("is empty for a registry of external endpoints only (negative)", async () => {
    recordProject(dataDir, "ollama", { EMBEDDING_PROVIDER: "ollama", EMBEDDING_BASE_URL: "http://gpu:11434" });
    recordProject(dataDir, "external", {
      EMBEDDING_PROVIDER: "llama-server",
      EMBEDDING_BASE_URL: "http://gpu:8081",
      EMBEDDING_MODEL: CODERANK,
    });

    expect(await listRegisteredLlamaServerManagedModels(dataDir)).toEqual([]);
  });

  it("lists a managed model once however many projects use it", async () => {
    recordProject(dataDir, "a", { EMBEDDING_PROVIDER: "llama-server", EMBEDDING_MODEL: CODERANK });
    recordProject(dataDir, "b", { EMBEDDING_PROVIDER: "llama-server", EMBEDDING_MODEL: CODERANK });

    expect(await listRegisteredLlamaServerManagedModels(dataDir)).toEqual([CODERANK]);
  });

  it("is empty for an empty data dir", async () => {
    expect(await listRegisteredLlamaServerManagedModels(dataDir)).toEqual([]);
  });
});

describe("startRegisteredLlamaServerPools", () => {
  it("ensures nothing when no registered project uses a managed pool (negative)", async () => {
    const ensurePool = vi.fn();

    await startRegisteredLlamaServerPools({ managedModels: async () => [], dispatcher: { ensurePool } });

    expect(ensurePool).not.toHaveBeenCalled();
  });

  it("ensures each managed model once, one after another", async () => {
    const order: string[] = [];
    let running = 0;
    const ensurePool = vi.fn(async (model: string) => {
      running += 1;
      expect(running).toBe(1);
      order.push(model);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      return { model, endpoints: [] };
    });

    await startRegisteredLlamaServerPools({
      managedModels: async () => [CODERANK, "jinaai/jina-embeddings-v2-base-code"],
      dispatcher: { ensurePool } as never,
    });

    expect(order).toEqual([CODERANK, "jinaai/jina-embeddings-v2-base-code"]);
  });

  it("does not wait for the caller's turn to finish: nothing is ensured synchronously", () => {
    const ensurePool = vi.fn();

    void startRegisteredLlamaServerPools({ managedModels: async () => [CODERANK], dispatcher: { ensurePool } });

    expect(ensurePool).not.toHaveBeenCalled();
  });

  it("logs a failed ensure, never throws, and still starts the next model", async () => {
    const lines: string[] = [];
    const ensurePool = vi.fn(async (model: string) => {
      if (model === CODERANK) throw new Error("download failed");
      return { model, endpoints: [] };
    });

    await expect(
      startRegisteredLlamaServerPools({
        managedModels: async () => [CODERANK, "other"],
        dispatcher: { ensurePool } as never,
        log: (line) => lines.push(line),
      }),
    ).resolves.toBeUndefined();

    expect(ensurePool.mock.calls.map(([m]) => m)).toEqual([CODERANK, "other"]);
    expect(lines).toEqual([`[llama-server] managed pool for ${CODERANK} did not start: download failed`]);
  });

  it("logs an unreadable registry and starts nothing, never throws", async () => {
    const lines: string[] = [];
    const ensurePool = vi.fn();

    await startRegisteredLlamaServerPools({
      managedModels: async () => Promise.reject(new Error("registry corrupt")),
      dispatcher: { ensurePool },
      log: (line) => lines.push(line),
    });

    expect(ensurePool).not.toHaveBeenCalled();
    expect(lines).toEqual(["[llama-server] registered managed pools not started: registry corrupt"]);
  });
});
