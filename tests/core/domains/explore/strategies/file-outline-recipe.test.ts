/**
 * FileOutlineStrategy on a recipe (epic tea-rags-mcp-hyp8y): `find_recipe` lists
 * rules by one line, and the agent reads the chosen one through this path — so a
 * recipe answers with its whole file, while any other document keeps its TOC.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { codeRow, fakeWorkingTreeView } from "../__fixtures__/working-tree-view.js";
import { FileOutlineStrategy } from "../../../../../src/core/domains/explore/strategies/file-outline.js";
import type { WorkingTreeView } from "../../../../../src/core/domains/explore/working-tree/index.js";

describe("FileOutlineStrategy on a recipe file", () => {
  const RECIPE = "recipes/http/retry-calls.md";
  const TEXT = "---\nwhen:\n  - call a remote service\nwhat: Use withRetry\n---\n\n# Retry\n\nWrap the call.\n";
  const mockScrollFiltered = vi.fn();
  const qdrant = { scrollFiltered: mockScrollFiltered } as any;
  const reranker = { rerank: vi.fn((r: any[]) => r) } as any;

  const docRow = (id: string, payload: Record<string, unknown> = {}) =>
    codeRow(id, {
      relativePath: RECIPE,
      language: "markdown",
      isDocumentation: true,
      chunkType: "block",
      symbolId: "doc:1234567890ab",
      name: "Retry",
      headingPath: [{ depth: 1, text: "Retry" }],
      ...payload,
    });
  const recipeRow = docRow("r", { recipe: { when: ["call a remote service"], what: "Use withRetry" } });

  const read = async (view: WorkingTreeView, extra: Record<string, unknown> = {}) =>
    new FileOutlineStrategy(qdrant, reranker, [], [], { relativePath: RECIPE }).execute({
      collectionName: "c",
      limit: 1,
      workingTreeView: view,
      ...extra,
    });

  beforeEach(() => {
    vi.clearAllMocks();
    mockScrollFiltered.mockResolvedValue([recipeRow]);
  });

  it("answers with the whole file", async () => {
    const [row] = await read(fakeWorkingTreeView({ files: { [RECIPE]: TEXT } }));

    expect(row.payload).toMatchObject({ kind: "file", relativePath: RECIPE, content: TEXT, startLine: 1, endLine: 9 });
  });

  it("answers with the tree's text when the recipe was edited after the index run", async () => {
    const edited = TEXT.replace("Wrap the call.", "Wrap every call.");
    const view = fakeWorkingTreeView({ changed: [RECIPE], rows: [docRow("tree")], files: { [RECIPE]: edited } });

    const [row] = await read(view);

    expect(row.payload?.content).toBe(edited);
  });

  it("keeps the table of contents of a document that is not a recipe", async () => {
    mockScrollFiltered.mockResolvedValue([docRow("d")]);

    const [row] = await read(fakeWorkingTreeView({ files: { [RECIPE]: TEXT } }));

    expect(row.payload?.kind).toBeUndefined();
    expect(row.payload?.content).not.toBe(TEXT);
  });

  it("carries no file text on a metaOnly read", async () => {
    const [row] = await read(fakeWorkingTreeView({ files: { [RECIPE]: TEXT } }), { metaOnly: true });

    expect(row.payload?.kind).toBeUndefined();
    expect(row.payload?.content).not.toBe(TEXT);
  });

  it("returns nothing for a recipe deleted in the tree", async () => {
    expect(await read(fakeWorkingTreeView({ deleted: [RECIPE], rows: [] }))).toEqual([]);
  });
});
