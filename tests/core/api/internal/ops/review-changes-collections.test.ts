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
