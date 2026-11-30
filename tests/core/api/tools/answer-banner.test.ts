/**
 * Answer banners (bd tea-rags-mcp-nknkg.3): a one-line imperative placed BEFORE
 * the answer data moves the next call; the same text as a trailing field does
 * not. Banners fire only at three decision points, never anywhere else.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  answerBannerFor,
  BODY_SHOWN_BANNER,
  clientHidesStructuredContent,
  CONTAINS_CUT_BANNER,
  emptyGraphBanner,
  MIXED_ANSWER_BANNER,
  pendingFilesBanner,
  SEARCH_ANCHOR_BANNER,
  symbolShortName,
} from "../../../../src/core/api/tools/answer-banner.js";
import type { McpToolResult } from "../../../../src/core/api/tools/format.js";
import { createRegisterTool } from "../../../../src/core/api/tools/middleware/error-handler.js";

const structured = (structuredContent: Record<string, unknown>): McpToolResult => ({ structuredContent, content: [] });
const textJson = (answer: Record<string, unknown>): McpToolResult => ({
  content: [{ type: "text", text: JSON.stringify(answer) }],
});

const searchRows = {
  results: {
    columns: ["payload.relativePath", "payload.symbolId", "payload.startLine", "payload.endLine"],
    rows: [
      ["src/payouts/api/payouts-controller.ts", "PayoutsController#create", 20, 61],
      ["src/payouts/settlement/payout-settler.ts", "PayoutSettler#settle", 40, 96],
    ],
  },
};
const methodBody = {
  results: [
    {
      payload: {
        relativePath: "src/payouts/settlement/payout-settler.ts",
        symbolId: "PayoutSettler#settle",
        startLine: 40,
        endLine: 96,
        content: "async settle(payout: Payout): Promise<Settlement> {\n  return this.book(payout);\n}",
      },
    },
  ],
};
const classOutline = {
  results: [
    {
      payload: {
        relativePath: "src/core/api/internal/facades/explore-facade.ts",
        symbolId: "ExploreFacade",
        startLine: 74,
        endLine: 140,
        content: "ExploreFacade\n  ExploreFacade#constructor (public)\n  ExploreFacade#semanticSearch (public)",
      },
    },
  ],
};
const noEdges = {
  empty: { reason: "noEdges", message: "Checkout::Flow#step_ready? is in the codegraph with no callers." },
  callers: [],
};

// The structured channel is the default under test whatever launched the runner: a ZCode
// session stamps `ZCODE_APP_VERSION` on every child process, the test run included.
beforeEach(() => {
  vi.stubEnv("ZCODE_APP_VERSION", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("banner texts", () => {
  it("stay one line, ≤ ~200 chars, and never name a concrete row", () => {
    for (const text of [SEARCH_ANCHOR_BANNER, BODY_SHOWN_BANNER, emptyGraphBanner("get_callers", "step_ready?")]) {
      expect(text.startsWith("↳ ")).toBe(true);
      expect(text).not.toContain("\n");
      expect(text.length).toBeLessThanOrEqual(200);
    }
    expect(SEARCH_ANCHOR_BANNER).toBe(
      "↳ Choose the row answering the question. Read only missing bodies with find_symbol; reuse full bodies already held. Use graph only for missing flow/impact facts.",
    );
    expect(BODY_SHOWN_BANNER).toBe("↳ Body shown in full — answer from it; do not reopen the file.");
    expect(emptyGraphBanner("get_callers", "step_ready?")).toBe(
      '↳ Empty ≠ no callers: dynamic/DSL/job call sites are not in the graph — default code search tool "step_ready?" <src dir> (literal, -l) before concluding.',
    );
    expect(emptyGraphBanner("get_callees", "settle")).toContain("Empty ≠ no callees:");
  });

  it("the mixed-answer banner names the call shape, never a concrete id", () => {
    expect(MIXED_ANSWER_BANNER.startsWith("↳ ")).toBe(true);
    expect(MIXED_ANSWER_BANNER).not.toContain("\n");
    expect(MIXED_ANSWER_BANNER.length).toBeLessThanOrEqual(200);
    expect(MIXED_ANSWER_BANNER).toBe(
      "↳ Body rows are complete; class headers may be inlined beside method ids. Outline ids → ONE find_symbol(symbols:[needed ids]).",
    );
  });
});

describe("symbolShortName", () => {
  it.each([
    ["Class#m", "m"],
    ["Class.m", "m"],
    ["Mod::Class#m?", "m?"],
    ["Checkout::Flow#step_ready?", "step_ready?"],
    ["fn", "fn"],
  ])("%s → %s", (symbolId, expected) => {
    expect(symbolShortName(symbolId)).toBe(expected);
  });
});

describe("answerBannerFor — search answers with rows", () => {
  it.each(["semantic_search", "hybrid_search", "rank_chunks", "find_similar"])(
    "%s with symbol rows → anchor banner",
    (tool) => {
      expect(answerBannerFor(tool, { query: "settle payout" }, structured(searchRows))).toBe(SEARCH_ANCHOR_BANNER);
    },
  );

  it("a complete method body from search is already evidence, not a mandatory graph step", () => {
    expect(answerBannerFor("semantic_search", {}, structured(methodBody))).toBe(BODY_SHOWN_BANNER);
  });

  it("tabulated complete bodies from search get the body banner", () => {
    const answer = {
      results: {
        columns: ["payload.symbolId", "payload.content"],
        rows: [["retryDelay", "function retryDelay() {\n  return 250;\n}"]],
      },
    };
    expect(answerBannerFor("hybrid_search", {}, structured(answer))).toBe(BODY_SHOWN_BANNER);
  });

  it("a full file returned by search is already evidence without a symbol id", () => {
    const answer = {
      results: [{ payload: { relativePath: "src/retry.ts", kind: "file", content: "export const delay = 250;\n" } }],
    };
    expect(answerBannerFor("semantic_search", {}, structured(answer))).toBe(BODY_SHOWN_BANNER);
  });

  it("search mixing a body and metadata does not claim all bodies were read", () => {
    const answer = {
      results: [
        ...methodBody.results,
        { payload: { symbolId: "PayoutSettler#book", signature: "book(payout: Payout)" } },
      ],
    };
    expect(answerBannerFor("semantic_search", {}, structured(answer))).toBe(MIXED_ANSWER_BANNER);
  });

  it("a search container header still leaves its method bodies unread", () => {
    const answer = {
      results: [
        { payload: { symbolId: "RetryPolicy", kind: "containerHeader", content: "RetryPolicy\n  RetryPolicy#delay" } },
      ],
    };
    expect(answerBannerFor("semantic_search", {}, structured(answer))).toBe(MIXED_ANSWER_BANNER);
  });

  it("metadata asks for missing bodies and keeps graph conditional on a flow or impact gap", () => {
    const banner = answerBannerFor("semantic_search", { metaOnly: true }, structured(searchRows));
    expect(banner).toContain("missing bodies with find_symbol");
    expect(banner).toContain("graph only for missing flow/impact facts");
    expect(banner).not.toContain("→ get_callees");
  });

  it.each(["file", "containerHeader"])("a metadata %s kind without content does not claim source was read", (kind) => {
    const answer = { results: [{ payload: { symbolId: "RetryPolicy", kind } }] };
    expect(answerBannerFor("semantic_search", {}, structured(answer))).toBe(SEARCH_ANCHOR_BANNER);
  });

  it("metaOnly remains metadata guidance even if its result carries content", () => {
    expect(answerBannerFor("semantic_search", { metaOnly: true }, structured(methodBody))).toBe(SEARCH_ANCHOR_BANNER);
  });

  it("a missing file body beside a real body does not make the entire search answer complete", () => {
    const answer = { results: [...methodBody.results, { payload: { symbolId: "RetryPolicy", kind: "file" } }] };
    expect(answerBannerFor("semantic_search", {}, structured(answer))).toBe(MIXED_ANSWER_BANNER);
  });

  it("no rows, file-level rows without symbolId → no banner", () => {
    expect(answerBannerFor("semantic_search", {}, structured({ results: [] }))).toBeUndefined();
    const fileRows = { results: [{ payload: { relativePath: "a.ts" } }, { payload: { relativePath: "b.ts" } }] };
    expect(answerBannerFor("hybrid_search", {}, structured(fileRows))).toBeUndefined();
  });
});

describe("answerBannerFor — find_symbol bodies", () => {
  it("single-symbol method body → body banner", () => {
    expect(answerBannerFor("find_symbol", { symbol: "PayoutSettler#settle" }, structured(methodBody))).toBe(
      BODY_SHOWN_BANNER,
    );
  });

  it("symbols batch with bodies → body banner", () => {
    const batch = {
      results: {
        columns: ["payload.request", "payload.symbolId", "payload.relativePath", "payload.content"],
        rows: [
          ["formatMcpResponse", "formatMcpResponse", "src/a.ts", "function formatMcpResponse() {\n  return 1;\n}"],
          ["Checkout::Flow#step_ready?", "Checkout::Flow#step_ready?", "app/flow.rb", "def step_ready?\n  true\nend"],
        ],
      },
      missing: [],
    };
    expect(answerBannerFor("find_symbol", { symbols: ["formatMcpResponse", "x"] }, structured(batch))).toBe(
      BODY_SHOWN_BANNER,
    );
  });

  // bd tea-rags-mcp-d0z7b.6: a contains answer whose budget cut bodies to their
  // first line is not "shown in full" — the cut rows are named in batchNotice.
  it("contains answer with bodies cut by the budget → cut banner, not body banner", () => {
    const answer = {
      results: {
        columns: ["payload.hitLines", "payload.symbolId", "payload.content"],
        rows: [
          [[3], "alpha", "function alpha() {\n  return needle;\n}"],
          [[14], "beta", "function beta() {"],
        ],
      },
      batchNotice: "contains: past the 24000-char budget, cut to their first line: beta",
    };
    expect(answerBannerFor("find_symbol", { contains: "needle" }, structured(answer))).toBe(CONTAINS_CUT_BANNER);
  });

  it("contains answer with every body whole → body banner", () => {
    const answer = {
      results: {
        columns: ["payload.hitLines", "payload.symbolId", "payload.content"],
        rows: [
          [[3], "alpha", "function alpha() {\n  return needle;\n}"],
          [[14], "beta", "function beta() {\n  return needle;\n}"],
        ],
      },
    };
    expect(answerBannerFor("find_symbol", { contains: "needle" }, structured(answer))).toBe(BODY_SHOWN_BANNER);
  });

  // A batch mixing bodies with outlines is not "shown in full": the banner said
  // so for 2 bodies among 11 rows and the agent reopened both files.
  it("symbols batch mixing bodies and outlines → the mixed banner, never the body banner", () => {
    const batch = {
      results: {
        columns: ["payload.request", "payload.symbolId", "payload.relativePath", "payload.content"],
        rows: [
          ["formatMcpResponse", "formatMcpResponse", "src/a.ts", "function formatMcpResponse() {\n  return 1;\n}"],
          ["ExploreFacade", "ExploreFacade", "src/f.ts", "ExploreFacade\n  ExploreFacade#semanticSearch (public)"],
          ["src/b.ts", null, "src/b.ts", "src/b.ts\n  helper\n  other"],
        ],
      },
      missing: [],
    };
    expect(
      answerBannerFor(
        "find_symbol",
        { symbols: ["formatMcpResponse", "ExploreFacade", "src/b.ts"] },
        structured(batch),
      ),
    ).toBe(MIXED_ANSWER_BANNER);
  });

  // A class row carrying its header code is complete for the class-level part
  // and an outline for its methods: neither outline-only nor "shown in full".
  it("the mixed banner distinguishes inlined headers from method bodies", () => {
    expect(MIXED_ANSWER_BANNER).toContain("headers");
    expect(MIXED_ANSWER_BANNER).toContain("method ids");
    expect(MIXED_ANSWER_BANNER).not.toContain("Bodies shown in full");
  });

  it("a class answer with its header inlined → the mixed banner", () => {
    const answer = {
      results: [
        {
          payload: {
            symbolId: "Billing::Client",
            relativePath: "app/billing/client.rb",
            kind: "containerHeader",
            content:
              "Client\n  header 2–4: 1 const\n  Billing::Client::URL\n  Billing::Client#call (public)\n\n── header 2–4 ──\nclass Client\n  URL = 'x'",
          },
        },
      ],
    };
    expect(answerBannerFor("find_symbol", { symbol: "Billing::Client" }, structured(answer))).toBe(MIXED_ANSWER_BANNER);
  });

  it("symbols batch whose path entries came back as full file text → body banner", () => {
    const batch = {
      results: [
        { payload: { request: "src/a.ts", kind: "file", relativePath: "src/a.ts", content: "export const a = 1;\n" } },
        { payload: { request: "src/b.ts", kind: "file", relativePath: "src/b.ts", content: "export const b = 2;\n" } },
      ],
      missing: [],
    };
    expect(answerBannerFor("find_symbol", { symbols: ["src/a.ts", "src/b.ts"] }, structured(batch))).toBe(
      BODY_SHOWN_BANNER,
    );
  });

  it("class outline, file outline, directory listing, metaOnly, relativePath mode → no banner", () => {
    expect(answerBannerFor("find_symbol", { symbol: "ExploreFacade" }, structured(classOutline))).toBeUndefined();
    const fileOutline = { results: [{ payload: { relativePath: "src/a.ts", content: "src/a.ts\n  foo\n  bar" } }] };
    expect(answerBannerFor("find_symbol", { symbol: "src/a.ts" }, structured(fileOutline))).toBeUndefined();
    const dir = { results: [], directory: { kind: "directory", dir: "src", subdirs: [], total: 0 } };
    expect(answerBannerFor("find_symbol", { relativePath: "src" }, structured(dir))).toBeUndefined();
    expect(answerBannerFor("find_symbol", { relativePath: "src/a.ts" }, structured(methodBody))).toBeUndefined();
    expect(
      answerBannerFor("find_symbol", { symbol: "PayoutSettler#settle", metaOnly: true }, structured(methodBody)),
    ).toBeUndefined();
  });
});

describe("answerBannerFor — empty graph answers", () => {
  it("get_callers noEdges → banner with the requested symbol's short name", () => {
    expect(answerBannerFor("get_callers", { symbolId: "Checkout::Flow#step_ready?" }, textJson(noEdges))).toBe(
      emptyGraphBanner("get_callers", "step_ready?"),
    );
  });

  it("get_callees unknownSymbol without suggestions → banner", () => {
    const unknown = { empty: { reason: "unknownSymbol", message: "…" }, callees: [] };
    expect(answerBannerFor("get_callees", { symbolId: "Foo.bar" }, textJson(unknown))).toBe(
      emptyGraphBanner("get_callees", "bar"),
    );
  });

  it("non-empty graph, testChunk, suggestions, file scope → no banner", () => {
    const rows = { callers: [{ sourceSymbolId: "a", sourceRelPath: "a.ts" }] };
    expect(answerBannerFor("get_callers", { symbolId: "X#y" }, textJson(rows))).toBeUndefined();
    const testChunk = { empty: { reason: "testChunk", message: "…" }, callers: [] };
    expect(answerBannerFor("get_callers", { symbolId: "X#y" }, textJson(testChunk))).toBeUndefined();
    const suggested = { empty: { reason: "unknownSymbol", message: "…", suggestions: ["X.y"] }, callers: [] };
    expect(answerBannerFor("get_callers", { symbolId: "X#y" }, textJson(suggested))).toBeUndefined();
    const fileScope = { empty: { reason: "unknownFile", message: "…" }, importers: [] };
    expect(answerBannerFor("get_callers", { relativePath: "a.ts" }, textJson(fileScope))).toBeUndefined();
  });
});

describe("answerBannerFor — elsewhere", () => {
  it("errors and other tools → no banner", () => {
    expect(answerBannerFor("semantic_search", {}, { ...structured(searchRows), isError: true })).toBeUndefined();
    expect(answerBannerFor("get_index_status", {}, structured(searchRows))).toBeUndefined();
    expect(answerBannerFor("trace_path", { symbolId: "X#y" }, textJson(noEdges))).toBeUndefined();
  });
});

describe("registered tools carry the banner as the FIRST content item", () => {
  const register = (name: string, result: McpToolResult) => {
    const server = { registerTool: vi.fn() };
    createRegisterTool()(
      server as never,
      name,
      { description: "d" } as never,
      vi.fn().mockResolvedValue(result) as never,
    );
    return server.registerTool.mock.calls[0][2] as (args: unknown, extra: unknown) => Promise<McpToolResult>;
  };

  it("search: banner first, existing content after; structuredContent opens with the same banner", async () => {
    const original = {
      structuredContent: structuredClone(searchRows),
      content: [{ type: "text" as const, text: "dense down" }],
    };
    const result = await register("semantic_search", original)({ query: "q" }, {});
    expect(result.content).toEqual([
      { type: "text", text: SEARCH_ANCHOR_BANNER },
      { type: "text", text: "dense down" },
    ]);
    expect(result.structuredContent).toEqual({ banner: SEARCH_ANCHOR_BANNER, ...searchRows });
  });

  // Claude Code renders structuredContent INSTEAD of content when both exist, so a
  // content-only banner never reached the model there (live, 2026-10-28).
  it("structured answers: banner is the FIRST structuredContent key, data keys follow in order", async () => {
    const search = await register("hybrid_search", structured(structuredClone(searchRows)))({ query: "q" }, {});
    expect(Object.keys(search.structuredContent ?? {})).toEqual(["banner", "results"]);

    const body = await register("find_symbol", structured(structuredClone(methodBody)))({ symbol: "S#m" }, {});
    expect(JSON.stringify(body.structuredContent)).toBe(
      JSON.stringify({ banner: BODY_SHOWN_BANNER, results: methodBody.results }),
    );
  });

  it("no decision point → structuredContent byte-identical, no banner key", async () => {
    const outline = await register("find_symbol", structured(structuredClone(classOutline)))({ symbol: "E" }, {});
    expect(JSON.stringify(outline.structuredContent)).toBe(JSON.stringify(classOutline));

    const empty = { results: [] };
    const search = await register("semantic_search", structured(structuredClone(empty)))({ query: "q" }, {});
    expect(JSON.stringify(search.structuredContent)).toBe(JSON.stringify(empty));
  });

  it("text-channel answers stay text-only: no structuredContent is invented", async () => {
    const result = await register("get_callers", textJson(noEdges))({ symbolId: "Checkout::Flow#step_ready?" }, {});
    expect(result.structuredContent).toBeUndefined();
  });

  it("graph: banner precedes the JSON text answer", async () => {
    const result = await register("get_callers", textJson(noEdges))({ symbolId: "Checkout::Flow#step_ready?" }, {});
    expect(result.content[0].text).toBe(emptyGraphBanner("get_callers", "step_ready?"));
    expect(JSON.parse(result.content[1].text)).toEqual(noEdges);
  });

  it("a thrown error answers without a banner", async () => {
    const server = { registerTool: vi.fn() };
    createRegisterTool()(
      server as never,
      "semantic_search",
      { description: "d" } as never,
      vi.fn().mockRejectedValue(new Error("boom")) as never,
    );
    const handler = server.registerTool.mock.calls[0][2] as (a: unknown, e: unknown) => Promise<McpToolResult>;
    const result = await handler({}, {});
    expect(result.isError).toBe(true);
    expect(result.content.some((c) => c.text.startsWith("↳ "))).toBe(false);
  });
});

/**
 * bd tea-rags-mcp-u7afw: an answer from a lagging index stated the lag
 * (`changedFiles`, `pendingFiles`, `treeGraphUnavailable`) and nothing else, so
 * agents read "index lags" and left for shell reads. The overlay serves the
 * tree; the answer now says so, and names the one part that is not live.
 */
