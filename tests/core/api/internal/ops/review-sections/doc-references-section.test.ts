/**
 * `docReferencesSectionProvider` (bd tea-rags-mcp-kv08a T4): the markdown doc
 * sections a change makes stale — sections whose stored references target a
 * file or symbol the change edits or removes — and the broken references the
 * change introduces, by a doc edit or by a code removal. No doc-reference
 * build is absence (`notJudged`), never an empty "nothing references this".
 */
import { describe, expect, it, vi } from "vitest";

import type { DiffScopeRead } from "../../../../../../src/core/api/internal/ops/diff-scope-reader.js";
import { docReferencesSectionProvider } from "../../../../../../src/core/api/internal/ops/review-sections/doc-references-section.js";
import {
  REVIEW_SECTION_PROVIDERS,
  reviewSectionIds,
  type ReviewChangeEdges,
  type ReviewGraphDb,
  type ReviewSectionContext,
  type ReviewTreeChunkRow,
} from "../../../../../../src/core/api/internal/ops/review-sections/index.js";
import type { DocReferencesSectionPayload } from "../../../../../../src/core/api/public/dto/review.js";
import type {
  DocBrokenReferenceRow,
  DocReferenceEdgeRow,
  DocReferenceSummary,
  SymbolDefinition,
} from "../../../../../../src/core/contracts/types/codegraph.js";
import type {
  DocSection,
  DocSectionSplitter,
} from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import {
  collectSymbols,
  DefaultSymbolIdComposer,
  LanguageFactory,
} from "../../../../../../src/core/domains/language/index.js";
import {
  encodeDocTargetKey,
  treeDocTargetHashes,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";
import {
  extractFileInMemory,
  symbolDefinitionsOf,
} from "../../../../../../src/core/domains/trajectory/codegraph/index.js";
import { fileContentHash } from "../../../../../../src/core/primitives/ids/index.js";

const BUILT_SUMMARY: DocReferenceSummary = { docFiles: 3, edges: 10, broken: 1, brokenDocFiles: 1 };

function edge(overrides: Partial<DocReferenceEdgeRow>): DocReferenceEdgeRow {
  return {
    docRelPath: "docs/guide.md",
    sectionStart: 5,
    sectionEnd: 20,
    headingPath: ["Guide", "Usage"],
    kind: "symbol",
    mention: "Foo#bar",
    targetSymbolId: "Foo#bar",
    targetRelPath: "src/foo.ts",
    resolution: "exact",
    ...overrides,
  };
}

function symbol(symbolId: string, relPath: string, startLine: number, endLine: number): SymbolDefinition {
  const shortName = symbolId.split(/::|#|\./u).at(-1) ?? symbolId;
  return { symbolId, fqName: symbolId, shortName, relPath, scope: [], startLine, endLine };
}

interface FakeStore {
  edges?: DocReferenceEdgeRow[];
  broken?: DocBrokenReferenceRow[];
  symbols?: SymbolDefinition[];
  files?: string[];
  docFiles?: string[];
  summary?: DocReferenceSummary;
}

/** An in-memory doc-reference store answering the section's reads the way the DuckDB store does. */
function fakeGraphDb(store: FakeStore): ReviewGraphDb {
  const edges = store.edges ?? [];
  const page = <Row>(rows: Row[], limit: number) => ({ rows: rows.slice(0, limit), total: rows.length });
  return {
    docReferenceSummary: vi.fn(async () => store.summary ?? BUILT_SUMMARY),
    docReferencesToSymbols: vi.fn(async (ids: readonly string[], limit: number) =>
      page(
        edges.filter((row) => row.targetSymbolId !== null && ids.includes(row.targetSymbolId)),
        limit,
      ),
    ),
    docReferencesToFiles: vi.fn(async (relPaths: readonly string[], limit: number) =>
      page(
        edges.filter((row) => relPaths.includes(row.targetRelPath)),
        limit,
      ),
    ),
    docBrokenReferences: vi.fn(async (filter: { docRelPaths?: readonly string[]; limit: number }) =>
      page(
        (store.broken ?? []).filter((row) => filter.docRelPaths?.includes(row.docRelPath) ?? true),
        filter.limit,
      ),
    ),
    docReferenceEdgesOf: vi.fn(async (filter: { docRelPaths: readonly string[]; limit: number }) =>
      page(
        edges.filter((row) => filter.docRelPaths.includes(row.docRelPath)),
        filter.limit,
      ),
    ),
    storedDocReferenceFiles: vi.fn(async () =>
      (store.docFiles ?? []).map((relPath) => ({ relPath, contentHash: "h" })),
    ),
    listAllSymbols: vi.fn(async () => store.symbols ?? []),
    listFileContentHashes: vi.fn(async () => (store.files ?? []).map((relPath) => ({ relPath, contentHash: "h" }))),
  } as unknown as ReviewGraphDb;
}

interface ContextOptions {
  files: string[];
  deleted?: string[];
  addedRanges?: Record<string, { start: number; end: number }[]>;
  treeRows?: Record<string, ReviewTreeChunkRow[]>;
  treeText?: Record<string, string>;
  splitter?: DocSectionSplitter;
  graphDb?: ReviewGraphDb | undefined;
}

function makeContext(options: ContextOptions): ReviewSectionContext {
  const deleted = new Set(options.deleted ?? []);
  const treeRows = options.treeRows ?? {};
  return {
    scope: {
      workTree: "/w",
      base: "HEAD",
      mergeBase: "mb",
      notices: [],
      changedFiles: options.files.length,
      wholeFiles: 0,
      files: options.files,
      touchedFiles: new Set([...options.files, ...deleted]),
      addedRanges: new Map(Object.entries(options.addedRanges ?? {})),
      nonProduction: new Set(),
    } satisfies DiffScopeRead,
    graphDb: "graphDb" in options ? options.graphDb : fakeGraphDb({}),
    temporalCochange: undefined,
    temporalCochangeError: undefined,
    lexiconOps: undefined,
    reviewEdgeExtraction: undefined,
    readReviewChangeEdges: async () => ({ overlay: { deleted }, baseEdges: undefined }) as unknown as ReviewChangeEdges,
    readTreeChunks: async (relPaths) =>
      new Map(relPaths.flatMap((relPath) => (treeRows[relPath] ? [[relPath, treeRows[relPath]] as const] : []))),
    readTreeFileText: (relPath) => options.treeText?.[relPath],
    ...(options.splitter ? { docSectionSplitter: options.splitter } : {}),
    addressing: {},
    collectionName: "c",
    windowMonths: 6,
    diffRequest: {},
  };
}

/** A splitter that hands back the whole file as one section titled by its first line. */
const ONE_SECTION_SPLITTER: DocSectionSplitter = {
  split: async (relPath, content): Promise<DocSection[]> => [
    { relPath, headingPath: ["Doc"], startLine: 1, endLine: content.split("\n").length, text: content },
  ],
};

async function run(context: ReviewSectionContext): Promise<DocReferencesSectionPayload & { notJudged?: unknown }> {
  return (await docReferencesSectionProvider.run(context)) as DocReferencesSectionPayload & { notJudged?: unknown };
}

describe("docReferencesSectionProvider — registry", () => {
  it("is registered, so the review_changes enum names it", () => {
    expect(REVIEW_SECTION_PROVIDERS).toContain(docReferencesSectionProvider);
    expect(reviewSectionIds).toContain("docReferences");
  });
});

describe("docReferencesSectionProvider — isBuilt", () => {
  it("needs a codegraph reader", () => {
    expect(docReferencesSectionProvider.isBuilt(makeContext({ files: [] }))).toEqual({ built: true });
    expect(docReferencesSectionProvider.isBuilt(makeContext({ files: [], graphDb: undefined }))).toEqual({
      built: false,
      reason: "codegraph database unavailable for the addressed collection",
    });
  });
});

describe("docReferencesSectionProvider — referencing", () => {
  it("lists a doc section whose link targets a changed file, tagged changed", async () => {
    const link = edge({ kind: "link", mention: "src/foo.ts", targetSymbolId: null, targetRelPath: "src/foo.ts" });
    const result = await run(makeContext({ files: ["src/foo.ts"], graphDb: fakeGraphDb({ edges: [link] }) }));
    expect(result.referencing).toEqual([
      {
        docRelPath: "docs/guide.md",
        headingPath: ["Guide", "Usage"],
        startLine: 5,
        endLine: 20,
        mention: "src/foo.ts",
        target: "src/foo.ts",
        change: "changed",
      },
    ]);
    expect(result.counts.referencing).toBe(1);
  });

  it("tags a reference to a symbol whose lines the change edits as changed", async () => {
    const result = await run(
      makeContext({
        files: ["src/foo.ts"],
        addedRanges: { "src/foo.ts": [{ start: 12, end: 12 }] },
        treeRows: {
          "src/foo.ts": [
            { symbolId: "Foo#bar", startLine: 10, endLine: 20 },
            { symbolId: "Foo#baz", startLine: 30, endLine: 40 },
          ],
        },
        graphDb: fakeGraphDb({
          edges: [edge({}), edge({ mention: "Foo#baz", targetSymbolId: "Foo#baz" })],
          symbols: [symbol("Foo#bar", "src/foo.ts", 10, 20), symbol("Foo#baz", "src/foo.ts", 30, 40)],
        }),
      }),
    );
    expect(result.referencing.map((row) => [row.target, row.change])).toEqual([["Foo#bar", "changed"]]);
    expect(result.counts.changedSymbols).toBe(1);
  });

  it("tags a reference to a symbol the tree no longer declares as removed, and reports it newly broken", async () => {
    const result = await run(
      makeContext({
        files: ["src/foo.ts"],
        addedRanges: { "src/foo.ts": [{ start: 3, end: 3 }] },
        treeRows: { "src/foo.ts": [{ symbolId: "Foo", startLine: 1, endLine: 8 }] },
        graphDb: fakeGraphDb({
          edges: [edge({})],
          symbols: [symbol("Foo", "src/foo.ts", 1, 20), symbol("Foo#bar", "src/foo.ts", 10, 20)],
        }),
      }),
    );
    expect(result.referencing.map((row) => [row.target, row.change])).toEqual([["Foo#bar", "removed"]]);
    expect(result.counts.removedSymbols).toBe(1);
    expect(result.brokenIntroduced).toEqual([
      {
        docRelPath: "docs/guide.md",
        headingPath: ["Guide", "Usage"],
        startLine: 5,
        endLine: 20,
        kind: "symbol",
        mention: "Foo#bar",
        cause: "targetRemoved",
        target: "Foo#bar",
      },
    ]);
  });

  it("treats every indexed symbol of a deleted file as removed", async () => {
    const result = await run(
      makeContext({
        files: [],
        deleted: ["src/foo.ts"],
        graphDb: fakeGraphDb({
          edges: [
            edge({}),
            edge({ kind: "link", mention: "../src/foo.ts", targetSymbolId: null, targetRelPath: "src/foo.ts" }),
          ],
          symbols: [symbol("Foo#bar", "src/foo.ts", 10, 20)],
        }),
      }),
    );
    expect(result.referencing.map((row) => [row.target, row.change])).toEqual([
      ["Foo#bar", "removed"],
      ["src/foo.ts", "removed"],
    ]);
    expect(result.brokenIntroduced.map((row) => [row.mention, row.cause])).toEqual([
      ["Foo#bar", "targetRemoved"],
      ["../src/foo.ts", "targetRemoved"],
    ]);
  });

  it("marks a referencing doc that is itself part of the change", async () => {
    const link = edge({ kind: "link", mention: "src/foo.ts", targetSymbolId: null, targetRelPath: "src/foo.ts" });
    const result = await run(
      makeContext({
        files: ["src/foo.ts", "docs/guide.md"],
        treeText: { "docs/guide.md": "# Doc\n\nSee [foo](../src/foo.ts).\n" },
        splitter: ONE_SECTION_SPLITTER,
        graphDb: fakeGraphDb({ edges: [link], files: ["src/foo.ts"], docFiles: ["docs/guide.md"] }),
      }),
    );
    expect(result.referencing).toHaveLength(1);
    expect(result.referencing[0]?.docInDiff).toBe(true);
  });
});

describe("docReferencesSectionProvider — brokenIntroduced by a doc edit", () => {
  it("re-extracts a changed doc and reports only mentions the index did not record as broken", async () => {
    const result = await run(
      makeContext({
        files: ["docs/guide.md"],
        treeText: {
          "docs/guide.md": "# Doc\n\nCall `Foo#gone` after `Old::Gone`; see `Foo#bar` and [x](../src/nope.ts).\n",
        },
        splitter: ONE_SECTION_SPLITTER,
        graphDb: fakeGraphDb({
          symbols: [symbol("Foo", "src/foo.ts", 1, 30), symbol("Foo#bar", "src/foo.ts", 10, 20)],
          files: ["src/foo.ts"],
          docFiles: ["docs/guide.md"],
          broken: [
            {
              docRelPath: "docs/guide.md",
              sectionStart: 1,
              sectionEnd: 3,
              headingPath: ["Doc"],
              kind: "symbol",
              mention: "Old::Gone",
            },
          ],
        }),
      }),
    );
    expect(result.brokenIntroduced.map((row) => [row.kind, row.mention, row.cause])).toEqual([
      ["link", "../src/nope.ts", "docEdited"],
      ["symbol", "Foo#gone", "docEdited"],
    ]);
    expect(result.brokenIntroduced[0]).toMatchObject({
      docRelPath: "docs/guide.md",
      headingPath: ["Doc"],
      startLine: 1,
    });
    expect(result.counts.reextractedDocs).toBe(1);
  });

  it("resolves a changed doc's mention of a symbol the same change adds", async () => {
    const result = await run(
      makeContext({
        files: ["docs/guide.md", "src/foo.ts"],
        treeText: { "docs/guide.md": "# Doc\n\nUse `Foo::Fresh` now.\n" },
        treeRows: { "src/foo.ts": [{ symbolId: "Foo::Fresh", startLine: 1, endLine: 4 }] },
        splitter: ONE_SECTION_SPLITTER,
        graphDb: fakeGraphDb({ files: ["src/foo.ts"], docFiles: ["docs/guide.md"] }),
      }),
    );
    expect(result.brokenIntroduced).toEqual([]);
  });

  it("checks a changed doc's missed link target against the tree's pathExists (kv08a T7)", async () => {
    const result = await run({
      ...makeContext({
        files: ["docs/guide.md"],
        treeText: { "docs/guide.md": "# Doc\n\nSee [x](../scripts/gen.ts) and [y](../src/nope.ts).\n" },
        splitter: ONE_SECTION_SPLITTER,
        graphDb: fakeGraphDb({ files: ["src/foo.ts"], docFiles: ["docs/guide.md"] }),
      }),
      treePathExists: (relPath: string) => relPath === "scripts/gen.ts",
    });
    expect(result.brokenIntroduced.map((row) => row.mention)).toEqual(["../src/nope.ts"]);
  });

  it("does not report a mention the index resolved for that doc, only a genuinely new one (kv08a T8)", async () => {
    const result = await run(
      makeContext({
        files: ["docs/guide.md"],
        treeText: {
          "docs/guide.md": "# Doc\n\nSee [t](../tests/lifecycle/x.test.ts) and [n](../src/nope.ts).\n",
        },
        splitter: ONE_SECTION_SPLITTER,
        graphDb: fakeGraphDb({
          files: ["src/foo.ts"],
          docFiles: ["docs/guide.md"],
          edges: [
            edge({
              kind: "link",
              mention: "../tests/lifecycle/x.test.ts",
              targetSymbolId: null,
              targetRelPath: "tests/lifecycle/x.test.ts",
              sectionStart: 1,
              sectionEnd: 3,
            }),
          ],
        }),
      }),
    );
    expect(result.brokenIntroduced.map((row) => [row.kind, row.mention, row.cause])).toEqual([
      ["link", "../src/nope.ts", "docEdited"],
    ]);
  });

  it("reports a stored edge whose target the change removes once, from a re-extracted doc (kv08a T8)", async () => {
    const result = await run(
      makeContext({
        files: ["docs/guide.md", "src/bar.ts"],
        deleted: ["src/bar.ts"],
        treeText: { "docs/guide.md": "# Doc\n\nCall `Foo#bar` here.\n" },
        splitter: ONE_SECTION_SPLITTER,
        graphDb: fakeGraphDb({
          symbols: [symbol("Foo", "src/foo.ts", 1, 30), symbol("Foo#bar", "src/bar.ts", 10, 20)],
          files: ["src/foo.ts", "src/bar.ts"],
          docFiles: ["docs/guide.md"],
          edges: [edge({ sectionStart: 1, sectionEnd: 3, headingPath: ["Doc"], targetRelPath: "src/bar.ts" })],
        }),
      }),
    );
    expect(result.brokenIntroduced.map((row) => [row.docRelPath, row.kind, row.mention, row.cause])).toEqual([
      ["docs/guide.md", "symbol", "Foo#bar", "targetRemoved"],
    ]);
    expect(result.counts.brokenIntroduced).toBe(1);
  });

  it("leaves a changed doc notJudged when no splitter is wired", async () => {
    const result = await run(
      makeContext({ files: ["docs/guide.md"], treeText: { "docs/guide.md": "# Doc\n\n`Missing::Thing`\n" } }),
    );
    expect(result.brokenIntroduced).toEqual([]);
    expect(result.notJudged).toEqual([{ relPath: "docs/guide.md", reason: "docSectionSplitterUnavailable" }]);
  });
});

describe("docReferencesSectionProvider — not built", () => {
  it("answers every changed file notJudged when the index holds no doc references", async () => {
    const graphDb = fakeGraphDb({
      edges: [edge({})],
      summary: { docFiles: 0, edges: 0, broken: 0, brokenDocFiles: 0 },
    });
    const result = await run(makeContext({ files: ["src/foo.ts", "docs/a.md"], graphDb }));
    expect(result.notJudged).toEqual([
      { relPath: "src/foo.ts", reason: "docReferencesNotBuilt" },
      { relPath: "docs/a.md", reason: "docReferencesNotBuilt" },
    ]);
    expect(result.referencing).toEqual([]);
    expect(result.brokenIntroduced).toEqual([]);
    expect(graphDb.docReferencesToFiles).not.toHaveBeenCalled();
  });
});

describe("docReferencesSectionProvider — rows budget", () => {
  it("caps each list at 50 and counts the rest in truncated", async () => {
    const edges = Array.from({ length: 60 }, (_, i) =>
      edge({ docRelPath: `docs/d${i}.md`, kind: "link", targetSymbolId: null, mention: "src/foo.ts" }),
    );
    const result = await run(makeContext({ files: ["src/foo.ts"], graphDb: fakeGraphDb({ edges }) }));
    expect(result.referencing).toHaveLength(50);
    expect(result.counts.referencing).toBe(60);
    expect(result.truncated).toBe(10);
  });
});

describe("docReferencesSectionProvider — symbols the tree holds without a chunk of their own (bd tea-rags-mcp-mn0tv)", () => {
  // The tree side is CHUNK rows: a class too large for one chunk is split into
  // its member chunks (no row carries the class id), and a function nested in a
  // method lives inside that method's chunk. An additive edit that shifts every
  // later member must leave all of them present.
  const BASE_SYMBOLS = [
    symbol("Foo", "src/foo.ts", 1, 40),
    symbol("Foo#bar", "src/foo.ts", 10, 20),
    symbol("Foo#bar.helper", "src/foo.ts", 12, 14),
    symbol("Foo#baz", "src/foo.ts", 30, 40),
  ];
  const SHIFTED_TEXT = [
    "export class Foo {",
    ...Array.from({ length: 13 }, () => ""),
    "  bar(): number {",
    "    // body",
    "    function helper(): number {",
    "      return 1;",
    "    }",
    "    return helper();",
    "  }",
    ...Array.from({ length: 13 }, () => ""),
    "  baz(): void {}",
    "}",
  ].join("\n");

  it("keeps a split class, its shifted members, their #part fragments and a nested function present", async () => {
    const result = await run(
      makeContext({
        files: ["src/foo.ts"],
        addedRanges: { "src/foo.ts": [{ start: 5, end: 12 }] },
        treeRows: {
          "src/foo.ts": [
            { symbolId: "Foo#added", startLine: 5, endLine: 12 },
            { symbolId: "Foo#bar", startLine: 15, endLine: 21 },
            { symbolId: "Foo#baz#part1", startLine: 35, endLine: 40 },
            { symbolId: "Foo#baz#part2", startLine: 41, endLine: 45 },
          ],
        },
        treeText: { "src/foo.ts": SHIFTED_TEXT },
        graphDb: fakeGraphDb({
          edges: [
            edge({ mention: "Foo", targetSymbolId: "Foo" }),
            edge({ mention: "helper", targetSymbolId: "Foo#bar.helper" }),
          ],
          symbols: BASE_SYMBOLS,
        }),
      }),
    );
    expect(result.counts.removedSymbols).toBe(0);
    expect(result.referencing.filter((row) => row.change === "removed")).toEqual([]);
    expect(result.brokenIntroduced).toEqual([]);
  });

  it("still reports a really deleted member of a split class removed, and its doc reference targetRemoved", async () => {
    const result = await run(
      makeContext({
        files: ["src/foo.ts"],
        addedRanges: { "src/foo.ts": [{ start: 5, end: 12 }] },
        treeRows: {
          "src/foo.ts": [
            { symbolId: "Foo#added", startLine: 5, endLine: 12 },
            { symbolId: "Foo#bar", startLine: 15, endLine: 21 },
          ],
        },
        treeText: { "src/foo.ts": SHIFTED_TEXT },
        graphDb: fakeGraphDb({
          edges: [
            edge({ mention: "Foo", targetSymbolId: "Foo" }),
            edge({ mention: "Foo#baz", targetSymbolId: "Foo#baz" }),
          ],
          symbols: BASE_SYMBOLS,
        }),
      }),
    );
    expect(result.counts.removedSymbols).toBe(1);
    expect(result.referencing.filter((row) => row.change === "removed").map((row) => row.target)).toEqual(["Foo#baz"]);
    expect(result.brokenIntroduced.map((row) => [row.target, row.cause])).toEqual([["Foo#baz", "targetRemoved"]]);
  });

  it("reports a nested function removed once the enclosing chunk's tree text no longer names it", async () => {
    const withoutHelper = SHIFTED_TEXT.replace("function helper(): number {", "const one = (): number => {").replace(
      "return helper();",
      "return one();",
    );
    const result = await run(
      makeContext({
        files: ["src/foo.ts"],
        addedRanges: { "src/foo.ts": [{ start: 17, end: 20 }] },
        treeRows: {
          "src/foo.ts": [
            { symbolId: "Foo#bar", startLine: 15, endLine: 21 },
            { symbolId: "Foo#baz", startLine: 35, endLine: 36 },
          ],
        },
        treeText: { "src/foo.ts": withoutHelper },
        graphDb: fakeGraphDb({
          edges: [edge({ mention: "helper", targetSymbolId: "Foo#bar.helper" })],
          symbols: BASE_SYMBOLS,
        }),
      }),
    );
    expect(result.counts.removedSymbols).toBe(1);
    expect(result.brokenIntroduced.map((row) => [row.target, row.cause])).toEqual([
      ["Foo#bar.helper", "targetRemoved"],
    ]);
  });
});

describe("docReferencesSectionProvider — archive docs (bd tea-rags-mcp-ltqx3, spec decision 8)", () => {
  it("leaves archive docs out of referencing and brokenIntroduced and counts them in counts.archived", async () => {
    const plan = "docs/superpowers/plans/2026-01-01-old.md";
    const spec = "docs/superpowers/specs/2026-01-01-old.md";
    const result = await run(
      makeContext({
        files: ["src/foo.ts"],
        addedRanges: { "src/foo.ts": [{ start: 3, end: 3 }] },
        treeRows: { "src/foo.ts": [{ symbolId: "Foo", startLine: 1, endLine: 8 }] },
        graphDb: fakeGraphDb({
          edges: [edge({}), edge({ docRelPath: plan }), edge({ docRelPath: spec })],
          symbols: [symbol("Foo", "src/foo.ts", 1, 20), symbol("Foo#bar", "src/foo.ts", 10, 20)],
        }),
      }),
    );
    expect(result.referencing.map((row) => row.docRelPath)).toEqual(["docs/guide.md"]);
    expect(result.brokenIntroduced.map((row) => row.docRelPath)).toEqual(["docs/guide.md"]);
    expect(result.counts.referencing).toBe(1);
    expect(result.counts.brokenIntroduced).toBe(1);
    expect(result.counts.archived).toBe(2);
  });
});

describe("docReferencesSectionProvider — project docDrift.ignore", () => {
  const research = "docs/researches/r1.md";
  const context = (ignored: boolean): ReviewSectionContext => ({
    ...makeContext({
      files: ["src/foo.ts"],
      addedRanges: { "src/foo.ts": [{ start: 3, end: 3 }] },
      treeRows: { "src/foo.ts": [{ symbolId: "Foo", startLine: 1, endLine: 8 }] },
      graphDb: fakeGraphDb({
        edges: [edge({}), edge({ docRelPath: research })],
        symbols: [symbol("Foo", "src/foo.ts", 1, 20), symbol("Foo#bar", "src/foo.ts", 10, 20)],
      }),
    }),
    ...(ignored ? { docDriftIgnoredScopes: [{ include: ["docs/researches/**"], exclude: [] }] } : {}),
  });

  it("lists a doc no ignore declares, as before", async () => {
    const result = await run(context(false));
    expect(result.referencing.map((row) => row.docRelPath).sort()).toEqual(["docs/guide.md", research]);
    expect(result.counts.referencing).toBe(2);
  });

  it("leaves an ignored doc out of referencing and brokenIntroduced, their counts and archived", async () => {
    const result = await run(context(true));
    expect(result.referencing.map((row) => row.docRelPath)).toEqual(["docs/guide.md"]);
    expect(result.brokenIntroduced.map((row) => row.docRelPath)).toEqual(["docs/guide.md"]);
    expect(result.counts.referencing).toBe(1);
    expect(result.counts.brokenIntroduced).toBe(1);
    expect(result.counts.archived).toBe(0);
    expect(result).not.toHaveProperty("truncated");
  });
});

describe("docReferencesSectionProvider — directory membership (bd tea-rags-mcp-bwilt)", () => {
  // The resolver stores a directory link's target without a trailing slash.
  const dirLink = edge({ kind: "link", mention: "pkg/", targetSymbolId: null, targetRelPath: "pkg" });

  it("lists a doc citing the directory of a file the change adds, via directory membership", async () => {
    const result = await run(
      makeContext({ files: ["pkg/new.ts"], graphDb: fakeGraphDb({ edges: [dirLink], files: ["pkg/a.ts"] }) }),
    );
    expect(result.referencing).toEqual([
      {
        docRelPath: "docs/guide.md",
        headingPath: ["Guide", "Usage"],
        startLine: 5,
        endLine: 20,
        mention: "pkg/",
        target: "pkg",
        change: "changed",
        via: "directory membership",
      },
    ]);
  });

  it("lists a doc citing the directory of a file the change deletes", async () => {
    const result = await run(
      makeContext({
        files: [],
        deleted: ["pkg/a.ts"],
        graphDb: fakeGraphDb({ edges: [dirLink], files: ["pkg/a.ts", "pkg/b.ts"] }),
      }),
    );
    expect(result.referencing).toEqual([expect.objectContaining({ target: "pkg", via: "directory membership" })]);
  });

  it("does not list the directory when the change only modifies a file in it", async () => {
    const result = await run(
      makeContext({ files: ["pkg/a.ts"], graphDb: fakeGraphDb({ edges: [dirLink], files: ["pkg/a.ts"] }) }),
    );
    expect(result.referencing).toEqual([]);
  });

  it("queries no directory for a root-level file the change adds", async () => {
    const graphDb = fakeGraphDb({ edges: [dirLink], files: [] });
    await run(makeContext({ files: ["new.ts"], graphDb }));
    const asked = vi
      .mocked((graphDb as Required<ReviewGraphDb>).docReferencesToFiles)
      .mock.calls.flatMap(([relPaths]) => [...relPaths]);
    expect(asked).not.toContain("");
    expect(asked).not.toContain(".");
  });

  // The index already holds the new path (it reads the working tree), so only the rename names the move.
  const renamed = (files: string[], moves: Record<string, string>, graphDb: ReviewGraphDb): ReviewSectionContext => {
    const context = makeContext({ files, graphDb });
    return { ...context, scope: { ...context.scope, renamedFrom: new Map(Object.entries(moves)) } };
  };

  it("a rename pkg/a.ts → pkg/b.ts lists the doc citing pkg via directory membership", async () => {
    const graphDb = fakeGraphDb({ edges: [dirLink], files: ["pkg/b.ts"] });
    const result = await run(renamed(["pkg/b.ts"], { "pkg/b.ts": "pkg/a.ts" }, graphDb));
    expect(result.referencing).toEqual([expect.objectContaining({ target: "pkg", via: "directory membership" })]);
  });

  it("a move other/x.ts → pkg/x.ts lists pkg and other", async () => {
    const otherLink = edge({ kind: "link", mention: "other/", targetSymbolId: null, targetRelPath: "other" });
    const graphDb = fakeGraphDb({ edges: [dirLink, otherLink], files: ["pkg/x.ts"] });
    const result = await run(renamed(["pkg/x.ts"], { "pkg/x.ts": "other/x.ts" }, graphDb));
    expect(result.referencing.map((row) => [row.target, row.via]).sort()).toEqual([
      ["other", "directory membership"],
      ["pkg", "directory membership"],
    ]);
  });
});

describe("docReferencesSectionProvider — interface member mentions (bd tea-rags-mcp-n2qwk)", () => {
  it("reads the owner's tree text, so a declared member of an edited doc is not newly broken and a typo is", async () => {
    const result = await run(
      makeContext({
        files: ["docs/guide.md"],
        treeText: {
          "docs/guide.md": "# Doc\n\nRead `CallRef.dispatch`, not `CallRef.dispatchh`.\n",
          "src/call-ref.ts": "export interface CallRef {\n  member: string;\n  dispatch?: DispatchRef;\n}\n",
        },
        splitter: ONE_SECTION_SPLITTER,
        graphDb: fakeGraphDb({
          symbols: [symbol("CallRef", "src/call-ref.ts", 1, 4)],
          files: ["src/call-ref.ts"],
          docFiles: ["docs/guide.md"],
        }),
      }),
    );
    expect(result.brokenIntroduced.map((row) => [row.kind, row.mention, row.cause])).toEqual([
      ["symbol", "CallRef.dispatchh", "docEdited"],
    ]);
  });
});

describe("docReferencesSectionProvider — section ordinals (bd tea-rags-mcp-lg9o5)", () => {
  /** Splits on `## ` headings: each section is titled ["Doc", <heading>] and runs to the next heading. */
  const HEADING_SPLITTER: DocSectionSplitter = {
    split: async (relPath, content): Promise<DocSection[]> => {
      const lines = content.split("\n");
      const starts = lines.flatMap((line, at) => (line.startsWith("## ") ? [at] : []));
      return starts.map((start, i) => {
        const end = (starts[i + 1] ?? lines.length) - 1;
        return {
          relPath,
          headingPath: ["Doc", lines[start]?.slice(3) ?? ""],
          startLine: start + 1,
          endLine: end + 1,
          text: lines.slice(start, end + 1).join("\n"),
        };
      });
    },
  };
  const DOC = "docs/guide.md";
  // Two sections share the heading "Steps"; the first cites nothing, so no stored edge places it.
  const TEXT = ["## Steps", "intro", "## Usage", "see Foo#bar", "## Steps", "see Foo#bar", ""].join("\n");
  const storedAs = (graphDb: ReviewGraphDb, text: string): ReviewGraphDb =>
    Object.assign(graphDb, {
      storedDocReferenceFiles: vi.fn(async () => [{ relPath: DOC, contentHash: fileContentHash(text) }]),
    });
  const changedFoo = {
    files: ["src/foo.ts"],
    addedRanges: { "src/foo.ts": [{ start: 12, end: 12 }] },
    treeRows: { "src/foo.ts": [{ symbolId: "Foo#bar", startLine: 10, endLine: 20 }] },
  };
  const citingEdges = [
    edge({ docRelPath: DOC, headingPath: ["Doc", "Usage"], sectionStart: 3, sectionEnd: 4 }),
    edge({ docRelPath: DOC, headingPath: ["Doc", "Steps"], sectionStart: 5, sectionEnd: 7 }),
  ];

  it("carries the stored ordinal among same-heading sections — 0 and past 0", async () => {
    const graphDb = storedAs(
      fakeGraphDb({ edges: citingEdges, symbols: [symbol("Foo#bar", "src/foo.ts", 10, 20)] }),
      TEXT,
    );
    const result = await run(
      makeContext({ ...changedFoo, treeText: { [DOC]: TEXT }, splitter: HEADING_SPLITTER, graphDb }),
    );
    expect(result.referencing.map((row) => [row.headingPath, row.startLine, row.ordinal])).toEqual([
      [["Doc", "Usage"], 3, 0],
      [["Doc", "Steps"], 5, 1],
    ]);
  });

  it("names no ordinal for a doc whose tree text is not the text the index stored", async () => {
    const graphDb = storedAs(
      fakeGraphDb({ edges: citingEdges, symbols: [symbol("Foo#bar", "src/foo.ts", 10, 20)] }),
      `${TEXT}more\n`,
    );
    const result = await run(
      makeContext({ ...changedFoo, treeText: { [DOC]: TEXT }, splitter: HEADING_SPLITTER, graphDb }),
    );
    expect(result.referencing.map((row) => row.ordinal)).toEqual([undefined, undefined]);
  });

  it("gives a re-extracted doc's broken mention the ordinal the extractor assigns", async () => {
    const edited = ["## Steps", "intro", "## Steps", "see src/nope.ts", ""].join("\n");
    const result = await run(
      makeContext({
        files: [DOC],
        treeText: { [DOC]: edited },
        splitter: HEADING_SPLITTER,
        graphDb: fakeGraphDb({ files: ["src/foo.ts"] }),
      }),
    );
    expect(result.brokenIntroduced.map((row) => [row.headingPath, row.mention, row.ordinal])).toEqual([
      [["Doc", "Steps"], "src/nope.ts", 1],
    ]);
  });
});

describe("docReferencesSectionProvider — a docs child's files are no link target (bd tea-rags-mcp-qlyqw)", () => {
  // Modelled on plugins/tea-rags/skills/data-driven-generation/references/step-7-verify.md § Fix-at-write
  // loop: a docs child owns plugins/**/*.md, so the index's link-target set (the main collection's
  // files, DocReferenceBuilder) holds no plugins/p/repair directory and leaves `repair/x.md` unanchored.
  const DOC = "plugins/p/skills/s/references/step-7-verify.md";
  const TEXT = [
    "# Step 7",
    "",
    "Load exactly `<plugin root>/repair/<family>.md`; incompleteChange → `silentCoupling.md`;",
    "`repair/architecture.md` / `repair/incompleteChange.md` do NOT exist.",
    "",
  ].join("\n");
  const graphDb = (): ReviewGraphDb =>
    fakeGraphDb({
      files: ["src/foo.ts"],
      docFiles: [DOC, "plugins/p/repair/silentCoupling.md", "plugins/p/repair/cycles.md", "docs/guide.md"],
    });
  const mainAdmits = (relPath: string): boolean => !relPath.startsWith("plugins/");

  it("reports no brokenIntroduced for a child doc's mention the index leaves unanchored", async () => {
    const result = await run({
      ...makeContext({ files: [DOC], treeText: { [DOC]: TEXT }, splitter: ONE_SECTION_SPLITTER, graphDb: graphDb() }),
      admitsDocLinkTarget: mainAdmits,
    });
    expect(result.brokenIntroduced).toEqual([]);
    expect(result.counts.reextractedDocs).toBe(1);
  });

  it("still reports a genuinely new broken link the edit adds", async () => {
    const edited = `${TEXT}See [gen](../../../../../src/nope.ts) and \`docs/missing.md\`.\n`;
    const result = await run({
      ...makeContext({
        files: [DOC],
        treeText: { [DOC]: edited },
        splitter: ONE_SECTION_SPLITTER,
        graphDb: graphDb(),
      }),
      admitsDocLinkTarget: mainAdmits,
    });
    expect(result.brokenIntroduced.map((row) => [row.kind, row.mention, row.cause])).toEqual([
      ["link", "../../../../../src/nope.ts", "docEdited"],
      ["link", "docs/missing.md", "docEdited"],
    ]);
  });
});

describe("docReferencesSectionProvider — member surface citers (bd tea-rags-mcp-bwilt.2 T7)", () => {
  // The index and the tree are walked with the production extraction, and the stored surface hash is the
  // one the index computes (treeDocTargetHashes over the base text), so header vs body is decided by the
  // member surface (MemberSurfaceIndex), never by a lexer of the test's own.
  const REL = "src/shape.ts";
  type Extraction = NonNullable<ReviewSectionContext["reviewEdgeExtraction"]>;
  const extractionDeps = async (): Promise<Extraction> => ({
    languageFactory: await LanguageFactory.preloaded({}),
    collectSymbols,
    composer: new DefaultSymbolIdComposer(),
  });

  function walk(extraction: Extraction, text: string, relPath = REL): SymbolDefinition[] {
    const extracted = extractFileInMemory(extraction, relPath, text);
    return extracted === null ? [] : symbolDefinitionsOf(extracted);
  }

  function idOf(definitions: readonly SymbolDefinition[], shortName: string): string {
    const found = definitions.find((definition) => definition.shortName === shortName);
    if (found === undefined) throw new Error(`fixture declares no ${shortName}`);
    return found.symbolId;
  }

  /** Runs the section over a base → tree edit, every cited id with one doc edge, the index's surface hashes stored. */
  async function surfaceCase(options: {
    relPath?: string;
    base: string;
    tree: string;
    added: { start: number; end: number }[];
    cited: (definitions: readonly SymbolDefinition[]) => string[];
  }): Promise<{ result: DocReferencesSectionPayload; cited: string[] }> {
    const extraction = await extractionDeps();
    const relPath = options.relPath ?? REL;
    const indexDefinitions = walk(extraction, options.base, relPath);
    const treeDefinitions = walk(extraction, options.tree, relPath);
    const cited = options.cited(indexDefinitions);
    const surfaceKeys = cited.map((symbolId) => encodeDocTargetKey({ kind: "surface", relPath, symbolId }));
    const stored = treeDocTargetHashes({
      targetKeys: surfaceKeys,
      indexSymbols: [],
      indexFilePaths: [],
      tree: { changed: new Map([[relPath, { text: options.base, symbols: indexDefinitions }]]), deleted: new Set() },
    });
    const storedRows = [...stored].flatMap(([targetKey, hash]) =>
      hash.kind === "hash" ? [{ targetKey, targetHash: hash.hash }] : [],
    );
    const graphDb = {
      ...fakeGraphDb({
        edges: cited.map((symbolId) => edge({ mention: symbolId, targetSymbolId: symbolId, targetRelPath: relPath })),
        symbols: indexDefinitions,
      }),
      listDocTargetHashes: vi.fn(async (keys?: readonly string[]) =>
        storedRows.filter((row) => keys?.includes(row.targetKey) ?? true),
      ),
    } as unknown as ReviewGraphDb;
    const context: ReviewSectionContext = {
      ...makeContext({
        files: [relPath],
        addedRanges: { [relPath]: options.added },
        treeRows: {
          [relPath]: treeDefinitions.map(({ symbolId, startLine, endLine }) => ({ symbolId, startLine, endLine })),
        },
        treeText: { [relPath]: options.tree },
        graphDb,
      }),
      reviewEdgeExtraction: extraction,
    };
    return { result: await run(context), cited };
  }

  const BASE = [
    "export class Shape {",
    "  run(a: string): number {",
    "    return a.length;",
    "  }",
    "  stop(): void {}",
    "}",
    "",
  ].join("\n");
  const typeAndMethod = (definitions: readonly SymbolDefinition[]): string[] => [
    idOf(definitions, "Shape"),
    idOf(definitions, "run"),
  ];
  const rowsOf = (result: DocReferencesSectionPayload): unknown[][] =>
    result.referencing.map((row) => [row.target, row.change, row.via]);

  it("lists the type's citers via member surface when the change edits a member header", async () => {
    const tree = BASE.replace("run(a: string): number {", "run(a: string, b = 1): number {");
    const { result, cited } = await surfaceCase({
      base: BASE,
      tree,
      added: [{ start: 2, end: 2 }],
      cited: typeAndMethod,
    });
    const [type, method] = cited;
    expect(rowsOf(result)).toEqual(
      expect.arrayContaining([
        [type, "changed", "member surface"],
        [method, "changed", undefined],
      ]),
    );
  });

  it("lists the type's citers via member surface when the change adds a member", async () => {
    const tree = BASE.replace("  stop(): void {}\n", "  stop(): void {}\n  pause(): void {}\n");
    const { result, cited } = await surfaceCase({
      base: BASE,
      tree,
      added: [{ start: 6, end: 6 }],
      cited: typeAndMethod,
    });
    const [type] = cited;
    expect(rowsOf(result)).toEqual([[type, "changed", "member surface"]]);
  });

  it("does not list the type's citers for a body-only edit, while the method's citers stay", async () => {
    const tree = BASE.replace("return a.length;", "return a.length + 1;");
    const { result, cited } = await surfaceCase({
      base: BASE,
      tree,
      added: [{ start: 3, end: 3 }],
      cited: typeAndMethod,
    });
    const [, method] = cited;
    expect(rowsOf(result)).toEqual([[method, "changed", undefined]]);
  });

  it("does not list the type's citers for a whitespace-only reflow of a member header", async () => {
    const tree = BASE.replace("  run(a: string): number {", "    run(a:   string):  number {");
    const { result, cited } = await surfaceCase({
      base: BASE,
      tree,
      added: [{ start: 2, end: 2 }],
      cited: typeAndMethod,
    });
    const [type, method] = cited;
    expect(result.referencing.map((row) => row.target)).not.toContain(type);
    expect(rowsOf(result)).toEqual([[method, "changed", undefined]]);
  });

  it("a nested type's member change lists only the nested type's citers, not the outer's", async () => {
    // Ruby: a class nested in a module, the TypeScript walker records no namespace.
    const base = ["module Outer", "  class Inner", "    def m", "      1", "    end", "  end", "end", ""].join("\n");
    const tree = base.replace("    def m\n", "    def m(x)\n");
    const { result, cited } = await surfaceCase({
      relPath: "lib/outer.rb",
      base,
      tree,
      added: [{ start: 3, end: 3 }],
      cited: (definitions) => [idOf(definitions, "Outer"), idOf(definitions, "Inner")],
    });
    const [outer, inner] = cited;
    expect(result.referencing.map((row) => row.target)).not.toContain(outer);
    expect(rowsOf(result)).toEqual([[inner, "changed", "member surface"]]);
  });
});
