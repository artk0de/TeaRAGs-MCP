/**
 * bd tea-rags-mcp-lfs8e.16 — register_project records what was CONFIGURED.
 *
 * A managed llama-server provider answers `getPrimaryBaseUrl() === undefined`
 * (nothing configured) while `getBaseUrl()` is the pool's ephemeral endpoint.
 * Registering must not persist that endpoint, nor keep one a previous run
 * polluted the stub entry with.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { EmbeddingProvider } from "../../../../../src/core/adapters/embeddings/base.js";
import { validatePath } from "../../../../../src/core/adapters/filesystem/path-canonicalization.js";
import { ProjectRegistryOps } from "../../../../../src/core/api/internal/ops/project-registry-ops.js";
import { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/collection-registry.js";
import { resolveCollectionName } from "../../../../../src/core/primitives/ids/collection-identity.js";
import { MockQdrantManager } from "../../../domains/ingest/__helpers__/test-helpers.js";

const EPHEMERAL = "http://127.0.0.1:51234";
const POLLUTED = "http://127.0.0.1:40001,http://127.0.0.1:40002";
const CONFIGURED = "http://gpu:8081";

function provider(urls: Pick<EmbeddingProvider, "getBaseUrl" | "getPrimaryBaseUrl">): EmbeddingProvider {
  return { getModel: () => "mock-model", ...urls } as unknown as EmbeddingProvider;
}

describe("ProjectRegistryOps.register — managed pool endpoints are not configuration (lfs8e.16)", () => {
  let dir: string;
  let repoPath: string;
  let registry: CollectionRegistry;
  let qdrant: MockQdrantManager;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pro-managed-url-"));
    repoPath = join(dir, "repo");
    mkdirSync(repoPath, { recursive: true });
    writeFileSync(join(repoPath, ".keep"), "");
    registry = new CollectionRegistry(join(dir, "registry"));
    qdrant = new MockQdrantManager();
    Object.defineProperty(qdrant, "url", { value: "http://localhost:6333", configurable: true });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A stub entry (chunksCount 0) carrying the URL the bug persisted. */
  async function seedPollutedStub(): Promise<string> {
    const collectionName = resolveCollectionName(await validatePath(repoPath));
    registry.record({
      collectionName,
      path: repoPath,
      embeddingModel: "mock-model",
      embeddingDimensions: 384,
      qdrantUrl: "http://localhost:6333",
      embeddingBaseUrl: POLLUTED,
      indexedAt: "",
      teaRagsVersion: "",
      chunksCount: 0,
    });
    return collectionName;
  }

  it("a managed provider leaves embeddingBaseUrl unset on first register", async () => {
    const collectionName = resolveCollectionName(await validatePath(repoPath));
    const embeddings = provider({ getBaseUrl: () => EPHEMERAL, getPrimaryBaseUrl: () => undefined });
    const ops = new ProjectRegistryOps({ registry, qdrant: qdrant as never, embeddings });

    await ops.register({ path: repoPath, name: "alpha" });

    expect(registry.get(collectionName)).not.toHaveProperty("embeddingBaseUrl");
  });

  it("a managed provider clears the URL a polluted stub entry carried", async () => {
    const collectionName = await seedPollutedStub();
    const embeddings = provider({ getBaseUrl: () => EPHEMERAL, getPrimaryBaseUrl: () => undefined });
    const ops = new ProjectRegistryOps({ registry, qdrant: qdrant as never, embeddings });

    await ops.register({ path: repoPath, name: "alpha" });

    expect(registry.get(collectionName)).not.toHaveProperty("embeddingBaseUrl");
  });

  it("a provider with a configured primary persists it over the stub's value", async () => {
    const collectionName = await seedPollutedStub();
    const embeddings = provider({ getBaseUrl: () => EPHEMERAL, getPrimaryBaseUrl: () => CONFIGURED });
    const ops = new ProjectRegistryOps({ registry, qdrant: qdrant as never, embeddings });

    await ops.register({ path: repoPath, name: "alpha" });

    expect(registry.get(collectionName)?.embeddingBaseUrl).toBe(CONFIGURED);
  });

  it("a legacy provider without getPrimaryBaseUrl persists getBaseUrl", async () => {
    const collectionName = resolveCollectionName(await validatePath(repoPath));
    const embeddings = provider({ getBaseUrl: () => CONFIGURED });
    const ops = new ProjectRegistryOps({ registry, qdrant: qdrant as never, embeddings });

    await ops.register({ path: repoPath, name: "alpha" });

    expect(registry.get(collectionName)?.embeddingBaseUrl).toBe(CONFIGURED);
  });

  it("without an embeddings provider the stub's persisted URL is kept (legacy bootstrap)", async () => {
    const collectionName = await seedPollutedStub();
    const ops = new ProjectRegistryOps({ registry, qdrant: qdrant as never });

    await ops.register({ path: repoPath, name: "alpha" });

    expect(registry.get(collectionName)?.embeddingBaseUrl).toBe(POLLUTED);
  });
});
