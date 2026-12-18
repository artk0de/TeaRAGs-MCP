import { describe, expect, it } from "vitest";

import {
  acceptDocReference,
  docLocalityRoot,
  extractLinkMentions,
  extractSymbolMentions,
  genreOf,
  resolveLinkTarget,
  scoreLabelledDocEdges,
  stripBreadcrumb,
  summarizeDocEdgeYield,
  summarizeDocReferenceRescore,
  SymbolMentionIndex,
  type DocEdge,
  type DocReferenceContext,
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

// ---------------------------------------------------------------------------
// Acceptance gates (bd tea-rags-mcp-kv08a)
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
const verdictOf = (e: DocEdge): { accepted: boolean; rule: string } => acceptDocReference(e, gateContext);

describe("docLocalityRoot", () => {
  it("is the doc's directory cut at its first doc-container segment, when code lives under it", () => {
    expect(docLocalityRoot("app/services/billing/docs/glossary/bills.md", gateContext)).toBe("app/services/billing");
    expect(docLocalityRoot("app/services/billing/.claude/references/x.md", gateContext)).toBe("app/services/billing");
    expect(docLocalityRoot("app/services/billing/CLAUDE.md", gateContext)).toBe("app/services/billing");
  });

  it("is null for a doc tree with no code under it and for a top-level docs tree", () => {
    expect(docLocalityRoot("docs/superpowers/plans/p.md", gateContext)).toBeNull();
    expect(docLocalityRoot("plugins/x/rules/guide.md", gateContext)).toBeNull();
    expect(docLocalityRoot("README.md", gateContext)).toBeNull();
  });
});

describe("acceptDocReference — links", () => {
  it("keeps exact and unique-suffix links", () => {
    expect(verdictOf(linkEdge({ resolution: "exact" }))).toEqual({ accepted: true, rule: "link:resolved" });
    expect(verdictOf(linkEdge({ resolution: "unique-name" }))).toEqual({ accepted: true, rule: "link:resolved" });
  });

  it("keeps an ambiguous link only when its target lies under the doc's locality root", () => {
    const local = linkEdge({
      resolution: "ambiguous",
      sourcePath: "app/services/billing/docs/a.md",
      targetPath: "app/services/billing/lib/sources.ts",
    });
    const remote = linkEdge({
      resolution: "ambiguous",
      sourcePath: "docs/superpowers/specs/s.md",
      targetPath: "src/core/strategies/index.ts",
    });
    expect(verdictOf(local)).toEqual({ accepted: true, rule: "link:ambiguous-local" });
    expect(verdictOf(remote)).toEqual({ accepted: false, rule: "link:ambiguous-remote" });
  });

  it("rejects a link into a fixture / benchmark / dummy-app tree but keeps a link to a test file", () => {
    expect(verdictOf(linkEdge({ targetPath: "spec/dummy/config/routes.rb" }))).toEqual({
      accepted: false,
      rule: "link:fixture-target",
    });
    expect(verdictOf(linkEdge({ targetPath: "tests/core/x.test.ts" }))).toEqual({
      accepted: true,
      rule: "link:resolved",
    });
  });

  it("leaves doc→doc links alone (they are not doc→code references)", () => {
    expect(verdictOf(linkEdge({ targetKind: "doc", resolution: "ambiguous", targetPath: "docs/x.md" }))).toEqual({
      accepted: true,
      rule: "link:doc-target",
    });
  });
});

describe("acceptDocReference — qualified symbol mentions", () => {
  it("keeps a qualified / member mention whose full name resolved, at any resolution", () => {
    for (const resolution of ["exact", "unique-name", "ambiguous"] as const) {
      expect(verdictOf(symbolEdge({ shape: "member", mention: "Registry.lookup", resolution }))).toEqual({
        accepted: true,
        rule: "symbol:qualified",
      });
    }
  });

  it("keeps an owner-only member match unless the owner itself was ambiguous", () => {
    const owner = { shape: "member", matchedPart: "owner", mention: "Field#resolve_proc" } as const;
    expect(verdictOf(symbolEdge({ ...owner, resolution: "unique-name" }))).toEqual({
      accepted: true,
      rule: "symbol:owner-only",
    });
    expect(verdictOf(symbolEdge({ ...owner, resolution: "ambiguous" }))).toEqual({
      accepted: false,
      rule: "symbol:owner-only-ambiguous",
    });
  });

  it("keeps a lowercase-receiver mention only when the receiver names the target's owner", () => {
    const base = { shape: "dotted-tail", resolution: "unique-name" } as const;
    expect(verdictOf(symbolEdge({ ...base, mention: "order.paid?", target: "Order#paid?" }))).toEqual({
      accepted: true,
      rule: "symbol:receiver-match",
    });
    expect(
      verdictOf(symbolEdge({ ...base, mention: "context.response_extensions", target: "GraphQL::Query::Context#x" })),
    ).toMatchObject({ accepted: true });
    expect(
      verdictOf(symbolEdge({ ...base, mention: "intake.form_completed", target: "Shop::ReceiptMailer#x" })),
    ).toEqual({ accepted: false, rule: "symbol:receiver-mismatch" });
    expect(verdictOf(symbolEdge({ ...base, mention: "chunkPhase.onBatch", target: "FilePhase#onBatch" }))).toEqual({
      accepted: false,
      rule: "symbol:receiver-mismatch",
    });
  });
});

describe("acceptDocReference — bare identifiers", () => {
  it("rejects a bare snake_case mention as schema vocabulary, but not a ?/! predicate", () => {
    expect(verdictOf(symbolEdge({ shape: "snake", mention: "created_on", resolution: "unique-name" }))).toEqual({
      accepted: false,
      rule: "symbol:schema-vocabulary",
    });
    expect(verdictOf(symbolEdge({ shape: "snake", mention: "discounts_enabled?", resolution: "unique-name" }))).toEqual(
      { accepted: true, rule: "symbol:bare" },
    );
  });

  it("rejects a target bound inside a function (lowercase owner): a local, param or nested def", () => {
    expect(verdictOf(symbolEdge({ shape: "lowerCamel", mention: "fileLines", target: "enrichRow.fileLines" }))).toEqual(
      { accepted: false, rule: "symbol:local-binding" },
    );
  });

  it("keeps an ambiguous bare mention only when the chosen candidate is under the doc's locality root", () => {
    const local = symbolEdge({
      resolution: "ambiguous",
      sourcePath: "app/services/billing/CLAUDE.md",
      targetPath: "app/services/billing/template/render.rb",
    });
    expect(verdictOf(local)).toEqual({ accepted: true, rule: "symbol:bare-ambiguous-local" });
    expect(verdictOf(symbolEdge({ resolution: "ambiguous", shape: "lowerCamel", mention: "fanOut" }))).toEqual({
      accepted: false,
      rule: "symbol:bare-ambiguous",
    });
  });

  it("rejects a bare mention from a doc embedded in a code tree when the target lies outside that tree", () => {
    const embedded = { sourcePath: "app/services/billing/docs/a.md", resolution: "exact" } as const;
    expect(verdictOf(symbolEdge({ ...embedded, targetPath: "app/services/billing/x.rb" }))).toEqual({
      accepted: true,
      rule: "symbol:bare",
    });
    expect(verdictOf(symbolEdge({ ...embedded, targetPath: "app/models/x.rb" }))).toEqual({
      accepted: false,
      rule: "symbol:bare-embedded-remote",
    });
  });

  it("treats a single top-level directory as the repo, not as a locality root", () => {
    const topLevel: DocReferenceContext = { hasCodeUnder: (dir) => dir === "website" || codeDirs.has(dir) };
    expect(docLocalityRoot("website/docs/architecture/data-model.md", topLevel)).toBeNull();
    expect(
      acceptDocReference(symbolEdge({ sourcePath: "website/docs/a.md", targetPath: "src/core/x.ts" }), topLevel),
    ).toEqual({ accepted: true, rule: "symbol:bare" });
  });

  it("keeps a bare mention from an embedded doc whose target sits in the same domain past the shared prefix", () => {
    const domainContext: DocReferenceContext = {
      hasCodeUnder: (dir) => dir.startsWith("app/") || dir.startsWith("web/"),
    };
    const crossLayer = symbolEdge({
      sourcePath: "app/services/billing/gateway/CLAUDE.md",
      targetPath: "app/models/billing/invoice.rb",
    });
    expect(acceptDocReference(crossLayer, domainContext)).toEqual({
      accepted: true,
      rule: "symbol:bare-embedded-domain",
    });
    const siblingFork = symbolEdge({
      sourcePath: "web/prototypes/gallery/dash/artifacts/CHANGELOG.md",
      targetPath: "web/prototypes/gallery/dash-2/data/aggregates.ts",
    });
    expect(acceptDocReference(siblingFork, domainContext)).toEqual({
      accepted: false,
      rule: "symbol:bare-embedded-remote",
    });
    const otherModule = symbolEdge({
      sourcePath: "web/prototypes/gallery/dash/DECISIONS.md",
      targetPath: "web/app/modules/core/helpers/session.ts",
    });
    expect(acceptDocReference(otherModule, domainContext)).toMatchObject({ accepted: false });
  });

  it("keeps an exact / unique bare mention from a doc tree with no code under it", () => {
    expect(verdictOf(symbolEdge({ sourcePath: "docs/superpowers/plans/p.md", resolution: "unique-name" }))).toEqual({
      accepted: true,
      rule: "symbol:bare",
    });
  });
});

describe("acceptDocReference — test and fixture targets", () => {
  it("rejects a symbol defined under a fixture / benchmark tree", () => {
    expect(
      verdictOf(symbolEdge({ shape: "member", targetPath: ".claude-plugin/.benchmarks/x/fixtures/main.py" })),
    ).toEqual({ accepted: false, rule: "symbol:fixture-target" });
  });

  it("rejects a symbol defined in a test file unless the doc is itself a test doc", () => {
    expect(verdictOf(symbolEdge({ shape: "member", targetPath: "tests/core/x.test.ts" }))).toEqual({
      accepted: false,
      rule: "symbol:test-target",
    });
    expect(
      verdictOf(symbolEdge({ shape: "member", sourcePath: "tests/README.md", targetPath: "tests/core/x.test.ts" })),
    ).toEqual({ accepted: true, rule: "symbol:qualified" });
  });
});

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