describe("pendingFilesBanner — only pending files earn a line", () => {
  it("pendingFiles > 0 → the exact repeat-the-call line", () => {
    expect(pendingFilesBanner({ tree: "/w", changedFiles: 12, pendingFiles: 12 })).toBe(
      "↳ 12 files not re-read yet → repeat this same call; it serves them once warm.",
    );
    expect(
      pendingFilesBanner({ tree: "/w", changedFiles: 143, pendingFiles: 3, treeGraphUnavailable: "building" }),
    ).toBe("↳ 3 files not re-read yet → repeat this same call; it serves them once warm.");
  });

  it("changedFiles alone or treeGraphUnavailable alone → no banner", () => {
    expect(pendingFilesBanner({ tree: "/w", changedFiles: 143 })).toBeUndefined();
    expect(pendingFilesBanner({ tree: "/w", changedFiles: 143, pendingFiles: 0 })).toBeUndefined();
    expect(pendingFilesBanner({ tree: "/w", treeGraphUnavailable: "building" })).toBeUndefined();
    expect(pendingFilesBanner({ tree: "/w", changedFiles: 4, treeGraphUnavailable: "failed" })).toBeUndefined();
  });

  it("no lag, a degraded overlay, or no marker → no banner", () => {
    expect(pendingFilesBanner({ tree: "/w" })).toBeUndefined();
    expect(
      pendingFilesBanner({
        tree: "/w",
        changedFiles: 5,
        pendingFiles: 5,
        degraded: { reason: "no stamp", remedy: "reindex" },
      }),
    ).toBeUndefined();
    expect(pendingFilesBanner(undefined)).toBeUndefined();
  });
});

