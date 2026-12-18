import { describe, expect, it } from "vitest";

import {
  extractLinkMentions,
  extractSymbolMentions,
  genreOf,
  resolveLinkTarget,
  scoreLabelledDocEdges,
  stripBreadcrumb,
  summarizeDocEdgeYield,
  SymbolMentionIndex,
  type DocEdge,
  type LabelledDocEdgeRow,
  type RepoFileSet,
} from "../../scripts/lib/kv08a/doc-edges-core.js";

const mentionsOf = (text: string): string[] => extractSymbolMentions(text).map((m) => m.mention);

describe("extractSymbolMentions", () => {
  it("takes backticked qualified names, Class#method, Class.method, snake_case and CamelCase", () => {
    const text =
      "Call `Billing::InvoiceForm` then `Reranker#rerank` and `ClientPolicy.authorize!(@user, :x)`; " +
      "`create_demo_clients` runs, `PaymentGateway` too, `::Firm` is the root.";
    expect(mentionsOf(text)).toEqual([
      "Billing::InvoiceForm",
      "Reranker#rerank",
      "ClientPolicy.authorize!",
      "create_demo_clients",
      "PaymentGateway",
      "Firm",
    ]);
  });

  it("classifies the mention shape and its context", () => {
    const [qualified, instance, single, snake] = extractSymbolMentions("`A::B` and `Foo#bar` and `Widget` and `do_it`");
    expect(qualified).toMatchObject({ shape: "qualified", context: "backtick" });
    expect(instance).toMatchObject({ shape: "member", context: "backtick" });
    expect(single).toMatchObject({ shape: "camel", context: "backtick" });
    expect(snake).toMatchObject({ shape: "snake", context: "backtick" });
  });

  it("drops lone lowercase words, literals and non-identifier spans", () => {
    expect(mentionsOf("`firm` `nil` `true` `npm run build` `{ id: 1 }` `42` `x`")).toEqual([]);
  });

  it("keeps lowerCamel identifiers and reads a lowercase dotted chain by its tail", () => {
    const [camel, dotted] = extractSymbolMentions("`lookupSymbolIds` and `actor.firm_id`");
    expect(camel).toMatchObject({ mention: "lookupSymbolIds", shape: "lowerCamel" });
    expect(dotted).toMatchObject({ mention: "firm_id", shape: "dotted-tail", raw: "actor.firm_id" });
  });

  it("finds strongly qualified names in prose but not plain capitalised words", () => {
    const mentions = extractSymbolMentions("The Workflow engine calls Billing::Charge and Reranker#rerank here.");
    expect(mentions.map((m) => [m.mention, m.context])).toEqual([
      ["Billing::Charge", "prose"],
      ["Reranker#rerank", "prose"],
    ]);
  });

  it("does not read identifiers out of link URLs or plain web URLs in prose", () => {
    expect(mentionsOf("[see](docs/Foo::Bar.md) and https://example.com/A::B")).toEqual([]);
  });
});

describe("extractLinkMentions", () => {
  it("collects markdown links, autolinks and repo-looking paths", () => {
    const links = extractLinkMentions(
      "See [guide](../guide.md#setup) and <docs/a.md>, also `src/core/x.ts:42` and app/models/user.rb.",
    );
    expect(links.map((l) => [l.form, l.target, l.anchor])).toEqual([
      ["markdown", "../guide.md", "setup"],
      ["autolink", "docs/a.md", null],
      ["path", "src/core/x.ts", null],
      ["path", "app/models/user.rb", null],
    ]);
  });

  it("keeps external and anchor-only links so the funnel can count them", () => {
    const links = extractLinkMentions("[x](https://a.b/c) [y](#local) [z](mailto:a@b.c)");
    expect(links.map((l) => l.target)).toEqual(["https://a.b/c", "", "mailto:a@b.c"]);
  });
});

