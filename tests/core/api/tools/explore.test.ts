import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { App, SchemaBuilder } from "../../../../src/core/api/index.js";
import type { ExploreResponse } from "../../../../src/core/api/public/dto/explore.js";
import { projectSearchResultPayloads } from "../../../../src/core/api/public/dto/payload-projection.js";
import { registerSearchTools } from "../../../../src/core/api/tools/explore.js";
import type { McpToolResult } from "../../../../src/core/api/tools/format.js";
import { FindSymbolOutputSchema } from "../../../../src/core/api/tools/output-schemas.js";
import {
  enforceResponseBudget,
  type ResponseRowsPolicy,
  type ResponseTruncation,
} from "../../../../src/core/api/tools/response-budget.js";
import { TYPED_FILTER_PARAM_NAMES } from "../../../../src/core/api/tools/schemas.js";
import { recordsOf } from "../../../helpers/column-table.js";

type CapturedTool = {
  name: string;
  config: {
    title?: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
    outputSchema?: unknown;
    annotations?: Record<string, unknown>;
    _meta?: Record<string, unknown>;
  };
  handler: (args: Record<string, unknown>, extra: unknown) => Promise<unknown>;
};

function makeHarness(appOverrides: Record<string, unknown> = {}) {
  const captured: CapturedTool[] = [];
  const register = vi.fn((_server, name, config, handler) => {
    captured.push({ name, config, handler });
  });

  const emptyResponse: ExploreResponse = { results: [] };
  const app = {
    semanticSearch: vi.fn().mockResolvedValue(emptyResponse),
    hybridSearch: vi.fn().mockResolvedValue(emptyResponse),
    rankChunks: vi.fn().mockResolvedValue(emptyResponse),
    findSimilar: vi.fn().mockResolvedValue(emptyResponse),
    findSymbol: vi.fn().mockResolvedValue(emptyResponse),
    ...appOverrides,
  } as unknown as App;

  const schemaBuilder = {
    buildRerankSchema: vi.fn(() => z.any()),
    customWeightSignals: () => ["similarity"],
    buildFilterSchema: vi.fn(() => z.any()),
    filterParamNames: vi.fn(() => [...TYPED_FILTER_PARAM_NAMES]),
  } as unknown as SchemaBuilder;

  const server = {} as Parameters<typeof registerSearchTools>[0];

  registerSearchTools(server, { app, schemaBuilder, register });

  return { captured, app, register };
}

