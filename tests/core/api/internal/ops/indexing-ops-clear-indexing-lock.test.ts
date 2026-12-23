/**
 * IndexingOps#clear takes the same claim an index run takes
 * (bd tea-rags-mcp-4k9m0).
 *
 * `StatusModule#clearIndex` deletes every `<name>_v<N>` collection, and a force
 * reindex fills exactly such a collection off to the side until it switches the
 * alias. Without a claim, a clear issued meanwhile deleted the collection a live
 * run — here, in another process, or on another machine — was writing to.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fixtureCollectionAlias } from "../../../__helpers__/collection-identity.js";
import { IndexingOps, type IndexingOpsDeps } from "../../../../../src/core/api/internal/ops/indexing-ops.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import { IndexingAlreadyInProgressError } from "../../../../../src/core/domains/ingest/errors/index.js";
import { CollectionIndexingLock } from "../../../../../src/core/domains/ingest/infra/collection-indexing-lock.js";

const PARENT = fixtureCollectionAlias("code_clear");
const CHILD = "code_clear_docs";
const FOREIGN_PID = 4242;

describe("IndexingOps — clear refuses while the collection is being indexed (4k9m0)", () => {
  let lockDir: string;
  const lockFile = (name: string): string => join(lockDir, `${name}.indexing.lock`);

  beforeEach(() => {
    lockDir = mkdtempSync(join(tmpdir(), "indexing-ops-clear-lock-"));
  });

  afterEach(() => {
    rmSync(lockDir, { recursive: true, force: true });
  });

  function writeLockOfAnotherRun(name: string): void {
    const now = new Date().toISOString();
    writeFileSync(
      lockFile(name),
      JSON.stringify({
        pid: FOREIGN_PID,
        hostname: hostname(),
        startedAt: now,
        heartbeatAt: now,
        operation: "index-codebase --force",
      }),
    );
  }

  function makeHarness(markers: Record<string, Record<string, unknown>> = {}) {
    const deleteCollection = vi.fn(async (_name: string) => undefined);
    const purge = vi.fn(async (_target: { logicalName: string }) => undefined);
    const deps: IndexingOpsDeps = {
      qdrant: {
        collectionExists: vi.fn().mockResolvedValue(true),
        aliases: {
          listAliases: vi.fn().mockResolvedValue([{ aliasName: PARENT, collectionName: `${PARENT}_v1` }]),
          isAlias: vi.fn(async (name: string) => name === PARENT),
          deleteAlias: vi.fn().mockResolvedValue(undefined),
        },
        listCollections: vi.fn().mockResolvedValue([`${PARENT}_v1`, `${PARENT}_v2`]),
        deleteCollection,
        getPoint: vi.fn(async (name: string) => (markers[name] ? { payload: markers[name] } : null)),
      } as never,
      embeddings: { embed: vi.fn(), resolveModelInfo: vi.fn() } as never,
      config: { chunkSize: 1000, userSetChunkSize: false } as never,
      indexing: { indexCodebase: vi.fn() } as never,
      reindex: { reindexChanges: vi.fn() } as never,
      enrichment: { setEnrichmentProgress: vi.fn(), whenCompletionsSettled: vi.fn() } as never,
      snapshotDir: lockDir,
      resolveCollectionForPath: async () => PARENT,
      indexingLock: new CollectionIndexingLock({ lockDir, isProcessAlive: () => true }),
      childFootprintPurger: { purge } as never,
      childCollectionRegistry: {
        list: () => [
          {
            collectionName: CHILD,
            parent: PARENT,
            childName: "docs",
            path: "/repo",
          } as Partial<CollectionEntry> as CollectionEntry,
        ],
        remove: vi.fn().mockReturnValue(true),
      },
    };
    return { ops: new IndexingOps(deps), deleteCollection, purge };
  }

  it("deletes nothing while another process holds the indexing lock, and leaves that lock in place", async () => {
    writeLockOfAnotherRun(PARENT);
    const { ops, deleteCollection, purge } = makeHarness();

    await expect(ops.clear(process.cwd())).rejects.toBeInstanceOf(IndexingAlreadyInProgressError);

    expect(deleteCollection).not.toHaveBeenCalled();
    expect(purge).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(lockFile(PARENT), "utf8")).pid).toBe(FOREIGN_PID);
  });

  it("deletes nothing while a `_vN` build publishes a live lease, as a run on another machine does", async () => {
    const { ops, deleteCollection } = makeHarness({
      [`${PARENT}_v2`]: {
        _type: "indexing_metadata",
        indexingComplete: false,
        startedAt: new Date().toISOString(),
        lastHeartbeat: new Date().toISOString(),
      },
    });

    await expect(ops.clear(process.cwd())).rejects.toBeInstanceOf(IndexingAlreadyInProgressError);

    expect(deleteCollection).not.toHaveBeenCalled();
    expect(existsSync(lockFile(PARENT))).toBe(false);
  });

  it("deletes nothing while a sub-collection is being indexed, and gives back the parent's lock", async () => {
    writeLockOfAnotherRun(CHILD);
    const { ops, deleteCollection, purge } = makeHarness();

    await expect(ops.clear(process.cwd())).rejects.toBeInstanceOf(IndexingAlreadyInProgressError);

    expect(deleteCollection).not.toHaveBeenCalled();
    expect(purge).not.toHaveBeenCalled();
    expect(existsSync(lockFile(PARENT))).toBe(false);
  });

  it("clears an idle collection under its own lock and releases every lock it took", async () => {
    const { ops, deleteCollection, purge } = makeHarness();
    const lockedWhileDeleting: boolean[] = [];
    deleteCollection.mockImplementation(async () => {
      lockedWhileDeleting.push(existsSync(lockFile(PARENT)) && existsSync(lockFile(CHILD)));
      return undefined;
    });
    // The purge owns the child's lock file as an artifact and refuses a live
    // one, so the claim on it is given back before the purge starts.
    const childLockedAtPurge: boolean[] = [];
    purge.mockImplementation(async () => {
      childLockedAtPurge.push(existsSync(lockFile(CHILD)));
      return undefined;
    });

    await ops.clear(process.cwd());

    expect(lockedWhileDeleting.length).toBeGreaterThan(0);
    expect(lockedWhileDeleting.every(Boolean)).toBe(true);
    expect(childLockedAtPurge).toEqual([false]);
    expect(existsSync(lockFile(PARENT))).toBe(false);
    expect(existsSync(lockFile(CHILD))).toBe(false);
  });

  it("releases its locks when the clear itself fails, so a retry is admitted", async () => {
    const { ops, deleteCollection } = makeHarness();
    deleteCollection.mockRejectedValueOnce(new Error("qdrant down"));

    await expect(ops.clear(process.cwd())).rejects.toThrow("qdrant down");
    await expect(ops.clear(process.cwd())).resolves.toBeUndefined();
  });
});
