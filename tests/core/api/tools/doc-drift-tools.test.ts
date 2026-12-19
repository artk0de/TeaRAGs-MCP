/**
 * `review_docs` and `acknowledge_doc_sections` MCP tools (bd tea-rags-mcp-ltqx3):
 * registered under the codegraph provider gate, schemas parse the call
 * contract, handlers forward to the App.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";

import type { App } from "../../../../src/core/api/index.js";
import { registerDocDriftTools } from "../../../../src/core/api/tools/doc-drift.js";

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
