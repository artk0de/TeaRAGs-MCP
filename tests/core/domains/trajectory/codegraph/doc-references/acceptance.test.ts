import { describe, expect, it } from "vitest";

import {
  acceptDocReference,
  docLocalityRoot,
  type DocReferenceContext,
  type DocReferenceGateInput,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

/** A repo whose code lives under `app/services/billing`, `app/models` and `src/core`. */
const codeDirs = new Set(["app", "app/services", "app/services/billing", "app/models", "src", "src/core"]);
const gateContext: DocReferenceContext = { hasCodeUnder: (dir) => codeDirs.has(dir) };

const edge = (over: Partial<DocReferenceGateInput>): DocReferenceGateInput => ({
  kind: "symbol",
  sourcePath: "docs/a.md",
  mention: "Foo",
  targetKind: "symbol",
  target: "Foo",
  resolution: "exact",
  ...over,
});
const linkEdge = (over: Partial<DocReferenceGateInput>): DocReferenceGateInput =>
  edge({
    kind: "link",
    targetKind: "file",
    mention: "x.ts",
    target: "x.ts",
    targetPath: "x.ts",
    ...over,
  });
const symbolEdge = (over: Partial<DocReferenceGateInput>): DocReferenceGateInput =>
  edge({ shape: "camel", matchedPart: "full", targetPath: "src/core/foo.ts", ...over });
const verdictOf = (e: DocReferenceGateInput): { accepted: boolean; rule: string } => acceptDocReference(e, gateContext);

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

describe("acceptDocReference — ambiguous locality needs a UNIQUE candidate under the root", () => {
  const embedded = { sourcePath: "app/services/billing/docs/a.md", resolution: "ambiguous" } as const;

  it("keeps an ambiguous bare mention whose only candidate under the root is the chosen one", () => {
    const e = symbolEdge({
      ...embedded,
      targetPath: "app/services/billing/render.rb",
      candidatePaths: ["app/services/billing/render.rb", "app/models/render.rb"],
    });
    expect(verdictOf(e)).toEqual({ accepted: true, rule: "symbol:bare-ambiguous-local" });
  });

  it("drops an ambiguous bare mention when two candidates lie under the root", () => {
    const e = symbolEdge({
      ...embedded,
      targetPath: "app/services/billing/render.rb",
      candidatePaths: ["app/services/billing/render.rb", "app/services/billing/pdf/render.rb", "app/models/r.rb"],
    });
    expect(verdictOf(e)).toEqual({ accepted: false, rule: "symbol:bare-ambiguous" });
  });

  it("applies the same uniqueness to an ambiguous-suffix link", () => {
    const unique = linkEdge({
      ...embedded,
      targetPath: "app/services/billing/lib/sources.ts",
      candidatePaths: ["app/services/billing/lib/sources.ts", "src/core/lib/sources.ts"],
    });
    const shared = linkEdge({
      ...embedded,
      targetPath: "app/services/billing/lib/sources.ts",
      candidatePaths: ["app/services/billing/lib/sources.ts", "app/services/billing/v2/lib/sources.ts"],
    });
    expect(verdictOf(unique)).toEqual({ accepted: true, rule: "link:ambiguous-local" });
    expect(verdictOf(shared)).toEqual({ accepted: false, rule: "link:ambiguous-remote" });
  });
});
