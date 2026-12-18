/**
 * ProjectIngestFactory#envForEntry / #forPath under the LLAMA_SERVER_MANAGED
 * marker (bd tea-rags-mcp-irq65, finding A1): the env each hands the config
 * parser must keep every key the marker dropped. Before the fix the drop
 * happened only on the outer copy inside the replay and the env was composed
 * over the ORIGINAL ambient, so an ambient EMBEDDING_PROVIDER=ollama came back
 * and the parser refused the marker.
 */
import { describe, expect, it } from "vitest";

import { parseAppConfigZod } from "../../src/bootstrap/config/parse.js";
import { ProjectIngestFactory } from "../../src/bootstrap/project-ingest-factory.js";
import type { CollectionEntry } from "../../src/core/contracts/types/registry.js";

function entry(over: Partial<CollectionEntry>): CollectionEntry {
  return {
    collectionName: "code_x",
    path: "/repo/alpha",
    name: "alpha",
    embeddingModel: "jina-v2",
    embeddingDimensions: 768,
    qdrantUrl: "http://127.0.0.1:6333",
    indexedAt: "2026-12-01T00:00:00Z",
    teaRagsVersion: "1.53.0",
    chunksCount: 10,
    ...over,
  };
}

function factoryFor(own: CollectionEntry, ambientEnv: Record<string, string>, seen: Record<string, string>[] = []) {
  return new ProjectIngestFactory({
    registry: {
      findByName: (n) => (own.name === n ? own : null),
      findByPath: (p) => (own.path === p ? own : null),
      list: () => [own],
      get: (c) => (own.collectionName === c ? own : null),
    },
    processIngest: { id: "process" } as never,
    buildIngest: (env) => {
      seen.push(env);
      return { id: "project" } as never;
    },
    ambientEnv,
  });
}

const OLLAMA_SERVER = { EMBEDDING_PROVIDER: "ollama", EMBEDDING_BASE_URL: "http://192.168.1.71:11434" };

describe("ProjectIngestFactory — the marker's drops reach the parsed env", () => {
  it("envForEntry: a marked stamp under an ambient Ollama server parses as the managed pool", () => {
    const marked = entry({ env: { LLAMA_SERVER_MANAGED: "true" } });
    const env = factoryFor(marked, OLLAMA_SERVER).envForEntry(marked);

    const { embedding } = parseAppConfigZod(env);
    expect(embedding.provider).toBe("llama-server");
    expect(embedding.llamaServerManaged).toBe(true);
    expect(embedding.baseUrl).toBeUndefined();
  });

  it("forPath: the index run is built from the same narrowed env", async () => {
    const marked = entry({ env: { LLAMA_SERVER_MANAGED: "true" } });
    const seen: Record<string, string>[] = [];
    await factoryFor(marked, OLLAMA_SERVER, seen).forPath("/repo/alpha");

    expect(seen).toHaveLength(1);
    expect(parseAppConfigZod(seen[0]).embedding.provider).toBe("llama-server");
  });

  it("negative: an unmarked stamp keeps routing to the ambient Ollama server", () => {
    const plain = entry({ env: { INGEST_CHUNK_OVERLAP: "450" } });
    const env = factoryFor(plain, OLLAMA_SERVER).envForEntry(plain);

    const { embedding } = parseAppConfigZod(env);
    expect(embedding.provider).toBe("ollama");
    expect(embedding.baseUrl).toBe("http://192.168.1.71:11434");
  });
});
