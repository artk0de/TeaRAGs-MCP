/**
 * Which files an index run would record in a provider's per-file store and the
 * store lacks: `boundaries check` judges by the graph, so such a file was not judged.
 */

import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  cleanupTempDir,
  createTempTestDir,
  defaultTestConfig,
  MockEmbeddingProvider,
  MockQdrantManager,
} from "../__helpers__/test-helpers.js";
import type { EnrichmentProvider } from "../../../../../src/core/contracts/types/provider.js";
import { FileReadError } from "../../../../../src/core/domains/ingest/errors/index.js";
import { IndexPipeline } from "../../../../../src/core/domains/ingest/operations/indexing.js";
import type { IngestDependencies } from "../../../../../src/core/domains/ingest/pipeline/dependencies.js";
import { EnrichmentCoordinator } from "../../../../../src/core/domains/ingest/pipeline/enrichment/coordinator.js";
import { QuarantineStore } from "../../../../../src/core/domains/ingest/sync/quarantine-store.js";

const STORE = "graph";

/** Declines tests by policy, and can hold only `.ts` files, as the codegraph does. */
const graphProvider = {
  key: STORE,
  shouldEnrich: ({ classification }) => (classification.isTest ? "none" : "full"),
  filterExtractablePaths: (paths) => paths.filter((path) => path.endsWith(".ts")),
} as Partial<EnrichmentProvider> as EnrichmentProvider;

describe("IndexPipeline#listFilesMissingFromStore", () => {
  let tempDir: string;
  let codebaseDir: string;
  let snapshotDir: string;

  const write = (relPath: string, content = 'import "./a.js";\n'): string => {
    const target = join(codebaseDir, relPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
    return target;
  };

  const listMissing = async (
    storedPaths: string[],
    {
      providerKey = STORE,
      findDeclaredTestFiles,
    }: { providerKey?: string } & Pick<IngestDependencies, "findDeclaredTestFiles"> = {},
  ) =>
    new IndexPipeline(
      new MockQdrantManager() as never,
      new MockEmbeddingProvider(),
      { ...defaultTestConfig(), supportedExtensions: [".ts", ".md"] },
      new EnrichmentCoordinator(new MockQdrantManager() as never, [graphProvider]),
      { snapshotDir, ...(findDeclaredTestFiles ? { findDeclaredTestFiles } : {}) } as IngestDependencies,
    ).listFilesMissingFromStore(codebaseDir, {
      providerKey,
      collectionName: "code_x",
      storedPaths: new Set(storedPaths),
    });

  beforeEach(async () => {
    ({ tempDir, codebaseDir } = await createTempTestDir());
    codebaseDir = realpathSync(codebaseDir);
    snapshotDir = join(tempDir, "snapshots");
    write("src/a.ts");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupTempDir(tempDir);
  });

  it("lists an admitted file the store lacks, and none the store holds", async () => {
    write("src/b.ts");

    await expect(listMissing(["src/a.ts"])).resolves.toEqual([{ relPath: "src/b.ts" }]);
    await expect(listMissing(["src/a.ts", "src/b.ts"])).resolves.toEqual([]);
  });

  it("lists a file again once no ignore rule covers it", async () => {
    write("src/b.ts");
    write(".contextignore", "src/b.ts\n");
    await expect(listMissing(["src/a.ts"])).resolves.toEqual([]);

    write(".contextignore", "");
    await expect(listMissing(["src/a.ts"])).resolves.toEqual([{ relPath: "src/b.ts" }]);
  });

  it("leaves out what the provider's store never holds: tests, other languages", async () => {
    write("src/a.test.ts");
    write("docs/guide.md", "# Guide\n");
    write("src/declared.ts");

    const findDeclaredTestFiles = async () => new Set(["src/declared.ts"]);
    await expect(listMissing(["src/a.ts"], { findDeclaredTestFiles })).resolves.toEqual([]);
  });

  it("leaves out files the run drops for their content", async () => {
    write(
      "src/secret.ts",
      'import "./a.js";\nexport const key = "AKIAIOSFODNN7EXAMPLE";\n-----BEGIN RSA PRIVATE KEY-----\n',
    );

    await expect(listMissing(["src/a.ts"])).resolves.toEqual([]);
  });

  it("lists a quarantined file with the reason of its failure", async () => {
    chmodSync(write("src/b.ts"), 0o000);
    await new QuarantineStore(snapshotDir, "code_x").markFailed("src/b.ts", new FileReadError("src/b.ts", "EACCES"));

    await expect(listMissing(["src/a.ts"])).resolves.toEqual([
      { relPath: "src/b.ts", failure: expect.stringContaining("EACCES") },
    ]);
  });

  it("lists nothing for a provider the run does not have", async () => {
    await expect(listMissing([], { providerKey: "other" })).resolves.toEqual([]);
  });
});
