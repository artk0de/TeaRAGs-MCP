/**
 * IndexingOps residual pass on a named collection (bd tea-rags-mcp-bp46g.10):
 * `resolve-codegraph-residual --collection` hands the resolved sub-collection
 * name, and the pass (and calibration) run on it instead of the path's own.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IndexingOps, type IndexingOpsDeps } from "../../../../../src/core/api/internal/ops/indexing-ops.js";
import {
  skippedResidualReport,
  type ResidualResolvePort,
} from "../../../../../src/core/api/internal/ops/residual-resolve-port.js";
import { CollectionIndexingLock } from "../../../../../src/core/domains/ingest/infra/collection-indexing-lock.js";

const CHILD = "code_repo__docs";

describe("IndexingOps residual pass on a named collection (bp46g.10)", () => {
  let lockDir: string;

  beforeEach(() => {
    lockDir = mkdtempSync(join(tmpdir(), "indexing-ops-residual-collection-"));
  });

  afterEach(() => {
    rmSync(lockDir, { recursive: true, force: true });
  });

  function makeOps(residualResolution: ResidualResolvePort): IndexingOps {
    const deps: IndexingOpsDeps = {
      qdrant: {
        collectionExists: vi.fn().mockResolvedValue(true),
        aliases: { listAliases: vi.fn().mockResolvedValue([]) },
        listCollections: vi.fn().mockResolvedValue([]),
        getPoint: vi.fn().mockResolvedValue(null),
        getPointOrThrow: vi.fn().mockResolvedValue(null),
      } as never,
      embeddings: { embed: vi.fn(), resolveModelInfo: vi.fn() } as never,
      config: { chunkSize: 1000, userSetChunkSize: false } as never,
      indexing: { indexCodebase: vi.fn() } as never,
      reindex: { reindexChanges: vi.fn() } as never,
      enrichment: {
        setEnrichmentProgress: vi.fn(),
        whenComplete: vi.fn().mockResolvedValue(undefined),
        whenCompletionsSettled: vi.fn().mockResolvedValue(undefined),
      } as never,
      snapshotDir: lockDir,
      indexingLock: new CollectionIndexingLock({ lockDir }),
      residualResolution,
    };
    return new IndexingOps(deps);
  }

  it("resolveResidual runs on the named collection", async () => {
    const resolveFn = vi.fn().mockResolvedValue(skippedResidualReport("x", "ask"));

    await makeOps({ resolve: resolveFn }).resolveResidual("/repo", "kev", { collectionName: CHILD });

    expect(resolveFn).toHaveBeenCalledWith(
      expect.objectContaining({ logicalName: CHILD, physicalCollectionName: CHILD }),
    );
  });

  it("calibrateResidual runs on the named collection", async () => {
    const calibrate = vi.fn().mockResolvedValue({ outcome: "completed" });

    await makeOps({ resolve: vi.fn(), calibrate }).calibrateResidual("/repo", "kev", {
      collectionName: CHILD,
    });

    expect(calibrate).toHaveBeenCalledWith(expect.objectContaining({ logicalName: CHILD }));
  });
});
