/**
 * `review_docs` and `acknowledge_doc_sections` MCP tools (bd tea-rags-mcp-ltqx3):
 * registered under the codegraph provider gate, schemas parse the call
 * contract, handlers forward to the App.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";

import type { App } from "../../../../src/core/api/index.js";
import { registerDocDriftTools } from "../../../../src/core/api/tools/doc-drift.js";
import { formatMcpResponse } from "../../../../src/core/api/tools/format.js";
import { enforceResponseBudget, type ResponseRowsPolicy } from "../../../../src/core/api/tools/response-budget.js";
import { DOC_ARCHIVE_GLOBS } from "../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

interface RegisteredTool {
  config: {
    description: string;
    inputSchema: { safeParse: (input: unknown) => { success: boolean } };
    annotations: Record<string, boolean>;
  };
  handler: (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;
}

function registerAll(hasCodegraph = true): { tools: Map<string, RegisteredTool>; app: App } {
  const register = vi.fn();
  const app = {
    hasProvider: vi.fn(() => hasCodegraph),
    reviewDocs: vi.fn(),
    acknowledgeDocSections: vi.fn(),
  } as unknown as App;
  registerDocDriftTools({} as McpServer, { app, register });
  const tools = new Map<string, RegisteredTool>(
    register.mock.calls.map((c) => [
      c[1] as string,
      { config: c[2] as RegisteredTool["config"], handler: c[3] as RegisteredTool["handler"] },
    ]),
  );
  return { tools, app };
}

describe("doc drift tools registration", () => {
  it("registers both tools with codegraph, none without", () => {
    expect([...registerAll(true).tools.keys()].sort()).toEqual(["acknowledge_doc_sections", "review_docs"]);
    expect(registerAll(false).tools.size).toBe(0);
  });

  it("review_docs is read-only; acknowledge_doc_sections is an idempotent write", () => {
    const { tools } = registerAll();
    expect(tools.get("review_docs")?.config.annotations).toMatchObject({ readOnlyHint: true });
    expect(tools.get("acknowledge_doc_sections")?.config.annotations).toMatchObject({
      readOnlyHint: false,
      idempotentHint: true,
    });
  });
});

describe("review_docs schema and handler", () => {
  it("accepts the kinds subset, archive flag and paging; rejects an unknown kind", () => {
    const schema = registerAll().tools.get("review_docs")!.config.inputSchema;
    expect(schema.safeParse({ project: "p" }).success).toBe(true);
    expect(
      schema.safeParse({ project: "p", kinds: ["dirty", "unlinked"], includeArchive: true, limit: 5, offset: 5 })
        .success,
    ).toBe(true);
    expect(schema.safeParse({ project: "p", kinds: ["stale"] }).success).toBe(false);
    expect(schema.safeParse({ project: "p", kinds: [] }).success).toBe(false);
  });

  it("forwards the request to app.reviewDocs and returns its answer", async () => {
    const { tools, app } = registerAll();
    const answer = { dirty: { rows: [], total: 0, truncated: false } };
    (app.reviewDocs as ReturnType<typeof vi.fn>).mockResolvedValue(answer);
    const args = { project: "p", kinds: ["dirty"] };
    const result = await tools.get("review_docs")!.handler(args);
    expect(app.reviewDocs).toHaveBeenCalledWith(args);
    expect(JSON.parse(result.content[0].text)).toEqual(answer);
  });

  it("the includeArchive hint names every archive glob the query excludes (bd tea-rags-mcp-gj9mb)", () => {
    const schema = registerAll().tools.get("review_docs")!.config.inputSchema as unknown as {
      shape: { includeArchive: { description?: string } };
    };
    const hint = schema.shape.includeArchive.description ?? "";
    for (const glob of DOC_ARCHIVE_GLOBS) expect(hint).toContain(glob);
  });
});

describe("review_docs undocumentedEnv kind (bd tea-rags-mcp-rgogz)", () => {
  it("accepts the kind, names it in the hint, and lets the budget trim its rows", () => {
    const { config } = registerAll().tools.get("review_docs")!;
    const schema = config.inputSchema as unknown as {
      safeParse: (value: unknown) => { success: boolean };
      shape: { kinds: { description?: string } };
    };
    expect(schema.safeParse({ project: "p", kinds: ["undocumentedEnv"] }).success).toBe(true);
    expect(schema.shape.kinds.description).toContain("undocumentedEnv");
    const { responseRows } = config as unknown as { responseRows: ResponseRowsPolicy };
    expect(responseRows.rows).toContain("undocumentedEnv.rows");
  });
});

describe("review_docs response budget (bd tea-rags-mcp-e5eh5)", () => {
  type Row = { id: string; content: string };
  type Page = { rows: Row[]; total: number; truncated: boolean; nextOffset?: number };
  const KINDS = ["dirty", "broken"] as const;
  const BUDGET = 6_000;

  function policyOf(): ResponseRowsPolicy {
    const register = vi.fn();
    const app = { hasProvider: () => true } as unknown as App;
    registerDocDriftTools({} as McpServer, { app, register });
    const call = register.mock.calls.find((c) => c[1] === "review_docs")!;
    return (call[2] as { responseRows: ResponseRowsPolicy }).responseRows;
  }

  /** What DocDriftQuery answers for one page: a slice per kind, nextOffset when short of total. */
  function reviewPage(totals: Record<(typeof KINDS)[number], number>, offset: number, limit: number) {
    return Object.fromEntries(
      KINDS.map((kind) => {
        const all = Array.from({ length: totals[kind] }, (_, i) => ({
          id: `${kind}-${String(i)}`,
          content: "x".repeat(300),
        }));
        const rows = all.slice(offset, offset + limit);
        const truncated = offset + rows.length < all.length;
        const page: Page = {
          rows,
          total: all.length,
          truncated,
          ...(truncated && { nextOffset: offset + rows.length }),
        };
        return [kind, page];
      }),
    );
  }

  function idsOf(rows: unknown): string[] {
    if (Array.isArray(rows)) return (rows as Row[]).map((r) => r.id);
    const table = rows as { columns: string[]; rows: unknown[][] };
    const at = table.columns.indexOf("id");
    return table.rows.map((r) => r[at] as string);
  }

  function trimmed(totals: Record<(typeof KINDS)[number], number>, offset: number, limit: number) {
    const args = { project: "p", limit, offset };
    const result = enforceResponseBudget(
      formatMcpResponse(reviewPage(totals, offset, limit)),
      "review_docs",
      args,
      policyOf(),
      BUDGET,
    );
    return JSON.parse(result.content[0].text) as Record<string, Omit<Page, "rows"> & { rows: unknown }>;
  }

  it("marks a kind whose rows the budget withheld truncated, with the offset of the first withheld row", () => {
    const answer = trimmed({ dirty: 30, broken: 30 }, 0, 30);
    const kept = idsOf(answer.dirty.rows).length;
    expect(kept).toBeLessThan(30);
    expect(answer.dirty).toMatchObject({ total: 30, truncated: true, nextOffset: kept });
    expect(answer.broken).toMatchObject({ total: 30, truncated: true, nextOffset: kept });
  });

  it("paging by the reported nextOffset yields every row exactly once", () => {
    const totals = { dirty: 53, broken: 17 };
    const limit = 40;
    const seen: Record<string, string[]> = { dirty: [], broken: [] };
    let offset = 0;
    for (let pages = 0; pages < 50; pages++) {
      const answer = trimmed(totals, offset, limit);
      for (const kind of KINDS) seen[kind].push(...idsOf(answer[kind].rows));
      const next = KINDS.map((kind) => answer[kind])
        .filter((page) => page.truncated)
        .map((page) => page.nextOffset ?? offset + limit);
      if (next.length === 0) break;
      expect(new Set(next).size).toBe(1);
      offset = next[0];
    }
    for (const kind of KINDS) {
      expect(seen[kind]).toHaveLength(totals[kind]);
      expect(new Set(seen[kind]).size).toBe(totals[kind]);
    }
  });
});

describe("acknowledge_doc_sections schema and handler", () => {
  it("requires at least one section with a doc path and heading path", () => {
    const schema = registerAll().tools.get("acknowledge_doc_sections")!.config.inputSchema;
    expect(
      schema.safeParse({ project: "p", sections: [{ docRelPath: "docs/a.md", headingPath: ["A"], ordinal: 1 }] })
        .success,
    ).toBe(true);
    expect(schema.safeParse({ project: "p", sections: [] }).success).toBe(false);
    expect(schema.safeParse({ project: "p", sections: [{ docRelPath: "docs/a.md" }] }).success).toBe(false);
  });

  it("forwards the request to app.acknowledgeDocSections", async () => {
    const { tools, app } = registerAll();
    (app.acknowledgeDocSections as ReturnType<typeof vi.fn>).mockResolvedValue({ sections: 1, stamps: 2 });
    const args = { project: "p", sections: [{ docRelPath: "docs/a.md", headingPath: ["A"] }] };
    const result = await tools.get("acknowledge_doc_sections")!.handler(args);
    expect(app.acknowledgeDocSections).toHaveBeenCalledWith(args);
    expect(JSON.parse(result.content[0].text)).toEqual({ sections: 1, stamps: 2 });
  });
});
