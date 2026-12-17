import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CollectionFootprintFactory } from "../../../../src/core/domains/maintenance/footprint/factory.js";
import { CollectionFootprintPurger } from "../../../../src/core/domains/maintenance/footprint/purger.js";

/**
 * A real snapshot dir under a temp root, every other store a no-op: the
 * assertion is which `<logical>.resume` directories survive the purge.
 */
function buildPurger(snapshotBaseDir: string) {
  const store = { cloneTo: vi.fn(async () => undefined), delete: vi.fn(async () => undefined) };
  const cleared = { cloneTo: vi.fn(async () => undefined), clearAll: vi.fn(async () => undefined) };
  const qdrant = {
    listCollections: vi.fn(async () => [] as string[]),
    deleteCollection: vi.fn(async () => undefined),
    countPoints: vi.fn(async () => 0),
    aliases: { listAliases: vi.fn(async () => []), deleteAlias: vi.fn(async () => undefined) },
  };
  const footprintFactory = new CollectionFootprintFactory({
    qdrant: qdrant as never,
    pool: { cloneDatabase: vi.fn(), removeCollection: vi.fn(), listCollectionDbNames: vi.fn(() => []) },
    statsCache: { clone: vi.fn(), invalidate: vi.fn() } as never,
    snapshotBaseDir,
    snapshotStoreFactory: () => store,
    quarantineStoreFactory: () => cleared,
    skippedFileStoreFactory: () => cleared,
    indexingLockStoreFactory: (() => ({ removeIfStale: vi.fn(async () => ({ status: "absent" })) })) as never,
  });
  return new CollectionFootprintPurger({ qdrant: qdrant as never, footprintFactory, listCodegraphDbs: () => [] });
}

describe("CollectionFootprintPurger — first-index resume directory (x25us)", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "footprint-purger-resume-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("purging a sub-collection removes its <logical>.resume, checkpoints included, and leaves the parent project's", async () => {
    mkdirSync(join(root, "code_x__agent-docs.resume", "code_x__agent-docs_v1"), { recursive: true });
    writeFileSync(join(root, "code_x__agent-docs.resume", "code_x__agent-docs_v1", "meta.json"), "{}");
    mkdirSync(join(root, "code_x.resume"));

    const report = await buildPurger(root).purge({ logicalName: "code_x__agent-docs" });

    expect(report.failures).toEqual([]);
    expect(existsSync(join(root, "code_x__agent-docs.resume"))).toBe(false);
    expect(existsSync(join(root, "code_x.resume"))).toBe(true);
  });

  it("a store-leftover sweep removes an orphan collection's empty <logical>.resume", async () => {
    mkdirSync(join(root, "code_gone.resume"));

    const report = await buildPurger(root).purgeStoreLeftovers(["code_gone"]);

    expect(report.purged).toEqual(["code_gone"]);
    expect(existsSync(join(root, "code_gone.resume"))).toBe(false);
  });
});