describe("registerSearchTools", () => {
  it.each([
    ["semantic_search", "semanticSearch"],
    ["hybrid_search", "hybridSearch"],
  ] as const)("%s exposes and forwards distinctFiles without changing the chunk level", async (toolName, appMethod) => {
    const { captured, app } = makeHarness();
    const tool = captured.find((entry) => entry.name === toolName)!;
    const input = z.object(tool.config.inputSchema as z.ZodRawShape).parse({
      path: "/x",
      query: "matching behavior",
      distinctFiles: true,
      level: "chunk",
      metaOnly: true,
    });
    expect(input).toHaveProperty("distinctFiles", true);
    await tool.handler(input, {});
    expect(app[appMethod]).toHaveBeenCalledWith(
      expect.objectContaining({ distinctFiles: true, level: "chunk", metaOnly: true }),
    );
  });

  it.each([
    ["semantic_search", "semanticSearch", { query: "sameName" }],
    ["hybrid_search", "hybridSearch", { query: "sameName" }],
    ["rank_chunks", "rankChunks", { rerank: "hotspots" }],
    ["find_similar", "findSimilar", { positiveCode: ["function sameName() { return 1; }"] }],
    ["find_symbol", "findSymbol", { symbol: "sameName" }],
  ] as const)("%s serializes real source paths when fields excludes them", async (toolName, appMethod, input) => {
    const rows = [
      {
        id: "opaque-a",
        score: 1,
        payload: { relativePath: "src/a.ts", symbolId: "sameName", content: "return 1;", language: "typescript" },
      },
      {
        id: "opaque-b",
        score: 0.9,
        payload: { relativePath: "src/b.ts", symbolId: "sameName", content: "return 2;", language: "typescript" },
      },
    ];
    const { captured } = makeHarness({
      [appMethod]: vi.fn(async (request: { fields?: string[] }) => projectSearchResultPayloads(rows, request.fields)),
    });
    const tool = captured.find((entry) => entry.name === toolName)!;
    const result = (await tool.handler({ path: "/x", ...input, fields: ["symbolId", "content"] }, {})) as McpToolResult;
    const projected = recordsOf((result.structuredContent as { results: Parameters<typeof recordsOf>[0] }).results);

    expect(projected.map((row) => (row.payload as Record<string, unknown>).relativePath)).toEqual([
      "src/a.ts",
      "src/b.ts",
    ]);
    expect(projected.every((row) => !("language" in (row.payload as Record<string, unknown>)))).toBe(true);
    expect(projected.map((row) => (row.payload as Record<string, unknown>).content)).toEqual([
      "return 1;",
      "return 2;",
    ]);
  });

  it("registers exactly the five search tools in order", () => {
    const { captured } = makeHarness();
    expect(captured.map((t) => t.name)).toEqual([
      "semantic_search",
      "hybrid_search",
      "rank_chunks",
      "find_similar",
      "find_symbol",
    ]);
  });

  it("each tool has a non-empty title, description, inputSchema, outputSchema and readOnlyHint", () => {
    const { captured } = makeHarness();
    for (const tool of captured) {
      expect(tool.config.title).toBeTruthy();
      expect(typeof tool.config.description).toBe("string");
      expect((tool.config.description as string).length).toBeGreaterThan(20);
      expect(tool.config.inputSchema).toBeTruthy();
      expect(tool.config.outputSchema).toBeTruthy();
      expect(tool.config.annotations).toMatchObject({ readOnlyHint: true });
    }
  });

  it("titles match expected values", () => {
    const { captured } = makeHarness();
    const byName = new Map(captured.map((t) => [t.name, t.config.title]));
    expect(byName.get("semantic_search")).toBe("Semantic Search");
    expect(byName.get("hybrid_search")).toBe("Hybrid Search");
    expect(byName.get("rank_chunks")).toBe("Rank Chunks");
    expect(byName.get("find_similar")).toBe("Find Similar");
    expect(byName.get("find_symbol")).toBe("Find Symbol");
  });

  it.each([
    ["semantic_search", "semanticSearch"],
    ["hybrid_search", "hybridSearch"],
    ["rank_chunks", "rankChunks"],
    ["find_similar", "findSimilar"],
    ["find_symbol", "findSymbol"],
  ] as const)("%s handler delegates to app.%s", async (toolName, appMethod) => {
    const { captured, app } = makeHarness();
    const tool = captured.find((t) => t.name === toolName);
    expect(tool).toBeDefined();

    await tool!.handler({ path: "/x", query: "q", rerank: "relevance" }, {});

    const method = (app as unknown as Record<string, ReturnType<typeof vi.fn>>)[appMethod];
    expect(method).toHaveBeenCalledTimes(1);
    const call = method.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call.path).toBe("/x");
    expect(call.query).toBe("q");
    expect(call.rerank).toBe("relevance");
  });

  it("passes the confidence envelope field through to structuredContent", async () => {
    const { captured } = makeHarness({
      semanticSearch: vi.fn().mockResolvedValue({
        results: [],
        confidence: { value: 0.23, label: "low" },
      }),
    });
    const tool = captured.find((t) => t.name === "semantic_search");

    const result = (await tool!.handler({ path: "/x", query: "q" }, {})) as {
      structuredContent: { confidence?: { value: number; label: string } };
    };

    expect(result.structuredContent.confidence).toEqual({ value: 0.23, label: "low" });
  });

  it("passes find_symbol's folded table state through to structuredContent (nplgm)", async () => {
    const table = {
      table: "orders",
      columns: [{ name: "id", type: "primary_key", origin: "migration:db/migrate/1_orders.rb:create_table:1" }],
      indexes: [],
      foreignKeys: [],
      unfolded: [],
      provenance: ["migration:db/migrate/1_orders.rb:create_table:1"],
    };
    const { captured } = makeHarness({ findSymbol: vi.fn().mockResolvedValue({ results: [], table }) });
    const tool = captured.find((t) => t.name === "find_symbol");

    const result = (await tool!.handler({ path: "/x", symbol: "table:orders" }, {})) as {
      structuredContent: { table?: unknown };
    };

    expect(result.structuredContent.table).toEqual(table);
  });

  // bd tea-rags-mcp-d0z7b.6: the answer-level contains summary must reach the answer.
  it("passes find_symbol's contains summary through to structuredContent and the output schema", async () => {
    const contains = {
      totalHits: 5,
      totalMembers: 2,
      truncated: true,
      uncovered: [{ relativePath: "src/a.ts", lines: [21, 22] }],
    };
    const { captured } = makeHarness({ findSymbol: vi.fn().mockResolvedValue({ results: [], contains }) });
    const tool = captured.find((t) => t.name === "find_symbol");

    const result = (await tool!.handler({ path: "/x", contains: ["needle"] }, {})) as {
      structuredContent: Record<string, unknown>;
    };

    expect(result.structuredContent.contains).toEqual(contains);
    expect(z.object(FindSymbolOutputSchema).safeParse(result.structuredContent).success).toBe(true);
  });

  it("omits confidence from structuredContent when the operation does not report it", async () => {
    const { captured } = makeHarness();
    const tool = captured.find((t) => t.name === "rank_chunks");

    const result = (await tool!.handler({ path: "/x", rerank: "techDebt" }, {})) as {
      structuredContent: Record<string, unknown>;
    };

    expect("confidence" in result.structuredContent).toBe(false);
  });

  it("handler returns structuredContent shape with results", async () => {
    const { captured } = makeHarness();
    const tool = captured[0];
    if (!tool) throw new Error("expected at least one registered tool");
    const result = (await tool.handler({ path: "/x", query: "q" }, {})) as {
      structuredContent: { results: unknown };
      content: unknown[];
    };
    expect(result.structuredContent).toBeDefined();
    expect(result.structuredContent.results).toEqual([]);
    expect(result.content).toEqual([]);
  });

  it("emits a single result as a one-record list, not a one-row table", async () => {
    const record = { id: "a", score: 0.9, payload: { relativePath: "src/a.ts", git: { file: { ageDays: 3 } } } };
    const { captured } = makeHarness({ findSymbol: vi.fn().mockResolvedValue({ results: [record] }) });
    const tool = captured.find((t) => t.name === "find_symbol");

    const result = (await tool!.handler({ path: "/x", symbol: "A" }, {})) as {
      structuredContent: { results: unknown };
    };

    expect(result.structuredContent.results).toEqual([record]);
  });

  it("emits results as a column table, one row per result, envelope fields beside it", async () => {
    // A changed tree the overlay could not fully serve keeps its lag fields (q1g6s.15).
    const workingTree = { tree: "/x", changedFiles: 1, deletedFiles: 0, floors: [], pendingFiles: 1 };
    const { captured } = makeHarness({
      hybridSearch: vi.fn().mockResolvedValue({
        results: [
          { id: "a", score: 0.9, payload: { relativePath: "src/a.ts", symbolId: "A#run" } },
          { id: "b", score: 0.4, payload: { relativePath: "src/b.ts" } },
        ],
        driftWarning: "stale",
        workingTree,
      }),
    });
    const tool = captured.find((t) => t.name === "hybrid_search");

    const result = (await tool!.handler({ path: "/x", query: "q" }, {})) as {
      structuredContent: { results: unknown; driftWarning?: string; workingTree?: unknown };
    };

    // PIN-UPDATED q1g6s.16: a search tool's default row carries no point id / score columns.
    expect(result.structuredContent.results).toEqual({
      columns: ["payload.relativePath", "payload.symbolId"],
      rows: [
        ["src/a.ts", "A#run"],
        ["src/b.ts", null],
      ],
    });
    // PIN-UPDATED 68jud: drift is reported by get_index_status / index_codebase / prime only.
    expect(result.structuredContent).not.toHaveProperty("driftWarning");
    expect(result.structuredContent.workingTree).toEqual({ tree: "/x", changedFiles: 1, pendingFiles: 1 });
  });

  // icujw: a clean marker carries no signal for a caller that addressed both the
  // index (project) and the tree (path) and got that tree back.
  describe("workingTree — the clean marker is dropped only when it says nothing", () => {
    const clean = { tree: "/x", project: "p", changedFiles: 0, deletedFiles: 0, floors: [] };
    const answer = async (args: Record<string, unknown>, workingTree: Record<string, unknown> = clean) => {
      const { captured } = makeHarness({ hybridSearch: vi.fn().mockResolvedValue({ results: [], workingTree }) });
      const tool = captured.find((t) => t.name === "hybrid_search");
      return ((await tool!.handler({ query: "q", ...args }, {})) as { structuredContent: Record<string, unknown> })
        .structuredContent;
    };

    it("project + path naming the answering tree → no workingTree", async () => {
      expect(await answer({ project: "p", path: "/x" })).not.toHaveProperty("workingTree");
    });

    it("path alone → kept: workingTree.project is how the caller learns the alias", async () => {
      expect((await answer({ path: "/x" })).workingTree).toEqual({ tree: "/x", project: "p" });
    });

    it("project alone → kept: workingTree.tree tells the caller which checkout answered", async () => {
      expect((await answer({ project: "p" })).workingTree).toEqual({ tree: "/x", project: "p" });
    });

    it("tree ≠ requested path → kept", async () => {
      expect((await answer({ project: "p", path: "/y" })).workingTree).toEqual({ tree: "/x", project: "p" });
    });

    it("a qualifier (pendingFiles) → kept with its counts", async () => {
      const lagging = { ...clean, changedFiles: 2, pendingFiles: 1 };
      expect((await answer({ project: "p", path: "/x" }, lagging)).workingTree).toEqual({
        tree: "/x",
        project: "p",
        changedFiles: 2,
        pendingFiles: 1,
      });
    });
  });
});

