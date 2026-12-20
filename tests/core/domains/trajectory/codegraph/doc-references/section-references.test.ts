import { describe, expect, it } from "vitest";

import type { DocSection } from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import {
  createDocReferenceResolver,
  DOC_REFERENCE_REVISION,
  extractSectionReferences,
  type DocSectionReferenceEdge,
  type DocSymbolEntry,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const section = (relPath: string, text: string): DocSection => ({
  relPath,
  headingPath: ["Guide", "Billing"],
  startLine: 10,
  endLine: 20,
  text,
});
const at = { sectionStart: 10, sectionEnd: 20, headingPath: ["Guide", "Billing"] };

describe("extractSectionReferences", () => {
  const resolver = createDocReferenceResolver({
    symbols: [
      { symbolId: "Billing::Charge", shortName: "Charge", relPath: "app/billing/charge.rb", startLine: 1 },
      { symbolId: "Billing::Charge#perform", shortName: "perform", relPath: "app/billing/charge.rb", startLine: 5 },
      { symbolId: "Bench", shortName: "Bench", relPath: "tests/fixtures/bench.ts", startLine: 1 },
    ],
    filePaths: ["docs/guide.md", "docs/sub/a.md", "src/core/x.ts", "lib/keep.ts"],
  });

  it("emits accepted edges, deduplicated, with the section's location", () => {
    const text =
      "Calls `Billing::Charge#perform` and `Billing::Charge#perform` again.\n" +
      "See [guide](../guide.md), [self](./a.md) and src/core/x.ts.";
    const { edges } = extractSectionReferences(section("docs/sub/a.md", text), resolver);
    expect(edges).toEqual([
      {
        docRelPath: "docs/sub/a.md",
        ...at,
        kind: "link",
        mention: "../guide.md",
        targetSymbolId: null,
        targetRelPath: "docs/guide.md",
        resolution: "exact",
      },
      {
        docRelPath: "docs/sub/a.md",
        ...at,
        kind: "link",
        mention: "src/core/x.ts",
        targetSymbolId: null,
        targetRelPath: "src/core/x.ts",
        resolution: "exact",
      },
      {
        docRelPath: "docs/sub/a.md",
        ...at,
        kind: "symbol",
        mention: "Billing::Charge#perform",
        targetSymbolId: "Billing::Charge#perform",
        targetRelPath: "app/billing/charge.rb",
        resolution: "exact",
      },
    ]);
  });

  it("drops a resolved reference the gates reject without calling it broken", () => {
    const { edges, broken } = extractSectionReferences(section("docs/a.md", "Run `Bench` first."), resolver);
    expect(edges).toEqual([]);
    expect(broken).toEqual([]);
  });

  it("reports path-shaped and qualified mentions that resolve to nothing as broken", () => {
    const text =
      "Moved: [old](./gone.md), lib/nope/y.ts and `Billing::Charge#refund`; `Billing::Charge#refund` twice.\n" +
      "Not broken: `NoSuchHelper`, `created_on`, `Missing::Thing`, [site](https://x.y/z), [top](#here), <https://a.b/c>.";
    const { broken } = extractSectionReferences(section("docs/sub/a.md", text), resolver);
    expect(broken).toEqual([
      { docRelPath: "docs/sub/a.md", ...at, kind: "link", mention: "./gone.md" },
      { docRelPath: "docs/sub/a.md", ...at, kind: "link", mention: "lib/nope/y.ts" },
      { docRelPath: "docs/sub/a.md", ...at, kind: "symbol", mention: "Billing::Charge#refund" },
    ]);
  });

  it("never calls a bare markdown link target that is not path-shaped broken", () => {
    const { broken } = extractSectionReferences(section("docs/a.md", "[see](somewhere)"), resolver);
    expect(broken).toEqual([]);
  });

  it("hands every candidate to the uniqueness gate for an ambiguous mention", () => {
    const ambiguous = createDocReferenceResolver({
      symbols: [
        { symbolId: "Pdf#renderPdf", shortName: "renderPdf", relPath: "app/services/billing/a.ts", startLine: 1 },
        { symbolId: "Print#renderPdf", shortName: "renderPdf", relPath: "app/services/billing/b.ts", startLine: 1 },
        { symbolId: "Shared#renderCsv", shortName: "renderCsv", relPath: "app/services/billing/c.ts", startLine: 1 },
        { symbolId: "Other#renderCsv", shortName: "renderCsv", relPath: "app/models/d.ts", startLine: 1 },
      ],
      filePaths: [],
    });
    const { edges } = extractSectionReferences(
      section("app/services/billing/docs/a.md", "`renderPdf` and `renderCsv`"),
      ambiguous,
    );
    expect(edges.map((e) => [e.mention, e.targetSymbolId, e.resolution])).toEqual([
      ["renderCsv", "Shared#renderCsv", "ambiguous"],
    ]);
  });

  it("exposes the revision the builder stamps", () => {
    expect(DOC_REFERENCE_REVISION).toBe(11);
  });
});

describe("extractSectionReferences — broken-detection precision (kv08a T7)", () => {
  const brokenOf = (resolver: ReturnType<typeof createDocReferenceResolver>, relPath: string, text: string) =>
    extractSectionReferences(section(relPath, text), resolver).broken.map((row) => [row.kind, row.mention]);
  const edgesOf = (resolver: ReturnType<typeof createDocReferenceResolver>, relPath: string, text: string) =>
    extractSectionReferences(section(relPath, text), resolver).edges.map((row) => [
      row.kind,
      row.mention,
      row.targetSymbolId ?? row.targetRelPath,
      row.resolution,
    ]);

  it("D1 reads a dotted mention ending in a file extension as a file name: unique basename → edge, else dropped, never broken", () => {
    const resolver = createDocReferenceResolver({
      symbols: [],
      filePaths: ["plugins/x/skills/a/SKILL.md", "README.md", "docs/README.md", "src/foo.ts"],
    });
    const text = "Read `SKILL.md`, `README.md`, AGENTS.md, CLAUDE.md and `foo.ts`.";
    expect(brokenOf(resolver, "docs/a.md", text)).toEqual([]);
    expect(edgesOf(resolver, "docs/a.md", text)).toEqual([
      ["link", "SKILL.md", "plugins/x/skills/a/SKILL.md", "unique-name"],
      ["link", "foo.ts", "src/foo.ts", "unique-name"],
    ]);
  });

  it("D2 checks a missed path against pathExists (doc-relative and root, dirs included) before calling it broken", () => {
    const onDisk = new Set(["scripts/gen-docs.ts", "harness/runs.json", "workspace/tmp"]);
    const resolver = createDocReferenceResolver({
      symbols: [],
      filePaths: ["docs/a.md", "lib/keep.ts"],
      pathExists: (repoRelPath) => onDisk.has(repoRelPath),
    });
    const text = "[gen](../scripts/gen-docs.ts), harness/runs.json, workspace/tmp/ and lib/nope/y.ts";
    expect(brokenOf(resolver, "docs/a.md", text)).toEqual([["link", "lib/nope/y.ts"]]);
    expect(edgesOf(resolver, "docs/a.md", text)).toEqual([]);
  });

  it("D2 without pathExists keeps the previous behaviour: every miss is broken", () => {
    const resolver = createDocReferenceResolver({
      symbols: [],
      filePaths: ["docs/a.md", "scripts/keep.ts", "harness/keep.json", "workspace/keep.txt", "lib/keep.ts"],
    });
    const text = "[gen](../scripts/gen-docs.ts), harness/runs.json, workspace/tmp/ and lib/nope/y.ts";
    expect(brokenOf(resolver, "docs/a.md", text)).toEqual([
      ["link", "../scripts/gen-docs.ts"],
      ["link", "harness/runs.json"],
      ["link", "workspace/tmp/"],
      ["link", "lib/nope/y.ts"],
    ]);
  });

  it("D3 resolves an extensionless Docusaurus link through .md / .mdx / index.md / README.md", () => {
    const resolver = createDocReferenceResolver({
      symbols: [],
      filePaths: ["website/docs/spec/data-model.md", "website/docs/guide/intro.mdx", "website/docs/spec/plan.md"],
    });
    const text = "[dm](./data-model) and [intro](../guide/intro) but [x](./missing-page)";
    expect(edgesOf(resolver, "website/docs/spec/plan.md", text)).toEqual([
      ["link", "./data-model", "website/docs/spec/data-model.md", "exact"],
      ["link", "../guide/intro", "website/docs/guide/intro.mdx", "exact"],
    ]);
    expect(brokenOf(resolver, "website/docs/spec/plan.md", text)).toEqual([["link", "./missing-page"]]);
  });

  it("D4 matches an unanchored multi-segment path by path-segment suffix: unique → edge, several → neither", () => {
    const resolver = createDocReferenceResolver({
      symbols: [],
      filePaths: [
        "src/core/domains/ingest/x.ts",
        "src/core/primitives/paths/file-classification/a.ts",
        "src/core/domains/trajectory/git/a.ts",
        "tests/core/domains/trajectory/git/a.test.ts",
        "nowhere/keep.ts",
      ],
    });
    const text =
      "See domains/ingest/, core/primitives/paths/file-classification/, trajectory/git/ and nowhere/at-all/.";
    expect(edgesOf(resolver, "docs/a.md", text)).toEqual([
      ["link", "domains/ingest/", "src/core/domains/ingest", "unique-name"],
      [
        "link",
        "core/primitives/paths/file-classification/",
        "src/core/primitives/paths/file-classification",
        "unique-name",
      ],
    ]);
    expect(brokenOf(resolver, "docs/a.md", text)).toEqual([["link", "nowhere/at-all/"]]);
  });

  it("D5 calls a qualified symbol broken only when its container resolves in the project and the member does not", () => {
    const resolver = createDocReferenceResolver({
      symbols: [
        { symbolId: "Billing::Charge", shortName: "Charge", relPath: "app/billing/charge.rb", startLine: 1 },
        { symbolId: "Billing::Charge#perform", shortName: "perform", relPath: "app/billing/charge.rb", startLine: 5 },
      ],
      filePaths: [],
    });
    const text =
      "`A::B`, `Foo#bar`, `Class.static`, `Receiver#Method`, `Promise.all`, `ActiveRecord::QueryMethods`, " +
      "`FSWatcher#close`, `Billing::Charge#refund`, `Charge#void` and `Billing::Charge#perform`.";
    expect(brokenOf(resolver, "docs/a.md", text)).toEqual([
      ["symbol", "Billing::Charge#refund"],
      ["symbol", "Charge#void"],
    ]);
  });
});

describe("extractSectionReferences — short-name precision (bbkic)", () => {
  const sym = (symbolId: string, relPath: string): DocSymbolEntry => ({
    symbolId,
    shortName: symbolId.split(/::|\.|#/u).pop() ?? symbolId,
    relPath,
    startLine: 1,
    endLine: 9,
  });
  const resolver = createDocReferenceResolver({
    symbols: [
      // B1: one symbol id defined in two files (a Ruby model and a TS prototype model).
      sym("Firm", "app/models/firm.rb"),
      sym("Firm", "app/javascript/prototypes/billing/models/firm.ts"),
      // B2: the only in-project class whose short name is a builtin type word.
      sym("Crm::CustomFields::Types::String", "app/models/crm/custom_fields/types/string.rb"),
      // Controls.
      sym("Billing::Charge", "app/models/billing/charge.rb"),
      sym("Billing::Charge#refund", "app/models/billing/charge.rb"),
      sym("Billing::Charge#issueRefund", "app/models/billing/charge.rb"),
      sym("ClientPolicy", "app/policies/client_policy.rb"),
    ],
    filePaths: [],
  });
  const edgesOf = (relPath: string, text: string): string[][] =>
    extractSectionReferences(section(relPath, text), resolver).edges.map((row) => [
      row.mention,
      row.targetSymbolId ?? "",
      row.resolution,
    ]);

  it("B1 reads a bare mention of a symbol id defined in two files as ambiguous, so a repo-level doc keeps no edge", () => {
    expect(resolver.symbols.resolve("Firm", "camel", "docs/workflow/a.md")).toMatchObject({
      resolution: "ambiguous",
      candidates: 2,
      candidatePaths: expect.arrayContaining([
        "app/models/firm.rb",
        "app/javascript/prototypes/billing/models/firm.ts",
      ]) as unknown,
    });
    expect(edgesOf("docs/workflow/a.md", "Every `Firm` owns clients.")).toEqual([]);
  });

  it("B1 keeps a duplicated id when the doc's locality root holds exactly one of its files", () => {
    expect(edgesOf("app/javascript/prototypes/billing/docs/a.md", "The `Firm` model.")).toEqual([
      ["Firm", "Firm", "ambiguous"],
    ]);
  });

  it("B2 never resolves a builtin type word through a unique short name", () => {
    expect(resolver.symbols.resolve("String", "camel", "docs/workflow/a.md")).toBeNull();
    const { edges, broken } = extractSectionReferences(
      section("docs/workflow/a.md", "| name | `String` | the label |"),
      resolver,
    );
    expect(edges).toEqual([]);
    expect(broken).toEqual([]);
  });

  it("B2 keeps an exact builtin-named symbol only from a doc whose locality root contains it", () => {
    const local = createDocReferenceResolver({
      symbols: [sym("Error", "src/core/errors/error.ts"), sym("Other", "src/core/errors/other.ts")],
      filePaths: [],
    });
    const targets = (relPath: string): unknown[] =>
      extractSectionReferences(section(relPath, "Throws `Error`."), local).edges.map((row) => row.targetSymbolId);
    expect(targets("src/core/errors/README.md")).toEqual(["Error"]);
    expect(targets("docs/guide.md")).toEqual([]);
  });

  it("still resolves a qualified member, a bare class with one exact id and a bare member beside its owner", () => {
    expect(edgesOf("docs/a.md", "`Billing::Charge#refund` and `ClientPolicy`.")).toEqual([
      ["Billing::Charge#refund", "Billing::Charge#refund", "exact"],
      ["ClientPolicy", "ClientPolicy", "exact"],
    ]);
    expect(edgesOf("docs/a.md", "`Charge` exposes `issueRefund`.")).toContainEqual([
      "issueRefund",
      "Billing::Charge#issueRefund",
      "unique-name",
    ]);
  });
});

describe("extractSectionReferences — outside-root links (bd tea-rags-mcp-ac9l0 F9)", () => {
  const resolver = createDocReferenceResolver({
    symbols: [],
    filePaths: ["README.md", "docs/a.md", "src/a.ts"],
    pathExists: () => false,
  });

  it("stores a link escaping the project root neither as an edge nor as broken", () => {
    const refs = extractSectionReferences(section("README.md", "See [up](../../x.ts) and ../../y/z.ts."), resolver);
    expect(refs.edges).toEqual([]);
    expect(refs.broken).toEqual([]);
  });

  it("keeps an in-root ../ link an edge and an in-root miss broken", () => {
    const refs = extractSectionReferences(
      section("docs/a.md", "See [a](../src/a.ts) and [b](../src/nope.ts)."),
      resolver,
    );
    expect(refs.edges.map((e) => e.targetRelPath)).toEqual(["src/a.ts"]);
    expect(refs.broken.map((b) => b.mention)).toEqual(["../src/nope.ts"]);
  });
});

describe("extractSectionReferences — site routes, ancestor paths and example paths", () => {
  const resolver = createDocReferenceResolver({
    symbols: [],
    filePaths: [
      "website/docs/usage/y.md",
      "website/docs/agent-integration/mental-model.md",
      "website/docs/index.mdx",
      "plugins/tea-rags/skills/ddg/SKILL.md",
      "plugins/tea-rags/skills/ddg/references/step-7-verify.md",
      "src/core/x.ts",
    ],
    pathExists: (relPath) => relPath === "website/docs/blog-only/post.md",
  });
  const refsOf = (relPath: string, text: string) => {
    const refs = extractSectionReferences(section(relPath, text), resolver);
    return { edges: refs.edges.map((e) => [e.mention, e.targetRelPath]), broken: refs.broken.map((b) => b.mention) };
  };

  it("links an absolute route and the site root to the docs pages they denote", () => {
    expect(refsOf("website/docs/usage/y.md", "[m](/agent-integration/mental-model#why) and [home](/)")).toEqual({
      edges: [
        ["/agent-integration/mental-model#why", "website/docs/agent-integration/mental-model.md"],
        ["/", "website/docs/index.mdx"],
      ],
      broken: [],
    });
  });

  it("links a path written relative to a doc ancestor", () => {
    expect(refsOf("plugins/tea-rags/skills/ddg/SKILL.md", "Read `references/step-7-verify.md`.")).toEqual({
      edges: [["references/step-7-verify.md", "plugins/tea-rags/skills/ddg/references/step-7-verify.md"]],
      broken: [],
    });
  });

  it("stores an example path of another project neither as an edge nor as broken", () => {
    expect(refsOf("docs/guide.md", "Put it in `app/services/` or db/schema.rb, see admin/action_log.rb:21.")).toEqual({
      edges: [],
      broken: [],
    });
  });

  it("keeps a moved path whose first directory exists broken, and a route found only on disk unbroken", () => {
    expect(
      refsOf("website/docs/usage/y.md", "[r](/agent-integration/gone), src/core/old.ts and [p](/blog-only/post)"),
    ).toEqual({ edges: [], broken: ["/agent-integration/gone", "src/core/old.ts"] });
  });
});

describe("extractSectionReferences — directory links keep their kind (bd tea-rags-mcp-bwilt)", () => {
  const resolver = createDocReferenceResolver({
    symbols: [],
    filePaths: ["docs/x.md", "docs/other.md", "pkg/a.ts", "pkg/b.ts", "src/y.ts"],
  });
  const edgesOf = (text: string): DocSectionReferenceEdge[] =>
    extractSectionReferences(section("docs/x.md", text), resolver).edges;

  it("carries targetKind dir on a link to a directory", () => {
    expect(edgesOf("See [x](../pkg/).")).toEqual([
      expect.objectContaining({ kind: "link", targetSymbolId: null, targetRelPath: "pkg", targetKind: "dir" }),
    ]);
  });

  it("leaves file and doc link edges in their stored shape", () => {
    const edges = edgesOf("See [y](../src/y.ts) and [o](./other.md).");
    expect(edges.map((edge) => edge.targetRelPath)).toEqual(["src/y.ts", "docs/other.md"]);
    expect(edges.every((edge) => !("targetKind" in edge))).toBe(true);
  });
});
