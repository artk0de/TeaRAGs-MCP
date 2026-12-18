/**
 * `DocReferenceBuilder` (bd tea-rags-mcp-kv08a) — the collection-completion
 * hook that rebuilds the doc→code reference tables.
 *
 * Invariants under test:
 *   - no content hashes ⇒ nothing processed, nothing stored is touched;
 *   - the first build extracts every `.md` / `.mdx` file of the hash map;
 *   - a later build re-extracts only the docs whose content hash moved;
 *   - a moved code-file fingerprint or a bumped revision re-extracts every doc;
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
  meta: DocReferenceMeta | undefined;
  codeHashes: { relPath: string; contentHash: string | null }[] = [
    { relPath: "app/billing/charge.rb", contentHash: "c1" },
  ];
  symbols: SymbolDefinition[] = [CHARGE];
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
      readDocReferenceMeta: async () => this.meta,
      writeDocReferenceMeta: async (meta: DocReferenceMeta) => {
        this.meta = meta;
      },
      listAllSymbols: async () => {
        this.listAllSymbolsCalls++;
        return this.symbols;
      },
      listFileContentHashes: async () => this.codeHashes,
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

  it("a build with nothing moved reads no symbol and writes nothing", async () => {
    const { graph, splitter, run } = setup();
    await run();
    splitter.calls = [];
    graph.replaceCalls = [];
    graph.listAllSymbolsCalls = 0;

    const outcome = await run();

    expect(outcome.status).toBe("fresh");
    expect(splitter.calls).toEqual([]);
    expect(graph.replaceCalls).toEqual([]);
    expect(graph.listAllSymbolsCalls).toBe(0);
  });

  it("a moved code-file fingerprint re-extracts every doc", async () => {
    const { graph, splitter, run } = setup();
    await run();
    splitter.calls = [];

    graph.codeHashes = [{ relPath: "app/billing/charge.rb", contentHash: "c2" }];
    const outcome = await run();

    expect(splitter.calls.sort()).toEqual(["docs/guide.md", "docs/other.mdx"]);
    expect(outcome).toMatchObject({ status: "built", fullRebuild: true });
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

  it("sub-collection docs never widen the link-target set or the fingerprint", async () => {
    const withoutList = setup();
    const withChild = childSetup();

    await withoutList.run();
    await withChild.run({ subCollectionDocFiles: [CHILD_DOC] });

    expect(withChild.graph.meta?.symbolFingerprint).toBe(withoutList.graph.meta?.symbolFingerprint);
  });
});