describe("registered tools carry the working-tree banner after the decision banner", () => {
  const register = (name: string, result: McpToolResult) => {
    const server = { registerTool: vi.fn() };
    createRegisterTool()(
      server as never,
      name,
      { description: "d" } as never,
      vi.fn().mockResolvedValue(result) as never,
    );
    return server.registerTool.mock.calls[0][2] as (args: unknown, extra: unknown) => Promise<McpToolResult>;
  };
  const lag = { tree: "/w", project: "p", changedFiles: 12, pendingFiles: 12 };

  it("text channel: decision banner, then the tree banner, then the answer", async () => {
    const answer = { ...structuredClone(searchRows), workingTree: lag };
    const result = await register("semantic_search", textJson(answer))({ query: "q" }, {});
    expect(result.content.map((c) => c.text)).toEqual([
      SEARCH_ANCHOR_BANNER,
      pendingFilesBanner(lag),
      JSON.stringify(answer),
    ]);
  });

  it("an answer with no decision point still opens with the tree banner", async () => {
    const answer = { results: [], workingTree: lag, empty: { reason: "unknownPath", suggestions: [] } };
    const result = await register("find_symbol", textJson(answer))({ relativePath: "a/new.rb" }, {});
    expect(result.content[0].text).toBe(pendingFilesBanner(lag));
    expect(JSON.parse(result.content[1].text)).toEqual(answer);
  });

  it("structured channel: one FIRST `banner` key holding both lines", async () => {
    const answer = { ...structuredClone(searchRows), workingTree: lag };
    const result = await register("hybrid_search", structured(answer))({ query: "q" }, {});
    expect(Object.keys(result.structuredContent ?? {})[0]).toBe("banner");
    expect((result.structuredContent as { banner?: unknown } | undefined)?.banner).toBe(
      `${SEARCH_ANCHOR_BANNER}\n${pendingFilesBanner(lag)}`,
    );
  });

  it("a lagging tree with nothing pending adds nothing", async () => {
    const answer = { results: [], workingTree: { tree: "/w", project: "p", changedFiles: 9 } };
    const result = await register("find_symbol", textJson(answer))({ relativePath: "a.rb" }, {});
    expect(result.content).toHaveLength(1);
  });

  it("a current tree adds nothing", async () => {
    const answer = { results: [], workingTree: { tree: "/w", project: "p" } };
    const result = await register("find_symbol", textJson(answer))({ relativePath: "a.rb" }, {});
    expect(result.content).toHaveLength(1);
  });
});

