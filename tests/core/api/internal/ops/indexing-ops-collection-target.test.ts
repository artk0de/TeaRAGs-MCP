/**
 * `IndexingOps#run` addresses the run's TARGET collection (sub-collections, bd
 * tea-rags-mcp-fl2q.2.4).
 *
 * With `IndexOptions.collectionRun` set, the collection a run writes is not the
 * one its path resolves to: the claim, the synchronizer snapshot and the
 * registry entry all key on `targetCollection`, and the entry carries the run's
 * registry extras plus the routed file count. Without it, they key on the
 * path's collection as today.
 */

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IngestFacade } from "../../../../../src/core/api/index.js";
import type { IndexOptions } from "../../../../../src/core/api/public/dto/ingest.js";
import type { RecordEntryInput } from "../../../../../src/core/contracts/types/registry.js";
import { CollectionIndexingLock } from "../../../../../src/core/domains/ingest/infra/collection-indexing-lock.js";
import { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/collection-registry.js";
import {
  childCollectionName,
  resolveCollectionName,
} from "../../../../../src/core/primitives/ids/collection-identity.js";
import {
  cleanupTempDir,
  createTempTestDir,
  defaultTestConfig,
  defaultTrajectoryConfig,
  MockEmbeddingProvider,
  MockQdrantManager,
} from "../../../domains/ingest/__helpers__/test-helpers.js";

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

const SCOPE = { include: ["docs/**"], exclude: [] };

describe("IndexingOps#run — the run target collection (fl2q.2.4)", () => {
  let ingest: IngestFacade;
  let tempDir: string;
  let codebaseDir: string;
  let snapshotDir: string;
  let registryDir: string;
  let recorded: RecordEntryInput[];
  let claimed: string[];

  const write = (relativePath: string, content: string): void => {
    const file = join(codebaseDir, relativePath);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };

  beforeEach(async () => {
    ({ tempDir, codebaseDir } = await createTempTestDir());
    codebaseDir = realpathSync(codebaseDir);
    snapshotDir = mkdtempSync(join(tmpdir(), "tea-rags-target-snapshots-"));
    registryDir = mkdtempSync(join(tmpdir(), "tea-rags-target-registry-"));
    write("docs/guide.ts", "export const guide = 'read me';\nconsole.log(guide);\n");
    write("src/app.ts", "export const app = 1;\nconsole.log(app);\n");

    const registry = new CollectionRegistry(registryDir);
    recorded = [];
    vi.spyOn(registry, "record").mockImplementation((entry: RecordEntryInput) => {
      recorded.push(entry);
    });
    claimed = [];
    const acquire = CollectionIndexingLock.prototype.tryAcquire;
    vi.spyOn(CollectionIndexingLock.prototype, "tryAcquire").mockImplementation(async function (
      this: CollectionIndexingLock,
      collectionName: string,
      operation: string,
    ) {
      claimed.push(collectionName);
      return acquire.call(this, collectionName, operation);
    });

    const qdrant = new MockQdrantManager();
    Object.defineProperty(qdrant, "url", { value: "http://localhost:6333", configurable: true });
    ingest = new IngestFacade({
      qdrant: qdrant as any,
      embeddings: new MockEmbeddingProvider(),
      config: defaultTestConfig(),
      trajectoryConfig: defaultTrajectoryConfig(),
      blobReaderFactory: async () => {
        throw new Error("blob reads are not expected with enrichment off");
      },
      collectionRegistry: registry,
      snapshotDir,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupTempDir(tempDir);
    rmSync(snapshotDir, { recursive: true, force: true });
    rmSync(registryDir, { recursive: true, force: true });
  });

  const parentAlias = () => resolveCollectionName(codebaseDir);
  const childAlias = () => childCollectionName(parentAlias(), "docs");

  function childRun(): IndexOptions {
    return {
      collectionRun: {
        targetCollection: childAlias(),
        route: { kind: "child", scope: SCOPE },
        registryExtras: {
          parent: parentAlias(),
          childName: "docs",
          scope: SCOPE,
          description: "Project guides",
          collectionType: "docs",
          routingFingerprint: "f".repeat(64),
        },
      },
    };
  }

  it("claims, snapshots and records under the target, with the registry extras", async () => {
    await ingest.indexCodebase(codebaseDir, childRun());

    expect(claimed).toEqual([childAlias()]);
    expect(existsSync(join(snapshotDir, childAlias()))).toBe(true);
    expect(existsSync(join(snapshotDir, parentAlias()))).toBe(false);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      collectionName: childAlias(),
      parent: parentAlias(),
      childName: "docs",
      scope: SCOPE,
      description: "Project guides",
      collectionType: "docs",
      routingFingerprint: "f".repeat(64),
      filesCount: 1,
    });
  });

  it("an incremental run on the target keeps addressing the target", async () => {
    await ingest.indexCodebase(codebaseDir, childRun());
    recorded.length = 0;
    claimed.length = 0;
    write("docs/more.ts", "export const more = 2;\nconsole.log(more);\n");

    const stats = await ingest.indexCodebase(codebaseDir, childRun());

    expect(stats.changeDetails?.filesAdded).toBe(1);
    expect(stats.filesRouted).toBe(2);
    expect(claimed).toEqual([childAlias()]);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ collectionName: childAlias(), parent: parentAlias(), filesCount: 2 });
  });

  it("a route that takes no file still records its collection, with zero files", async () => {
    const options = childRun();
    options.collectionRun!.route = { kind: "child", scope: { include: ["nothing/**"], exclude: [] } };

    const stats = await ingest.indexCodebase(codebaseDir, options);

    expect(stats.status).toBe("completed");
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ collectionName: childAlias(), parent: parentAlias(), filesCount: 0 });
  });

  it("without collectionRun the path's own collection is claimed and recorded, with no child fields", async () => {
    await ingest.indexCodebase(codebaseDir);

    expect(claimed).toEqual([parentAlias()]);
    expect(recorded).toHaveLength(1);
    expect(recorded[0].collectionName).toBe(parentAlias());
    expect(recorded[0]).not.toHaveProperty("parent");
    expect(recorded[0]).not.toHaveProperty("filesCount");
  });

  it("status addressed to the child's collection reports the child's own index, not the path's (k40h7)", async () => {
    await ingest.indexCodebase(codebaseDir);
    await ingest.indexCodebase(codebaseDir, childRun());

    const main = await ingest.getIndexStatus(codebaseDir);
    const child = await ingest.getIndexStatus(codebaseDir, { collectionName: childAlias() });

    expect(main.collectionName).toBe(parentAlias());
    expect(child).toMatchObject({ status: "indexed", collectionName: childAlias() });
    expect(child.chunksCount).toBeGreaterThan(0);
    expect(child.chunksCount).toBeLessThan(main.chunksCount!);
  });
});
