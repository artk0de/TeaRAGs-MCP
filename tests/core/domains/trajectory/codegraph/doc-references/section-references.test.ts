import { describe, expect, it } from "vitest";

import type { DocSection } from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import {
  createDocReferenceResolver,
  DOC_REFERENCE_REVISION,
  extractSectionReferences,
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
    filePaths: ["docs/guide.md", "docs/sub/a.md", "src/core/x.ts"],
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
    expect(DOC_REFERENCE_REVISION).toBe(2);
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
      filePaths: ["docs/a.md"],
      pathExists: (repoRelPath) => onDisk.has(repoRelPath),
    });
    const text = "[gen](../scripts/gen-docs.ts), harness/runs.json, workspace/tmp/ and lib/nope/y.ts";
    expect(brokenOf(resolver, "docs/a.md", text)).toEqual([["link", "lib/nope/y.ts"]]);
    expect(edgesOf(resolver, "docs/a.md", text)).toEqual([]);
  });

  it("D2 without pathExists keeps the previous behaviour: every miss is broken", () => {
    const resolver = createDocReferenceResolver({ symbols: [], filePaths: ["docs/a.md"] });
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
