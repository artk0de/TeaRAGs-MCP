import { describe, expect, it } from "vitest";

// The pure extraction / resolution / acceptance tests moved with their code to
// tests/core/domains/trajectory/codegraph/doc-references/ (bd tea-rags-mcp-kv08a).
import {
  genreOf,
  reresolveSymbolEdge,
  scoreLabelledDocEdges,
  summarizeDocEdgeYield,
  summarizeDocReferenceRescore,
  SymbolMentionIndex,
  type DocEdge,
  type DocReferenceContext,
  type LabelledDocEdgeRow,
} from "../../scripts/lib/kv08a/doc-edges-core.js";

describe("genreOf", () => {
  it("keys a doc by its first two directories", () => {
    expect(genreOf(".domain_context/domain_docs/workflow/README.md")).toBe(".domain_context/domain_docs");
    expect(genreOf("docs/a.md")).toBe("docs");
    expect(genreOf("README.md")).toBe("(root)");
  });
});

const edge = (over: Partial<DocEdge>): DocEdge => ({
  kind: "symbol",
  sourcePointId: "p1",
  sourcePath: "docs/a.md",
  sourceHeading: "A",
  mention: "Foo",
  targetKind: "symbol",
  target: "Foo",
  candidates: 1,
  resolution: "exact",
  ...over,
});

describe("summarizeDocEdgeYield", () => {
  it("counts files and sections with at least one edge, per kind, per genre, and the funnel", () => {
    const sections = [
      { pointId: "p1", relativePath: "docs/a.md" },
      { pointId: "p2", relativePath: "docs/a.md" },
      { pointId: "p3", relativePath: "guides/b.md" },
      { pointId: "p4", relativePath: "guides/c.md" },
    ];
    const edges = [
      edge({ sourcePointId: "p1" }),
      edge({ sourcePointId: "p3", sourcePath: "guides/b.md", kind: "link", targetKind: "doc", target: "x.md" }),
    ];
    const funnel = { symbol: { mentions: 5, exact: 1, "unique-name": 0, ambiguous: 0, unresolved: 4 } };
    const report = summarizeDocEdgeYield(sections, edges, funnel);
    expect(report.totals).toEqual({ files: 3, sections: 4 });
    expect(report.any).toMatchObject({ files: 2, sections: 2, filesPct: 2 / 3, sectionsPct: 0.5 });
    expect(report.byKind.symbol).toMatchObject({ files: 1, sections: 1 });
    expect(report.byKind.link).toMatchObject({ files: 1, sections: 1 });
    expect(report.code).toMatchObject({ files: 1, sections: 1 });
    expect(report.byGenre.guides).toMatchObject({ files: 2, filesWithEdge: 1, sections: 2, sectionsWithEdge: 1 });
    expect(report.funnel).toBe(funnel);
  });
});

describe("scoreLabelledDocEdges", () => {
  const row = (stratum: string, label: LabelledDocEdgeRow["label"]): LabelledDocEdgeRow => ({
    stratum,
    kind: stratum.split("|")[0] ?? "",
    resolution: stratum.split("|")[1] ?? "",
    label,
  });

  it("scores precision per stratum, weights by pool share and reports unsure as an interval", () => {
    const rows = [
      row("symbol|exact", "correct"),
      row("symbol|exact", "correct"),
      row("symbol|ambiguous", "wrong"),
      row("symbol|ambiguous", "unsure"),
      row("link|exact", null),
    ];
    const score = scoreLabelledDocEdges(rows, {
      total: 100,
      byStratum: { "symbol|exact": 80, "symbol|ambiguous": 20 },
    });
    expect(score.labelled).toBe(4);
    expect(score.byStratum["symbol|exact"]).toMatchObject({ correct: 2, wrong: 0, unsure: 0, precision: 1 });
    expect(score.byStratum["symbol|ambiguous"]).toMatchObject({ correct: 0, wrong: 1, unsure: 1, precision: 0 });
    expect(score.overall.precision).toBeCloseTo(2 / 3);
    expect(score.overall.unsureInterval).toEqual([0.5, 0.75]);
    expect(score.weighted?.precision).toBeCloseTo(0.8);
    expect(score.byKind.symbol?.precision).toBeCloseTo(2 / 3);
  });
});

// ---------------------------------------------------------------------------
// Acceptance gates (bd tea-rags-mcp-kv08a) — the rescore harness over spike edges
// ---------------------------------------------------------------------------

/** A repo whose code lives under `app/services/billing`, `app/models` and `src/core`. */
const codeDirs = new Set(["app", "app/services", "app/services/billing", "app/models", "src", "src/core"]);
const gateContext: DocReferenceContext = { hasCodeUnder: (dir) => codeDirs.has(dir) };

