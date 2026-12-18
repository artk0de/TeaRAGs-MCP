/**
 * IndexingOps#clear cascades to the project's sub-collections (bd tea-rags-mcp-bp46g.6).
 *
 * Clearing a project dropped only the parent alias and its codegraph
 * generations: each child's Qdrant collection, codegraph databases and
 * registry entry survived. The cascade runs every child through the footprint
 * purge `collections remove` uses, then drops its registry entry.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IndexingOps, type IndexingOpsDeps } from "../../../../../src/core/api/internal/ops/indexing-ops.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";

const PARENT = "code_parent";

function entry(collectionName: string, extra: Partial<CollectionEntry> = {}): CollectionEntry {
  return { collectionName, path: "/repo", ...extra } as CollectionEntry;
}

describe("IndexingOps — clear cascades to sub-collections (bp46g.6)", () => {
  let snapshotDir: string;

  beforeEach(() => {
    snapshotDir = mkdtempSync(join(tmpdir(), "indexing-ops-clear-children-"));
  });

  afterEach(() => {
    rmSync(snapshotDir, { recursive: true, force: true });
  });

  function makeOps(events: string[], entries: CollectionEntry[]): IndexingOps {
    const deps: IndexingOpsDeps = {
      qdrant: {
        collectionExists: vi.fn(async () => {
          events.push("parent-cleared");
          return false;
        }),
        aliases: { listAliases: vi.fn().mockResolvedValue([]), isAlias: vi.fn().mockResolvedValue(false) },
        listCollections: vi.fn().mockResolvedValue([]),
      } as never,
      embeddings: { embed: vi.fn(), resolveModelInfo: vi.fn() } as never,
      config: { chunkSize: 1000, userSetChunkSize: false } as never,
      indexing: { indexCodebase: vi.fn() } as never,
      reindex: { reindexChanges: vi.fn() } as never,
      enrichment: { setEnrichmentProgress: vi.fn(), whenCompletionsSettled: vi.fn() } as never,
      snapshotDir,
      resolveCollectionForPath: async () => PARENT as never,
      childFootprintPurger: {
        purge: vi.fn(async (input: { logicalName: string; path?: string }) => {
          events.push(`purged:${input.logicalName}:${input.path}`);
          return {} as never;
        }),
      },
      childCollectionRegistry: {
        list: () => entries,
        remove: (name: string) => {
          events.push(`unregistered:${name}`);
          return true;
        },
      },
    };
    return new IndexingOps(deps);
  }

  it("purges and unregisters every child of the cleared parent, and no other entry", async () => {
    const events: string[] = [];
    const entries = [
      entry(PARENT),
      entry("code_parent__docs", { parent: PARENT, childName: "docs" }),
      entry("code_parent__agents", { parent: PARENT, childName: "agents" }),
      entry("code_other__docs", { parent: "code_other", childName: "docs" }),
    ];

    await makeOps(events, entries).clear(process.cwd());

    expect(events).toEqual([
      "parent-cleared",
      "purged:code_parent__agents:/repo",
      "unregistered:code_parent__agents",
      "purged:code_parent__docs:/repo",
      "unregistered:code_parent__docs",
    ]);
  });

  it("clears only the parent when the project has no children", async () => {
    const events: string[] = [];

    await makeOps(events, [entry(PARENT)]).clear(process.cwd());

    expect(events).toEqual(["parent-cleared"]);
  });
});
