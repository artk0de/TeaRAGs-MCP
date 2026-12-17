/**
 * bd tea-rags-mcp-ay678 — `infraHealth.embedding` describes the provider the
 * addressed collection is embedded with, not the facade's process default.
 *
 * Search and indexing resolve a collection's provider from its registry stamp
 * (`RegistryCollectionEmbeddingsResolver#forCollection`); the status block
 * probed the facade's own provider, so a project on a managed pool showed the
 * process default endpoint as unavailable while search and indexing worked.
 * A collection with no registered provider keeps the facade's provider.
 */

import { describe, expect, it, vi } from "vitest";

import { IngestFacade } from "../../../src/core/api/internal/facades/ingest-facade.js";

function provider(name: string, url: string, healthy: boolean) {
  return {
    embed: vi.fn(),
    checkHealth: vi.fn().mockResolvedValue(healthy),
    getProviderName: vi.fn().mockReturnValue(name),
    getModel: vi.fn().mockReturnValue(`${name}-model`),
    getBaseUrl: vi.fn().mockReturnValue(url),
  };
}

function facadeWith(
  processDefault: ReturnType<typeof provider>,
  embeddingsForCollection?: (collectionName: string) => Promise<unknown>,
) {
  return new IngestFacade({
    qdrant: {
      collectionExists: vi.fn().mockResolvedValue(false),
      listCollections: vi.fn().mockResolvedValue([]),
      checkHealth: vi.fn().mockResolvedValue(true),
      getCollectionInfo: vi.fn(),
      aliases: { listAliases: vi.fn().mockResolvedValue([]) },
      url: "http://localhost:6333",
      getServerVersion: vi.fn().mockResolvedValue(undefined),
      getCollectionDiskBytes: vi.fn().mockResolvedValue(undefined),
    } as any,
    embeddings: processDefault as any,
    config: {} as any,
    trajectoryConfig: { enableGitMetadata: false },
    blobReaderFactory: vi.fn() as any,
    ...(embeddingsForCollection ? { embeddingsForCollection: embeddingsForCollection as any } : {}),
  });
}

describe("infraHealth.embedding — the collection's own provider (ay678)", () => {
  it("probes and names the collection's resolved provider, not the process default", async () => {
    const processDefault = provider("llama-server", "http://localhost:8080", false);
    const managedPool = provider("llama-server", "http://127.0.0.1:42001", true);
    const embeddingsForCollection = vi.fn(async () => managedPool);

    const status = await facadeWith(processDefault, embeddingsForCollection).getIndexStatus("/tmp/test-project-ay678");

    expect(embeddingsForCollection).toHaveBeenCalledWith(status.collectionName ?? expect.any(String));
    expect(status.infraHealth?.embedding).toMatchObject({
      available: true,
      provider: "llama-server",
      url: "http://127.0.0.1:42001",
    });
    expect(processDefault.checkHealth).not.toHaveBeenCalled();
  });

  it("a collection with no registered provider keeps the facade's provider (negative)", async () => {
    const processDefault = provider("ollama", "http://localhost:11434", true);

    const status = await facadeWith(processDefault, async () => undefined).getIndexStatus("/tmp/test-project-ay678");

    expect(status.infraHealth?.embedding).toMatchObject({ provider: "ollama", url: "http://localhost:11434" });
    expect(processDefault.checkHealth).toHaveBeenCalled();
  });

  it("a resolver that fails degrades to the facade's provider (negative)", async () => {
    const processDefault = provider("ollama", "http://localhost:11434", true);

    const status = await facadeWith(processDefault, async () => {
      throw new Error("registry env does not parse");
    }).getIndexStatus("/tmp/test-project-ay678");

    expect(status.infraHealth?.embedding).toMatchObject({ provider: "ollama", available: true });
  });
});
