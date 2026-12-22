/**
 * An invalid recipe is a verdict on the file's content (bd
 * tea-rags-mcp-hyp8y.1.6): recorded as the deterministic skip `recipeFormat`
 * with its field and reason, its previous point removed, not retried until the
 * file changes, and named in the index result and the status — on a first, an
 * incremental and a forced index alike.
 */

import { promises as fs } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IngestFacade } from "../../../../src/core/api/index.js";
import type { IngestCodeConfig } from "../../../../src/core/contracts/types/ingest-config.js";
import { ChunkerPool } from "../../../../src/core/domains/ingest/pipeline/chunker/infra/pool.js";
import { SkippedFileStore } from "../../../../src/core/domains/ingest/sync/skipped-file-store.js";
import { ShardedSnapshotManager } from "../../../../src/core/domains/ingest/sync/snapshot/index.js";
import { fileContentHash } from "../../../../src/core/primitives/ids/content-hash.js";
import {
  cleanupTempDir,
  createTempTestDir,
  createTestFile,
  defaultTestConfig,
  defaultTrajectoryConfig,
  MockEmbeddingProvider,
  MockQdrantManager,
} from "./__helpers__/test-helpers.js";

const GOOD = "---\nwhen: [retry a request]\nwhat: Use withRetry\ntags: [http]\n---\n\n# Retry\n";
const OTHER = "---\nwhen: [log an error]\nwhat: Use the structured logger\n---\n";
const BROKEN = "---\nwhen: [retry a request]\n---\n\n# Retry\n";