describe("registerSearchTools — default rows drop id and score (q1g6s.16)", () => {
  const rows = [
    { id: "a", score: 0.9, payload: { relativePath: "src/a.ts", symbolId: "A#run" } },
    { id: "b", score: 0.4, payload: { relativePath: "src/b.ts", symbolId: "B#run" } },
  ];
  const respond = () => vi.fn().mockResolvedValue({ results: rows });
  const columnsOf = async (toolName: string, args: Record<string, unknown>) => {
    const { captured } = makeHarness({
      semanticSearch: respond(),
      hybridSearch: respond(),
      rankChunks: respond(),
      findSimilar: respond(),
      findSymbol: respond(),
    });
    const tool = captured.find((t) => t.name === toolName);
    const result = (await tool!.handler({ path: "/x", ...args }, {})) as {
      structuredContent: { results: { columns: string[] } };
    };
    return result.structuredContent.results.columns;
  };

  for (const name of ["semantic_search", "hybrid_search", "rank_chunks", "find_similar"]) {
    it(`${name}: no fields → no id / score column`, async () => {
      const columns = await columnsOf(name, { query: "q" });

      expect(columns).not.toContain("id");
      expect(columns).not.toContain("score");
    });

    it(`${name}: explicit fields → id / score stay as before`, async () => {
      const columns = await columnsOf(name, { query: "q", fields: ["relativePath"] });

      expect(columns.slice(0, 2)).toEqual(["id", "score"]);
    });
  }

  // PIN-UPDATED d0z7b.2: a find_symbol row with a symbolId drops its point id; a score other than 1 stays.
  it("find_symbol drops id on rows with a symbolId, keeps a score other than 1", async () => {
    const columns = await columnsOf("find_symbol", { symbol: "run" });

    expect(columns).not.toContain("id");
    expect(columns[0]).toBe("score");
  });
});

