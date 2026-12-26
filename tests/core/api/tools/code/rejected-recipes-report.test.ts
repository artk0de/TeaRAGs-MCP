/**
 * `index_codebase`, `get_index_status` and the CLI report print the same line
 * per rejected recipe file: its collection, path, field and reason (bd
 * tea-rags-mcp-hyp8y.1.6). Nothing is printed when no file is rejected.
 */

import { describe, expect, it, vi } from "vitest";

import { JsonProgressRenderer } from "../../../../../src/cli/index-progress/renderer.js";
import { IndexRunReportPrinter } from "../../../../../src/cli/index-progress/report-printer.js";
import { createColorizer } from "../../../../../src/cli/infra/color.js";
import type { App, CollectionIndexOutcome, IndexStatus } from "../../../../../src/core/api/public/index.js";
import { registerIndexTools } from "../../../../../src/core/api/tools/code/register-index-tools.js";
import { registerStatusTools } from "../../../../../src/core/api/tools/code/register-status-tools.js";

type ToolHandler = (args: Record<string, unknown>, extra: unknown) => Promise<{ content: { text: string }[] }>;

const ROOT = "/tmp/tea-rags-fake-hyp8y16";
const rejectedRecipeFiles = [
  { path: "recipes/a.md", field: "what", reason: "is missing" },
  { path: "recipes/b.md", field: "check", reason: "is allowed only together with triggers" },
];
const LINES = [
  "recipes: rejected recipes/a.md — what is missing",
  "recipes: rejected recipes/b.md — check is allowed only together with triggers",
];
const outcome: CollectionIndexOutcome = {
  collection: "recipes",
  collectionName: "code_a__recipes",
  status: "completed",
  filesRouted: 5,
  chunksCount: 3,
};

function toolText(name: "index_codebase" | "get_index_status", answer: unknown) {
  const captured = new Map<string, ToolHandler>();
  const register = vi.fn((_server: unknown, tool: string, _config: unknown, handler: ToolHandler) => {
    captured.set(tool, handler);
  });
  const status = name === "get_index_status" ? answer : { isIndexed: true, status: "indexed" };
  const app = {
    indexCodebase: vi.fn().mockResolvedValue(answer),
    getIndexStatus: vi.fn().mockResolvedValue(status),
    checkIndexDrift: vi.fn().mockResolvedValue(null),
    resolveProject: vi.fn().mockResolvedValue({ path: ROOT }),
  } as unknown as App;
  registerIndexTools({} as never, { app, register: register as never });
  registerStatusTools({} as never, { app, register: register as never });
  return async (args: Record<string, unknown> = {}): Promise<string> => {
    const tool = captured.get(name);
    if (!tool) throw new Error(`${name} is not registered`);
    return (await tool({ path: ROOT, ...args }, {})).content[0].text;
  };
}

const indexed = { isIndexed: true, status: "indexed" as const, collectionName: "code_a", chunksCount: 3 };
const run = { filesScanned: 5, filesIndexed: 5, chunksCreated: 3, durationMs: 10, status: "completed" };

describe("rejected recipe files in agent- and user-facing reports", () => {
  it("index_codebase prints them under the collection's outcome line", async () => {
    const text = await toolText("index_codebase", { ...run, collections: [{ ...outcome, rejectedRecipeFiles }] })();
    expect(text).toContain(["recipes: completed · 5 files · 3 chunks", ...LINES].join("\n"));
  });

  it("get_index_status prints them under the collection's row", async () => {
    const child = { name: "recipes", filesCount: 5, indexedAt: "2026-12-23T10:00:00.000Z", routingChanged: false };
    const subCollections = {
      alias: "a",
      orphans: [],
      routingChanged: false,
      children: [{ ...child, rejectedRecipeFiles }],
    };
    const text = await toolText("get_index_status", { ...indexed, subCollections })();
    expect(text).toContain(["recipes · 5 files · indexed 2026-12-23T10:00:00.000Z", ...LINES].join("\n"));
  });

  it("get_index_status of the named collection prints them as lines, not JSON", async () => {
    const text = await toolText("get_index_status", { ...indexed, rejectedRecipeFiles })({ collection: "recipes" });
    expect(text).toContain(LINES.join("\n"));
    expect(text).not.toContain("rejectedRecipeFiles");
  });

  it("caps a long list and counts the rest", async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ path: `r/${i}.md`, field: "when", reason: "is missing" }));
    const text = await toolText("index_codebase", {
      ...run,
      collections: [{ ...outcome, rejectedRecipeFiles: many }],
    })();
    expect(text.match(/recipes: rejected r\//g)).toHaveLength(20);
    expect(text).toContain("recipes: +5 more rejected");
  });

  it("the CLI report prints the same lines, and --json carries the list", () => {
    const status: IndexStatus = { ...indexed, collections: [{ ...outcome, rejectedRecipeFiles }] };
    const print = (jsonRenderer: JsonProgressRenderer | null): string[] => {
      const out: string[] = [];
      const colors = createColorizer({ env: {}, isTTY: false });
      new IndexRunReportPrinter({ out: (s) => out.push(s), colors, jsonRenderer }).printStatus(status, 0);
      return out;
    };

    expect(print(null).slice(1)).toEqual(["recipes: completed · 5 files · 3 chunks", ...LINES]);
    const parsed = JSON.parse(print(new JsonProgressRenderer())[0]) as { collections: CollectionIndexOutcome[] };
    expect(parsed.collections[0].rejectedRecipeFiles).toEqual(rejectedRecipeFiles);
  });

  it("the index report warns of paths globs naming no file, capped alike", async () => {
    const unmatchedRecipePaths = Array.from({ length: 22 }, (_, i) => ({
      path: `recipes/${i}.md`,
      glob: "src/gone/**",
    }));
    const answer = { ...outcome, unmatchedRecipePaths };
    const first = 'recipes: warning recipes/0.md — paths glob "src/gone/**" matches no file';
    const out: string[] = [];
    new IndexRunReportPrinter({
      out: (s) => out.push(s),
      colors: createColorizer({ env: {}, isTTY: false }),
      jsonRenderer: null,
    }).printStatus({ ...indexed, collections: [answer] }, 0);

    for (const text of [await toolText("index_codebase", { ...run, collections: [answer] })(), out.join("\n")]) {
      expect(text).toContain(["recipes: completed · 5 files · 3 chunks", first].join("\n"));
      expect(text.match(/recipes: warning/g)).toHaveLength(20);
      expect(text).toContain("recipes: +2 more warnings");
    }
  });

  it("prints nothing when no file is rejected", async () => {
    expect(await toolText("index_codebase", { ...run, collections: [outcome] })()).not.toContain("rejected");
    expect(await toolText("get_index_status", indexed)()).not.toContain("rejected");
  });
});
