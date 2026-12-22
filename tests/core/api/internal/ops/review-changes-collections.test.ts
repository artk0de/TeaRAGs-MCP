/**
 * `review_changes` on a project with sub-collections (bd tea-rags-mcp-bp46g.1):
 * every changed file is judged against the collection that owns it — the
 * route the working-tree overlay and the contains drill already attribute
 * files with. A whole-project review runs one review per owning collection
 * and merges the sections, each finding row tagged with its collection; an
 * explicit `collection` narrows the diff to that collection and names the rest
 * in `filesInOtherCollections`. A project with no children is unchanged.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { copyGitRepoTemplate } from "../../../__helpers__/git-repo-template.js";
import {
  ReviewChangesOps,
  type ReviewChangesOpsDeps,
} from "../../../../../src/core/api/internal/ops/review-changes-ops.js";
import type { DocHistory } from "../../../../../src/core/contracts/types/doc-history.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import type { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/index.js";

const MAIN_FILE = "src/main.ts";
const CHILD_FILE = "packages/kid/kid.ts";

function git(root: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@x",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@x",
    },
  });
}

/** One collection's indexed graph: it knows only its own file's symbol history. */
function graphOf(ownFile: string) {
  return {
    close: vi.fn(async () => undefined),
    readTemporalCochangeGraph: vi.fn(async () => ({ meta: { head: "h" }, edges: [] })),
    readNonPublicMemberEdges: vi.fn(async () => []),
    readTypeNameRows: vi.fn(async () => []),
    readTemporalSymbolCommits: vi.fn(async (relPath: string) =>
      relPath === ownFile
        ? {
            relPath,
            symbols: [
              { symbolId: "a", commitShas: ["c1", "c2", "aOnly"] },
              { symbolId: "b", commitShas: ["c1", "c2", "bOnly"] },
            ],
          }
        : { relPath, symbols: [] },
    ),
    readFileDependencyGraph: vi.fn(async () => ({
      files: [{ relPath: ownFile, language: "typescript", symbolCount: 2 }],
      edges: [],
    })),
  };
}

function lexiconOpsStub() {
  return {
    getNamingLexicon: vi.fn().mockResolvedValue({
      scope: "",
      byType: [],
      names: [],
      review: {
        workTree: "/irrelevant",
        base: "HEAD",
        mergeBase: "mb",
        changedFiles: 1,
        checked: 1,
        conforming: 0,
        novel: 0,
        findings: [{ name: "x", verdict: "MISFIT" }],
        notJudged: 0,
      },
    }),
  };
}

/** The sub-collection route as `createWorkingTreeCollectionRoute` answers it for this registry. */
const ROUTE: NonNullable<ReviewChangesOpsDeps["collectionRoute"]> = (collectionName) => {
  if (collectionName === "code_kid") return (relPath) => relPath.startsWith("packages/kid/");
  if (collectionName === "code_main") return (relPath) => !relPath.startsWith("packages/kid/");
  return undefined;
};

