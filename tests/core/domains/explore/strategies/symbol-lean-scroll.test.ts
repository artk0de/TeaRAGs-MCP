/**
 * Lean superset scrolls (bd tea-rags-mcp-4qdj0): the symbol strategy's two
 * filter scrolls read a token SUPERSET of the answer — on a large index ~1,600
 * rows for a namespace token — and only the handful surviving the exact
 * post-filters are ever rendered. The scrolls therefore carry only the payload
 * keys the post-filters read, and the survivors are hydrated with ONE multi-id
 * point read. The answer is the one a full-payload scroll gives.
 */

import { describe, expect, it, vi } from "vitest";

import { codeRow } from "../__fixtures__/working-tree-view.js";
import type { ScrollChunk } from "../../../../../src/core/domains/explore/chunk-grouping/types.js";
import { SymbolSearchStrategy } from "../../../../../src/core/domains/explore/strategies/symbol.js";
import { SymbolBatchDrill } from "../../../../../src/core/domains/explore/symbol-batch.js";

const LEDGER = "app/tax/ledger.rb";
const CLIENT = "app/tax/ledger/client.rb";

const ruby = (
  id: string,
  symbolId: string,
  parentSymbolId: string | undefined,
  relativePath: string,
  chunkType = "function",
) =>
  codeRow(id, {
    symbolId,
    name: symbolId.split(/[#.]|::/).pop(),
    ...(parentSymbolId ? { parentSymbolId } : {}),
    relativePath,
    language: "ruby",
    chunkType,
    content: `${symbolId} body`,
    git: { file: { commitCount: 3 } },
  });

const INDEX: ScrollChunk[] = [
  ruby("l0", "Tax::Ledger", undefined, LEDGER, "class"),
  ruby("l1", "Tax::Ledger#post", "Tax::Ledger", LEDGER),
  ruby("l2", "Tax::Ledger#postal_code", "Tax::Ledger", LEDGER),
  ruby("c0", "Tax::Ledger::Client", undefined, CLIENT, "class"),
  ruby("c1", "Tax::Ledger::Client#connect", "Tax::Ledger::Client", CLIENT),
  ruby("c2", "Tax::Ledger::Client#connection_pool", "Tax::Ledger::Client", CLIENT),
  ruby("o1", "Billing::Invoice#post", "Billing::Invoice", "app/billing/invoice.rb"),
];

/** Whether a stored text-indexed value carries the token, as Qdrant's word tokenizer approximates. */
const carries = (stored: unknown, token: unknown) =>
  typeof stored === "string" && stored.toLowerCase().includes(String(token).toLowerCase());

/**
 * A Qdrant reader over `rows`. `honoursInclude` → a scroll's `payloadInclude`
 * narrows the payload as Qdrant does; otherwise every scroll answers full rows.
 * `absent` ids are gone by the time the hydrate reads them.
 */
function qdrantOver(rows: ScrollChunk[], honoursInclude: boolean, absent: ReadonlySet<string> = new Set()) {
  const scrollFiltered = vi.fn(
    async (
      _c: string,
      filter: { must?: { key: string; match: Record<string, unknown> }[] },
      limit: number,
      _page?: number,
      include?: string[],
    ) =>
      rows
        .filter((row) =>
          (filter.must ?? []).every(({ key, match }) =>
            "text" in match ? carries(row.payload[key], match.text) : row.payload[key] === match.value,
          ),
        )
        .slice(0, limit)
        .map((row) =>
          honoursInclude && include
            ? {
                id: row.id,
                payload: Object.fromEntries(include.flatMap((k) => (k in row.payload ? [[k, row.payload[k]]] : []))),
              }
            : structuredClone(row),
        ),
  );
  const getPoints = vi.fn(async (_c: string, ids: readonly (string | number)[]) =>
    ids.flatMap((id) => {
      const row = rows.find((r) => r.id === id);
      return row && !absent.has(String(id)) ? [structuredClone(row)] : [];
    }),
  );
  return { scrollFiltered, getPoints, getPoint: vi.fn(async () => null) };
}

const reranker = { rerank: vi.fn((r: unknown[]) => r) } as never;
const registry = { buildMergedFilter: vi.fn().mockReturnValue(undefined) } as never;
const strategyOver = (qdrant: ReturnType<typeof qdrantOver>, symbol: string) =>
  new SymbolSearchStrategy(qdrant as never, reranker, [], [], registry, { symbol });
const ctx = { collectionName: "c", limit: 50 };

/** The symbolId / parentSymbolId filter scrolls — the pack-member scroll filters `memberSymbolIds`. */
const symbolFilterScrolls = (qdrant: ReturnType<typeof qdrantOver>) =>
  qdrant.scrollFiltered.mock.calls.filter(([, filter]) =>
    (filter.must ?? []).some(({ key }) => key === "symbolId" || key === "parentSymbolId"),
  );

describe("SymbolSearchStrategy — lean superset scrolls", () => {
  it("scrolls only the payload keys the post-filters read", async () => {
    const qdrant = qdrantOver(INDEX, true);

    await strategyOver(qdrant, "Tax::Ledger#post").execute(ctx);

    const scrolls = symbolFilterScrolls(qdrant);
    expect(scrolls.length).toBeGreaterThan(0);
    for (const [, , , , include] of scrolls) {
      expect(include).toEqual(
        expect.arrayContaining(["symbolId", "parentSymbolId", "relativePath", "language", "parentType"]),
      );
      expect(include).not.toContain("content");
    }
  });

  it("hydrates exactly the rows surviving the post-filters, in one point read", async () => {
    const qdrant = qdrantOver(INDEX, true);

    const results = await strategyOver(qdrant, "Tax::Ledger#post").execute(ctx);

    expect(qdrant.getPoints).toHaveBeenCalledTimes(1);
    expect(qdrant.getPoints.mock.calls[0][1]).toEqual(["l1"]);
    expect(results.map((r) => r.payload?.content)).toEqual(["Tax::Ledger#post body"]);
  });

  it("answers a qualified class with the outline the full-payload scroll renders", async () => {
    const lean = await strategyOver(qdrantOver(INDEX, true), "Tax::Ledger::Client").execute(ctx);
    const full = await strategyOver(qdrantOver(INDEX, false), "Tax::Ledger::Client").execute(ctx);

    expect(lean).toEqual(full);
    expect(lean.length).toBeGreaterThan(0);
  });

  it("answers a bare name as the full-payload scroll does", async () => {
    const lean = await strategyOver(qdrantOver(INDEX, true), "post").execute(ctx);
    const full = await strategyOver(qdrantOver(INDEX, false), "post").execute(ctx);

    expect(lean).toEqual(full);
    expect(lean.length).toBe(2);
  });

  it("treats a survivor deleted before the hydrate as absent", async () => {
    const qdrant = qdrantOver(INDEX, true, new Set(["l1"]));

    const results = await strategyOver(qdrant, "Tax::Ledger#post").execute(ctx);

    expect(results.map((r) => r.id)).not.toContain("l1");
  });

  it("answers a find_symbol batch — hits, outlines and namespace-superset misses — as full-payload scrolls do", async () => {
    const addresses = ["Tax::Ledger", "Ledger#post", "Ledger::Client#nope", "post", "Nope::Thing#x", "connect"];
    const batchOver = async (qdrant: ReturnType<typeof qdrantOver>) =>
      new SymbolBatchDrill((symbol) => strategyOver(qdrant, symbol)).execute(addresses, ctx);

    const lean = await batchOver(qdrantOver(INDEX, true));
    const full = await batchOver(qdrantOver(INDEX, false));

    expect(lean).toEqual(full);
    expect(lean.missing.find((m) => m.request === "Ledger::Client#nope")?.message).toContain(
      "Tax::Ledger::Client has no #nope",
    );
  });
});