// bd tea-rags-mcp-d0z7b.2: a find_symbol row repeats its address up to three
// times (point id, payload.request, payload.symbolId / relativePath) and the
// lookup score is always 1. The row keeps one locator.
describe("registerSearchTools — find_symbol rows drop redundant locators (d0z7b.2)", () => {
  const recordsFor = async (rows: unknown[], args: Record<string, unknown>) => {
    const { captured } = makeHarness({ findSymbol: vi.fn().mockResolvedValue({ results: rows }) });
    const tool = captured.find((t) => t.name === "find_symbol")!;
    const result = (await tool.handler({ path: "/x", ...args }, {})) as {
      structuredContent: { results: Parameters<typeof recordsOf>[0] };
    };
    return recordsOf(result.structuredContent.results);
  };

  it("drops id on a row with a symbolId and score 1 on every row; a row without symbolId keeps its id", async () => {
    const records = await recordsFor(
      [
        { id: "p1", score: 1, payload: { relativePath: "src/a.ts", symbolId: "A#run", content: "body" } },
        { id: "p2", score: 1, payload: { relativePath: "README.md", content: "doc" } },
      ],
      { symbol: "run" },
    );

    expect(records[0]).not.toHaveProperty("id");
    expect(records[0]).not.toHaveProperty("score");
    expect(records[1]).toMatchObject({ id: "p2" });
    expect(records[1]).not.toHaveProperty("score");
  });

  it("relativePath mode: a file outline row without symbolId keeps its id", async () => {
    const [record] = await recordsFor(
      [{ id: "f1", score: 1, payload: { relativePath: "src/a.ts", content: "src/a.ts\n  A" } }],
      { relativePath: "src/a.ts" },
    );

    expect(record).toMatchObject({ id: "f1", payload: { relativePath: "src/a.ts" } });
  });

  it("symbols batch: request equal to symbolId, or to relativePath on a row without symbolId, is absent", async () => {
    const records = await recordsFor(
      [
        { id: "p1", score: 1, payload: { request: "A#run", relativePath: "src/a.ts", symbolId: "A#run" } },
        { id: "p2", score: 1, payload: { request: "src/b.ts", relativePath: "src/b.ts", content: "src/b.ts\n  B" } },
      ],
      { symbols: ["A#run", "src/b.ts"] },
    );

    expect(records[0].payload).not.toHaveProperty("request");
    expect(records[1].payload).not.toHaveProperty("request");
  });

  it("symbols batch: request stays for a partial name, a resolvedAs swap, and a path on a symbol row", async () => {
    const records = await recordsFor(
      [
        { id: "p1", score: 1, payload: { request: "Reranker", relativePath: "src/r.ts", symbolId: "core::Reranker" } },
        {
          id: "p2",
          score: 1,
          payload: { request: "A.run", resolvedAs: "A#run", relativePath: "src/a.ts", symbolId: "A#run" },
        },
        { id: "p3", score: 1, payload: { request: "src/c.ts", relativePath: "src/c.ts", symbolId: "C" } },
      ],
      { symbols: ["Reranker", "A.run", "src/c.ts"] },
    );

    expect(records.map((r) => (r.payload as Record<string, unknown>).request)).toEqual([
      "Reranker",
      "A.run",
      "src/c.ts",
    ]);
  });

  it("symbols batch: sameChunkAs still names a row of the answer by its symbolId or path", async () => {
    const records = await recordsFor(
      [
        {
          id: "h",
          score: 1,
          payload: { request: "Svc", relativePath: "src/svc.ts", symbolId: "Svc", content: "class Svc" },
        },
        {
          id: "h",
          score: 1,
          payload: { request: "Svc::LIMIT", sameChunkAs: "Svc", relativePath: "src/svc.ts", symbolId: "Svc::LIMIT" },
        },
      ],
      { symbols: ["Svc", "Svc::LIMIT"] },
    );
    const carrier = (records[1].payload as Record<string, unknown>).sameChunkAs;
    const addresses = records.map((r) => {
      const payload = r.payload as Record<string, unknown>;
      return payload.request ?? payload.symbolId ?? payload.relativePath;
    });

    expect(addresses).toContain(carrier);
    expect(records[0].payload).not.toHaveProperty("request");
  });

  it("search tools keep the point id on rows with a symbolId when fields is passed", async () => {
    const rows = [
      { id: "s1", score: 1, payload: { relativePath: "src/a.ts", symbolId: "A#run" } },
      { id: "s2", score: 0.5, payload: { relativePath: "src/b.ts", symbolId: "B#run" } },
    ];
    const { captured } = makeHarness({ hybridSearch: vi.fn().mockResolvedValue({ results: rows }) });
    const tool = captured.find((t) => t.name === "hybrid_search")!;
    const result = (await tool.handler({ path: "/x", query: "q", fields: ["relativePath"] }, {})) as {
      structuredContent: { results: Parameters<typeof recordsOf>[0] };
    };

    expect(recordsOf(result.structuredContent.results).map((r) => [r.id, r.score])).toEqual([
      ["s1", 1],
      ["s2", 0.5],
    ]);
  });
});

