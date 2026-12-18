/**
 * index_codebase renders a sub-collection's identity drift under that child's
 * outcome line (bd tea-rags-mcp-bp46g.2): tagged `<name>: `, with the remedy
 * scoped to the collection; an outcome without drift prints no such line.
 */

import { describe, expect, it, vi } from "vitest";

import type { App, IndexStats } from "../../../../../src/core/api/public/index.js";
import { registerIndexTools } from "../../../../../src/core/api/tools/code/register-index-tools.js";

type ToolHandler = (
  args: Record<string, unknown>,
  extra: unknown,
) => Promise<{ content: { type: "text"; text: string }[] }>;

function indexTool(stats: IndexStats): ToolHandler {
  const captured = new Map<string, ToolHandler>();
  const register = vi.fn((_server: unknown, name: string, _config: unknown, handler: ToolHandler) => {
    captured.set(name, handler);
  });
  const app = {
    indexCodebase: vi.fn().mockResolvedValue(stats),
    getIndexStatus: vi.fn().mockResolvedValue({ isIndexed: true, status: "indexed" }),
  } as unknown as App;
  registerIndexTools({} as never, { app, register: register as never });
  return captured.get("index_codebase")!;
}

const run: IndexStats = { filesScanned: 13, filesIndexed: 13, chunksCreated: 70, durationMs: 10, status: "completed" };
const docsDrift = {
  key: "EMBEDDING_MODEL",
  declared: "model-docs-next",
  indexed: "model-docs",
  source: "collections.yml" as const,
};

describe("index_codebase — a child's identity drift (bp46g.2)", () => {
  it("prints the tagged drift line with the collection-scoped remedy under the child's outcome", async () => {
    const handler = indexTool({
      ...run,
      collections: [
        { collection: "main", collectionName: "code_a", status: "completed", filesRouted: 10, chunksCount: 40 },
        {
          collection: "docs",
          collectionName: "code_a__docs",
          status: "completed",
          filesRouted: 3,
          chunksCount: 30,
          envDrift: [docsDrift],
        },
      ],
    });
    const [{ text }] = (await handler({ project: "alpha", path: "/repo" }, {})).content;

    expect(text.split("\n").filter((l) => /^(main|docs)[: ]/.test(l))).toEqual([
      "main: completed · 10 files · 40 chunks",
      "docs: completed · 3 files · 30 chunks",
      "docs: [config] declared EMBEDDING_MODEL=model-docs-next (collections.yml), index built with model-docs" +
        " — Run: tea-rags index-codebase --project alpha --collection docs --force",
    ]);
  });

  it("an outcome without drift prints no drift line", async () => {
    const handler = indexTool({
      ...run,
      collections: [
        { collection: "docs", collectionName: "code_a__docs", status: "completed", filesRouted: 3, chunksCount: 30 },
      ],
    });
    const [{ text }] = (await handler({ project: "alpha", path: "/repo" }, {})).content;

    expect(text).toContain("docs: completed · 3 files · 30 chunks");
    expect(text).not.toContain("[config] declared");
    expect(text).not.toContain("--collection");
  });
});