describe("rejected recipe files", () => {
  let qdrant: MockQdrantManager;
  let tempDir: string;
  let codebaseDir: string;
  let snapshotDir: string;
  let ingest: IngestFacade;

  const facade = (overrides: Partial<IngestCodeConfig>): IngestFacade =>
    new IngestFacade({
      qdrant: qdrant as any,
      embeddings: new MockEmbeddingProvider(),
      config: { ...defaultTestConfig(), supportedExtensions: [".md"], ...overrides },
      blobReaderFactory: async () => {
        throw new Error("blob reads are not expected with enrichment off");
      },
      trajectoryConfig: defaultTrajectoryConfig(),
      snapshotDir,
    });

  beforeEach(async () => {
    ({ tempDir, codebaseDir } = await createTempTestDir());
    snapshotDir = join(tempDir, "snapshots");
    qdrant = new MockQdrantManager();
    ingest = facade({ collectionContentType: "recipes" });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupTempDir(tempDir);
  });

  async function collectionOf(): Promise<string> {
    const { collectionName } = await ingest.getIndexStatus(codebaseDir);
    if (!collectionName) throw new Error("no collection");
    return collectionName;
  }

  async function pointsByPath(): Promise<Map<string, Record<string, unknown>[]>> {
    const byPath = new Map<string, Record<string, unknown>[]>();
    for (const { payload } of await qdrant.scrollFiltered(await collectionOf(), {}, 10_000)) {
      if (typeof payload?.relativePath !== "string") continue;
      byPath.set(payload.relativePath, [...(byPath.get(payload.relativePath) ?? []), payload]);
    }
    return byPath;
  }

  const rejected = [{ path: "recipes/retry.md", field: "what", reason: expect.stringMatching(/\S/) }];

  it("first index: stores valid recipes with their payload and lists the rejected file", async () => {
    await createTestFile(codebaseDir, "recipes/log.md", OTHER);
    await createTestFile(codebaseDir, "recipes/retry.md", BROKEN);

    const stats = await ingest.indexCodebase(codebaseDir);

    expect(stats.status).toBe("completed");
    expect(stats.rejectedRecipeFiles).toEqual(rejected);
    expect((await ingest.getIndexStatus(codebaseDir)).rejectedRecipeFiles).toEqual(rejected);
    const points = await pointsByPath();
    expect([...points.keys()]).toEqual(["recipes/log.md"]);
    expect(points.get("recipes/log.md")).toEqual([
      expect.objectContaining({
        content: "log an error\nUse the structured logger",
        recipe: {
          when: ["log an error"],
          what: "Use the structured logger",
          triggers: [],
          tags: [],
          strength: "should",
          paths: expect.any(Array),
        },
      }),
    ]);

    const store = new SkippedFileStore(snapshotDir, await collectionOf());
    expect((await store.load()).get("recipes/retry.md")).toMatchObject({
      reason: "recipeFormat",
      contentHash: fileContentHash(BROKEN),
      recipeFormatViolation: { field: "what", reason: expect.stringMatching(/\S/) },
    });
    expect(await store.retryablePaths()).toEqual(new Set());
    expect(await store.paths()).toEqual(new Set(["recipes/retry.md"]));
  });

  it("incremental: removes the point of a recipe that broke, does not retry it, and restores it once fixed", async () => {
    await createTestFile(codebaseDir, "recipes/log.md", OTHER);
    await createTestFile(codebaseDir, "recipes/retry.md", GOOD);
    const clean = await ingest.indexCodebase(codebaseDir);
    expect(clean.rejectedRecipeFiles).toBeUndefined();
    expect((await pointsByPath()).get("recipes/retry.md")).toHaveLength(1);

    await createTestFile(codebaseDir, "recipes/retry.md", BROKEN);
    const broke = await ingest.indexCodebase(codebaseDir);
    expect(broke.status).toBe("completed");
    expect(broke.rejectedRecipeFiles).toEqual(rejected);
    expect([...(await pointsByPath()).keys()]).toEqual(["recipes/log.md"]);
    const snapshot = await new ShardedSnapshotManager(snapshotDir, await collectionOf()).load();
    expect(snapshot?.files.has("recipes/retry.md")).toBe(true);

    const chunked = vi.spyOn(ChunkerPool.prototype, "processFile");
    const unchanged = await ingest.indexCodebase(codebaseDir);
    expect(chunked).not.toHaveBeenCalled();
    expect(unchanged.rejectedRecipeFiles).toEqual(rejected);

    await createTestFile(codebaseDir, "recipes/retry.md", GOOD);
    const fixed = await ingest.indexCodebase(codebaseDir);
    expect(fixed.rejectedRecipeFiles).toBeUndefined();
    expect((await ingest.getIndexStatus(codebaseDir)).rejectedRecipeFiles).toBeUndefined();
    expect((await pointsByPath()).get("recipes/retry.md")).toHaveLength(1);
  });

  it("incremental: a rejected file deleted from the tree leaves the list", async () => {
    await createTestFile(codebaseDir, "recipes/log.md", OTHER);
    await createTestFile(codebaseDir, "recipes/retry.md", BROKEN);
    expect((await ingest.indexCodebase(codebaseDir)).rejectedRecipeFiles).toEqual(rejected);

    await fs.rm(join(codebaseDir, "recipes/retry.md"));

    expect((await ingest.indexCodebase(codebaseDir)).rejectedRecipeFiles).toBeUndefined();
  });

  it("force: re-judges every file", async () => {
    await createTestFile(codebaseDir, "recipes/log.md", OTHER);
    await createTestFile(codebaseDir, "recipes/retry.md", GOOD);
    await ingest.indexCodebase(codebaseDir);
    await createTestFile(codebaseDir, "recipes/retry.md", BROKEN);

    const forced = await ingest.indexCodebase(codebaseDir, { forceReindex: true });

    expect(forced.rejectedRecipeFiles).toEqual(rejected);
    expect([...(await pointsByPath()).keys()]).toEqual(["recipes/log.md"]);
  });

  it("a file rejected as a recipe leaves the quarantine that kept retrying it", async () => {
    await createTestFile(codebaseDir, "recipes/log.md", OTHER);
    await createTestFile(codebaseDir, "recipes/retry.md", BROKEN);
    vi.spyOn(ChunkerPool.prototype, "processFile").mockRejectedValue(new Error("parse blew up"));
    await ingest.indexCodebase(codebaseDir);
    expect((await ingest.getIndexStatus(codebaseDir)).quarantine).toEqual({ count: 2 });
    vi.restoreAllMocks();

    const stats = await ingest.indexCodebase(codebaseDir);

    expect(stats.rejectedRecipeFiles).toEqual(rejected);
    expect((await ingest.getIndexStatus(codebaseDir)).quarantine).toBeUndefined();
  });

  it("a collection of another type reports no rejected recipes and stores no recipe key", async () => {
    ingest = facade({});
    await createTestFile(
      codebaseDir,
      "recipes/retry.md",
      `${BROKEN}\n${"Prose of an ordinary document. ".repeat(5)}\n`,
    );

    const stats = await ingest.indexCodebase(codebaseDir);

    expect(stats).not.toHaveProperty("rejectedRecipeFiles");
    expect(await ingest.getIndexStatus(codebaseDir)).not.toHaveProperty("rejectedRecipeFiles");
    const payloads = [...(await pointsByPath()).values()].flat();
    expect(payloads.length).toBeGreaterThan(0);
    for (const payload of payloads) expect(payload).not.toHaveProperty("recipe");
  });
});