describe("ReviewChangesOps over sub-collections (bd tea-rags-mcp-bp46g.1)", () => {
  let dir: string;
  let repo: string;

  beforeEach(() => {
    dir = realpathSync(
      copyGitRepoTemplate(
        "review-changes-collections:init",
        (root) => {
          const built = join(root, "repo");
          mkdirSync(join(built, "src"), { recursive: true });
          mkdirSync(join(built, "packages/kid"), { recursive: true });
          git(built, "init", "-q", "-b", "main");
          git(built, "config", "maintenance.auto", "false");
          writeFileSync(join(built, MAIN_FILE), "export function a(): void {}\n");
          writeFileSync(join(built, CHILD_FILE), "export function b(): void {}\n");
          git(built, "add", "-A");
          git(built, "commit", "-q", "-m", "init");
        },
        { prefix: "review-changes-collections-", refreshIndex: false },
      ).root,
    );
    repo = join(dir, "repo");
    writeFileSync(join(repo, MAIN_FILE), "export function a(): void {}\nexport function a2(): void {}\n");
    writeFileSync(join(repo, CHILD_FILE), "export function b(): void {}\nexport function b2(): void {}\n");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function setup(options: { withChild: boolean; route?: boolean }) {
    const parent = { collectionName: "code_main", path: repo, name: "proj" } as CollectionEntry;
    const child = {
      collectionName: "code_kid",
      path: repo,
      name: null,
      parent: "code_main",
      childName: "kid",
    } as unknown as CollectionEntry;
    const entries = options.withChild ? [parent, child] : [parent];
    const registry = {
      get: (name: string) => entries.find((entry) => entry.collectionName === name) ?? null,
      list: () => entries,
      findByName: (name: string) => (name === "proj" ? parent : null),
      findByPath: () => null,
    } as unknown as CollectionRegistry;
    const graphs = { code_main: graphOf(MAIN_FILE), code_kid: graphOf(CHILD_FILE) };
    const acquireReader = vi.fn(async (name: string) => ({
      graphDb: graphs[name as keyof typeof graphs],
      symbolTable: {},
    }));
    const lexiconOps = lexiconOpsStub();
    const ops = new ReviewChangesOps({
      pool: { acquireReader, hasDatabase: vi.fn(() => true) } as unknown as ReviewChangesOpsDeps["pool"],
      collectionRegistry: registry,
      lexiconOps,
      windowMonths: 6,
      ...(options.route === false ? {} : { collectionRoute: ROUTE }),
    });
    return { ops, graphs, acquireReader, lexiconOps };
  }

  it("a whole-project review judges each changed file against the collection that owns it", async () => {
    const { ops, graphs, acquireReader } = setup({ withChild: true });

    const result = await ops.reviewChanges({ project: "proj", path: repo, sections: ["cohesion"] });

    expect(acquireReader.mock.calls.map(([name]) => name).sort()).toEqual(["code_kid", "code_main"]);
    const mainAsked = graphs.code_main.readTemporalSymbolCommits.mock.calls.map(([relPath]) => relPath);
    const kidAsked = graphs.code_kid.readTemporalSymbolCommits.mock.calls.map(([relPath]) => relPath);
    expect(mainAsked).toEqual([MAIN_FILE]);
    expect(kidAsked).toEqual([CHILD_FILE]);
    expect(result.review.changedFiles).toBe(2);
    expect(result.review.collections).toEqual([
      { collection: "main", changedFiles: 1 },
      { collection: "kid", changedFiles: 1 },
    ]);
    expect(result.review.sections.cohesion).toMatchObject({ built: true, analyzedFiles: 2 });
  });

  it("merged finding rows carry the collection that judged them", async () => {
    const { ops, lexiconOps } = setup({ withChild: true });

    const result = await ops.reviewChanges({ project: "proj", path: repo, sections: ["naming"] });

    // The naming lexicon is asked once per owning collection, over that collection's files only.
    const asked = lexiconOps.getNamingLexicon.mock.calls.map(([addressing, options]) => [
      addressing.collection,
      [...(options as { diff: { files: readonly string[] } }).diff.files],
    ]);
    expect(asked).toEqual(
      expect.arrayContaining([
        ["code_main", [MAIN_FILE]],
        ["code_kid", [CHILD_FILE]],
      ]),
    );
    expect(result.review.sections.naming).toMatchObject({
      built: true,
      checked: 2,
      findings: expect.arrayContaining([
        expect.objectContaining({ name: "x", collection: "main" }),
        expect.objectContaining({ name: "x", collection: "kid" }),
      ]),
    });
  });

  it("an explicit collection reviews only its own files and names the rest", async () => {
    const { ops, graphs, acquireReader } = setup({ withChild: true });

    const result = await ops.reviewChanges({
      project: "proj",
      collection: "kid",
      path: repo,
      sections: ["cohesion"],
    });

    expect(acquireReader.mock.calls.map(([name]) => name)).toEqual(["code_kid"]);
    expect(graphs.code_kid.readTemporalSymbolCommits.mock.calls.map(([relPath]) => relPath)).toEqual([CHILD_FILE]);
    expect(result.review.changedFiles).toBe(1);
    expect(result.review.filesInOtherCollections).toEqual([{ collection: "main", relPaths: [MAIN_FILE] }]);
    expect(result.review.notices?.some((notice) => notice.includes("filesInOtherCollections"))).toBe(true);
  });

  it("a project with no children is reviewed exactly as before", async () => {
    const routed = setup({ withChild: false });
    const unrouted = setup({ withChild: false, route: false });

    const request = { project: "proj", path: repo, sections: ["cohesion", "naming"] as const };
    const withRoute = await routed.ops.reviewChanges({ ...request, sections: [...request.sections] });
    const withoutRoute = await unrouted.ops.reviewChanges({ ...request, sections: [...request.sections] });

    expect(JSON.stringify(withRoute)).toBe(JSON.stringify(withoutRoute));
    expect(withRoute.review).not.toHaveProperty("collections");
    expect(withRoute.review).not.toHaveProperty("filesInOtherCollections");
  });
});

/**
 * A docs sub-collection runs without a codegraph of its own: its markdown's doc
 * references live in the PARENT's graph (bd tea-rags-mcp-u7z8h). Its changed
 * docs are judged by the docReferences section against that graph, every other
 * section keeps the owner partition (bd tea-rags-mcp-8q6st B2). A child no
 * longer declared in collections.yml owns nothing (B3).
 */
describe("ReviewChangesOps — docs sub-collection doc references (bd tea-rags-mcp-8q6st)", () => {
  const DOC_FILE = "handbook/guide.md";
  let dir: string;
  let repo: string;

  beforeEach(() => {
    dir = realpathSync(
      copyGitRepoTemplate(
        "review-changes-collections:docs-child",
        (root) => {
          const built = join(root, "repo");
          mkdirSync(join(built, "src"), { recursive: true });
          mkdirSync(join(built, "handbook"), { recursive: true });
          mkdirSync(join(built, "packages/kid"), { recursive: true });
          git(built, "init", "-q", "-b", "main");
          git(built, "config", "maintenance.auto", "false");
          writeFileSync(join(built, MAIN_FILE), "export function a(): void {}\n");
          writeFileSync(join(built, DOC_FILE), "# Guide\n\nSee `a`.\n");
          writeFileSync(join(built, CHILD_FILE), "export function b(): void {}\n");
          git(built, "add", "-A");
          git(built, "commit", "-q", "-m", "init");
        },
        { prefix: "review-changes-docs-child-", refreshIndex: false },
      ).root,
    );
    repo = join(dir, "repo");
    writeFileSync(join(repo, DOC_FILE), "# Guide\n\nSee `a` and [gone](missing.md).\n");
    writeFileSync(join(repo, CHILD_FILE), "export function b(): void {}\nexport function b2(): void {}\n");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A graph answering every doc-reference read; no doc indexed yet. */
  function docGraphOf(ownFile: string) {
    return {
      ...graphOf(ownFile),
      docReferencesToSymbols: vi.fn(async () => []),
      docReferencesToFiles: vi.fn(async () => []),
      docBrokenReferences: vi.fn(async () => []),
      docReferenceEdgesOf: vi.fn(async () => []),
      docReferenceSummary: vi.fn(async () => ({ docFiles: 0, edges: 0, broken: 0 })),
      storedDocReferenceFiles: vi.fn(async () => []),
      listAllSymbols: vi.fn(async () => []),
      listFileContentHashes: vi.fn(async () => []),
    };
  }

  function setup(options: { declared?: string[] } = {}) {
    const parent = { collectionName: "code_main", path: repo, name: "proj" } as CollectionEntry;
    const handbook = {
      collectionName: "code_hb",
      path: repo,
      name: null,
      parent: "code_main",
      childName: "handbook",
      collectionType: "docs",
    } as unknown as CollectionEntry;
    const kid = {
      collectionName: "code_kid",
      path: repo,
      name: null,
      parent: "code_main",
      childName: "kid",
      collectionType: "code",
    } as unknown as CollectionEntry;
    const entries = [parent, handbook, kid];
    const registry = {
      get: (name: string) => entries.find((entry) => entry.collectionName === name) ?? null,
      list: () => entries,
      findByName: (name: string) => (name === "proj" ? parent : null),
      findByPath: () => null,
    } as unknown as CollectionRegistry;
    const graphs = { code_main: docGraphOf(MAIN_FILE), code_kid: docGraphOf(CHILD_FILE) };
    const acquireReader = vi.fn(async (name: string) => {
      const graphDb = graphs[name as keyof typeof graphs];
      if (graphDb === undefined) throw new Error(`no codegraph database for ${name}`);
      return { graphDb, symbolTable: {} };
    });
    const route: NonNullable<ReviewChangesOpsDeps["collectionRoute"]> = (collectionName) => {
      if (collectionName === "code_hb") return (relPath) => relPath.startsWith("handbook/");
      if (collectionName === "code_kid") return (relPath) => relPath.startsWith("packages/kid/");
      if (collectionName === "code_main") {
        return (relPath) => !relPath.startsWith("handbook/") && !relPath.startsWith("packages/kid/");
      }
      return undefined;
    };
    const ops = new ReviewChangesOps({
      pool: {
        acquireReader,
        hasDatabase: vi.fn((name: string) => name in graphs),
      } as unknown as ReviewChangesOpsDeps["pool"],
      collectionRegistry: registry,
      lexiconOps: lexiconOpsStub(),
      windowMonths: 6,
      collectionRoute: route,
      ...(options.declared === undefined ? {} : { declaredCollectionsOf: () => new Set(options.declared) }),
    });
    return { ops, graphs, acquireReader };
  }

  it("a docs child's changed doc is judged by docReferences against the parent's graph", async () => {
    const { ops, graphs, acquireReader } = setup();

    const result = await ops.reviewChanges({ project: "proj", path: repo, sections: ["docReferences"] });

    const section = result.review.sections.docReferences;
    expect(section?.built).toBe(true);
    expect(section?.reason ?? "").not.toContain("codegraph database unavailable");
    expect(acquireReader.mock.calls.map(([name]) => name)).not.toContain("code_hb");
    expect(graphs.code_main.docReferenceSummary).toHaveBeenCalled();
    expect(result.review.collections?.map((entry) => entry.collection)).toEqual(["handbook", "kid"]);
  });

  it("an explicit docs-child review answers docReferences from the parent's graph, other sections from its own", async () => {
    const { ops, graphs, acquireReader } = setup();

    const result = await ops.reviewChanges({
      project: "proj",
      collection: "handbook",
      path: repo,
      sections: ["docReferences", "cohesion"],
    });

    expect(result.review.sections.docReferences?.built).toBe(true);
    expect(graphs.code_main.docReferenceSummary).toHaveBeenCalled();
    // cohesion keeps the owner partition: it still asks the child's own (absent) graph.
    expect(acquireReader.mock.calls.map(([name]) => name)).toEqual(expect.arrayContaining(["code_main", "code_hb"]));
    expect(Object.keys(result.review.sections)).toEqual(["docReferences", "cohesion"]);
  });

  it("a code child with its own graph keeps docReferences on that graph", async () => {
    const { ops, graphs } = setup();

    await ops.reviewChanges({ project: "proj", collection: "kid", path: repo, sections: ["docReferences"] });

    expect(graphs.code_kid.docReferenceSummary).toHaveBeenCalled();
    expect(graphs.code_main.docReferenceSummary).not.toHaveBeenCalled();
  });

  it("a child collections.yml no longer declares owns no file — main judges it", async () => {
    const { ops } = setup({ declared: ["kid"] });

    const result = await ops.reviewChanges({ project: "proj", path: repo, sections: ["cohesion"] });

    expect(result.review.collections).toEqual([
      { collection: "main", changedFiles: 1 },
      { collection: "kid", changedFiles: 1 },
    ]);
  });

  it("without a declaration reader every registered child still owns its files", async () => {
    const { ops } = setup();

    const result = await ops.reviewChanges({ project: "proj", path: repo, sections: ["cohesion"] });

    expect(result.review.collections?.map((entry) => entry.collection)).toEqual(["handbook", "kid"]);
  });
});

describe("ReviewChangesOps — a docs child's files are doc link targets (bd tea-rags-mcp-qlyqw, ymf05)", () => {
  // The index resolves links against the parent's files plus its docs children's (DocReferenceBuilder),
  // so handbook/repair is a known directory and `repair/architecture.md` anchors there. It is not
  // broken because git never tracked it, as the index judges it — hence the history dep below.
  // The review must reach the same verdicts as the index on the same text.
  const DOC_FILE = "handbook/skills/s/guide.md";
  const DOC_TEXT =
    "# Guide\n\nLoad `repair/<family>.md`; `repair/architecture.md` does NOT exist, `repair/retired.md` once did.\n";
  let dir: string;
  let repo: string;

  beforeEach(() => {
    dir = realpathSync(
      copyGitRepoTemplate(
        "review-changes-collections:docs-child-link-targets",
        (root) => {
          const built = join(root, "repo");
          mkdirSync(join(built, "src"), { recursive: true });
          mkdirSync(join(built, "handbook/skills/s"), { recursive: true });
          mkdirSync(join(built, "handbook/repair"), { recursive: true });
          git(built, "init", "-q", "-b", "main");
          git(built, "config", "maintenance.auto", "false");
          writeFileSync(join(built, MAIN_FILE), "export function a(): void {}\n");
          writeFileSync(join(built, DOC_FILE), "# Guide\n\nLoad `repair/<family>.md`.\n");
          writeFileSync(join(built, "handbook/repair/cycles.md"), "# Cycles\n");
          git(built, "add", "-A");
          git(built, "commit", "-q", "-m", "init");
        },
        { prefix: "review-changes-docs-child-links-", refreshIndex: false },
      ).root,
    );
    repo = join(dir, "repo");
    writeFileSync(join(repo, DOC_FILE), DOC_TEXT);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reports a mention anchored in the docs child broken only when git once tracked it", async () => {
    const page = <Row>(rows: Row[]) => ({ rows, total: rows.length });
    const parentGraph = {
      ...graphOf(MAIN_FILE),
      docReferencesToSymbols: vi.fn(async () => page([])),
      docReferencesToFiles: vi.fn(async () => page([])),
      docBrokenReferences: vi.fn(async () => page([])),
      docReferenceEdgesOf: vi.fn(async () => page([])),
      docReferenceSummary: vi.fn(async () => ({ docFiles: 2, edges: 0, broken: 0, brokenDocFiles: 0 })),
      storedDocReferenceFiles: vi.fn(async () =>
        [DOC_FILE, "handbook/repair/cycles.md"].map((relPath) => ({ relPath, contentHash: "h" })),
      ),
      listAllSymbols: vi.fn(async () => []),
      listFileContentHashes: vi.fn(async () => [{ relPath: MAIN_FILE, contentHash: "h" }]),
    };
    const parent = { collectionName: "code_main", path: repo, name: "proj" } as CollectionEntry;
    const handbook = {
      collectionName: "code_hb",
      path: repo,
      name: null,
      parent: "code_main",
      childName: "handbook",
      collectionType: "docs",
    } as unknown as CollectionEntry;
    const entries = [parent, handbook];
    const registry = {
      get: (name: string) => entries.find((entry) => entry.collectionName === name) ?? null,
      list: () => entries,
      findByName: (name: string) => (name === "proj" ? parent : null),
      findByPath: () => null,
    } as unknown as CollectionRegistry;
    const ops = new ReviewChangesOps({
      pool: {
        acquireReader: vi.fn(async (name: string) => {
          if (name !== "code_main") throw new Error(`no codegraph database for ${name}`);
          return { graphDb: parentGraph, symbolTable: {} };
        }),
        hasDatabase: vi.fn((name: string) => name === "code_main"),
      } as unknown as ReviewChangesOpsDeps["pool"],
      collectionRegistry: registry,
      lexiconOps: lexiconOpsStub(),
      windowMonths: 6,
      collectionRoute: (collectionName) => {
        if (collectionName === "code_hb") return (relPath) => relPath.startsWith("handbook/");
        if (collectionName === "code_main") return (relPath) => !relPath.startsWith("handbook/");
        return undefined;
      },
      docSectionSplitter: {
        split: async (relPath, content) => [
          { relPath, headingPath: ["Guide"], startLine: 1, endLine: content.split("\n").length, text: content },
        ],
      },
      readTreeFileText: (root, relPath) => (relPath === DOC_FILE ? DOC_TEXT : undefined),
      docHistory: async () =>
        ({
          lastCommitByPath: async () => new Map([["handbook/repair/retired.md", { sha: "r1", time: 1 }]]),
        }) as unknown as DocHistory,
    });

    const result = await ops.reviewChanges({ project: "proj", path: repo, sections: ["docReferences"] });

    const section = result.review.sections.docReferences as
      | { built: boolean; brokenIntroduced?: { mention: string }[]; counts?: { reextractedDocs: number } }
      | undefined;
    expect(section?.built).toBe(true);
    expect(section?.counts?.reextractedDocs).toBe(1);
    expect(section?.brokenIntroduced?.map((row) => row.mention)).toEqual(["repair/retired.md"]);
  });
});
