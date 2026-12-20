import { readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";

import { describe, expect, it } from "vitest";

import type { DocSection } from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import {
  createDocReferenceResolver,
  declaresMember,
  definitionBodyText,
  DocResolutionKeyRecorder,
  extractSectionReferences,
  mentionedMember,
  resolutionKeyDigest,
  type DocSymbolEntry,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

/**
 * bd tea-rags-mcp-n2qwk: a doc mention of an interface / type FIELD
 * (`CallRef.dispatch`) has no symbol row of its own, because the walker emits
 * no member rows for interface properties. Its owner resolves, so the mention
 * is an edge to the owner — and it is broken only when the owner's body does
 * not declare the member.
 */

const section = (relPath: string, text: string): DocSection => ({
  relPath,
  headingPath: ["Navigator"],
  startLine: 1,
  endLine: 40,
  text,
});

describe("declaresMember", () => {
  const body = [
    "export interface CallRef {",
    "  /** The dispatch shape. */",
    "  dispatch?: DispatchRef;",
    "  readonly endLine: number;",
    "  knownTargetCalleeLocator?(input: X): Y;",
    "  private readonly blameByRelPath = new Map<string, number>();",
    "  def perform(args)",
    "  def refund",
    "  pub fn associated(x: u8) -> u8 {",
    "  // mentions misspelt in prose: dispatchh calleeParams",
    "  this.callsSomething(1);",
    "}",
  ].join("\n");

  it("finds a member declared as a field, a readonly field, an optional method, a class field and a def", () => {
    for (const member of ["dispatch", "endLine", "knownTargetCalleeLocator", "blameByRelPath", "perform", "refund"]) {
      expect(declaresMember(body, member), member).toBe(true);
    }
    expect(declaresMember(body, "associated")).toBe(true);
  });

  it("rejects a typo, a prose-only word and a call that is no declaration", () => {
    expect(declaresMember(body, "dispatchh")).toBe(false);
    expect(declaresMember(body, "calleeParams")).toBe(false);
    expect(declaresMember(body, "callsSomething")).toBe(false);
    expect(declaresMember(body, "dispatc")).toBe(false);
  });

  it("rejects a member that is not an identifier, and an empty body", () => {
    expect(declaresMember(body, "dispatch.kind")).toBe(false);
    expect(declaresMember(body, "")).toBe(false);
    expect(declaresMember("", "dispatch")).toBe(false);
  });

  it("reads a regex metacharacter in the name literally", () => {
    expect(declaresMember("  $store: Store;", "$store")).toBe(true);
    expect(declaresMember("  xstore: Store;", "$store")).toBe(false);
  });
});

describe("definitionBodyText / mentionedMember", () => {
  const file = ["a", "b", "c", "d"].join("\n");

  it("slices the inclusive 1-based range, reads an open end to the file's end, and locates nothing without a start", () => {
    expect(definitionBodyText(file, 2, 3)).toBe("b\nc");
    expect(definitionBodyText(file, 3, undefined)).toBe("c\nd");
    expect(definitionBodyText(file, undefined, 3)).toBe("");
  });

  it("names the single member after the owner, and nothing for a bare, chained or leading-separator mention", () => {
    expect(mentionedMember("CallRef.dispatch")).toBe("dispatch");
    expect(mentionedMember("Billing::Charge#refund!")).toBe("refund!");
    expect(mentionedMember("CallRef")).toBeNull();
    expect(mentionedMember("CallRef.dispatch.kind")).toBeNull();
    expect(mentionedMember(".dispatch")).toBeNull();
  });
});

describe("extractSectionReferences — interface members (n2qwk)", () => {
  const files = new Map<string, string>([
    [
      "src/core/contracts/types/codegraph-extraction.ts",
      [
        "export interface FileExtraction {", // 1
        "  relPath: string;",
        "  callableArgSources?: Record<string, CallableArgSource[]>;",
        "}",
        "", // 5
        "export interface CallRef {", // 6
        "  member: string;",
        "  dispatch?: DispatchRef;",
        "  calleeParam?: { ownerSymbolId: string; position: number };",
        "  argExprs?: CallArgExprs;", // 10
        "}",
      ].join("\n"),
    ],
    [
      "src/core/contracts/types/codegraph-local-binding.ts",
      [
        "export interface LocalBinding {", // 1
        "  name: string;",
        '  valueKind?: "instance" | "class";',
        "  endLine?: number;",
        "}",
      ].join("\n"),
    ],
    [
      "src/core/contracts/types/language.ts",
      [
        "export interface LanguageProvider {", // 1
        "  readonly id: string;",
        "  readonly knownTargetCalleeLocator?: KnownTargetCalleeLocatorFactory;",
        "}",
      ].join("\n"),
    ],
    [
      "src/core/domains/trajectory/git/provider.ts",
      [
        "export class GitEnrichmentProvider {", // 1
        "  private readonly blameByRelPath = new Map<string, BlameLine[]>();",
        "  buildFileSignals(): void {}",
        "}",
      ].join("\n"),
    ],
  ]);
  const symbols: DocSymbolEntry[] = [
    {
      symbolId: "FileExtraction",
      shortName: "FileExtraction",
      relPath: "src/core/contracts/types/codegraph-extraction.ts",
      startLine: 1,
      endLine: 4,
    },
    {
      symbolId: "CallRef",
      shortName: "CallRef",
      relPath: "src/core/contracts/types/codegraph-extraction.ts",
      startLine: 6,
      endLine: 11,
    },
    {
      symbolId: "LocalBinding",
      shortName: "LocalBinding",
      relPath: "src/core/contracts/types/codegraph-local-binding.ts",
      startLine: 1,
      endLine: 5,
    },
    {
      symbolId: "LanguageProvider",
      shortName: "LanguageProvider",
      relPath: "src/core/contracts/types/language.ts",
      startLine: 1,
      endLine: 4,
    },
    {
      symbolId: "GitEnrichmentProvider",
      shortName: "GitEnrichmentProvider",
      relPath: "src/core/domains/trajectory/git/provider.ts",
      startLine: 1,
      endLine: 4,
    },
    {
      symbolId: "GitEnrichmentProvider#buildFileSignals",
      shortName: "buildFileSignals",
      relPath: "src/core/domains/trajectory/git/provider.ts",
      startLine: 3,
      endLine: 3,
    },
  ];
  const resolverWith = (readFile?: (relPath: string) => string | undefined, onResolutionKey?: (k: string) => void) =>
    createDocReferenceResolver({
      symbols,
      filePaths: [],
      ...(readFile ? { readFile } : {}),
      ...(onResolutionKey ? { onResolutionKey } : {}),
    });
  const refsOf = (text: string, resolver = resolverWith((relPath) => files.get(relPath))) =>
    extractSectionReferences(section("src/core/domains/language/python/CLAUDE.md", text), resolver);

  it("resolves the five real mentions to their owner and reports none broken", () => {
    const text =
      "`CallRef.dispatch`, `CallRef.calleeParam`, `LocalBinding.endLine`, " +
      "`FileExtraction.callableArgSources` and `LanguageProvider#knownTargetCalleeLocator`.";
    const { edges, broken } = refsOf(text);
    expect(broken).toEqual([]);
    expect(edges.map((edge) => [edge.mention, edge.targetSymbolId, edge.resolution])).toEqual([
      ["CallRef.dispatch", "CallRef", "exact"],
      ["CallRef.calleeParam", "CallRef", "exact"],
      ["LocalBinding.endLine", "LocalBinding", "exact"],
      ["FileExtraction.callableArgSources", "FileExtraction", "exact"],
      ["LanguageProvider#knownTargetCalleeLocator", "LanguageProvider", "exact"],
    ]);
  });

  it("resolves a private class field to its class", () => {
    const { edges, broken } = refsOf("`GitEnrichmentProvider#blameByRelPath`");
    expect(broken).toEqual([]);
    expect(edges.map((edge) => edge.targetSymbolId)).toEqual(["GitEnrichmentProvider"]);
  });

  it("keeps a typo of a member broken, its owner edge as before", () => {
    const { edges, broken } = refsOf("`CallRef.dispatchh` and `LocalBinding.endLin`");
    expect(broken.map((row) => [row.kind, row.mention])).toEqual([
      ["symbol", "CallRef.dispatchh"],
      ["symbol", "LocalBinding.endLin"],
    ]);
    expect(edges.map((edge) => edge.targetSymbolId)).toEqual(["CallRef", "LocalBinding"]);
  });

  it("keeps a member of an unknown owner out of both lists", () => {
    const { edges, broken } = refsOf("`NoSuchType.dispatch` and `Promise.all`");
    expect(edges).toEqual([]);
    expect(broken).toEqual([]);
  });

  it("leaves a chained member's verdict as it was without a reader: only a single identifier is looked up", () => {
    const text = "`CallRef.dispatch.kind` and `CallRef.dispatch.kind.name`";
    expect(refsOf(text)).toEqual(refsOf(text, resolverWith()));
  });

  it("keeps the previous verdict — broken — when the resolver has no file reader", () => {
    const { broken } = refsOf("`CallRef.dispatch`", resolverWith());
    expect(broken.map((row) => row.mention)).toEqual(["CallRef.dispatch"]);
  });

  it("keeps a member broken when the owner's file cannot be read", () => {
    const { broken } = refsOf(
      "`CallRef.dispatch`",
      resolverWith(() => undefined),
    );
    expect(broken.map((row) => row.mention)).toEqual(["CallRef.dispatch"]);
  });

  it("does not read a member from text outside the owner's own lines", () => {
    // `callableArgSources` is declared in FileExtraction (lines 1-4), not in CallRef (6-11).
    const { broken } = refsOf("`CallRef.callableArgSources` and `FileExtraction.dispatch`");
    expect(broken.map((row) => row.mention)).toEqual(["CallRef.callableArgSources", "FileExtraction.dispatch"]);
  });

  it("still resolves a class method with its own row in full, without reading the file", () => {
    const reads: string[] = [];
    const { edges, broken } = refsOf(
      "`GitEnrichmentProvider#buildFileSignals`",
      resolverWith((relPath) => {
        reads.push(relPath);
        return files.get(relPath);
      }),
    );
    expect(broken).toEqual([]);
    expect(edges.map((edge) => [edge.targetSymbolId, edge.resolution])).toEqual([
      ["GitEnrichmentProvider#buildFileSignals", "exact"],
    ]);
    expect(reads).toEqual([]);
  });

  it("hears the member lookup as a resolution key whose digest replays the answer", async () => {
    const recorder = new DocResolutionKeyRecorder();
    const resolver = resolverWith((relPath) => files.get(relPath), recorder.hear);
    const { keys } = await recorder.capture(async () => refsOf("`CallRef.dispatch`", resolver));
    const memberKeys = keys.filter((key) => key.startsWith("member\u0000"));
    expect(memberKeys).toEqual([
      "member\u0000CallRef\u0000src/core/contracts/types/codegraph-extraction.ts\u0000dispatch",
    ]);
    const key = memberKeys[0] ?? "";
    const now = resolutionKeyDigest(resolver, key);
    expect(now).not.toBe("");
    // The member removed from the owner's body: the same key answers another digest.
    const edited = new Map(files);
    edited.set(
      "src/core/contracts/types/codegraph-extraction.ts",
      (files.get("src/core/contracts/types/codegraph-extraction.ts") ?? "").replace("dispatch?:", "dispatcher?:"),
    );
    expect(
      resolutionKeyDigest(
        resolverWith((relPath) => edited.get(relPath)),
        key,
      ),
    ).not.toBe(now);
    // Unchanged text, rebuilt resolver: the digest is stable.
    expect(
      resolutionKeyDigest(
        resolverWith((relPath) => files.get(relPath)),
        key,
      ),
    ).toBe(now);
  });
});

describe("extractSectionReferences — an owner id defined in several files (n2qwk)", () => {
  const CONTRACT = "src/core/contracts/types/codegraph-extraction.ts";
  const ALIAS = "src/core/domains/trajectory/codegraph/symbols/resolution-runner.ts";
  const OTHER = "src/core/domains/language/go/call-ref.ts";
  const files = new Map<string, string>([
    [CONTRACT, "export interface CallRef {\n  member: string;\n  dispatch?: DispatchRef;\n}\n"],
    [ALIAS, 'import x from "y";\ntype CallRef = ChunkExtraction["calls"][number];\n'],
    [OTHER, "export interface CallRef {\n  dispatch?: GoDispatch;\n}\n"],
    ["src/a/box.ts", "export class Box {\n  size = 1;\n}\n"],
    ["src/b/box.ts", "export class Box {\n  size = 2;\n}\n"],
  ]);
  const entry = (symbolId: string, relPath: string, startLine: number, endLine: number): DocSymbolEntry => ({
    symbolId,
    shortName: symbolId.split(/::|\.|#/u).pop() ?? symbolId,
    relPath,
    startLine,
    endLine,
  });
  const refsOf = (symbols: DocSymbolEntry[], text: string, readFile?: (relPath: string) => string | undefined) =>
    extractSectionReferences(
      section("docs/navigator.md", text),
      createDocReferenceResolver({ symbols, filePaths: [], ...(readFile ? { readFile } : {}) }),
    );
  const reader = (relPath: string) => files.get(relPath);

  it("narrows to the one definition whose lines declare the member: an edge to it, nothing broken", () => {
    const symbols = [entry("CallRef", CONTRACT, 1, 4), entry("CallRef", ALIAS, 2, 2)];
    const { edges, broken } = refsOf(symbols, "`CallRef.dispatch`", reader);
    expect(broken).toEqual([]);
    expect(edges.map((edge) => [edge.targetSymbolId, edge.targetRelPath, edge.resolution])).toEqual([
      ["CallRef", CONTRACT, "unique-name"],
    ]);
  });

  it("leaves the verdict as it was when no definition, or several, declare the member", () => {
    const one = [entry("CallRef", CONTRACT, 1, 4), entry("CallRef", ALIAS, 2, 2)];
    expect(refsOf(one, "`CallRef.dispatchh`", reader)).toEqual(refsOf(one, "`CallRef.dispatchh`"));
    const two = [...one, entry("CallRef", OTHER, 1, 3)];
    expect(refsOf(two, "`CallRef.dispatch`", reader)).toEqual(refsOf(two, "`CallRef.dispatch`"));
  });

  it("leaves owners of different ids sharing a short name to the ambiguous gates", () => {
    const symbols = [entry("A::Box", "src/a/box.ts", 1, 3), entry("B::Box", "src/b/box.ts", 1, 3)];
    expect(refsOf(symbols, "`Box.size`", reader)).toEqual(refsOf(symbols, "`Box.size`"));
  });
});

describe("extractSectionReferences — interface members over the real repo (n2qwk)", () => {
  const repoRoot = resolvePath(__dirname, "../../../../../..");
  const read = (relPath: string): string | undefined => {
    try {
      return readFileSync(resolvePath(repoRoot, relPath), "utf8");
    } catch {
      return undefined;
    }
  };
  /** An `export interface <name> {` block's 1-based line range, closed by the first column-0 `}`. */
  const interfaceEntry = (name: string, relPath: string): DocSymbolEntry => {
    const lines = (read(relPath) ?? "").split("\n");
    const start = lines.findIndex((line) => line.startsWith(`export interface ${name} `));
    const end = lines.findIndex((line, at) => at > start && line.startsWith("}"));
    expect(start, `${name} in ${relPath}`).toBeGreaterThanOrEqual(0);
    return { symbolId: name, shortName: name, relPath, startLine: start + 1, endLine: end + 1 };
  };
  /** A one-line `type <name> = …;` alias. */
  const aliasEntry = (name: string, relPath: string): DocSymbolEntry => {
    const at = (read(relPath) ?? "").split("\n").findIndex((line) => line.startsWith(`type ${name} = `));
    expect(at, `${name} alias in ${relPath}`).toBeGreaterThanOrEqual(0);
    return { symbolId: name, shortName: name, relPath, startLine: at + 1, endLine: at + 1 };
  };

  it("resolves the python navigator's contract-field mentions; a typo of one stays broken", () => {
    const docRelPath = "src/core/domains/language/python/CLAUDE.md";
    const text = `${read(docRelPath) ?? ""}\n\nTypo control: \`CallRef.dispatchh\`.\n`;
    const resolver = createDocReferenceResolver({
      symbols: [
        interfaceEntry("CallRef", "src/core/contracts/types/codegraph-extraction.ts"),
        interfaceEntry("FileExtraction", "src/core/contracts/types/codegraph-extraction.ts"),
        interfaceEntry("LocalBinding", "src/core/contracts/types/codegraph-local-binding.ts"),
        interfaceEntry("LanguageProvider", "src/core/contracts/types/language.ts"),
        // The file-local alias that makes `CallRef` ambiguous in the real symbol table.
        aliasEntry("CallRef", "src/core/domains/trajectory/codegraph/symbols/resolution-runner.ts"),
      ],
      filePaths: [],
      readFile: read,
    });
    const { edges, broken } = extractSectionReferences(
      { relPath: docRelPath, headingPath: ["python"], startLine: 1, endLine: text.split("\n").length, text },
      resolver,
    );
    const brokenMentions = broken.map((row) => row.mention);
    for (const mention of [
      "CallRef.dispatch",
      "CallRef.calleeParam",
      "LocalBinding.endLine",
      "LocalBinding.valueKind",
      "FileExtraction.callableArgSources",
      "LanguageProvider#knownTargetCalleeLocator",
    ]) {
      expect(text, mention).toContain(mention);
      expect(brokenMentions, mention).not.toContain(mention);
      expect(edges.some((edge) => edge.mention === mention)).toBe(true);
    }
    expect(brokenMentions).toContain("CallRef.dispatchh");
  });
});