const linkEdge = (over: Partial<DocEdge>): DocEdge =>
  edge({
    kind: "link",
    targetKind: "file",
    form: "path",
    mention: "x.ts",
    target: "x.ts",
    targetPath: "x.ts",
    ...over,
  });
const symbolEdge = (over: Partial<DocEdge>): DocEdge =>
  edge({ shape: "camel", matchedPart: "full", targetPath: "src/core/foo.ts", ...over });

describe("summarizeDocReferenceRescore", () => {
  const labelled = (e: DocEdge, label: "correct" | "wrong" | "unsure"): { edge: DocEdge; label: typeof label } => ({
    edge: e,
    label,
  });

  it("scores kept doc→code edges per stratum, re-weights them to the kept pool, and reports the yield", () => {
    const keepA = symbolEdge({ sourcePointId: "s1", sourcePath: "docs/a.md" });
    const keepB = symbolEdge({ sourcePointId: "s1", sourcePath: "docs/a.md", mention: "Bar", target: "Bar" });
    const drop = symbolEdge({ sourcePointId: "s2", sourcePath: "docs/b.md", shape: "snake", mention: "created_on" });
    const docLink = linkEdge({ sourcePointId: "s3", targetKind: "doc", targetPath: "docs/x.md" });
    const report = summarizeDocReferenceRescore({
      labelled: [labelled(keepA, "correct"), labelled(keepB, "unsure"), labelled(drop, "wrong")],
      edges: [keepA, keepB, keepA, drop, docLink],
      sections: { docs: 3 },
      context: gateContext,
    });
    expect(report.labelled.kept).toMatchObject({ correct: 1, wrong: 0, unsure: 1 });
    expect(report.labelled.dropped).toMatchObject({ correct: 0, wrong: 1, unsure: 0 });
    expect(report.byRule["symbol:schema-vocabulary"]).toMatchObject({ pool: 1, wrong: 1 });
    expect(report.pool).toMatchObject({ codeBefore: 4, codeKept: 3 });
    expect(report.weighted.precision).toBe(1);
    expect(report.weighted.unsureInterval).toEqual([0.5, 1]);
    expect(report.yield.sectionsBefore).toBe(2);
    expect(report.yield.sectionsAfter).toBe(1);
    expect(report.yield.byGenre.docs).toMatchObject({ sections: 3, before: 2, after: 1 });
  });
});

describe("reresolveSymbolEdge", () => {
  const index = new SymbolMentionIndex([
    { symbolId: "Foo", shortName: "Foo", relPath: "src/core/foo.ts", startLine: 3, endLine: 9 },
  ]);

  it("re-resolves a symbol edge from its section text against the given symbol table", () => {
    const stale = symbolEdge({
      mention: "Foo",
      target: "Old::Foo",
      targetPath: "lib/old.rb",
      resolution: "unique-name",
    });
    const out = reresolveSymbolEdge(stale, "See `Foo` here.", index);
    expect(out.outcome).toBe("retargeted");
    expect(out.edge).toMatchObject({ target: "Foo", targetPath: "src/core/foo.ts", resolution: "exact" });
    expect(out.edge?.candidatePaths).toEqual(["src/core/foo.ts"]);
  });

  it("reads the same symbol id in another file as a retarget (an id is unique per file only)", () => {
    const moved = symbolEdge({ mention: "Foo", target: "Foo", targetPath: "lib/foo.rb", resolution: "exact" });
    expect(reresolveSymbolEdge(moved, "`Foo`", index).outcome).toBe("retargeted");
  });

  it("marks an edge whose mention no longer resolves, and leaves link edges and edges without text alone", () => {
    const gone = symbolEdge({ mention: "Gone", target: "Gone" });
    expect(reresolveSymbolEdge(gone, "`Gone`", index)).toEqual({ outcome: "unresolved", edge: null });
    const link = linkEdge({});
    expect(reresolveSymbolEdge(link, "x", index)).toEqual({ outcome: "same", edge: link });
    expect(reresolveSymbolEdge(gone, undefined, index)).toEqual({ outcome: "no-section", edge: gone });
  });

  it("counts an unresolved edge as dropped by the `symbol:unresolved` rule", () => {
    const report = summarizeDocReferenceRescore({
      labelled: [{ edge: symbolEdge({ unresolved: true }), label: "wrong" }],
      edges: [symbolEdge({ unresolved: true })],
      sections: { docs: 1 },
      context: gateContext,
    });
    expect(report.byRule["symbol:unresolved"]).toMatchObject({ accepted: false, pool: 1, wrong: 1 });
    expect(report.pool.codeKept).toBe(0);
  });
});
