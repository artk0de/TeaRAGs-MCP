/**
 * Test setup hydration through the explore strategies (bd tea-rags-mcp-5xpq4):
 * an example chunk a search or find_symbol returns carries its scope setup
 * again, a metaOnly answer does not pay for it, and a member of a grouped tiny
 * example chunk is still addressable by its own id.
 */

import { describe, expect, it, vi } from "vitest";

import { withScrolledPointReads } from "../../../__helpers__/scrolled-point-reads.js";
import type { QdrantManager } from "../../../../../src/core/adapters/qdrant/client.js";
import type { Reranker } from "../../../../../src/core/domains/explore/reranker.js";
import { ScrollRankStrategy } from "../../../../../src/core/domains/explore/strategies/scroll-rank.js";
import { SymbolSearchStrategy } from "../../../../../src/core/domains/explore/strategies/symbol.js";
import { VectorSearchStrategy } from "../../../../../src/core/domains/explore/strategies/vector.js";

const SPEC = "spec/models/user_spec.rb";
const ROOT = "User.RSpec.describe User";
const EXAMPLE = `${ROOT}.it 'can invite'`;

const reranker = {
  rerank: vi.fn((r: unknown[]) => r),
  getDescriptors: vi.fn().mockReturnValue([]),
  getFullPreset: vi.fn().mockReturnValue(undefined),
  getPreset: vi.fn().mockReturnValue(undefined),
} as unknown as Reranker;

const examplePayload = {
  symbolId: EXAMPLE,
  name: "it 'can invite'",
  parentSymbolId: ROOT,
  parentType: "test_scope",
  chunkType: "test",
  relativePath: SPEC,
  startLine: 4,
  endLine: 6,
  content: "RSpec.describe User do\nit 'can invite' do\n  expect(user.invite).to be(true)\nend",
};

const setupPoint = {
  id: "setup-1",
  payload: {
    symbolId: ROOT,
    relativePath: SPEC,
    chunkType: "test_setup",
    startLine: 2,
    scopeLineRanges: [{ start: 1, end: 20 }],
    memberRowCounts: [1],
    content: "RSpec.describe User do\nlet(:user) { create(:user) }",
  },
};

const HYDRATED = [
  "RSpec.describe User do",
  "let(:user) { create(:user) }",
  "it 'can invite' do",
  "  expect(user.invite).to be(true)",
  "end",
].join("\n");

const isSetupFetch = (filter: Record<string, unknown>) => JSON.stringify(filter).includes('"test_setup"');

