/**
 * `DocReferenceBuilder` (bd tea-rags-mcp-kv08a) — the collection-completion
 * hook that rebuilds the doc→code reference tables.
 *
 * Invariants under test:
 *   - no content hashes ⇒ nothing processed, nothing stored is touched;
 *   - the first build extracts every `.md` / `.mdx` file of the hash map;
 *   - a later build re-extracts only the docs whose content hash moved;
 *   - a bumped revision re-extracts every doc; a moved code-file fingerprint
 *     re-extracts only the docs whose resolution keys it moves (bd tea-rags-mcp-2ni6t);
 *   - a stored doc missing from the map is deleted only when the run covered
 *     the whole corpus;
 *   - an unreadable doc is stored with no references, so it is not retried.
 */

import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { CodegraphCollectionCompletionContext } from "../../../../../../src/core/contracts/types/codegraph-collection-completion.js";
import type {
  DocReferenceFileRow,
  DocReferenceFileWrite,
  DocReferenceMeta,
} from "../../../../../../src/core/contracts/types/codegraph-storage.js";
import type { SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import type {
  DocSection,
  DocSectionSplitter,
} from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import {
  createDocReferenceHooks,
  DOC_REFERENCE_REVISION,
  DocReferenceBuilder,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";
import { setDebug } from "../../../../../../src/core/primitives/diagnostics/index.js";

const CHARGE: SymbolDefinition = {
  relPath: "app/billing/charge.rb",
  symbolId: "Billing::Charge#perform",
  fqName: "Billing::Charge#perform",
  shortName: "perform",
  scope: ["Billing", "Charge"],
  startLine: 5,
};

/** The graph DB slice a completion hook sees, in memory. */
class FakeDocGraph {
  files = new Map<string, DocReferenceFileWrite>();
  targetHashes = new Map<string, string>();
  meta: DocReferenceMeta | undefined;
  codeHashes: { relPath: string; contentHash: string | null }[] = [
    { relPath: "app/billing/charge.rb", contentHash: "c1" },
  ];
  symbols: SymbolDefinition[] = [CHARGE];
  // bd tea-rags-mcp-bwilt.2: content-addressed target snapshots and the uncited-target GC.
  snapshots = new Map<string, readonly string[]>();
  uncitedDeletion = { targetHashes: 0, snapshots: 0 };
  replaceCalls: string[][] = [];
  deleteCalls: string[][] = [];
  listAllSymbolsCalls = 0;

  asGraphDb(): CodegraphCollectionCompletionContext["graphDb"] {
    return {
      replaceDocReferenceFiles: async (writes: readonly DocReferenceFileWrite[]) => {
        this.replaceCalls.push(writes.map((w) => w.file.relPath));
        for (const w of writes) this.files.set(w.file.relPath, w);
      },
      deleteDocReferenceFiles: async (relPaths: readonly string[]) => {
        this.deleteCalls.push([...relPaths]);
        for (const p of relPaths) this.files.delete(p);
      },
      storedDocReferenceFiles: async (): Promise<DocReferenceFileRow[]> => [...this.files.values()].map((w) => w.file),
      // bd tea-rags-mcp-2ni6t: the key rows ride on each doc's write.
      storedDocResolutionKeys: async () =>
        [...this.files.values()].flatMap((w) =>
          (w.resolutionKeys ?? []).map((k) => ({ docRelPath: w.file.relPath, ...k })),
        ),
      readDocReferenceMeta: async () => this.meta,
      writeDocReferenceMeta: async (meta: DocReferenceMeta) => {
        this.meta = meta;
      },
      listAllSymbols: async () => {
        this.listAllSymbolsCalls++;
        return this.symbols;
      },
      listFileContentHashes: async () => this.codeHashes,
      // bd tea-rags-mcp-ltqx3: stamps ride on each doc's write; target hashes are a table of their own.
      storedDocSectionStamps: async (docRelPaths?: readonly string[]) =>
        [...this.files.values()]
          .filter((w) => docRelPaths === undefined || docRelPaths.includes(w.file.relPath))
          .flatMap((w) => w.sectionStamps ?? []),
      listDocTargetHashes: async () =>
        [...this.targetHashes].map(([targetKey, targetHash]) => ({ targetKey, targetHash })),
      replaceDocTargetHashes: async (
        rows: readonly { targetKey: string; targetHash: string }[],
        removedKeys: readonly string[],
      ) => {
        for (const key of removedKeys) this.targetHashes.delete(key);
        for (const row of rows) this.targetHashes.set(row.targetKey, row.targetHash);
      },
      writeDocTargetSnapshots: async (snapshots: readonly { hash: string; lines: readonly string[] }[]) => {
        for (const s of snapshots) if (!this.snapshots.has(s.hash)) this.snapshots.set(s.hash, s.lines);
      },
      listDocTargetSnapshotHashes: async () => [...this.snapshots.keys()].sort(),
      deleteUncitedDocTargets: async () => this.uncitedDeletion,
    } as unknown as CodegraphCollectionCompletionContext["graphDb"];
  }
}

/** One section per file: the whole content, no heading. */
class WholeFileSplitter implements DocSectionSplitter {
  calls: string[] = [];
  split = async (relPath: string, content: string): Promise<DocSection[]> => {
    this.calls.push(relPath);
    return [{ relPath, headingPath: [], startLine: 1, endLine: content.split("\n").length, text: content }];
  };
}

const DOCS: Record<string, string> = {
  "docs/guide.md": "Calls `Billing::Charge#perform`. See [x](../src/core/x.ts) and [gone](../src/missing.ts).",
  "docs/other.mdx": "Nothing to see.",
};

function setup(docs: Record<string, string> = { ...DOCS }) {
  const graph = new FakeDocGraph();
  const splitter = new WholeFileSplitter();
  const builder = new DocReferenceBuilder({
    splitter,
    readProjectFile: (_root, relPath) => docs[relPath],
    now: () => Date.parse("2026-12-19T00:00:00Z"),
  });
  const hashes = new Map<string, string>([
    ["docs/guide.md", "g1"],
    ["docs/other.mdx", "o1"],
    ["src/core/x.ts", "x1"],
    ["app/billing/charge.rb", "c1"],
  ]);
  const run = async (overrides: Partial<CodegraphCollectionCompletionContext> = {}) =>
    builder.onCollectionComplete({
      projectRoot: "/repo",
      graphDb: graph.asGraphDb(),
      fileContentHashes: hashes,
      ...overrides,
    });
  return { graph, splitter, hashes, run, docs };
}

describe("DocReferenceBuilder (bd tea-rags-mcp-kv08a)", () => {
  it("is named doc-references", () => {
    expect(new DocReferenceBuilder({ splitter: new WholeFileSplitter(), readProjectFile: () => "" }).name).toBe(
      "doc-references",
    );
  });

  it("processes nothing and keeps what is stored when the run carries no content hashes", async () => {
    const { graph, splitter, run } = setup();
    graph.files.set("docs/old.md", { file: { relPath: "docs/old.md", contentHash: "h" }, edges: [], broken: [] });

    const outcome = await run({ fileContentHashes: undefined, runCoversCorpus: true });

    expect(outcome.status).toBe("skipped");
    expect(splitter.calls).toEqual([]);
    expect(graph.deleteCalls).toEqual([]);
    expect(graph.files.has("docs/old.md")).toBe(true);
    expect(graph.meta).toBeUndefined();
  });

  it("first build extracts every markdown file of the map and writes the meta row", async () => {
    const { graph, splitter, run } = setup();

    const outcome = await run();

    expect(splitter.calls.sort()).toEqual(["docs/guide.md", "docs/other.mdx"]);
    const guide = graph.files.get("docs/guide.md");
    expect(guide?.file).toEqual({ relPath: "docs/guide.md", contentHash: "g1" });
    expect(guide?.edges.map((e) => [e.kind, e.targetSymbolId ?? e.targetRelPath])).toEqual([
      ["link", "src/core/x.ts"],
      ["symbol", "Billing::Charge#perform"],
    ]);
    expect(guide?.broken.map((b) => b.mention)).toEqual(["../src/missing.ts"]);
    expect(graph.files.get("docs/other.mdx")?.edges).toEqual([]);
    expect(graph.meta?.revision).toBe(DOC_REFERENCE_REVISION);
    expect(graph.meta?.builtAt).toBe("2026-12-19T00:00:00.000Z");
    expect(outcome).toMatchObject({ status: "built", fullRebuild: true, docsRebuilt: 2, edges: 2, broken: 1 });
  });

  it("a later build re-extracts only the doc whose content hash moved", async () => {
    const { graph, splitter, hashes, run } = setup();
    await run();
    splitter.calls = [];

    hashes.set("docs/other.mdx", "o2");
    const outcome = await run();

    expect(splitter.calls).toEqual(["docs/other.mdx"]);
    expect(graph.files.get("docs/other.mdx")?.file.contentHash).toBe("o2");
    expect(outcome).toMatchObject({ status: "built", fullRebuild: false, docsRebuilt: 1 });
  });

  it("a build with nothing moved reads the symbol table once and writes nothing", async () => {
    const { graph, splitter, run } = setup();
    await run();
    splitter.calls = [];
    graph.replaceCalls = [];
    graph.listAllSymbolsCalls = 0;

    const outcome = await run();

    expect(outcome.status).toBe("fresh");
    expect(splitter.calls).toEqual([]);
    expect(graph.replaceCalls).toEqual([]);
    expect(graph.listAllSymbolsCalls).toBe(1);
  });

  it("a moved symbol fingerprint re-extracts only the docs whose resolution keys it moves", async () => {
    const { graph, splitter, run } = setup();
    await run();
    splitter.calls = [];

    graph.symbols = [{ ...CHARGE, relPath: "app/payments/charge.rb" }];
    const outcome = await run();

    expect(splitter.calls.sort()).toEqual(["docs/guide.md"]);
    expect(outcome).toMatchObject({ status: "built", fullRebuild: false });
  });

  it("a stored meta from another revision re-extracts every doc", async () => {
    const { graph, splitter, run } = setup();
    await run();
    splitter.calls = [];

    graph.meta = { ...(graph.meta as DocReferenceMeta), revision: DOC_REFERENCE_REVISION - 1 };
    await run();

    expect(splitter.calls.sort()).toEqual(["docs/guide.md", "docs/other.mdx"]);
    expect(graph.meta?.revision).toBe(DOC_REFERENCE_REVISION);
  });

  it("a doc gone from the map is deleted only when the run covers the whole corpus", async () => {
    const { graph, hashes, run } = setup();
    await run();
    hashes.delete("docs/other.mdx");

    await run();
    expect(graph.files.has("docs/other.mdx")).toBe(true);
    expect(graph.deleteCalls).toEqual([]);

    const outcome = await run({ runCoversCorpus: true });
    expect(graph.files.has("docs/other.mdx")).toBe(false);
    expect(graph.deleteCalls).toEqual([["docs/other.mdx"]]);
    expect(outcome).toMatchObject({ status: "built", docsDeleted: 1 });
  });

  it("stores an unreadable doc with no references, so the next run does not retry it", async () => {
    const { graph, splitter, run, docs } = setup();
    delete docs["docs/other.mdx"];

    await run();
    expect(graph.files.get("docs/other.mdx")).toEqual({
      file: { relPath: "docs/other.mdx", contentHash: "o1" },
      edges: [],
      broken: [],
    });
    splitter.calls = [];

    expect((await run()).status).toBe("fresh");
    expect(splitter.calls).toEqual([]);
  });

  it("writes the rebuilt docs in bounded batches", async () => {
    const docs: Record<string, string> = {};
    const graph = new FakeDocGraph();
    const hashes = new Map<string, string>();
    for (let i = 0; i < 5; i++) {
      docs[`docs/d${i}.md`] = "text";
      hashes.set(`docs/d${i}.md`, `h${i}`);
    }
    const builder = new DocReferenceBuilder({
      splitter: new WholeFileSplitter(),
      readProjectFile: (_root, relPath) => docs[relPath],
      writeBatchSize: 2,
    });

    await builder.onCollectionComplete({ projectRoot: "/repo", graphDb: graph.asGraphDb(), fileContentHashes: hashes });

    expect(graph.replaceCalls.map((batch) => batch.length)).toEqual([2, 2, 1]);
  });

  it("checks a missed link target with pathExists under the run's project root (kv08a T7)", async () => {
    const graph = new FakeDocGraph();
    const asked: [string, string][] = [];
    const builder = new DocReferenceBuilder({
      splitter: new WholeFileSplitter(),
      readProjectFile: (_root, relPath) => DOCS[relPath],
      pathExists: (projectRoot, relPath) => {
        asked.push([projectRoot, relPath]);
        return relPath === "src/missing.ts";
      },
    });
    const hashes = new Map([
      ["docs/guide.md", "g1"],
      ["src/core/x.ts", "x1"],
      ["app/billing/charge.rb", "c1"],
    ]);

    await builder.onCollectionComplete({ projectRoot: "/repo", graphDb: graph.asGraphDb(), fileContentHashes: hashes });

    expect(graph.files.get("docs/guide.md")?.broken).toEqual([]);
    expect(asked).toContainEqual(["/repo", "src/missing.ts"]);
  });
});

describe("createDocReferenceHooks (bd tea-rags-mcp-kv08a)", () => {
  it("registers no hook without its deps, one builder with them", () => {
    expect(createDocReferenceHooks(undefined)).toEqual([]);
    const hooks = createDocReferenceHooks({ splitter: new WholeFileSplitter(), readProjectFile: () => undefined });
    expect(hooks).toHaveLength(1);
    expect(hooks[0]).toBeInstanceOf(DocReferenceBuilder);
  });
});

/**
 * Docs sub-collections (bd tea-rags-mcp-u7z8h). A docs-type child usually runs
 * with codegraph off, so no hook of its own ever builds its markdown. The
 * parent's hook takes them over: `subCollectionDocFiles` lists the files the
 * project's docs sub-collections own, and their markdown joins the parent's
 * doc set — hashed from disk with the run's hash function, rows in the
 * parent's DB, the same hash-increment and coverage-gated delete.
 */
describe("DocReferenceBuilder — docs sub-collection files (bd tea-rags-mcp-u7z8h)", () => {
  const CHILD_DOC = "handbook/billing.md";

  function childSetup() {
    const docs: Record<string, string> = {
      ...DOCS,
      [CHILD_DOC]: "The handbook calls `Billing::Charge#perform`.",
      "handbook/logo.svg": "<svg/>",
    };
    return setup(docs);
  }

  it("extracts the markdown a docs sub-collection owns into the parent's doc set", async () => {
    const { graph, run, splitter } = childSetup();

    const outcome = await run({ subCollectionDocFiles: [CHILD_DOC, "handbook/logo.svg"] });

    expect(outcome).toMatchObject({ status: "built", docsScanned: 3, docsRebuilt: 3 });
    expect(splitter.calls).toContain(CHILD_DOC);
    expect(splitter.calls).not.toContain("handbook/logo.svg");
    const child = graph.files.get(CHILD_DOC);
    expect(child?.file.contentHash).toBe(createHash("sha256").update(childSetup().docs[CHILD_DOC]).digest("hex"));
    expect(child?.edges.map((edge) => edge.targetSymbolId)).toEqual(["Billing::Charge#perform"]);
  });

  it("rebuilds only the sub-collection doc whose content changed between two completions", async () => {
    const { graph, run, docs } = childSetup();
    await run({ subCollectionDocFiles: [CHILD_DOC] });
    graph.replaceCalls = [];

    docs[CHILD_DOC] = "Rewritten: still `Billing::Charge#perform`.";
    const outcome = await run({ subCollectionDocFiles: [CHILD_DOC] });

    expect(outcome).toMatchObject({ status: "built", fullRebuild: false, docsRebuilt: 1, docsDeleted: 0 });
    expect(graph.replaceCalls).toEqual([[CHILD_DOC]]);
  });

  it("an unchanged sub-collection doc keeps the completion fresh", async () => {
    const { graph, run } = childSetup();
    await run({ subCollectionDocFiles: [CHILD_DOC] });
    graph.replaceCalls = [];

    const outcome = await run({ subCollectionDocFiles: [CHILD_DOC] });

    expect(outcome).toEqual({ status: "fresh", docsScanned: 3 });
    expect(graph.replaceCalls).toEqual([]);
  });

  it("deletes a removed sub-collection doc's rows when the run covers the whole corpus", async () => {
    const { graph, run } = childSetup();
    await run({ subCollectionDocFiles: [CHILD_DOC] });

    const outcome = await run({ subCollectionDocFiles: [], runCoversCorpus: true });

    expect(outcome).toMatchObject({ status: "built", docsDeleted: 1 });
    expect(graph.deleteCalls).toEqual([[CHILD_DOC]]);
    expect(graph.files.has(CHILD_DOC)).toBe(false);
  });

  it("a covering run that still lists the sub-collection doc does not delete it", async () => {
    const { graph, run } = childSetup();
    await run({ subCollectionDocFiles: [CHILD_DOC] });

    await run({ subCollectionDocFiles: [CHILD_DOC], runCoversCorpus: true });

    expect(graph.deleteCalls).toEqual([]);
    expect(graph.files.has(CHILD_DOC)).toBe(true);
  });

  it("a run without sub-collection files is byte-identical to one with an empty list", async () => {
    const withoutList = setup();
    const withEmptyList = setup();

    const a = await withoutList.run({ runCoversCorpus: true });
    const b = await withEmptyList.run({ runCoversCorpus: true, subCollectionDocFiles: [] });

    expect(b).toEqual(a);
    expect(withEmptyList.graph.meta).toEqual(withoutList.graph.meta);
    expect([...withEmptyList.graph.files.entries()]).toEqual([...withoutList.graph.files.entries()]);
  });

  // bd tea-rags-mcp-ymf05: the children's files are link targets like the parent's own.
  describe("as link targets (bd tea-rags-mcp-ymf05)", () => {
    const SIBLING_DOC = "handbook/refunds.md";
    const BOTH = [CHILD_DOC, SIBLING_DOC];

    function linkSetup() {
      const docs: Record<string, string> = {
        "docs/guide.md": "See [billing](../handbook/billing.md).",
        "docs/other.mdx": "Nothing to see.",
        [CHILD_DOC]: "See [refunds](./refunds.md) and `Billing::Charge#perform`.",
        [SIBLING_DOC]: "Refunds.",
      };
      return setup(docs);
    }

    const targetsOf = (graph: FakeDocGraph, relPath: string) =>
      graph.files.get(relPath)?.edges.map((edge) => edge.targetSymbolId ?? edge.targetRelPath);

    it("stores an edge from a parent doc and from a sibling doc to a sub-collection doc", async () => {
      const { graph, run } = linkSetup();

      await run({ subCollectionDocFiles: BOTH });

      expect(targetsOf(graph, "docs/guide.md")).toEqual([CHILD_DOC]);
      expect(targetsOf(graph, CHILD_DOC)).toEqual([SIBLING_DOC, "Billing::Charge#perform"]);
    });

    it("a removed sub-collection doc turns the unchanged docs linking it broken on the next run", async () => {
      const { graph, run, docs } = linkSetup();
      await run({ subCollectionDocFiles: BOTH, fileContentHashesComplete: true });
      graph.replaceCalls = [];

      delete docs[SIBLING_DOC];
      const outcome = await run({ subCollectionDocFiles: [CHILD_DOC], fileContentHashesComplete: true });

      expect(outcome).toMatchObject({ status: "built", fullRebuild: false, docsRebuilt: 1, docsDeleted: 1 });
      expect(graph.replaceCalls).toEqual([[CHILD_DOC]]);
      expect(graph.files.get(CHILD_DOC)?.broken.map((row) => row.mention)).toEqual(["./refunds.md"]);
    });

    it("an added sub-collection doc resolves the link that was broken without it", async () => {
      const { graph, run } = linkSetup();
      await run({ subCollectionDocFiles: [CHILD_DOC] });
      expect(graph.files.get(CHILD_DOC)?.broken.map((row) => row.mention)).toEqual(["./refunds.md"]);

      await run({ subCollectionDocFiles: BOTH });

      expect(graph.files.get(CHILD_DOC)?.broken).toEqual([]);
      expect(targetsOf(graph, CHILD_DOC)).toContain(SIBLING_DOC);
    });

    it("the listing order of the sub-collection files does not move the fingerprint", async () => {
      const { run } = linkSetup();
      await run({ subCollectionDocFiles: BOTH });

      expect(await run({ subCollectionDocFiles: [...BOTH].reverse() })).toMatchObject({ status: "fresh" });
    });

    it("a linked doc is still no drift target: its edit stamps nothing", async () => {
      const { graph, run } = linkSetup();

      await run({ subCollectionDocFiles: BOTH });

      expect(graph.files.get("docs/guide.md")?.sectionStamps ?? []).toEqual([]);
    });
  });
});

/**
 * Builder lifecycle (bd tea-rags-mcp-onfsj).
 *
 * The fingerprint covers exactly what a stored doc's rows were resolved from —
 * every symbol row's id, short name, file and schema-column flag, plus the set
 * of files a link may target — so a code edit that moves no symbol keeps the
 * stored docs. A deleted doc's rows go on any run whose map lists the whole
 * project tree (`fileContentHashesComplete`), not only on a whole-corpus run;
 * a partial map deletes nothing. An unreadable sub-collection doc is skipped:
 * its stored row stays until the deletion path retires it.
 */
describe("DocReferenceBuilder — lifecycle (bd tea-rags-mcp-onfsj)", () => {
  const OTHER_PERFORM: SymbolDefinition = {
    relPath: "app/jobs/sync.rb",
    symbolId: "Jobs::Sync#perform",
    fqName: "Jobs::Sync#perform",
    shortName: "perform",
    scope: ["Jobs", "Sync"],
    startLine: 3,
  };

  async function built() {
    const ctx = setup();
    await ctx.run();
    ctx.splitter.calls = [];
    ctx.graph.replaceCalls = [];
    ctx.graph.listAllSymbolsCalls = 0;
    return ctx;
  }

  describe("symbol fingerprint", () => {
    it("a code edit that moves no symbol keeps every stored doc fresh", async () => {
      const { graph, splitter, run } = await built();

      graph.codeHashes = [{ relPath: "app/billing/charge.rb", contentHash: "c2" }];
      const outcome = await run();

      expect(outcome).toEqual({ status: "fresh", docsScanned: 2 });
      expect(splitter.calls).toEqual([]);
      expect(graph.replaceCalls).toEqual([]);
    });

    it("a symbol whose definition only shifted lines keeps every stored doc fresh", async () => {
      const { graph, run } = await built();

      graph.symbols = [{ ...CHARGE, startLine: 40, endLine: 60 }];

      expect((await run()).status).toBe("fresh");
    });

    it("a renamed symbol re-extracts only the docs whose resolution keys it moves", async () => {
      const { graph, splitter, run } = await built();

      graph.symbols = [
        { ...CHARGE, symbolId: "Billing::Charge#execute", fqName: "Billing::Charge#execute", shortName: "execute" },
      ];
      const outcome = await run();

      expect(outcome).toMatchObject({ status: "built", fullRebuild: false, docsRebuilt: 1 });
      expect(splitter.calls.sort()).toEqual(["docs/guide.md"]);
      expect(graph.files.get("docs/guide.md")?.edges.filter((e) => e.kind === "symbol")).toEqual([]);
    });

    it("an added symbol re-extracts only the docs whose resolution keys it moves", async () => {
      const { graph, run } = await built();

      graph.symbols = [
        CHARGE,
        { ...OTHER_PERFORM, symbolId: "Jobs::Sync#run", fqName: "Jobs::Sync#run", shortName: "run" },
      ];

      expect(await run()).toMatchObject({ status: "built", fullRebuild: false });
    });

    it("a symbol moved to another file re-extracts only the docs whose resolution keys it moves and retargets the edge", async () => {
      const { graph, run } = await built();

      graph.symbols = [{ ...CHARGE, relPath: "app/payments/charge.rb" }];
      const outcome = await run();

      expect(outcome).toMatchObject({ status: "built", fullRebuild: false });
      const edge = graph.files.get("docs/guide.md")?.edges.find((e) => e.kind === "symbol");
      expect(edge?.targetRelPath).toBe("app/payments/charge.rb");
    });

    it("a new symbol sharing a short name re-extracts only the docs whose resolution keys it moves", async () => {
      const { graph, run } = await built();

      graph.symbols = [CHARGE, OTHER_PERFORM];

      expect(await run()).toMatchObject({ status: "built", fullRebuild: false });
    });

    it("a symbol turning into a schema column re-extracts only the docs whose resolution keys it moves", async () => {
      const { graph, run } = await built();

      graph.symbols = [{ ...CHARGE, isSchemaColumn: true }];

      expect(await run()).toMatchObject({ status: "built", fullRebuild: false });
    });

    it("a file added to or removed from the map re-extracts only the docs whose resolution keys it moves", async () => {
      const { hashes, run } = await built();

      hashes.set("config/app.yml", "y1");
      expect(await run()).toMatchObject({ status: "built", fullRebuild: false });

      hashes.delete("src/core/x.ts");
      expect(await run()).toMatchObject({ status: "built", fullRebuild: false });
    });

    it("a rebuild reads the symbol table once and resolves against those rows", async () => {
      const { graph, run } = await built();

      graph.symbols = [CHARGE, OTHER_PERFORM];
      await run();

      expect(graph.listAllSymbolsCalls).toBe(1);
    });
  });

  describe("deletion on a complete file map", () => {
    it("deletes a doc gone from a complete map on an incremental run", async () => {
      const { graph, hashes, run } = await built();
      hashes.delete("docs/other.mdx");

      const outcome = await run({ fileContentHashesComplete: true });

      expect(outcome).toMatchObject({ status: "built", docsDeleted: 1 });
      expect(graph.deleteCalls).toEqual([["docs/other.mdx"]]);
      expect(graph.files.has("docs/other.mdx")).toBe(false);
    });

    it("a renamed doc on a complete map drops the old path's rows and builds the new one", async () => {
      const { graph, hashes, run } = await built();
      hashes.delete("docs/other.mdx");
      hashes.set("docs/renamed.mdx", "o1");

      await run({ fileContentHashesComplete: true });

      expect(graph.files.has("docs/other.mdx")).toBe(false);
      expect(graph.files.has("docs/renamed.mdx")).toBe(true);
    });

    it("a partial map (a language-restricted run) never deletes a doc it did not see", async () => {
      const { graph, hashes, run } = await built();
      hashes.delete("docs/other.mdx");
      hashes.delete("docs/guide.md");

      const outcome = await run({ fileContentHashesComplete: false });

      expect(outcome).toMatchObject({ docsScanned: 0, docsDeleted: 0 });
      expect(graph.deleteCalls).toEqual([]);
      expect(graph.files.has("docs/other.mdx")).toBe(true);
      expect(graph.files.has("docs/guide.md")).toBe(true);
    });

    it("deletes a sub-collection doc gone from the list when the map is complete", async () => {
      const docs = { ...DOCS, "handbook/a.md": "`Billing::Charge#perform`" };
      const { graph, run } = setup(docs);
      await run({ subCollectionDocFiles: ["handbook/a.md"] });

      const outcome = await run({ subCollectionDocFiles: [], fileContentHashesComplete: true });

      expect(outcome).toMatchObject({ status: "built", docsDeleted: 1 });
      expect(graph.files.has("handbook/a.md")).toBe(false);
    });

    it("keeps a sub-collection doc gone from the list when the map is partial", async () => {
      const docs = { ...DOCS, "handbook/a.md": "`Billing::Charge#perform`" };
      const { graph, run } = setup(docs);
      await run({ subCollectionDocFiles: ["handbook/a.md"] });

      await run({ subCollectionDocFiles: [] });

      expect(graph.files.has("handbook/a.md")).toBe(true);
      expect(graph.deleteCalls).toEqual([]);
    });
  });

  describe("unreadable sub-collection docs", () => {
    const CHILD = "handbook/a.md";

    async function childBuilt() {
      const docs: Record<string, string | undefined> = { ...DOCS, [CHILD]: "`Billing::Charge#perform`" };
      const ctx = setup(docs as Record<string, string>);
      await ctx.run({ subCollectionDocFiles: [CHILD] });
      ctx.graph.replaceCalls = [];
      ctx.splitter.calls = [];
      delete docs[CHILD];
      return ctx;
    }

    it("skips an unreadable listed doc: the completion stays fresh and the stored edges stay", async () => {
      const { graph, splitter, run } = await childBuilt();
      const before = graph.files.get(CHILD);

      const outcome = await run({ subCollectionDocFiles: [CHILD] });

      expect(outcome.status).toBe("fresh");
      expect(splitter.calls).toEqual([]);
      expect(graph.replaceCalls).toEqual([]);
      expect(graph.files.get(CHILD)).toBe(before);
      expect(before?.edges.map((e) => e.targetSymbolId)).toEqual(["Billing::Charge#perform"]);
    });

    it("a complete map never deletes an unreadable doc the list still names", async () => {
      const { graph, run } = await childBuilt();

      await run({ subCollectionDocFiles: [CHILD], fileContentHashesComplete: true });

      expect(graph.deleteCalls).toEqual([]);
      expect(graph.files.has(CHILD)).toBe(true);
    });

    it("an unreadable doc the list dropped goes through the deletion path", async () => {
      const { graph, run } = await childBuilt();

      await run({ subCollectionDocFiles: [], fileContentHashesComplete: true });

      expect(graph.files.has(CHILD)).toBe(false);
    });

    it("an unreadable doc that was never stored writes no row", async () => {
      const { graph, run } = setup();
      await run();
      graph.replaceCalls = [];

      // Newly listed, it is a new link target (ymf05): the key delta runs once and re-extracts nothing.
      const outcome = await run({ subCollectionDocFiles: ["handbook/missing.md"] });
      const next = await run({ subCollectionDocFiles: ["handbook/missing.md"] });

      expect(outcome).toMatchObject({ status: "built", docsRebuilt: 0 });
      expect(next.status).toBe("fresh");
      expect(graph.replaceCalls).toEqual([]);
      expect(graph.files.has("handbook/missing.md")).toBe(false);
    });
  });
});

describe("DocReferenceBuilder — interface member mentions (bd tea-rags-mcp-n2qwk)", () => {
  const CALL_REF: SymbolDefinition = {
    relPath: "src/core/contracts/types/call-ref.ts",
    symbolId: "CallRef",
    fqName: "CallRef",
    shortName: "CallRef",
    scope: [],
    startLine: 1,
    endLine: 4,
  };
  const files: Record<string, string> = {
    "docs/guide.md": "`CallRef.dispatch` is read; `CallRef.dispatchh` is a typo.",
    "src/core/contracts/types/call-ref.ts":
      "export interface CallRef {\n  member: string;\n  dispatch?: DispatchRef;\n}\n",
  };

  it("reads the owner's body through readProjectFile under the run's project root and records the member key", async () => {
    const graph = new FakeDocGraph();
    graph.symbols = [CALL_REF];
    const reads: [string, string][] = [];
    const builder = new DocReferenceBuilder({
      splitter: new WholeFileSplitter(),
      readProjectFile: (projectRoot, relPath) => {
        reads.push([projectRoot, relPath]);
        return files[relPath];
      },
    });
    const hashes = new Map([
      ["docs/guide.md", "g1"],
      ["src/core/contracts/types/call-ref.ts", "c1"],
    ]);

    await builder.onCollectionComplete({ projectRoot: "/repo", graphDb: graph.asGraphDb(), fileContentHashes: hashes });

    const write = graph.files.get("docs/guide.md");
    expect(write?.broken.map((row) => row.mention)).toEqual(["CallRef.dispatchh"]);
    expect(write?.edges.map((edge) => [edge.mention, edge.targetSymbolId])).toEqual([
      ["CallRef.dispatch", "CallRef"],
      ["CallRef.dispatchh", "CallRef"],
    ]);
    expect(reads).toContainEqual(["/repo", "src/core/contracts/types/call-ref.ts"]);
    expect(write?.resolutionKeys?.map((row) => row.resolutionKey)).toContain(
      "member\u0000CallRef\u0000src/core/contracts/types/call-ref.ts\u0000dispatch",
    );
  });
});

/**
 * Target snapshots and the uncited-target GC (bd tea-rags-mcp-bwilt.2, spec §3
 * B6, §4): snapshots are written on ABSENCE from the snapshot table (so an
 * index built before migration 075 gains them without a force), before the
 * target hashes, which go before the stamps; the GC runs only on a complete
 * map, on the built and the fresh path, and never after a failed write.
 */
describe("DocReferenceBuilder — target snapshots and uncited GC (bd tea-rags-mcp-bwilt.2)", () => {
  const CHARGE_RB = [
    "module Billing",
    "  class Charge",
    "    def perform(amount)",
    "      amount",
    "    end",
    "  end",
    "end",
    "",
  ].join("\n");
  const CHARGE_CLASS: SymbolDefinition = {
    relPath: "app/billing/charge.rb",
    symbolId: "Billing::Charge",
    fqName: "Billing::Charge",
    shortName: "Charge",
    scope: ["Billing"],
    startLine: 2,
    endLine: 6,
    symbolKind: "class",
  };
  const PERFORM: SymbolDefinition = { ...CHARGE, startLine: 3, endLine: 5, symbolKind: "method" };
  const SURFACE_KEY = "surface\u0000app/billing/charge.rb\u0000Billing::Charge";
  const DIRECTORY_KEY = "directory\u0000src/core";
  const SNAPSHOT_FILES: Record<string, string> = {
    "docs/guide.md": "The `Billing::Charge` class; see [core](../src/core/).",
    "app/billing/charge.rb": CHARGE_RB,
  };

  /** A doc citing one type (a surface key) and one directory (a directory key). */
  function snapshotSetup() {
    const fixture = setup({ ...SNAPSHOT_FILES });
    fixture.graph.symbols = [CHARGE_CLASS, PERFORM];
    return fixture;
  }

  /** The graph DB with every call's method name appended to `log`, in call order. */
  const logged = (graphDb: CodegraphCollectionCompletionContext["graphDb"], log: string[]) =>
    new Proxy(graphDb, {
      get(target, prop, receiver) {
        const value: unknown = Reflect.get(target, prop, receiver);
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          log.push(String(prop));
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });

  it("writes the snapshot of every directory and surface hash it stamps", async () => {
    const { graph, run } = snapshotSetup();
    await run({ runCoversCorpus: true });

    const surface = graph.targetHashes.get(SURFACE_KEY);
    const directory = graph.targetHashes.get(DIRECTORY_KEY);
    expect(surface).toBeDefined();
    expect(directory).toBeDefined();
    expect([...graph.snapshots.keys()].sort()).toEqual([surface, directory].sort());
  });

  it("writes snapshots before target hashes, and target hashes before the stamps", async () => {
    const { graph, run } = snapshotSetup();
    const log: string[] = [];
    await run({ runCoversCorpus: true, graphDb: logged(graph.asGraphDb(), log) });

    const snapshots = log.indexOf("writeDocTargetSnapshots");
    const hashes = log.indexOf("replaceDocTargetHashes");
    const stamps = log.indexOf("replaceDocReferenceFiles");
    expect(snapshots).toBeGreaterThanOrEqual(0);
    expect(snapshots).toBeLessThan(hashes);
    expect(hashes).toBeLessThan(stamps);
  });

  it("backfills the snapshot of an unchanged surface hash that has none (an index built before 075)", async () => {
    const { graph, run } = snapshotSetup();
    await run({ runCoversCorpus: true });
    graph.snapshots.clear();
    const log: string[] = [];

    const outcome = await run({ fileContentHashesComplete: true, graphDb: logged(graph.asGraphDb(), log) });

    expect(outcome.status).toBe("fresh");
    expect(log).not.toContain("replaceDocTargetHashes");
    expect(graph.snapshots.has(graph.targetHashes.get(SURFACE_KEY) ?? "")).toBe(true);
    expect(graph.snapshots.has(graph.targetHashes.get(DIRECTORY_KEY) ?? "")).toBe(true);
  });

  it("near miss: a partial map backfills no unchanged surface hash", async () => {
    const { graph, run } = snapshotSetup();
    await run({ runCoversCorpus: true });
    graph.snapshots.clear();

    await run();

    expect(graph.snapshots.size).toBe(0);
  });

  it("collects uncited targets on a complete map, after the meta row, on the built path", async () => {
    const { graph, run } = snapshotSetup();
    const log: string[] = [];
    await run({ runCoversCorpus: true, graphDb: logged(graph.asGraphDb(), log) });

    expect(log.filter((name) => name === "deleteUncitedDocTargets")).toHaveLength(1);
    expect(log.at(-1)).toBe("deleteUncitedDocTargets");
    expect(log.indexOf("writeDocReferenceMeta")).toBeLessThan(log.indexOf("deleteUncitedDocTargets"));
  });

  it("collects uncited targets on the fresh path too, as its last call", async () => {
    const { graph, run } = snapshotSetup();
    await run({ runCoversCorpus: true });
    const log: string[] = [];

    const outcome = await run({ fileContentHashesComplete: true, graphDb: logged(graph.asGraphDb(), log) });

    expect(outcome.status).toBe("fresh");
    expect(log.at(-1)).toBe("deleteUncitedDocTargets");
  });

  it("near miss: a partial map never collects, on the built, fresh or skipped path", async () => {
    const { graph, run } = snapshotSetup();
    const log: string[] = [];
    const graphDb = logged(graph.asGraphDb(), log);

    expect((await run({ graphDb })).status).toBe("built");
    expect((await run({ graphDb })).status).toBe("fresh");
    expect((await run({ graphDb, fileContentHashes: undefined })).status).toBe("skipped");

    expect(log).not.toContain("deleteUncitedDocTargets");
  });

  it("near miss: a complete run whose doc write fails never collects", async () => {
    const { graph, run } = snapshotSetup();
    const log: string[] = [];
    const graphDb = logged(graph.asGraphDb(), log);
    const failing = new Proxy(graphDb, {
      get(target, prop, receiver) {
        if (prop === "replaceDocReferenceFiles") return async () => Promise.reject(new Error("disk full"));
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });

    await expect(run({ runCoversCorpus: true, graphDb: failing })).rejects.toThrow("disk full");

    expect(log).not.toContain("deleteUncitedDocTargets");
  });

  it("a second unchanged complete run writes no snapshot and no target hash", async () => {
    const { graph, run } = snapshotSetup();
    await run({ runCoversCorpus: true });
    const log: string[] = [];

    const outcome = await run({ runCoversCorpus: true, graphDb: logged(graph.asGraphDb(), log) });

    expect(outcome.status).toBe("fresh");
    expect(log).not.toContain("writeDocTargetSnapshots");
    expect(log).not.toContain("replaceDocTargetHashes");
  });

  it("reports the snapshots written and the GC counts in its timing record", async () => {
    setDebug(true);
    const records: Record<string, unknown>[] = [];
    const graph = new FakeDocGraph();
    graph.symbols = [CHARGE_CLASS, PERFORM];
    graph.uncitedDeletion = { targetHashes: 2, snapshots: 3 };
    const builder = new DocReferenceBuilder({
      splitter: new WholeFileSplitter(),
      readProjectFile: (_root, relPath) => SNAPSHOT_FILES[relPath],
      phaseLog: { phase: (_name, data) => records.push(data) },
    });
    const context = {
      projectRoot: "/repo",
      graphDb: graph.asGraphDb(),
      fileContentHashes: new Map([
        ["docs/guide.md", "g1"],
        ["src/core/x.ts", "x1"],
        ["app/billing/charge.rb", "c1"],
      ]),
    };

    await builder.onCollectionComplete({ ...context, runCoversCorpus: true });
    await builder.onCollectionComplete(context);

    expect(records[0]).toMatchObject({
      status: "built",
      snapshotsWritten: 2,
      uncitedTargetHashes: 2,
      uncitedSnapshots: 3,
    });
    // A partial map runs no GC: its record carries no GC counts.
    expect(records[1]).toMatchObject({ status: "fresh", snapshotsWritten: 0 });
    expect(records[1]).not.toHaveProperty("uncitedTargetHashes");
  });
});