/**
 * ZCode (zcode.cjs 0.18.0, verified 2026-11-25) shows the model a tool answer's text and
 * drops `structuredContent` as soon as one text part exists — the reverse of Claude Code.
 * A banner-only `content` therefore reached the model there and the answer did not.
 * A server ZCode spawns carries `ZCODE_APP_VERSION` in its environment.
 */
describe("a client that hides structuredContent behind text (ZCode) also gets the answer as text", () => {
  const register = (name: string, result: McpToolResult) => {
    const server = { registerTool: vi.fn() };
    createRegisterTool()(
      server as never,
      name,
      { description: "d" } as never,
      vi.fn().mockResolvedValue(result) as never,
    );
    return server.registerTool.mock.calls[0][2] as (args: unknown, extra: unknown) => Promise<McpToolResult>;
  };

  it("is recognised from the environment the client stamped on the server process", () => {
    expect(clientHidesStructuredContent({ ZCODE_APP_VERSION: "4.0.0" })).toBe(true);
    expect(clientHidesStructuredContent({ ZCODE_PROJECT_DIR: "/hook/process" })).toBe(false);
    expect(clientHidesStructuredContent({})).toBe(false);
  });

  it("an empty marker is no marker", () => {
    expect(clientHidesStructuredContent({ ZCODE_APP_VERSION: "" })).toBe(false);
  });

  it("find_symbol body: the banner line, then the whole answer as JSON text", async () => {
    vi.stubEnv("ZCODE_APP_VERSION", "4.0.0");
    const result = await register("find_symbol", structured(structuredClone(methodBody)))(
      { symbol: "PayoutSettler#settle" },
      {},
    );

    expect(result.content).toEqual([
      { type: "text", text: BODY_SHOWN_BANNER },
      { type: "text", text: JSON.stringify(methodBody) },
    ]);
    // structuredContent stays as is: the SDK checks it against the tool's output schema.
    expect(JSON.parse(JSON.stringify(result.structuredContent))).toEqual({
      banner: BODY_SHOWN_BANNER,
      results: methodBody.results,
    });
  });

  it("search rows: banner, the handler's own text, then the JSON answer", async () => {
    vi.stubEnv("ZCODE_APP_VERSION", "4.0.0");
    const original = {
      structuredContent: structuredClone(searchRows),
      content: [{ type: "text" as const, text: "dense down" }],
    };
    const result = await register("semantic_search", original)({ query: "q" }, {});

    expect(result.content).toEqual([
      { type: "text", text: SEARCH_ANCHOR_BANNER },
      { type: "text", text: "dense down" },
      { type: "text", text: JSON.stringify(searchRows) },
    ]);
    expect(JSON.parse(JSON.stringify(result.structuredContent))).toEqual({
      banner: SEARCH_ANCHOR_BANNER,
      ...searchRows,
    });
  });

  it("no decision point: the JSON answer is the whole content, structuredContent untouched", async () => {
    vi.stubEnv("ZCODE_APP_VERSION", "4.0.0");
    const result = await register("find_symbol", structured(structuredClone(classOutline)))(
      { symbol: "ExploreFacade" },
      {},
    );

    expect(result.content).toEqual([{ type: "text", text: JSON.stringify(classOutline) }]);
    expect(JSON.stringify(result.structuredContent)).toBe(JSON.stringify(classOutline));
  });

  it("a text answer is not repeated", async () => {
    vi.stubEnv("ZCODE_APP_VERSION", "4.0.0");
    const result = await register("get_callers", textJson(noEdges))({ symbolId: "Checkout::Flow#step_ready?" }, {});

    expect(result.content.map((c) => c.text)).toEqual([
      emptyGraphBanner("get_callers", "step_ready?"),
      JSON.stringify(noEdges),
    ]);
    expect(result.structuredContent).toBeUndefined();
  });

  it("without the marker nothing changes: a banner-only content still fronts a structured answer", async () => {
    const result = await register("find_symbol", structured(structuredClone(methodBody)))(
      { symbol: "PayoutSettler#settle" },
      {},
    );

    expect(result.content).toEqual([{ type: "text", text: BODY_SHOWN_BANNER }]);
  });

  // A server that knows its client states it: `tea-rags call` renders structuredContent itself, so its
  // in-process session is answered the default way even when the shell carries the ZCode marker.
  it("an explicit answer about the client overrides the environment", async () => {
    vi.stubEnv("ZCODE_APP_VERSION", "4.0.0");
    const readsStructured = { registerTool: vi.fn() };
    createRegisterTool(undefined, undefined, false)(
      readsStructured as never,
      "find_symbol",
      { description: "d" } as never,
      vi.fn().mockResolvedValue(structured(structuredClone(methodBody))) as never,
    );
    const reads = readsStructured.registerTool.mock.calls[0][2] as (
      args: unknown,
      extra: unknown,
    ) => Promise<McpToolResult>;

    expect((await reads({ symbol: "PayoutSettler#settle" }, {})).content).toEqual([
      { type: "text", text: BODY_SHOWN_BANNER },
    ]);

    vi.stubEnv("ZCODE_APP_VERSION", "");
    const hidesIt = { registerTool: vi.fn() };
    createRegisterTool(undefined, undefined, true)(
      hidesIt as never,
      "find_symbol",
      { description: "d" } as never,
      vi.fn().mockResolvedValue(structured(structuredClone(methodBody))) as never,
    );
    const hides = hidesIt.registerTool.mock.calls[0][2] as (args: unknown, extra: unknown) => Promise<McpToolResult>;

    expect((await hides({ symbol: "PayoutSettler#settle" }, {})).content).toEqual([
      { type: "text", text: BODY_SHOWN_BANNER },
      { type: "text", text: JSON.stringify(methodBody) },
    ]);
  });
});
