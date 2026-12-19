import { describe, expect, it } from "vitest";

import {
  createDocReferenceResolver,
  createRepoFileSet,
  linkTargetExists,
  resolveLinkTarget,
  SymbolMentionIndex,
  type RepoFileSet,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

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
    expect(resolveLinkTarget("README.md", { target: "src/missing.ts", anchor: null }, files).status).toBe("dead");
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
    expect(resolveLinkTarget("lib/a.md", { target: "src/nope/x.ts", anchor: null }, withSuffix).status).toBe("dead");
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
    expect(resolveLinkTarget("docs/a.md", { target: "contracts/types/a.ts", anchor: null }, files).status).toBe(
      "unanchored",
    );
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

describe("candidate paths for the uniqueness gate", () => {
  it("lists every candidate's file for an ambiguous symbol, closest to the doc first", () => {
    const index = new SymbolMentionIndex([
      { symbolId: "Billing::Charge", shortName: "Charge", relPath: "app/billing/charge.rb", startLine: 1 },
      { symbolId: "Payments::Charge", shortName: "Charge", relPath: "app/payments/charge.rb", startLine: 1 },
    ]);
    expect(index.resolve("Charge", "camel", "app/payments/README.md")?.candidatePaths).toEqual([
      "app/payments/charge.rb",
      "app/billing/charge.rb",
    ]);
  });

  it("lists every matching file for an ambiguous-suffix link", () => {
    const files: RepoFileSet = {
      hasFile: () => false,
      hasDir: () => false,
      filesEndingWith: (suffix) => ["src/core/x.ts", "lib/core/x.ts"].filter((p) => p.endsWith(`/${suffix}`)),
    };
    expect(resolveLinkTarget("lib/a.md", { target: "core/x.ts", anchor: null }, files)).toMatchObject({
      match: "ambiguous-suffix",
      candidates: 2,
      candidatePaths: ["lib/core/x.ts", "src/core/x.ts"],
    });
  });

  it("leaves schema-synthesized column accessors out of the index", () => {
    const index = new SymbolMentionIndex([
      { symbolId: "Order#paid?", shortName: "paid?", relPath: "db/schema.rb", startLine: 1, isSchemaColumn: true },
    ]);
    expect(index.size).toBe(0);
    expect(index.resolve("paid?", "snake", "docs/a.md")).toBeNull();
  });
});

describe("createDocReferenceResolver", () => {
  const resolver = createDocReferenceResolver({
    symbols: [{ symbolId: "Billing::Charge", shortName: "Charge", relPath: "app/services/billing/charge.rb" }],
    filePaths: ["docs/guide.md", "config/app.yml"],
  });

  it("answers code-tree membership from the files that define symbols", () => {
    expect(resolver.hasCodeUnder("app/services/billing")).toBe(true);
    expect(resolver.hasCodeUnder("app")).toBe(true);
    expect(resolver.hasCodeUnder("config")).toBe(false);
  });

  it("resolves links against the given files plus every symbol file", () => {
    expect(resolver.files.hasFile("config/app.yml")).toBe(true);
    expect(resolver.files.hasFile("app/services/billing/charge.rb")).toBe(true);
    expect(resolver.symbols.resolve("Charge", "camel", "docs/a.md")).toMatchObject({ target: "Billing::Charge" });
  });
});

describe("resolveLinkTarget — a target outside the project root (bd tea-rags-mcp-ac9l0 F9)", () => {
  const files: RepoFileSet = {
    hasFile: (p) => ["src/a.ts", "docs/guide.md"].includes(p),
    hasDir: (p) => ["src", "docs"].includes(p),
    filesEndingWith: () => [],
    dirsEndingWith: () => [],
  };

  it("answers outside-project when every anchored candidate escapes the root", () => {
    expect(resolveLinkTarget("README.md", { target: "../../x.ts", anchor: null }, files)).toEqual({
      status: "outside-project",
    });
    expect(resolveLinkTarget("docs/guide.md", { target: "../../x.ts", anchor: null }, files)).toEqual({
      status: "outside-project",
    });
  });

  it("still resolves an in-root ../ link and keeps a missing in-root path dead", () => {
    expect(resolveLinkTarget("docs/guide.md", { target: "../src/a.ts", anchor: null }, files)).toMatchObject({
      status: "resolved",
      path: "src/a.ts",
    });
    expect(resolveLinkTarget("docs/guide.md", { target: "../src/nope.ts", anchor: null }, files)).toEqual({
      status: "dead",
    });
  });
});

describe("resolveLinkTarget — docs-site routes and ancestor-relative paths", () => {
  const known = [
    "website/docs/agent-integration/mental-model.md",
    "website/docs/guide/index.mdx",
    "website/docs/config/foo.mdx",
    "website/docs/changelog.mdx",
    "website/docs/index.md",
    "plugins/tea-rags/skills/ddg/SKILL.md",
    "pkg/src/a.ts",
    "src/a.ts",
    "src/core/x.ts",
  ];
  const files = createRepoFileSet(known);
  const resolvedPath = (doc: string, target: string): unknown => {
    const verdict = resolveLinkTarget(doc, { target, anchor: null }, files);
    return verdict.status === "resolved" ? verdict.path : verdict.status;
  };

  it("reads an absolute route against each ancestor of the doc, nearest first", () => {
    expect(
      resolveLinkTarget("website/docs/usage/y.md", { target: "/agent-integration/mental-model", anchor: "x" }, files),
    ).toEqual({
      status: "resolved",
      path: "website/docs/agent-integration/mental-model.md",
      targetKind: "doc",
      anchor: "x",
      match: "exact",
      candidates: 1,
    });
    expect(resolvedPath("website/docs/usage/deep/y.md", "/changelog")).toBe("website/docs/changelog.mdx");
  });

  it("names a route's page as .md, .mdx, index.md, index.mdx or README.md", () => {
    expect(resolvedPath("website/docs/usage/y.md", "/guide")).toBe("website/docs/guide/index.mdx");
    expect(resolvedPath("website/docs/usage/y.md", "../config/foo")).toBe("website/docs/config/foo.mdx");
  });

  it("reads the site root `/` as the nearest ancestor index page, else as no reference", () => {
    expect(resolvedPath("website/docs/usage/y.md", "/")).toBe("website/docs/index.md");
    expect(resolvedPath("other/notes.md", "/")).toBe("unanchored");
  });

  it("reads a bare path against the doc's ancestors before the repo root", () => {
    expect(resolvedPath("plugins/tea-rags/skills/other/SKILL.md", "skills/ddg/SKILL.md")).toBe(
      "plugins/tea-rags/skills/ddg/SKILL.md",
    );
    expect(resolvedPath("pkg/docs/x.md", "src/a.ts")).toBe("pkg/src/a.ts");
    expect(resolvedPath("docs/x.md", "src/a.ts")).toBe("src/a.ts");
  });

  it("calls a missed path unanchored when its first directory exists under no ancestor of the doc", () => {
    expect(resolvedPath("docs/x.md", "app/services/foo.rb")).toBe("unanchored");
    expect(resolvedPath("docs/x.md", "CODEX_HOME/plugins/cache/")).toBe("unanchored");
    expect(resolvedPath("website/docs/usage/y.md", "/agent-integration/missing")).toBe("dead");
    expect(resolvedPath("docs/x.md", "src/core/gone.ts")).toBe("dead");
    expect(resolvedPath("docs/x.md", "missing.md")).toBe("dead");
  });

  it("asks the anchoring question of the resolver's file set, so the key recorder hears it", () => {
    const heard: string[] = [];
    const resolver = createDocReferenceResolver({
      symbols: [],
      filePaths: known,
      onResolutionKey: (k) => heard.push(k),
    });
    const verdict = resolveLinkTarget("docs/x.md", { target: "app/services/foo.rb", anchor: null }, resolver.files);
    expect(verdict.status).toBe("unanchored");
    expect(heard).toContain("dir\u0000app");
  });

  it("checks a route against disk along the same ancestor readings and page names", () => {
    const onDisk = new Set(["website/docs/agent-integration/mental-model.md"]);
    const exists = (p: string): boolean => onDisk.has(p);
    expect(linkTargetExists("website/docs/usage/y.md", "/agent-integration/mental-model", exists)).toBe(true);
    expect(linkTargetExists("website/docs/usage/y.md", "/agent-integration/nope", exists)).toBe(false);
  });
});
