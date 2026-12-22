/**
 * get_callers carries the doc sections citing its target (bd tea-rags-mcp-kv08a
 * T5): symbol scope reads the edges targeting the resolved symbol (a class or
 * module also its direct members), file scope the edges targeting the file.
 * Capped at 5 rows plus `docReferencesTotal`, and OMITTED when there are none
 * or the graph cannot answer (an older DB without the doc tables) — so every
 * answer with no doc rows stays byte-identical. Opt-in since bd
 * tea-rags-mcp-fljqi: only a request with `includeDocReferences: true` reads
 * the doc tables; the default answer carries no doc fields at all.
 */
import { describe, expect, it, vi } from "vitest";

import type { GraphDbClientPool } from "../../../../../src/core/adapters/duckdb/pool.js";
import { GraphFacade } from "../../../../../src/core/api/internal/facades/graph-facade.js";
import type { CallerEdge, DocReferenceEdgeRow } from "../../../../../src/core/contracts/types/codegraph.js";
import type { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/index.js";

const ROUTER = "Shop::Router";
const MEMBERS = [`${ROUTER}#dispatch`, `${ROUTER}.call`];

const CALLERS: Record<string, CallerEdge[]> = {
  "Shop::Api#fetch": [{ sourceSymbolId: "Shop::Client#get", sourceRelPath: "lib/client.rb", callExpression: "fetch" }],
  "Shop::Client#get": [{ sourceSymbolId: "Shop::Cli#run", sourceRelPath: "lib/cli.rb", callExpression: "get" }],
};

function docEdge(
  docRelPath: string,
  sectionStart: number,
  target: { symbolId?: string; relPath: string },
  mention: string,
): DocReferenceEdgeRow {
  return {
    docRelPath,
    sectionStart,
    sectionEnd: sectionStart + 9,
    headingPath: ["Guide", `Section ${String(sectionStart)}`],
    kind: target.symbolId === undefined ? "link" : "symbol",
    mention,
    targetSymbolId: target.symbolId ?? null,
    targetRelPath: target.relPath,
    resolution: "exact",
  };
}

function page(edges: DocReferenceEdgeRow[], ids: readonly string[], limit: number, key: "symbol" | "file") {
  const hits = edges.filter((e) => ids.includes(key === "symbol" ? (e.targetSymbolId ?? "") : e.targetRelPath));
  return { rows: hits.slice(0, limit), total: hits.length };
}

function graphDb(edges: DocReferenceEdgeRow[] = []) {
  return {
    getCallers: vi.fn(async (id: string) => CALLERS[id] ?? []),
    getCallersBulk: vi.fn(async (ids: readonly string[]) => {
      const out = new Map<string, CallerEdge[]>();
      for (const id of ids) if (CALLERS[id]) out.set(id, CALLERS[id]);
      return out;
    }),
    getContainerMemberSymbolIds: vi.fn(async (id: string) => (id === ROUTER ? MEMBERS : [])),
    getSupertypes: vi.fn(async () => []),
    getSymbolVisibilities: vi.fn(async () => []),
    lookupSymbolIdsByShortName: vi.fn(async () => []),
    getRunStats: vi.fn(async () => []),
    getFileImporters: vi.fn().mockResolvedValue({ fileKnown: true, edges: [] }),
    docReferencesToSymbols: vi.fn(async (ids: readonly string[], limit: number) => page(edges, ids, limit, "symbol")),
    docReferencesToFiles: vi.fn(async (paths: readonly string[], limit: number) => page(edges, paths, limit, "file")),
    close: vi.fn().mockResolvedValue(undefined),
  };
}

function facadeOver(db: object): GraphFacade {
  const pool = {
    acquireReader: vi.fn().mockResolvedValue({ graphDb: db, symbolTable: {} }),
    hasDatabase: vi.fn().mockReturnValue(true),
  } as unknown as GraphDbClientPool;
  return new GraphFacade({ pool, collectionRegistry: {} as CollectionRegistry });
}

describe("GraphFacade#getCallers — docReferences block (kv08a T5)", () => {
  it("symbol scope lists the doc sections citing the symbol as {docRelPath, headingPath, startLine, endLine, mention, resolution}", async () => {
    const db = graphDb([docEdge("docs/api.md", 10, { symbolId: "Shop::Api#fetch", relPath: "lib/api.rb" }, "fetch")]);

    const res = await facadeOver(db).getCallers({
      collection: "c",
      symbolId: "Shop::Api#fetch",
      includeDocReferences: true,
    });

    expect(res).toMatchObject({
      docReferences: [
        {
          docRelPath: "docs/api.md",
          headingPath: ["Guide", "Section 10"],
          startLine: 10,
          endLine: 19,
          mention: "fetch",
          resolution: "exact",
        },
      ],
      docReferencesTotal: 1,
    });
    expect("docReferences" in res && Object.keys(res.docReferences?.[0] ?? {})).toEqual([
      "docRelPath",
      "headingPath",
      "startLine",
      "endLine",
      "mention",
      "resolution",
    ]);
  });

  it("a class id also reads its direct members' doc sections, one row per (docRelPath, startLine)", async () => {
    const db = graphDb([
      docEdge("docs/router.md", 1, { symbolId: ROUTER, relPath: "lib/router.rb" }, "Router"),
      docEdge("docs/router.md", 1, { symbolId: `${ROUTER}.call`, relPath: "lib/router.rb" }, "Router.call"),
      docEdge("docs/router.md", 30, { symbolId: `${ROUTER}#dispatch`, relPath: "lib/router.rb" }, "dispatch"),
    ]);

    const res = await facadeOver(db).getCallers({ collection: "c", symbolId: ROUTER, includeDocReferences: true });

    expect(db.docReferencesToSymbols.mock.calls[0]?.[0]).toEqual([ROUTER, ...MEMBERS]);
    expect("docReferences" in res && res.docReferences?.map((r) => [r.docRelPath, r.startLine])).toEqual([
      ["docs/router.md", 1],
      ["docs/router.md", 30],
    ]);
    expect(res).toMatchObject({ docReferencesTotal: 2 });
  });

  it("file scope lists the doc sections linking the file", async () => {
    const db = graphDb([docEdge("docs/layout.md", 5, { relPath: "lib/api.rb" }, "lib/api.rb")]);

    const res = await facadeOver(db).getCallers({
      collection: "c",
      relativePath: "./lib/api.rb",
      includeDocReferences: true,
    });

    expect(db.docReferencesToFiles.mock.calls[0]?.[0]).toEqual(["lib/api.rb"]);
    expect(res).toMatchObject({
      relativePath: "lib/api.rb",
      importers: [],
      docReferences: [{ docRelPath: "docs/layout.md", startLine: 5, endLine: 14, mention: "lib/api.rb" }],
      docReferencesTotal: 1,
    });
  });

  it("omits the block entirely when no doc section cites the target", async () => {
    const symbol = await facadeOver(graphDb()).getCallers({
      collection: "c",
      symbolId: "Shop::Api#fetch",
      includeDocReferences: true,
    });
    const file = await facadeOver(graphDb()).getCallers({
      collection: "c",
      relativePath: "lib/api.rb",
      includeDocReferences: true,
    });

    for (const res of [symbol, file]) {
      expect("docReferences" in res).toBe(false);
      expect("docReferencesTotal" in res).toBe(false);
    }
  });

  it("caps the block at 5 rows and reports the full count in docReferencesTotal", async () => {
    const edges = Array.from({ length: 8 }, (_, i) =>
      docEdge(`docs/d${String(i)}.md`, 1, { symbolId: "Shop::Api#fetch", relPath: "lib/api.rb" }, "fetch"),
    );

    const res = await facadeOver(graphDb(edges)).getCallers({
      collection: "c",
      symbolId: "Shop::Api#fetch",
      includeDocReferences: true,
    });

    expect("docReferences" in res && res.docReferences).toHaveLength(5);
    expect(res).toMatchObject({ docReferencesTotal: 8 });
  });

  // bd tea-rags-mcp-ymf05: a markdown file is no graph node, yet doc sections link it.
  it("a file the graph does not walk but docs link answers its doc sections without an empty verdict", async () => {
    const db = graphDb([docEdge("docs/index.md", 5, { relPath: "docs/guide.md" }, "guide.md")]);
    db.getFileImporters.mockResolvedValue({ fileKnown: false, edges: [] });

    const res = await facadeOver(db).getCallers({
      collection: "c",
      relativePath: "docs/guide.md",
      includeDocReferences: true,
    });

    expect(res).toMatchObject({
      importers: [],
      docReferences: [{ docRelPath: "docs/index.md" }],
      docReferencesTotal: 1,
    });
    expect(res).not.toHaveProperty("empty");
    expect(res).not.toHaveProperty("message");
  });

  it("a file neither the graph nor any doc knows keeps the unknownFile verdict", async () => {
    const db = graphDb();
    db.getFileImporters.mockResolvedValue({ fileKnown: false, edges: [] });

    const res = await facadeOver(db).getCallers({
      collection: "c",
      relativePath: "docs/none.md",
      includeDocReferences: true,
    });

    expect(res.empty?.reason).toBe("unknownFile");
  });

  it("a doc read failure (no doc tables) omits the block and the callers answer stands", async () => {
    const db = graphDb();
    db.docReferencesToSymbols.mockRejectedValue(new Error("Table cg_doc_edges does not exist"));
    db.docReferencesToFiles.mockRejectedValue(new Error("Table cg_doc_edges does not exist"));

    const symbol = await facadeOver(db).getCallers({
      collection: "c",
      symbolId: "Shop::Api#fetch",
      includeDocReferences: true,
    });
    const file = await facadeOver(db).getCallers({
      collection: "c",
      relativePath: "lib/api.rb",
      includeDocReferences: true,
    });

    expect(symbol).toMatchObject({ callers: [{ sourceSymbolId: "Shop::Client#get" }] });
    expect(file).toMatchObject({ relativePath: "lib/api.rb", importers: [] });
    for (const res of [symbol, file]) expect("docReferences" in res).toBe(false);
  });

  it("a depth > 1 tree carries the block for the root symbol only", async () => {
    const db = graphDb([docEdge("docs/api.md", 10, { symbolId: "Shop::Api#fetch", relPath: "lib/api.rb" }, "fetch")]);

    const res = await facadeOver(db).getCallers({
      collection: "c",
      symbolId: "Shop::Api#fetch",
      depth: 2,
      includeDocReferences: true,
    });

    expect("tree" in res && res.tree.map((r) => r.symbolId)).toEqual(["Shop::Client#get", "Shop::Cli#run"]);
    expect(db.docReferencesToSymbols).toHaveBeenCalledTimes(1);
    expect(db.docReferencesToSymbols.mock.calls[0]?.[0]).toEqual(["Shop::Api#fetch"]);
    expect(res).toMatchObject({ docReferences: [{ docRelPath: "docs/api.md" }], docReferencesTotal: 1 });
  });
});

describe("GraphFacade#getCallers — docReferences is opt-in (fljqi)", () => {
  it("without includeDocReferences no scope carries doc fields and no doc table is read", async () => {
    const db = graphDb([
      docEdge("docs/api.md", 10, { symbolId: "Shop::Api#fetch", relPath: "lib/api.rb" }, "fetch"),
      docEdge("docs/layout.md", 5, { relPath: "lib/api.rb" }, "lib/api.rb"),
    ]);
    const facade = facadeOver(db);

    const symbol = await facade.getCallers({ collection: "c", symbolId: "Shop::Api#fetch" });
    const tree = await facade.getCallers({ collection: "c", symbolId: "Shop::Api#fetch", depth: 2 });
    const file = await facade.getCallers({ collection: "c", relativePath: "lib/api.rb", includeDocReferences: false });

    expect(symbol).toMatchObject({ callers: [{ sourceSymbolId: "Shop::Client#get" }] });
    expect(file).toMatchObject({ relativePath: "lib/api.rb", importers: [] });
    for (const res of [symbol, tree, file]) {
      expect("docReferences" in res).toBe(false);
      expect("docReferencesTotal" in res).toBe(false);
    }
    expect(db.docReferencesToSymbols).not.toHaveBeenCalled();
    expect(db.docReferencesToFiles).not.toHaveBeenCalled();
  });
});