describe("test setup hydration in explore strategies", () => {
  it("semantic_search (base postProcess) returns an example with its setup prepended, in one fetch", async () => {
    const scrollFiltered = vi.fn().mockResolvedValue([setupPoint]);
    const qdrant = {
      search: vi.fn().mockResolvedValue([{ id: "ex-1", score: 0.9, payload: examplePayload }]),
      scrollFiltered,
    } as unknown as QdrantManager;

    const [hit] = await new VectorSearchStrategy(qdrant, reranker, [], []).execute({
      collectionName: "code_x",
      embedding: [0.1],
      limit: 5,
    });

    expect(hit.payload?.content).toBe(HYDRATED);
    expect(scrollFiltered).toHaveBeenCalledTimes(1);
  });

  it("skips hydration on a metaOnly answer", async () => {
    const scrollFiltered = vi.fn().mockResolvedValue([setupPoint]);
    const qdrant = {
      search: vi.fn().mockResolvedValue([{ id: "ex-1", score: 0.9, payload: examplePayload }]),
      scrollFiltered,
    } as unknown as QdrantManager;

    await new VectorSearchStrategy(qdrant, reranker, [], []).execute({
      collectionName: "code_x",
      embedding: [0.1],
      limit: 5,
      metaOnly: true,
    });

    expect(scrollFiltered).not.toHaveBeenCalled();
  });

  it("rank_chunks with metaOnly=false hydrates the ranked examples", async () => {
    const scrollFiltered = vi.fn().mockResolvedValue([setupPoint]);
    const strategy = new ScrollRankStrategy({ scrollFiltered } as unknown as QdrantManager, reranker, [], []);
    const hydrated = await (
      strategy as unknown as {
        postProcess: (r: unknown[], ctx: unknown) => Promise<{ payload?: Record<string, unknown> }[]>;
      }
    ).postProcess([{ id: "ex-1", score: 1, payload: examplePayload }], {
      collectionName: "code_x",
      limit: 5,
      metaOnly: false,
    });

    expect(hydrated[0].payload?.content).toBe(HYDRATED);
  });

  it("find_symbol on an example id returns the example runnable in the head", async () => {
    const scrollFiltered = vi.fn(async (_c: string, filter: Record<string, unknown>) => {
      if (isSetupFetch(filter)) return [setupPoint];
      return JSON.stringify(filter).includes('"symbolId"') ? [{ id: "ex-1", payload: examplePayload }] : [];
    });
    const qdrant = withScrolledPointReads({ scrollFiltered }) as unknown as QdrantManager;
    const registry = { buildMergedFilter: vi.fn() } as never;

    const [result] = await new SymbolSearchStrategy(qdrant, reranker, [], [], registry, { symbol: EXAMPLE }).execute({
      collectionName: "code_x",
      limit: 50,
    });

    expect(result.payload?.symbolId).toBe(EXAMPLE);
    expect(result.payload?.content).toBe(HYDRATED);
  });

  it("find_symbol on a grouped tiny example's id returns the group chunk that carries it", async () => {
    const groupId = `${ROOT}.it`;
    const memberId = `${ROOT}.it~2`;
    const group = {
      id: "grp-1",
      payload: {
        ...examplePayload,
        symbolId: groupId,
        name: "it",
        content: "RSpec.describe User do\nit { is_expected.to be_valid }\nit { is_expected.to be_persisted }",
        memberSymbolIds: [groupId, memberId],
      },
    };
    const scrollFiltered = vi.fn(async (_c: string, filter: Record<string, unknown>) =>
      JSON.stringify(filter).includes('"memberSymbolIds"') ? [group] : [],
    );
    const qdrant = withScrolledPointReads({ scrollFiltered }) as unknown as QdrantManager;
    const registry = { buildMergedFilter: vi.fn() } as never;

    const results = await new SymbolSearchStrategy(qdrant, reranker, [], [], registry, { symbol: memberId }).execute({
      collectionName: "code_x",
      limit: 50,
    });

    expect(results.map((r) => r.payload?.content)).toEqual([group.payload.content]);
    const memberFetch = scrollFiltered.mock.calls.find(([, f]) => JSON.stringify(f).includes('"memberSymbolIds"'));
    // memberSymbolIds is text-indexed: the member id is matched as the text + value pair, nothing else.
    expect(memberFetch?.[1]).toEqual({
      must: [
        { key: "memberSymbolIds", match: { text: "it~2" } },
        { key: "memberSymbolIds", match: { value: memberId } },
      ],
    });
  });

  describe("example packs (bd tea-rags-mcp-g5i0a)", () => {
    const FIRST = `${ROOT}.it 'manages'`;
    const SECOND = `${ROOT}.it 'invites'`;
    const pack = {
      id: "pack-ex-1",
      payload: {
        ...examplePayload,
        symbolId: FIRST,
        name: "it 'manages'",
        startLine: 4,
        endLine: 10,
        content: [
          "RSpec.describe User do",
          "it 'manages' do",
          "  expect(user).to be_admin",
          "end",
          "it 'invites' do",
          "  expect(user.invite).to be(true)",
          "end",
        ].join("\n"),
        memberSymbolIds: [FIRST, SECOND],
        memberLineRanges: [
          { start: 4, end: 6 },
          { start: 8, end: 10 },
        ],
        memberRowCounts: [3, 3],
      },
    };

    it("find_symbol on a non-first member returns exactly that example, sliced out of the pack, with its setup", async () => {
      const scrollFiltered = vi.fn(async (_c: string, filter: Record<string, unknown>) => {
        if (isSetupFetch(filter)) return [setupPoint];
        return JSON.stringify(filter).includes('"memberSymbolIds"') ? [pack] : [];
      });
      const qdrant = withScrolledPointReads({ scrollFiltered }) as unknown as QdrantManager;
      const registry = { buildMergedFilter: vi.fn() } as never;

      const results = await new SymbolSearchStrategy(qdrant, reranker, [], [], registry, { symbol: SECOND }).execute({
        collectionName: "code_x",
        limit: 50,
      });

      expect(results).toHaveLength(1);
      expect(results[0].payload).toMatchObject({
        symbolId: SECOND,
        name: "it 'invites'",
        parentSymbolId: ROOT,
        startLine: 8,
        endLine: 10,
        content: [
          "RSpec.describe User do",
          "let(:user) { create(:user) }",
          "it 'invites' do",
          "  expect(user.invite).to be(true)",
          "end",
        ].join("\n"),
      });
      expect(results[0].payload).not.toHaveProperty("memberSymbolIds");
      expect(results[0].payload).not.toHaveProperty("memberRowCounts");
      expect(results[0].payload).not.toHaveProperty("memberLineRanges");
    });

    it("find_symbol on the first member (the pack's own id) returns that example alone", async () => {
      const scrollFiltered = vi.fn(async (_c: string, filter: Record<string, unknown>) => {
        const text = JSON.stringify(filter);
        if (isSetupFetch(filter)) return [];
        return text.includes('"symbolId"') && !text.includes('"memberSymbolIds"') ? [pack] : [];
      });
      const qdrant = withScrolledPointReads({ scrollFiltered }) as unknown as QdrantManager;
      const registry = { buildMergedFilter: vi.fn() } as never;

      const results = await new SymbolSearchStrategy(qdrant, reranker, [], [], registry, { symbol: FIRST }).execute({
        collectionName: "code_x",
        limit: 50,
      });

      expect(results).toHaveLength(1);
      expect(results[0].payload).toMatchObject({
        symbolId: FIRST,
        startLine: 4,
        endLine: 6,
        content: ["RSpec.describe User do", "it 'manages' do", "  expect(user).to be_admin", "end"].join("\n"),
      });
    });

    it("find_symbol on the scope id outlines every member of the pack", async () => {
      const scrollFiltered = vi.fn(async (_c: string, filter: Record<string, unknown>) =>
        JSON.stringify(filter).includes('"parentSymbolId"') ? [pack] : [],
      );
      const qdrant = withScrolledPointReads({ scrollFiltered }) as unknown as QdrantManager;
      const registry = { buildMergedFilter: vi.fn() } as never;

      const results = await new SymbolSearchStrategy(qdrant, reranker, [], [], registry, { symbol: ROOT }).execute({
        collectionName: "code_x",
        limit: 50,
      });

      const outline = results.map((r) => String(r.payload?.content)).join("\n");
      expect(outline).toContain(FIRST);
      expect(outline).toContain(SECOND);
    });

    it("semantic_search returns the pack as one hit, its shared setup chain prepended once", async () => {
      const qdrant = {
        search: vi.fn().mockResolvedValue([{ id: pack.id, score: 0.9, payload: pack.payload }]),
        scrollFiltered: vi.fn().mockResolvedValue([setupPoint]),
      } as unknown as QdrantManager;

      const hits = await new VectorSearchStrategy(qdrant, reranker, [], []).execute({
        collectionName: "code_x",
        embedding: [0.1],
        limit: 5,
      });

      expect(hits).toHaveLength(1);
      expect(hits[0].payload?.content).toBe(
        [
          "RSpec.describe User do",
          "let(:user) { create(:user) }",
          "it 'manages' do",
          "  expect(user).to be_admin",
          "end",
          "it 'invites' do",
          "  expect(user.invite).to be(true)",
          "end",
        ].join("\n"),
      );
    });
  });

  it("find_symbol on a scope id whose setup is packed behind another scope returns the outline and that pack", async () => {
    const ADMIN = "User.context 'admin'";
    const adminExample = {
      id: "ex-admin",
      payload: { ...examplePayload, symbolId: `${ADMIN}.it 'manages'`, parentSymbolId: ADMIN, startLine: 12 },
    };
    const pack = {
      id: "pack-1",
      payload: {
        symbolId: ROOT,
        name: "RSpec.describe User",
        parentSymbolId: "User",
        chunkType: "test_setup",
        relativePath: SPEC,
        startLine: 2,
        endLine: 11,
        scopeLineRanges: [
          { start: 1, end: 20 },
          { start: 10, end: 18 },
        ],
        memberRowCounts: [1, 1],
        memberSymbolIds: [ROOT, ADMIN],
        content: "RSpec.describe User do\nlet(:user) { create(:user) }\nlet(:role) { :admin }",
      },
    };
    const scrollFiltered = vi.fn(async (_c: string, filter: Record<string, unknown>) => {
      const text = JSON.stringify(filter);
      if (text.includes('"memberSymbolIds"')) return [pack];
      if (isSetupFetch(filter)) return [];
      return text.includes('"parentSymbolId"') ? [adminExample] : [];
    });
    const qdrant = withScrolledPointReads({ scrollFiltered }) as unknown as QdrantManager;
    const registry = { buildMergedFilter: vi.fn() } as never;

    const results = await new SymbolSearchStrategy(qdrant, reranker, [], [], registry, { symbol: ADMIN }).execute({
      collectionName: "code_x",
      limit: 50,
    });

    expect(results.some((r) => r.payload?.content === pack.payload.content)).toBe(true);
    expect(results.some((r) => String(r.payload?.content).includes("manages"))).toBe(true);
  });
});
