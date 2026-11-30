/**
 * SymbolProbeCache (bd tea-rags-mcp-4qdj0): a find_symbol batch asks the same
 * symbol search many times — a miss re-probes its container FQN, the
 * container's short name and the bare tail, and 17 copies of one address ran 17
 * identical searches. Within ONE batch each distinct search runs once and its
 * answer — rows, empty-answer explanation, codegraph warning — is replayed.
 * Nothing is shared between batches, and a caller never sees another caller's
 * edits to the shared rows.
 */

import { describe, expect, it } from "vitest";

import type { EmptyAnswerExplanation } from "../../../../src/core/contracts/types/empty-answer.js";
import type { SymbolSearchStrategy } from "../../../../src/core/domains/explore/strategies/symbol.js";
import type { ExploreContext, ExploreResult } from "../../../../src/core/domains/explore/strategies/types.js";
import { SymbolBatchDrill, SymbolProbeCache } from "../../../../src/core/domains/explore/symbol-batch.js";
import type { WorkingTreeView } from "../../../../src/core/domains/explore/working-tree/index.js";

/** A strategy factory counting real executions per symbol + read shape. */
function countingFactory(answer: (symbol: string) => ExploreResult[] = (symbol) => rowsOf(symbol)) {
  const executions: string[] = [];
  const factory = (symbol: string) =>
    ({
      async execute(ctx: ExploreContext) {
        executions.push(`${symbol}|${ctx.metaOnly ?? false}|${ctx.limit}|${ctx.offset ?? 0}`);
        await Promise.resolve();
        return answer(symbol);
      },
      emptyAnswer: { reason: "ambiguous", message: `empty ${symbol}` } as EmptyAnswerExplanation,
      codegraphWarning: `warn ${symbol}`,
    }) as unknown as SymbolSearchStrategy;
  return { factory, executions };
}

const rowsOf = (symbol: string): ExploreResult[] =>
  symbol === "Foo#bar"
    ? [{ id: "m1", score: 1, payload: { symbolId: "Foo#bar", relativePath: "src/foo.ts", content: "bar body" } }]
    : [];

const ctx: ExploreContext = { collectionName: "c", limit: 50 };

describe("SymbolProbeCache", () => {
  it("runs one search per distinct key and replays its rows, empty answer and warning", async () => {
    const { factory, executions } = countingFactory();
    const cache = new SymbolProbeCache(factory);

    const first = cache.probeFor("Foo#bar");
    const second = cache.probeFor("Foo#bar");
    const [a, b] = await Promise.all([first.execute(ctx), second.execute(ctx)]);

    expect(executions).toEqual(["Foo#bar|false|50|0"]);
    expect(b).toEqual(a);
    expect(second.codegraphWarning).toBe("warn Foo#bar");
    expect(second.emptyAnswer?.message).toBe("empty Foo#bar");
  });

  it("keys on metaOnly, limit, offset and the working-tree view", async () => {
    const { factory, executions } = countingFactory();
    const cache = new SymbolProbeCache(factory);
    const view = {} as WorkingTreeView;
    const otherView = {} as WorkingTreeView;

    for (const shape of [
      ctx,
      { ...ctx, metaOnly: true },
      { ...ctx, limit: 10 },
      { ...ctx, offset: 5 },
      { ...ctx, workingTreeView: view },
      { ...ctx, workingTreeView: otherView },
      { ...ctx, workingTreeView: view },
      { ...ctx, metaOnly: true },
    ]) {
      await cache.probeFor("Foo#bar").execute(shape);
    }

    expect(executions).toHaveLength(6);
  });

  it("hands every caller its own rows: an edit by one never reaches the next", async () => {
    const { factory } = countingFactory();
    const cache = new SymbolProbeCache(factory);

    const first = await cache.probeFor("Foo#bar").execute(ctx);
    first[0].payload!.content = "edited";
    first.push({ id: "x", score: 0 });

    const second = await cache.probeFor("Foo#bar").execute(ctx);
    expect(second).toEqual(rowsOf("Foo#bar"));
  });
});

describe("SymbolBatchDrill — batch-scoped probe cache", () => {
  it("searches a repeated address once within a batch", async () => {
    const { factory, executions } = countingFactory();
    const drill = new SymbolBatchDrill(factory);

    const answer = await drill.execute(["Foo#bar", "Foo#bar", "Foo#bar"], ctx);

    expect(answer.rows).toHaveLength(3);
    expect(executions).toEqual(["Foo#bar|false|50|0"]);
  });

  it("shares nothing between two batches", async () => {
    const { factory, executions } = countingFactory();
    const drill = new SymbolBatchDrill(factory);

    await drill.execute(["Foo#bar"], ctx);
    await drill.execute(["Foo#bar"], ctx);

    expect(executions).toEqual(["Foo#bar|false|50|0", "Foo#bar|false|50|0"]);
  });

  it("probes a missed address's container and tail once across the batch", async () => {
    const { factory, executions } = countingFactory();
    const drill = new SymbolBatchDrill(factory);

    await drill.execute(["Tax::Ledger#post", "Tax::Ledger#post", "Tax::Ledger#void"], ctx);

    expect(new Set(executions).size).toBe(executions.length);
  });
});