// bd tea-rags-mcp-a43tr — find_symbol's optional codegraph hop was skipped
// (codegraph unavailable from this process). The notice rides the response
// next to driftWarning so the agent learns why a collapsed symbol is missing
// and how to repair it, instead of the whole call failing.
describe("registerSearchTools — codegraphWarning", () => {
  const warning =
    "find_symbol: codegraph fallback for collapsed symbols skipped [INFRA_CODEGRAPH_DAEMON_STALE_BUILD] — /mcp reconnect";

  it("find_symbol passes codegraphWarning through to structuredContent", async () => {
    const { captured } = makeHarness({
      findSymbol: vi.fn().mockResolvedValue({ results: [], codegraphWarning: warning }),
    });
    const tool = captured.find((t) => t.name === "find_symbol");

    const result = (await tool!.handler({ path: "/x", symbol: "Foo#bar" }, {})) as {
      structuredContent: { codegraphWarning?: string };
    };

    expect(result.structuredContent.codegraphWarning).toBe(warning);
  });

  it("omits codegraphWarning from structuredContent when the operation does not report it", async () => {
    const { captured } = makeHarness();
    const tool = captured.find((t) => t.name === "find_symbol");

    const result = (await tool!.handler({ path: "/x", symbol: "Foo#bar" }, {})) as {
      structuredContent: Record<string, unknown>;
    };

    expect("codegraphWarning" in result.structuredContent).toBe(false);
  });
});

// bd tea-rags-mcp-0qfpi — a rerank preset's DEFAULT filter narrowed the set and
// the caller never wrote it. The notice rides the response next to driftWarning
// so an empty or thin answer is attributable without reading preset source.
describe("registerSearchTools — presetFilterNotice", () => {
  const notice = { preset: "techDebt", by: "production (isTest)", clearWith: "filter: {}" };

  it.each(["semantic_search", "hybrid_search", "rank_chunks", "find_similar"] as const)(
    "%s passes presetFilterNotice through to structuredContent",
    async (toolName) => {
      const appMethod = {
        semantic_search: "semanticSearch",
        hybrid_search: "hybridSearch",
        rank_chunks: "rankChunks",
        find_similar: "findSimilar",
      }[toolName];
      const { captured } = makeHarness({
        [appMethod]: vi.fn().mockResolvedValue({ results: [], presetFilterNotice: notice }),
      });
      const tool = captured.find((t) => t.name === toolName);

      const result = (await tool!.handler({ path: "/x", query: "q", rerank: "techDebt" }, {})) as {
        structuredContent: { presetFilterNotice?: typeof notice };
      };

      expect(result.structuredContent.presetFilterNotice).toEqual(notice);
    },
  );

  it("omits presetFilterNotice when the caller's own filter is what applied", async () => {
    const { captured } = makeHarness();
    const tool = captured.find((t) => t.name === "semantic_search");

    const result = (await tool!.handler({ path: "/x", query: "q", filter: {} }, {})) as {
      structuredContent: Record<string, unknown>;
    };

    expect("presetFilterNotice" in result.structuredContent).toBe(false);
  });

  it("declares presetFilterNotice on the shared search output schema", () => {
    const { captured } = makeHarness();
    for (const tool of captured) {
      expect(tool.config.outputSchema).toHaveProperty("presetFilterNotice");
    }
  });
});

