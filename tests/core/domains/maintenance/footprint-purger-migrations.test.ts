import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CollectionFootprintFactory } from "../../../../src/core/domains/maintenance/footprint/factory.js";
import { CollectionFootprintPurger } from "../../../../src/core/domains/maintenance/footprint/purger.js";

/** Qdrant collections + aliases as a fake, every alias-keyed store a recorder of whose stores were cleared. */
function buildPurger(
  snapshotBaseDir: string,
  collections: string[],
  aliases: { aliasName: string; collectionName: string }[],
) {
  const live = new Set(collections);
  const aliasList = [...aliases];
  const snapshotDeleted: string[] = [];
  const qdrant = {
    live,
    listCollections: vi.fn(async () => [...live]),
    deleteCollection: vi.fn(async (name: string) => {
      live.delete(name);
    }),
    countPoints: vi.fn(async () => 0),
    aliases: {
      listAliases: vi.fn(async () => [...aliasList]),
      deleteAlias: vi.fn(async (name: string) => {
        const i = aliasList.findIndex((a) => a.aliasName === name);
        if (i >= 0) aliasList.splice(i, 1);
      }),
    },
  };
  const cleared = { cloneTo: vi.fn(async () => undefined), clearAll: vi.fn(async () => undefined) };
  const footprintFactory = new CollectionFootprintFactory({
    qdrant: qdrant as never,
    pool: { cloneDatabase: vi.fn(), removeCollection: vi.fn(), listCollectionDbNames: vi.fn(() => []) },
    statsCache: { clone: vi.fn(), invalidate: vi.fn() } as never,
    snapshotBaseDir,
    snapshotStoreFactory: (_base: string, logical: string) => ({
      cloneTo: vi.fn(async () => undefined),
      delete: vi.fn(async () => {
        snapshotDeleted.push(logical);
      }),
    }),
    quarantineStoreFactory: () => cleared,
    skippedFileStoreFactory: () => cleared,
    indexingLockStoreFactory: (() => ({ removeIfStale: vi.fn(async () => ({ status: "absent" })) })) as never,
  });
  const purger = new CollectionFootprintPurger({
    qdrant: qdrant as never,
    footprintFactory,
    listCodegraphDbs: () => [],
  });
  return { purger, qdrant, snapshotDeleted };
}

describe("CollectionFootprintPurger — <owner>_migrations companion (2ji26)", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "footprint-purger-migrations-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("purging the owner also removes its migration-scope companion collection, alias and stores", async () => {
    const { purger, qdrant, snapshotDeleted } = buildPurger(
      root,
      ["code_a_v1", "code_a_migrations_v1", "code_b_migrations_v1"],
      [
        { aliasName: "code_a", collectionName: "code_a_v1" },
        { aliasName: "code_a_migrations", collectionName: "code_a_migrations_v1" },
        { aliasName: "code_b_migrations", collectionName: "code_b_migrations_v1" },
      ],
    );

    const report = await purger.purge({ logicalName: "code_a" });

    expect(report.failures).toEqual([]);
    expect([...qdrant.live]).toEqual(["code_b_migrations_v1"]);
    expect((await qdrant.aliases.listAliases()).map((a) => a.aliasName)).toEqual(["code_b_migrations"]);
    expect(report.qdrantCollections.sort()).toEqual(["code_a_migrations_v1", "code_a_v1"]);
    expect(snapshotDeleted.sort()).toEqual(["code_a", "code_a_migrations"]);
  });

  it("finds the companion through its alias when its collection carries a run-id suffix, not _vN", async () => {
    const companionPhysical = "code_a_migrations_fde8d1b3576f49dfa661f2505d886129";
    const { purger, qdrant } = buildPurger(
      root,
      ["code_a_v1", companionPhysical],
      [
        { aliasName: "code_a", collectionName: "code_a_v1" },
        { aliasName: "code_a_migrations", collectionName: companionPhysical },
      ],
    );

    const report = await purger.purge({ logicalName: "code_a" });

    expect([...qdrant.live]).toEqual([]);
    expect(await qdrant.aliases.listAliases()).toEqual([]);
    expect(report.qdrantCollections.sort()).toEqual([companionPhysical, "code_a_v1"]);
  });

  it("touches no companion stores when the owner never had a migration-scope collection", async () => {
    const { purger, snapshotDeleted } = buildPurger(
      root,
      ["code_a_v1"],
      [{ aliasName: "code_a", collectionName: "code_a_v1" }],
    );

    await purger.purge({ logicalName: "code_a" });

    expect(snapshotDeleted).toEqual(["code_a"]);
  });
});
