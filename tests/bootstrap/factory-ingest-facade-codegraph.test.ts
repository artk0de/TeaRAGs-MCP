/**
 * createIngestFacade — a facade built for an env whose codegraph is off gets no
 * codegraph, even when the process slice it is built from carries the
 * process's codegraph handles (bd tea-rags-mcp-fl2q.2.12). Per-project and
 * per-collection facades are built from `{ ...ingestSlice }`, so without this a
 * sub-collection declaring `CODEGRAPH_ENABLED=false` indexed with codegraph.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { parseAppConfigZod } from "../../src/bootstrap/config/index.js";
import { createIngestFacade } from "../../src/bootstrap/factory.js";
import { IngestFacade } from "../../src/core/api/internal/facades/ingest-facade.js";

const composition = vi.hoisted(() => ({ codegraphArgs: [] as unknown[] }));

vi.mock("../../src/core/api/index.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    createComposition: vi.fn(async (deps: { codegraph?: unknown }) => {
      composition.codegraphArgs.push(deps.codegraph);
      return {
        registry: { getAllEnrichmentProviders: () => [] },
        languageCodeVersions: {},
        languageChunkSetBumpScopes: {},
        languageFactory: undefined,
      };
    }),
  };
});
vi.mock("../../src/core/api/internal/facades/ingest-facade.js", () => ({
  IngestFacade: vi.fn().mockImplementation(function (this: Record<string, unknown>) {}),
}));
vi.mock("../../src/core/adapters/filesystem/declared-test-files.js", () => ({
  createDeclaredTestFileFinder: vi.fn(() => undefined),
}));

const codegraphDeps = { marker: "process-codegraph-deps" };
const codegraphPool = { marker: "process-pool" };
const indexRunDaemonGuard = { marker: "process-guard" };

function processSlice(): Parameters<typeof createIngestFacade>[2] {
  return {
    qdrant: {},
    embeddings: {},
    modelGuard: {},
    statsCache: {},
    collectionRegistry: {},
    snapshotDir: "/tmp/fl2q212",
    enrichmentExecutor: {},
    codegraphDeps,
    codegraphPool,
    indexRunDaemonGuard,
    residualVerdictRootDir: "/tmp/fl2q212/codegraph",
    payloadSignals: [],
    statsAccumulators: [],
    reranker: {},
    driftReporter: {},
    footprintFactory: {},
  } as never;
}

async function buildFor(env: Record<string, string>): Promise<Record<string, unknown>> {
  const zod = parseAppConfigZod(env);
  vi.mocked(IngestFacade).mockClear();
  composition.codegraphArgs.length = 0;
  await createIngestFacade(zod, { ingestCode: {}, trajectoryIngest: {} } as never, processSlice());
  return vi.mocked(IngestFacade).mock.calls[0]?.[0] as unknown as Record<string, unknown>;
}

describe("createIngestFacade — codegraph follows the facade's own env", () => {
  beforeEach(() => {
    composition.codegraphArgs.length = 0;
  });

  it("CODEGRAPH_ENABLED=false: no codegraph deps to the composition, no pool, guard or residual pass", async () => {
    const deps = await buildFor({ CODEGRAPH_ENABLED: "false" });
    expect(composition.codegraphArgs).toEqual([undefined]);
    expect(deps.codegraphPool).toBeUndefined();
    expect(deps.indexRunDaemonGuard).toBeUndefined();
    expect(deps.residualResolution).toBeUndefined();
  });

  it("CODEGRAPH_ENABLED=true keeps the process's codegraph handles", async () => {
    const deps = await buildFor({ CODEGRAPH_ENABLED: "true" });
    expect(composition.codegraphArgs).toEqual([codegraphDeps]);
    expect(deps.codegraphPool).toBe(codegraphPool);
    expect(deps.indexRunDaemonGuard).toBe(indexRunDaemonGuard);
  });
});

describe("createIngestFacade — the embedding identity recipe thresholds are kept for", () => {
  const identityFor = async (env: Record<string, string>) => (await buildFor(env)).embeddingIdentity;

  it("is the same for the same env", async () => {
    expect(await identityFor({})).toEqual(expect.any(String));
    expect(await identityFor({})).toBe(await identityFor({}));
  });

  it.each<Record<string, string>>([
    { EMBEDDING_MODEL: "another-model" },
    { EMBEDDING_QUERY_PREFIX: "query: " },
    { EMBEDDING_DOCUMENT_PREFIX: "passage: " },
    { EMBEDDING_POOLING: "cls" },
  ])("changes with %o", async (env) => {
    expect(await identityFor(env)).not.toBe(await identityFor({}));
  });
});
