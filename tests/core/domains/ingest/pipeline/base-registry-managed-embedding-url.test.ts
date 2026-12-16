/**
 * bd tea-rags-mcp-lfs8e.16 — the registry records what was CONFIGURED.
 *
 * A managed llama-server provider has no configured base URL: its
 * `getPrimaryBaseUrl()` answers `undefined` while `getBaseUrl()` is the pool's
 * ephemeral `127.0.0.1:<port>` endpoint. Persisting that endpoint as
 * `embeddingBaseUrl` un-managed the project and pinned it to dead ports, so an
 * index run must leave the field unset — and heal an entry the bug polluted.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  cleanupTempDir,
  createTempTestDir,
  createTestFile,
  defaultTestConfig,
  defaultTrajectoryConfig,
  MockEmbeddingProvider,
  MockQdrantManager,
} from "../__helpers__/test-helpers.js";
import { warmChunkerPoolFactory } from "../__helpers__/warm-chunker-pool.js";
import { validatePath } from "../../../../../src/core/adapters/filesystem/path-canonicalization.js";
import { IngestFacade } from "../../../../../src/core/api/index.js";
import { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/collection-registry.js";
import { resolveCollectionName } from "../../../../../src/core/primitives/ids/collection-identity.js";

vi.mock("tree-sitter", () => ({
  default: class MockParser {
    setLanguage() {}
    parse() {
      return {
        rootNode: {
          type: "program",
          startPosition: { row: 0, column: 0 },
          endPosition: { row: 0, column: 0 },
          children: [],
          text: "",
          namedChildren: [],
        },
      };
    }
  },
}));
vi.mock("tree-sitter-bash", () => ({ default: {} }));
vi.mock("tree-sitter-go", () => ({ default: {} }));
vi.mock("tree-sitter-java", () => ({ default: {} }));
vi.mock("tree-sitter-javascript", () => ({ default: {} }));
vi.mock("tree-sitter-python", () => ({ default: {} }));
vi.mock("tree-sitter-rust", () => ({ default: {} }));
vi.mock("tree-sitter-typescript", () => ({
  default: { typescript: {}, tsx: {} },
}));

const EPHEMERAL = "http://127.0.0.1:51234";
const CONFIGURED = "http://gpu:8081";

/** Managed llama-server shape: nothing configured, an ephemeral endpoint serving. */
class ManagedPoolEmbeddings extends MockEmbeddingProvider {
  getBaseUrl = (): string => EPHEMERAL;
  getPrimaryBaseUrl = (): string | undefined => undefined;
  getFallbackBaseUrl = (): string | undefined => undefined;
}

/** External provider: a configured primary, serving elsewhere after failover. */
class ConfiguredEmbeddings extends MockEmbeddingProvider {
  getBaseUrl = (): string => EPHEMERAL;
  getPrimaryBaseUrl = (): string | undefined => CONFIGURED;
}

/** Legacy provider: no getPrimaryBaseUrl accessor at all. */
class LegacyEmbeddings extends MockEmbeddingProvider {
  getBaseUrl = (): string => CONFIGURED;
}

describe("BaseIndexingPipeline registry write — managed pool endpoints are not configuration (lfs8e.16)", () => {
  let tempDir: string;
  let codebaseDir: string;
  let registryDir: string;
  let registry: CollectionRegistry;

  beforeEach(async () => {
    ({ tempDir, codebaseDir } = await createTempTestDir());
    registryDir = mkdtempSync(join(tmpdir(), "tea-rags-registry-"));
    registry = new CollectionRegistry(registryDir);
    await createTestFile(codebaseDir, "test.ts", "export const APP = { port: 3000, host: 'localhost' };\n");
  });

  afterEach(async () => {
    await cleanupTempDir(tempDir);
    rmSync(registryDir, { recursive: true, force: true });
  });

  async function indexWith(embeddings: MockEmbeddingProvider): Promise<string> {
    const qdrant = new MockQdrantManager();
    Object.defineProperty(qdrant, "url", { value: "http://localhost:6333", configurable: true });
    const ingest = new IngestFacade({
      qdrant: qdrant as any,
      embeddings,
      config: defaultTestConfig(),
      // Blob reads belong to git enrichment, which these fixtures leave off.
      blobReaderFactory: async () => {
        throw new Error("blob reads are not expected with enrichment off");
      },
      trajectoryConfig: defaultTrajectoryConfig(),
      createChunkerPool: warmChunkerPoolFactory,
      collectionRegistry: registry,
    });
    await ingest.indexCodebase(codebaseDir);
    const status = await ingest.getIndexStatus(codebaseDir);
    return status.collectionName!;
  }

  it("a managed provider leaves embeddingBaseUrl unset", async () => {
    const collectionName = await indexWith(new ManagedPoolEmbeddings());

    const entry = registry.get(collectionName);
    expect(entry).not.toBeNull();
    expect(entry).not.toHaveProperty("embeddingBaseUrl");
    expect(entry).not.toHaveProperty("embeddingFallbackUrl");
  });

  it("a managed provider clears an embeddingBaseUrl the bug already persisted", async () => {
    const collectionName = resolveCollectionName(await validatePath(codebaseDir));
    registry.record({
      collectionName,
      path: codebaseDir,
      embeddingModel: "mock-model",
      embeddingDimensions: 384,
      qdrantUrl: "http://localhost:6333",
      embeddingBaseUrl: "http://127.0.0.1:40001,http://127.0.0.1:40002",
      indexedAt: new Date().toISOString(),
      teaRagsVersion: "0.0.0",
      chunksCount: 1,
    });

    expect(await indexWith(new ManagedPoolEmbeddings())).toBe(collectionName);

    expect(registry.get(collectionName)).not.toHaveProperty("embeddingBaseUrl");
    // Healed on disk too, not only in this instance's memory.
    expect(new CollectionRegistry(registryDir).get(collectionName)).not.toHaveProperty("embeddingBaseUrl");
  });

  it("a provider with a configured primary persists it, not the serving endpoint", async () => {
    const collectionName = await indexWith(new ConfiguredEmbeddings());

    expect(registry.get(collectionName)?.embeddingBaseUrl).toBe(CONFIGURED);
  });

  it("a legacy provider without getPrimaryBaseUrl persists getBaseUrl", async () => {
    const collectionName = await indexWith(new LegacyEmbeddings());

    expect(registry.get(collectionName)?.embeddingBaseUrl).toBe(CONFIGURED);
  });
});