// bd tea-rags-mcp-l2lix — `fields` is a payload allow-list applied server-side.
// It belongs on every tool that returns payload-bearing results, not on one of
// them, and a path that matched nothing is reported rather than silently
// producing empty payloads.
describe("registerSearchTools — fields projection", () => {
  const churnPath = "git.file.commitCount";

  it("every search tool accepts a fields param", () => {
    const { captured } = makeHarness();
    for (const tool of captured) {
      expect(tool.config.inputSchema).toHaveProperty("fields");
    }
  });

  it("forwards fields to the App method verbatim", async () => {
    const { captured, app } = makeHarness();
    const tool = captured.find((t) => t.name === "semantic_search");

    await tool!.handler({ path: "/x", query: "q", fields: [churnPath] }, {});

    const call = (app.semanticSearch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    expect(call.fields).toEqual([churnPath]);
  });

  it("passes fieldsWarning through to structuredContent", async () => {
    const warning = `fields: no result carried "chunk.commitCount" — did you mean ${churnPath}?`;
    const { captured } = makeHarness({
      hybridSearch: vi.fn().mockResolvedValue({ results: [], fieldsWarning: warning }),
    });
    const tool = captured.find((t) => t.name === "hybrid_search");

    const result = (await tool!.handler({ path: "/x", query: "q", fields: ["chunk.commitCount"] }, {})) as {
      structuredContent: { fieldsWarning?: string };
    };

    expect(result.structuredContent.fieldsWarning).toBe(warning);
  });

  it("omits fieldsWarning when every requested path landed", async () => {
    const { captured } = makeHarness();
    const tool = captured.find((t) => t.name === "hybrid_search");

    const result = (await tool!.handler({ path: "/x", query: "q", fields: ["relativePath"] }, {})) as {
      structuredContent: Record<string, unknown>;
    };

    expect("fieldsWarning" in result.structuredContent).toBe(false);
  });

  it("declares fieldsWarning on the shared search output schema", () => {
    const { captured } = makeHarness();
    for (const tool of captured) {
      expect(tool.config.outputSchema).toHaveProperty("fieldsWarning");
    }
  });
});

// bd tea-rags-mcp-xi2r9.1 — every read answer says which working tree it read
// and how far that tree is from the index. The marker rides structuredContent
// next to driftWarning, on every search tool.
describe("registerSearchTools — workingTree", () => {
  const marker = {
    tree: "/repo/wt",
    indexedCommit: "a".repeat(40),
    treeCommit: "b".repeat(40),
    indexedDirty: false,
    changedFiles: 3,
    deletedFiles: 1,
    floors: [],
  };
  const appMethods = {
    semantic_search: "semanticSearch",
    hybrid_search: "hybridSearch",
    rank_chunks: "rankChunks",
    find_similar: "findSimilar",
    find_symbol: "findSymbol",
  } as const;

  it.each(Object.keys(appMethods) as (keyof typeof appMethods)[])(
    "%s passes workingTree through to structuredContent",
    async (toolName) => {
      const { captured } = makeHarness({
        [appMethods[toolName]]: vi.fn().mockResolvedValue({ results: [], workingTree: { ...marker, pendingFiles: 2 } }),
      });
      const tool = captured.find((t) => t.name === toolName);

      const result = (await tool!.handler({ path: "/x", query: "q", symbol: "s" }, {})) as {
        structuredContent: { workingTree?: unknown };
      };

      expect(result.structuredContent.workingTree).toEqual({
        tree: "/repo/wt",
        changedFiles: 3,
        deletedFiles: 1,
        pendingFiles: 2,
      });
    },
  );

  it("declares workingTree on the shared search output schema", () => {
    const { captured } = makeHarness();
    for (const tool of captured) {
      expect(tool.config.outputSchema).toHaveProperty("workingTree");
    }
  });

  // bd tea-rags-mcp-45kbu: a clean tree's marker goes out compact, and the
  // output schema the SDK validates every answer against accepts that shape.
  it.each(Object.keys(appMethods) as (keyof typeof appMethods)[])(
    "%s emits a clean marker as tree and project",
    async (toolName) => {
      const clean = { ...marker, changedFiles: 0, deletedFiles: 0, project: "proj" };
      const { captured } = makeHarness({
        [appMethods[toolName]]: vi.fn().mockResolvedValue({ results: [], workingTree: clean }),
      });
      const tool = captured.find((t) => t.name === toolName);

      const result = (await tool!.handler({ path: "/x", query: "q", symbol: "s" }, {})) as {
        structuredContent: { workingTree?: unknown };
      };

      expect(result.structuredContent.workingTree).toStrictEqual({
        tree: "/repo/wt",
        project: "proj",
      });
      expect(() => z.object(tool!.config.outputSchema as z.ZodRawShape).parse(result.structuredContent)).not.toThrow();
    },
  );
});

// bd tea-rags-mcp-45kbu: Claude Code defers MCP tool schemas behind ToolSearch;
// the two tools an agent loads first ask to load upfront.
describe("registerSearchTools — anthropic/alwaysLoad", () => {
  it("marks exactly find_symbol and hybrid_search to load upfront", () => {
    const { captured } = makeHarness();

    const upfront = captured.filter((t) => t.config._meta?.["anthropic/alwaysLoad"] === true).map((t) => t.name);

    expect(upfront.sort()).toEqual(["find_symbol", "hybrid_search"]);
  });
});

// Agent turn economy N6 (bd tea-rags-mcp-wrosj): the empty-answer reason reaches the MCP output.
describe("registerSearchTools — empty answer explanation", () => {
  it("semantic_search and hybrid_search carry empty in structuredContent", async () => {
    const empty = { reason: "filteredOut", message: "filters removed every match", suggestions: ["filter: {}"] };
    const { captured } = makeHarness({
      semanticSearch: vi.fn().mockResolvedValue({ results: [], empty }),
      hybridSearch: vi.fn().mockResolvedValue({ results: [], empty }),
    });

    for (const name of ["semantic_search", "hybrid_search"]) {
      const tool = captured.find((t) => t.name === name);
      const result = (await tool!.handler({ path: "/x", query: "q" }, {})) as {
        structuredContent: { empty?: unknown };
      };
      expect(result.structuredContent.empty).toEqual(empty);
    }
  });
});

// hybrid_search answered from BM25 alone because the embedding provider is down.
describe("registerSearchTools — denseUnavailable", () => {
  const reason = "No llama-server endpoint is reachable at http://127.0.0.1:9";

  it("hybrid_search carries denseUnavailable in structuredContent and says so in one text line", async () => {
    const { captured } = makeHarness({
      hybridSearch: vi.fn().mockResolvedValue({ results: [], denseUnavailable: { reason } }),
    });
    const tool = captured.find((t) => t.name === "hybrid_search");

    const result = (await tool!.handler({ path: "/x", query: "q" }, {})) as {
      structuredContent: { denseUnavailable?: { reason: string } };
      content: { type: string; text: string }[];
    };

    expect(result.structuredContent.denseUnavailable).toEqual({ reason });
    expect(result.content).toEqual([{ type: "text", text: `dense leg unavailable: ${reason} — ranked by BM25 only` }]);
  });

  it("omits both when the dense leg ran", async () => {
    const { captured } = makeHarness();
    const tool = captured.find((t) => t.name === "hybrid_search");

    const result = (await tool!.handler({ path: "/x", query: "q" }, {})) as {
      structuredContent: Record<string, unknown>;
      content: unknown[];
    };

    expect("denseUnavailable" in result.structuredContent).toBe(false);
    expect(result.content).toEqual([]);
  });
});

// PIN-UPDATED icujw: N5 (bd tea-rags-mcp-r4rl1) expansion hints were followed 0 times
// in 18 answers — the tool surface carries no `next` hint list.
describe("registerSearchTools — next", () => {
  it("hybrid_search never forwards a next hint list", async () => {
    const next = [{ tool: "get_callers", args: { path: "/x", relativePath: "src/a.ts" }, why: "importers" }];
    const { captured } = makeHarness({
      hybridSearch: vi.fn().mockResolvedValue({ results: [], next }),
    });
    const tool = captured.find((t) => t.name === "hybrid_search");

    const result = (await tool!.handler({ path: "/x", query: "q" }, {})) as {
      structuredContent: Record<string, unknown>;
    };

    expect(result.structuredContent).not.toHaveProperty("next");
  });
});

// q1g6s.15: a cut `symbols` batch named no continuation — the policy looked for
// a `request` column while the tabulated rows carry `payload.request`.
describe("registerSearchTools — find_symbol batch over the response budget", () => {
  it("continues with find_symbol(symbols: <the addresses whose rows were cut>), addressed to the tree", async () => {
    const row = (request: string) => ({
      id: request,
      score: 1,
      payload: { request, symbolId: request, relativePath: "src/a.ts", content: "x".repeat(400) },
    });
    const { captured } = makeHarness({
      findSymbol: vi.fn().mockResolvedValue({
        results: ["A#a", "B#b", "C#c", "D#d"].map(row),
        workingTree: { tree: "/x", project: "p" },
      }),
    });
    const tool = captured.find((t) => t.name === "find_symbol")!;
    const args = { project: "p", path: "/x", symbols: ["A#a", "B#b", "C#c", "D#d"] };
    const result = (await tool.handler(args, {})) as McpToolResult;

    const policy = (tool.config as { responseRows: ResponseRowsPolicy }).responseRows;
    const cut = enforceResponseBudget(result, "find_symbol", args, policy, 1200);
    const { truncated } = cut.structuredContent as { truncated: ResponseTruncation };

    expect(truncated.omitted).toBeGreaterThan(0);
    expect(truncated.next?.tool).toBe("find_symbol");
    expect(truncated.next?.args.symbols).toEqual(["A#a", "B#b", "C#c", "D#d"].slice(truncated.returned));
    expect(truncated.next?.args).toMatchObject({ project: "p", path: "/x" });
  });

  it("continues with each cut row's address when its request was dropped: symbolId, else relativePath (d0z7b.2)", async () => {
    const symbolRow = (symbolId: string) => ({
      id: symbolId,
      score: 1,
      payload: { request: symbolId, symbolId, relativePath: "src/a.ts", content: "x".repeat(400) },
    });
    const fileRow = (relativePath: string) => ({
      id: relativePath,
      score: 1,
      payload: { request: relativePath, relativePath, content: "y".repeat(400) },
    });
    const symbols = ["A#a", "src/b.ts", "C#c", "src/d.ts"];
    const { captured } = makeHarness({
      findSymbol: vi.fn().mockResolvedValue({
        results: [symbolRow("A#a"), fileRow("src/b.ts"), symbolRow("C#c"), fileRow("src/d.ts")],
        workingTree: { tree: "/x", project: "p" },
      }),
    });
    const tool = captured.find((t) => t.name === "find_symbol")!;
    const args = { project: "p", path: "/x", symbols };
    const result = (await tool.handler(args, {})) as McpToolResult;

    const policy = (tool.config as { responseRows: ResponseRowsPolicy }).responseRows;
    const cut = enforceResponseBudget(result, "find_symbol", args, policy, 1200);
    const { truncated } = cut.structuredContent as { truncated: ResponseTruncation };

    expect(truncated.omitted).toBeGreaterThan(0);
    expect(truncated.next?.args.symbols).toEqual(symbols.slice(truncated.returned));
  });
});

// bd tea-rags-mcp-e6es3: a row carries the import COUNT, not the import list;
// numbers go out at 2 significant digits. Presentation only — ranking untouched.
describe("registerSearchTools — compact result rows", () => {
  const imports = ["./a.js", "./b.js", "zod"];
  const rankedRows = () => [
    {
      id: "a",
      score: 0.912345,
      payload: { relativePath: "src/a.ts", imports, codegraph: { symbols: { chunk: { pageRank: 0.0000522414 } } } },
      rankingOverlay: { preset: "hotspots", file: { imports, commitCount: { value: 12, label: "high" } } },
    },
    {
      id: "b",
      score: 0.4,
      payload: { relativePath: "src/b.ts", imports: ["./c.js"], startLine: 10, endLine: 42 },
      rankingOverlay: { preset: "hotspots", file: { imports: ["./c.js"], commitCount: { value: 2, label: "low" } } },
    },
  ];
  const hybridHarness = () => {
    const harness = makeHarness({
      hybridSearch: vi.fn().mockImplementation(async () => ({ results: rankedRows() })),
    });
    return { ...harness, tool: harness.captured.find((t) => t.name === "hybrid_search")! };
  };
  type CompactRecord = {
    id: string;
    score: number;
    payload: Record<string, unknown>;
    rankingOverlay: { file: Record<string, unknown> };
  };
  const recordsFrom = async (tool: CapturedTool, args: Record<string, unknown>): Promise<CompactRecord[]> => {
    const result = (await tool.handler({ path: "/x", query: "q", ...args }, {})) as {
      structuredContent: { results: Parameters<typeof recordsOf>[0] };
    };
    return recordsOf(result.structuredContent.results) as unknown as CompactRecord[];
  };

  it("emits the payload imports and the overlay file imports as their count by default", async () => {
    const { tool } = hybridHarness();
    const [a, b] = await recordsFrom(tool, {});

    expect(a.payload.imports).toBe(3);
    expect(b.payload.imports).toBe(1);
    expect(a.rankingOverlay.file.imports).toBe(3);
  });

  it("keeps the overlay label of a labelled imports entry while its value becomes the count", async () => {
    const { captured } = makeHarness({
      findSymbol: vi.fn().mockResolvedValue({
        results: [
          { id: "a", score: 1, rankingOverlay: { preset: "x", chunk: { imports: { value: imports, label: "many" } } } },
        ],
      }),
    });
    const tool = captured.find((t) => t.name === "find_symbol")!;
    const result = (await tool.handler({ path: "/x", symbol: "A" }, {})) as {
      structuredContent: { results: { rankingOverlay: { chunk: Record<string, unknown> } }[] };
    };

    expect(result.structuredContent.results[0].rankingOverlay.chunk.imports).toEqual({ value: 3, label: "many" });
  });

  it("includeImports=true restores the import lists, and is not forwarded to the App", async () => {
    const { tool, app } = hybridHarness();
    const [a] = await recordsFrom(tool, { includeImports: true });

    expect(a.payload.imports).toEqual(imports);
    expect(a.rankingOverlay.file.imports).toEqual(imports);
    const call = (app.hybridSearch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    expect("includeImports" in call).toBe(false);
  });

  it("every payload-bearing search tool accepts includeImports", () => {
    const { captured } = makeHarness();
    for (const tool of captured) {
      expect(tool.config.inputSchema).toHaveProperty("includeImports");
    }
  });

  // PIN-UPDATED q1g6s.16: id / score ride a search row only when fields is passed (the App mock ignores it).
  it("ranks identically with and without includeImports: same order, same scores", async () => {
    const { tool } = hybridHarness();
    const lean = await recordsFrom(tool, { fields: ["relativePath"] });
    const full = await recordsFrom(tool, { fields: ["relativePath"], includeImports: true });

    expect(lean.map((r) => r.id)).toEqual(["a", "b"]);
    expect(lean.map((r) => [r.id, r.score])).toEqual(full.map((r) => [r.id, r.score]));
    expect(lean.map((r) => r.payload.imports)).not.toEqual(full.map((r) => r.payload.imports));
  });

  // PIN-UPDATED q1g6s.16: score is on the row only with fields passed.
  it("rounds non-integer numbers to 2 significant digits and passes integers through", async () => {
    const { tool } = hybridHarness();
    const [a, b] = await recordsFrom(tool, { fields: ["relativePath"] });

    expect(a.score).toBe(0.91);
    expect((a.payload.codegraph as { symbols: { chunk: { pageRank: number } } }).symbols.chunk.pageRank).toBe(0.000052);
    expect(b.score).toBe(0.4);
    expect([b.payload.startLine, b.payload.endLine]).toEqual([10, 42]);
    expect(a.rankingOverlay.file.commitCount).toEqual({ value: 12, label: "high" });
    expect(a.id).toBe("a");
  });

  it("drops a column that is null in every row, e.g. the overlay of a non-reranked call", async () => {
    const { captured } = makeHarness({
      hybridSearch: vi.fn().mockResolvedValue({
        results: [
          { id: "a", score: 0.5, payload: { relativePath: "src/a.ts" }, rankingOverlay: undefined },
          { id: "b", score: 0.25, payload: { relativePath: "src/b.ts" }, rankingOverlay: undefined },
        ],
      }),
    });
    const tool = captured.find((t) => t.name === "hybrid_search")!;
    const result = (await tool.handler({ path: "/x", query: "q" }, {})) as {
      structuredContent: { results: { columns: string[] } };
    };

    // PIN-UPDATED q1g6s.16: a default search row carries no id / score.
    expect(result.structuredContent.results.columns).toEqual(["payload.relativePath"]);
  });
});
