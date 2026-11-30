/**
 * resolver-batch — the batch-shaped codegraph hop (bd tea-rags-mcp-4qdj0,
 * WP-B). A symbols[] batch resolves every derivable probe id's covering chunk
 * in ONE inner `resolveSymbolChunks` call, taken by its first hop (none when
 * no address hops); later hops are served from that answer. An id nobody
 * armed, or a failed batched read, falls back to the per-id resolver — same
 * answer as unwrapped.
 */

import { describe, expect, it, vi } from "vitest";

import type { SymbolChunkLocation, SymbolChunkResolver } from "../../../../src/core/contracts/types/codegraph.js";
import { batchedSymbolChunkResolver } from "../../../../src/core/domains/explore/resolver-batch.js";
import { symbolChunkProbeIdsOf } from "../../../../src/core/domains/explore/symbol-batch.js";

const TREE = {} as never; // stand-in reader — only identity/keying matters here

const locationOf = (id: string): SymbolChunkLocation | null =>
  id.startsWith("Absent") ? null : { relPath: `${id}.rb`, chunkId: `chunk-${id}` };

function innerResolver(): SymbolChunkResolver & {
  resolveSymbolChunk: ReturnType<typeof vi.fn>;
  resolveSymbolChunks: ReturnType<typeof vi.fn>;
} {
  return {
    resolveSymbolChunk: vi.fn(async (_c: string, id: string) => locationOf(id)),
    resolveSymbolChunks: vi.fn(
      async (_c: string, ids: readonly string[]) => new Map(ids.map((id) => [id, locationOf(id)])),
    ),
  };
}

describe("symbolChunkProbeIdsOf", () => {
  it("names every id a miss probes: the address, its separator swap, its tail, its owner and the owner's tail", () => {
    expect(symbolChunkProbeIdsOf(["Tax::Automations::Registry#capabilities_for", "suspended"])).toEqual([
      "Tax::Automations::Registry#capabilities_for",
      "Tax::Automations::Registry.capabilities_for",
      "capabilities_for",
      "Tax::Automations::Registry",
      "Registry",
      "suspended",
    ]);
  });
});

describe("batchedSymbolChunkResolver", () => {
  it("the first hop fetches every armed id in ONE inner call; the rest are answered from it, nulls included", async () => {
    const inner = innerResolver();
    const batched = batchedSymbolChunkResolver(inner);
    batched?.armPrefetch("c", ["A#x", "B#y", "Absent#z"]);
    expect(inner.resolveSymbolChunks).not.toHaveBeenCalled();

    expect(await batched?.resolveSymbolChunk("c", "A#x")).toEqual(locationOf("A#x"));
    expect(await batched?.resolveSymbolChunk("c", "B#y")).toEqual(locationOf("B#y"));
    expect(await batched?.resolveSymbolChunk("c", "Absent#z")).toBeNull();
    expect(inner.resolveSymbolChunks).toHaveBeenCalledTimes(1);
    expect(inner.resolveSymbolChunk).not.toHaveBeenCalled();
  });

  it("a batch whose addresses never hop pays no read", () => {
    const inner = innerResolver();
    batchedSymbolChunkResolver(inner)?.armPrefetch("c", ["A#x", "B#y"]);
    expect(inner.resolveSymbolChunks).not.toHaveBeenCalled();
  });

  it("concurrent hops share the one in-flight read instead of re-fetching", async () => {
    const inner = innerResolver();
    const batched = batchedSymbolChunkResolver(inner);
    batched?.armPrefetch("c", ["A#x", "B#y"]);
    const [a, b] = await Promise.all([
      batched?.resolveSymbolChunk("c", "A#x"),
      batched?.resolveSymbolChunk("c", "B#y"),
    ]);
    expect([a, b]).toEqual([locationOf("A#x"), locationOf("B#y")]);
    expect(inner.resolveSymbolChunks).toHaveBeenCalledTimes(1);
    expect(inner.resolveSymbolChunk).not.toHaveBeenCalled();
  });

  it("falls back to the per-id resolver for an id nobody armed", async () => {
    const inner = innerResolver();
    const batched = batchedSymbolChunkResolver(inner);
    batched?.armPrefetch("c", ["A#x"]);
    await batched?.resolveSymbolChunk("c", "A#x");
    expect(await batched?.resolveSymbolChunk("c", "Other#q")).toEqual(locationOf("Other#q"));
    expect(inner.resolveSymbolChunk).toHaveBeenCalledWith("c", "Other#q");
  });

  it("a failed batched read leaves every lookup on the per-id path, its errors unchanged", async () => {
    const inner = innerResolver();
    inner.resolveSymbolChunks.mockRejectedValueOnce(new Error("daemon down"));
    const batched = batchedSymbolChunkResolver(inner);
    batched?.armPrefetch("c", ["A#x"]);
    expect(await batched?.resolveSymbolChunk("c", "A#x")).toEqual(locationOf("A#x"));
    expect(inner.resolveSymbolChunk).toHaveBeenCalledTimes(1);

    inner.resolveSymbolChunk.mockRejectedValueOnce(new Error("unavailable"));
    await expect(batched?.resolveSymbolChunk("c", "B#y")).rejects.toThrow("unavailable");
  });

  it("keeps tree reads and index reads apart, and hands the tree reader through", async () => {
    const inner = innerResolver();
    const batched = batchedSymbolChunkResolver(inner);
    batched?.armPrefetch("c", ["A#x"], TREE);
    await batched?.resolveSymbolChunk("c", "A#x", TREE);
    await batched?.resolveSymbolChunk("c", "A#x");
    expect(inner.resolveSymbolChunks).toHaveBeenCalledWith("c", ["A#x"], TREE);
    expect(inner.resolveSymbolChunk).toHaveBeenCalledWith("c", "A#x");
  });

  it("without a batched inner read, arming is a no-op and lookups stay per-id", async () => {
    const inner: SymbolChunkResolver = { resolveSymbolChunk: vi.fn(async (_c: string, id: string) => locationOf(id)) };
    const batched = batchedSymbolChunkResolver(inner);
    batched?.armPrefetch("c", ["A#x"]);
    expect(await batched?.resolveSymbolChunk("c", "A#x")).toEqual(locationOf("A#x"));
    expect(inner.resolveSymbolChunk).toHaveBeenCalledTimes(1);
  });

  it("passes the tree line-range read through and stays undefined with codegraph off", async () => {
    const ranges = new Map();
    const inner = { ...innerResolver(), readTreeSymbolLineRanges: vi.fn(async () => ranges) };
    const batched = batchedSymbolChunkResolver(inner);
    expect(await batched?.readTreeSymbolLineRanges?.("c", [], TREE)).toBe(ranges);
    expect(batchedSymbolChunkResolver(undefined)).toBeUndefined();
  });
});
