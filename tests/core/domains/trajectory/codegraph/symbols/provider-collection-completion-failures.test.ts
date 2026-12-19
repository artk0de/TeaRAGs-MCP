/**
 * A swallowed completion-hook failure is handed to the coordinator (bd
 * tea-rags-mcp-n6n3c).
 *
 * Hooks stay best-effort — `completeCollection` still resolves — but a hook
 * that threw must not read as success: the provider keeps each failure, named
 * by the hook itself, for the collection it completed, and hands it over once.
 *
 * Invariants under test:
 *   - a throwing hook is reported as `<hook.name>: <message>`, and the hooks
 *     after it still run;
 *   - a succeeding hook reports nothing;
 *   - the report is per collection and cleared by the read.
 */

import { describe, expect, it, vi } from "vitest";

import { buildTestCodegraphDeps } from "../__helpers__/language-factory.js";
import type { CodegraphCollectionCompletionHook } from "../../../../../../src/core/contracts/types/codegraph-collection-completion.js";
import { collectSymbols } from "../../../../../../src/core/domains/language/kernel/collect-symbols.js";
import { DefaultSymbolIdComposer } from "../../../../../../src/core/domains/language/kernel/symbol-id.js";
import { TSCallResolver } from "../../../../../../src/core/domains/language/typescript/resolver/ts-resolver.js";
import { CodegraphEnrichmentProvider } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/provider.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

function stubGraphDb(): Record<string, unknown> {
  return {
    getFanInP95: async () => 0,
    getFileMetricsBulk: async () => new Map(),
    recordRunStats: async () => undefined,
    hasStaleDerivedTables: async () => false,
    computeAndPersistCyclesAndSignals: async () => undefined,
  };
}

function makeProvider(hooks: CodegraphCollectionCompletionHook[]) {
  return new CodegraphEnrichmentProvider({
    graphDb: stubGraphDb() as never,
    symbolTable: new InMemoryGlobalSymbolTable(),
    ...buildTestCodegraphDeps(new Map([["typescript", new TSCallResolver({ baseUrl: ".", paths: {} })]])),
    composer: new DefaultSymbolIdComposer(),
    collectSymbols,
    collectionCompletionHooks: hooks,
  });
}

function hook(name: string, error?: string): CodegraphCollectionCompletionHook & { runs: number } {
  const state = {
    name,
    runs: 0,
    onCollectionComplete: async () => {
      state.runs += 1;
      if (error !== undefined) throw new Error(error);
    },
  };
  return state;
}

describe("CodegraphEnrichmentProvider — completion-hook failures (bd tea-rags-mcp-n6n3c)", () => {
  it("reports a throwing hook by its own name and message, and still runs the next hook", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const failing = hook("doc-references", "FATAL Error: database has been invalidated");
    const after = hook("temporal-cochange");
    const provider = makeProvider([failing, after]);

    try {
      await provider.completeCollection("/repo", { collectionName: "code_x_v1" as never });
    } finally {
      stderr.mockRestore();
    }

    expect(after.runs).toBe(1);
    expect(provider.takeCollectionCompletionFailures("code_x_v1" as never)).toEqual([
      "doc-references: FATAL Error: database has been invalidated",
    ]);
  });

  it("reports nothing when every hook succeeds", async () => {
    const provider = makeProvider([hook("doc-references"), hook("temporal-cochange")]);

    await provider.completeCollection("/repo", { collectionName: "code_x_v1" as never });

    expect(provider.takeCollectionCompletionFailures("code_x_v1" as never)).toEqual([]);
  });

  it("keeps the report per collection and clears it on read", async () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const provider = makeProvider([hook("doc-references", "boom")]);

    try {
      await provider.completeCollection("/repo", { collectionName: "code_x_v1" as never });
    } finally {
      stderr.mockRestore();
    }

    expect(provider.takeCollectionCompletionFailures("code_y_v1" as never)).toEqual([]);
    expect(provider.takeCollectionCompletionFailures("code_x_v1" as never)).toEqual(["doc-references: boom"]);
    expect(provider.takeCollectionCompletionFailures("code_x_v1" as never)).toEqual([]);
  });
});