describe("resolveLinkTarget", () => {
  const files: RepoFileSet = {
    hasFile: (p) => ["docs/guide.md", "src/core/x.ts", "app/models/user.rb"].includes(p),
    hasDir: (p) => ["docs", "src", "src/core"].includes(p),
  };

  it("resolves relative to the doc directory, then the repo root", () => {
    expect(resolveLinkTarget("docs/sub/a.md", { target: "../guide.md", anchor: "setup" }, files)).toEqual({
      status: "resolved",
      path: "docs/guide.md",
      targetKind: "doc",
      anchor: "setup",
      match: "exact",
      candidates: 1,
    });
    expect(resolveLinkTarget("docs/a.md", { target: "src/core/x.ts", anchor: null }, files)).toMatchObject({
      status: "resolved",
      path: "src/core/x.ts",
      targetKind: "file",
    });
    expect(resolveLinkTarget("docs/a.md", { target: "/app/models/user.rb", anchor: null }, files)).toMatchObject({
      status: "resolved",
      path: "app/models/user.rb",
    });
  });

  it("marks a directory target, an external URL, an anchor-only link and a dead path", () => {
    expect(resolveLinkTarget("README.md", { target: "src/core/", anchor: null }, files)).toMatchObject({
      status: "resolved",
      targetKind: "dir",
    });
    expect(resolveLinkTarget("README.md", { target: "https://x.y", anchor: null }, files).status).toBe("external");
    expect(resolveLinkTarget("README.md", { target: "", anchor: "top" }, files).status).toBe("anchor-only");
    expect(resolveLinkTarget("README.md", { target: "nope/missing.ts", anchor: null }, files).status).toBe("dead");
  });

  it("resolves an abbreviated bare path by unique or ambiguous suffix when a suffix lookup is given", () => {
    const tracked = ["src/core/contracts/types/a.ts", "src/core/x.ts", "lib/x.ts"];
    const withSuffix: RepoFileSet = {
      ...files,
      filesEndingWith: (suffix) => tracked.filter((p) => p.endsWith(`/${suffix}`)),
    };
    expect(resolveLinkTarget("docs/a.md", { target: "contracts/types/a.ts", anchor: null }, withSuffix)).toMatchObject({
      status: "resolved",
      path: "src/core/contracts/types/a.ts",
      match: "unique-suffix",
      candidates: 1,
    });
    expect(resolveLinkTarget("docs/a.md", { target: "core/x.ts", anchor: null }, withSuffix)).toMatchObject({
      match: "unique-suffix",
    });
    expect(resolveLinkTarget("lib/a.md", { target: "nope/x.ts", anchor: null }, withSuffix).status).toBe("dead");
    // A docs-site route (`/usage/collections`) names a markdown page without its extension.
    const site: RepoFileSet = {
      hasFile: () => false,
      hasDir: () => false,
      filesEndingWith: (suffix) =>
        ["website/docs/usage/collections.md", "website/docs/architecture/index.md"].filter((p) =>
          p.endsWith(`/${suffix}`),
        ),
    };
    expect(resolveLinkTarget("website/docs/a.md", { target: "/usage/collections", anchor: null }, site)).toMatchObject({
      path: "website/docs/usage/collections.md",
      targetKind: "doc",
      match: "unique-suffix",
    });
    expect(resolveLinkTarget("website/docs/a.md", { target: "/architecture", anchor: null }, site)).toMatchObject({
      path: "website/docs/architecture/index.md",
    });
    expect(resolveLinkTarget("docs/a.md", { target: "contracts/types/a.ts", anchor: null }, files).status).toBe("dead");
  });
});

describe("SymbolMentionIndex", () => {
  const index = new SymbolMentionIndex([
    { symbolId: "Billing::Charge", shortName: "Charge", relPath: "app/billing/charge.rb", startLine: 1, endLine: 30 },
    {
      symbolId: "Billing::Charge#perform",
      shortName: "perform",
      relPath: "app/billing/charge.rb",
      startLine: 5,
      endLine: 9,
    },
    { symbolId: "Payments::Charge", shortName: "Charge", relPath: "app/payments/charge.rb", startLine: 1, endLine: 10 },
    { symbolId: "Reranker#rerank", shortName: "rerank", relPath: "src/reranker.ts", startLine: 10, endLine: 40 },
    {
      symbolId: "ClientPolicy",
      shortName: "ClientPolicy",
      relPath: "app/policies/client_policy.rb",
      startLine: 1,
      endLine: 50,
    },
    {
      symbolId: "create_demo_clients",
      shortName: "create_demo_clients",
      relPath: "lib/demo.rb",
      startLine: 3,
      endLine: 8,
    },
  ]);

  it("returns exact for a literal symbol id", () => {
    expect(index.resolve("Reranker#rerank", "member", "docs/a.md")).toMatchObject({
      resolution: "exact",
      candidates: 1,
      target: "Reranker#rerank",
      matchedPart: "full",
    });
  });

  it("returns unique-name for one qualified-suffix or short-name hit", () => {
    expect(index.resolve("Charge#perform", "member", "docs/a.md")).toMatchObject({
      resolution: "unique-name",
      target: "Billing::Charge#perform",
    });
  });

  it("returns ambiguous with the candidate count and picks the path-closest candidate", () => {
    expect(index.resolve("Charge", "camel", "app/payments/README.md")).toMatchObject({
      resolution: "ambiguous",
      candidates: 2,
      target: "Payments::Charge",
    });
  });

  it("falls back to the owner when the member is unknown", () => {
    expect(index.resolve("ClientPolicy.authorize!", "member", "docs/a.md")).toMatchObject({
      resolution: "exact",
      target: "ClientPolicy",
      matchedPart: "owner",
    });
  });

  it("returns null for an unknown name", () => {
    expect(index.resolve("NoSuchThing", "camel", "docs/a.md")).toBeNull();
  });
});

describe("stripBreadcrumb", () => {
  it("drops the multi-part breadcrumb and a leading ancestor-only heading the chunker prepends", () => {
    expect(stripBreadcrumb("# T > ## S — \n| a |")).toBe("| a |");
    expect(stripBreadcrumb("# Title\n## Effects\n- x")).toBe("## Effects\n- x");
    expect(stripBreadcrumb("# Title\n\n# Title\n## One\nbody")).toBe("# Title\n## One\nbody");
    expect(stripBreadcrumb("# Only\nbody text")).toBe("# Only\nbody text");
  });
});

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
