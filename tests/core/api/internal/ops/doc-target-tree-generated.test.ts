/**
 * The doc-target tree view reads a linguist-generated file at its COMMITTED
 * text (bd tea-rags-mcp-rjoki). A build regenerates such a file in place; an
 * ack that stamped the regenerated copy reads dirty again once `git checkout`
 * restores the committed one — and an index taken over a regenerated copy is
 * no better a reference. Read at HEAD, the file's targets stamp and judge
 * against the committed hash in acks and in review_docs' tree view. When the
 * attribute read fails, the view keeps today's delta.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DuckDbGraphClient } from "../../../../../src/core/adapters/duckdb/client.js";
import type { GraphDbClientPool } from "../../../../../src/core/adapters/duckdb/pool.js";
import { readHeadFileText, readLinguistGeneratedPaths } from "../../../../../src/core/adapters/vcs/index.js";
import {
  DocDriftQuery,
  workingTreeDocTargetTree,
  type LinguistGeneratedTreeFiles,
} from "../../../../../src/core/api/internal/ops/doc-drift-ops.js";
import type { DocSectionTargetStamp } from "../../../../../src/core/contracts/types/codegraph-storage.js";
import type { RegistryLookup } from "../../../../../src/core/contracts/types/registry.js";
import type { WorkingTree } from "../../../../../src/core/contracts/types/working-tree.js";
import type { WorkingTreeOverlay } from "../../../../../src/core/domains/explore/index.js";
import { DATABASE_MIGRATIONS } from "../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../src/core/domains/maintenance/migration/database/runner.js";
import { encodeDocTargetKey } from "../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";
import { fileContentHash } from "../../../../../src/core/primitives/ids/index.js";

const GEN = "gen.ts";
const OFF = "off.ts";
const NORMAL = "normal.ts";
const DOC = "docs/guide.md";
const COMMITTED: Record<string, string> = {
  [GEN]: "export const committed = 1;\n",
  [OFF]: "export const off = 1;\n",
  [NORMAL]: "export const normal = 1;\n",
};
const TREE_TEXT: Record<string, string> = {
  [GEN]: "export const regenerated = 2;\n",
  [OFF]: "export const off = 2;\n",
  [NORMAL]: "export const normal = 2;\n",
};
const keyOf = (relPath: string): string => encodeDocTargetKey({ kind: "file", relPath });

const registry: RegistryLookup = {
  findByName: () => null,
  findByPath: () => null,
  list: () => [],
  get: () => null,
};

/** No walker for any language: file targets need no symbols. */
const extraction = { languageFactory: { create: () => ({}) } } as unknown as Parameters<
  typeof workingTreeDocTargetTree
>[1];

/** An overlay whose every view changed `touched` and deleted `deleted`. */
const overlayOf = (touched: readonly string[], deleted: readonly string[] = []): Pick<WorkingTreeOverlay, "view"> => ({
  view: async () =>
    ({
      marker: {},
      touchedPaths: [...touched, ...deleted],
      deletedPaths: new Set<string>(deleted),
      readTreeFile: async (relPath: string) => (deleted.includes(relPath) ? undefined : TREE_TEXT[relPath]),
    }) as unknown as Awaited<ReturnType<WorkingTreeOverlay["view"]>>,
});

const workingTree: WorkingTree = { root: "/repo", baseIndex: { collectionName: "code_t", root: "/repo" } };

/** `generated` carry the attribute; HEAD holds every path of COMMITTED. */
const filesOf = (generated: readonly string[]): LinguistGeneratedTreeFiles => ({
  generatedPaths: vi.fn(async () => new Set(generated)),
  readCommittedText: vi.fn(async (_root: string, relPath: string) => COMMITTED[relPath]),
});

describe("workingTreeDocTargetTree — linguist-generated files (bd tea-rags-mcp-rjoki)", () => {
  it("reads a generated file at its committed text and a normal one from the tree", async () => {
    const view = await workingTreeDocTargetTree(
      overlayOf([GEN, NORMAL]),
      extraction,
      filesOf([GEN]),
    )(workingTree, undefined);
    expect([...(view?.changedPaths ?? [])].sort()).toEqual([GEN, NORMAL]);
    expect(await view?.readFile(GEN)).toBe(COMMITTED[GEN]);
    expect(await view?.readFile(NORMAL)).toBe(TREE_TEXT[NORMAL]);
  });

  it("reads a generated file the tree deleted at its committed text, not as deleted", async () => {
    const view = await workingTreeDocTargetTree(
      overlayOf([NORMAL], [GEN]),
      extraction,
      filesOf([GEN]),
    )(workingTree, undefined);
    expect(view?.deletedPaths.has(GEN)).toBe(false);
    expect(await view?.readFile(GEN)).toBe(COMMITTED[GEN]);
  });

  it("reads the tree for a generated file HEAD does not hold", async () => {
    const files = filesOf(["fresh.ts"]);
    const view = await workingTreeDocTargetTree(overlayOf(["fresh.ts"]), extraction, files)(workingTree, undefined);
    expect(await view?.readFile("fresh.ts")).toBe(TREE_TEXT["fresh.ts"]);
  });

  it("asks once, at the tree root, for every delta path", async () => {
    const files = filesOf([]);
    await workingTreeDocTargetTree(overlayOf([GEN, OFF, NORMAL]), extraction, files)(workingTree, undefined);
    expect(files.generatedPaths).toHaveBeenCalledTimes(1);
    expect(files.generatedPaths).toHaveBeenCalledWith("/repo", expect.arrayContaining([GEN, OFF, NORMAL]));
  });

  it("keeps today's delta when the attribute read fails", async () => {
    const files: LinguistGeneratedTreeFiles = {
      generatedPaths: async () => {
        throw new Error("git check-attr failed");
      },
      readCommittedText: vi.fn(async () => "never"),
    };
    const view = await workingTreeDocTargetTree(overlayOf([GEN, NORMAL]), extraction, files)(workingTree, undefined);
    expect(await view?.readFile(GEN)).toBe(TREE_TEXT[GEN]);
    expect(files.readCommittedText).not.toHaveBeenCalled();
  });

  it("keeps today's delta with no generated-file source wired", async () => {
    const view = await workingTreeDocTargetTree(overlayOf([GEN, NORMAL]), extraction)(workingTree, undefined);
    expect([...(view?.changedPaths ?? [])].sort()).toEqual([GEN, NORMAL]);
    expect(await view?.readFile(GEN)).toBe(TREE_TEXT[GEN]);
  });
});

describe("acknowledge_doc_sections and review_docs over a tree with a generated file (bd tea-rags-mcp-rjoki)", () => {
  let dir: string;
  let repo: string;
  let db: DuckDbGraphClient;
  let pool: Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
  const addr = { collection: "code_t" };
  const headingOf = (relPath: string): string[] => ["Guide", relPath];
  const stampRow = (relPath: string): DocSectionTargetStamp => ({
    docRelPath: DOC,
    headingPath: headingOf(relPath),
    sectionOrdinal: 0,
    sectionTextHash: `${DOC}:${relPath}`,
    targetKey: keyOf(relPath),
    stampedHash: "stale",
  });
  /** The real `git check-attr` and HEAD reads over the temp repository the tree stands for. */
  const repoFiles = (): LinguistGeneratedTreeFiles => ({
    generatedPaths: async (_root, relPaths) => readLinguistGeneratedPaths(repo, relPaths),
    readCommittedText: async (_root, relPath) => readHeadFileText(repo, relPath),
  });
  const queryWith = (files: LinguistGeneratedTreeFiles) =>
    new DocDriftQuery({
      pool,
      collectionRegistry: registry,
      readDocTargetTree: workingTreeDocTargetTree(overlayOf([GEN, OFF, NORMAL]), extraction, files),
    });
  const stampOf = async (relPath: string) =>
    (await db.storedDocSectionStamps([DOC])).find((s) => s.targetKey === keyOf(relPath))?.stampedHash;
  const ackAll = async (query: DocDriftQuery) =>
    query.acknowledgeDocSections({
      ...addr,
      sections: [GEN, OFF, NORMAL].map((relPath) => ({ docRelPath: DOC, headingPath: headingOf(relPath) })),
    });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "doc-tree-generated-"));
    repo = mkdtempSync(join(tmpdir(), "doc-tree-generated-repo-"));
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: repo,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@x",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@x",
        },
      });
    git("init", "-q", "-b", "main");
    writeFileSync(join(repo, ".gitattributes"), `${GEN} linguist-generated\n${OFF} linguist-generated=false\n`);
    for (const relPath of [GEN, OFF, NORMAL]) writeFileSync(join(repo, relPath), COMMITTED[relPath]);
    git("add", "-A");
    git("commit", "-q", "-m", "init");
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    const handleDb = Object.assign(Object.create(db) as DuckDbGraphClient, { close: async () => undefined });
    pool = {
      acquireReader: async () => ({ graphDb: handleDb }),
      hasDatabase: () => true,
    } as unknown as Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
    await db.replaceDocReferenceFiles([
      {
        file: { relPath: DOC, contentHash: "g" },
        edges: [GEN, OFF, NORMAL].map((relPath, i) => ({
          docRelPath: DOC,
          sectionStart: 10 * (i + 1),
          sectionEnd: 10 * (i + 1) + 5,
          headingPath: headingOf(relPath),
          kind: "link" as const,
          mention: relPath,
          targetSymbolId: null,
          targetRelPath: relPath,
          resolution: "exact" as const,
        })),
        broken: [],
        sectionStamps: [stampRow(GEN), stampRow(OFF), stampRow(NORMAL)],
      },
    ]);
    // The index was taken over a regenerated copy: its hashes are neither the tree's nor HEAD's.
    await db.replaceDocTargetHashes(
      [GEN, OFF, NORMAL].map((relPath) => ({ targetKey: keyOf(relPath), targetHash: `index-${relPath}` })),
      [],
    );
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(repo, { recursive: true, force: true });
  });

  it("stamps a generated file's target with the committed hash and a normal one with the tree hash", async () => {
    await ackAll(queryWith(repoFiles()));
    expect(await stampOf(GEN)).toBe(fileContentHash(COMMITTED[GEN]));
    expect(await stampOf(NORMAL)).toBe(fileContentHash(TREE_TEXT[NORMAL]));
  });

  it("treats linguist-generated=false as a normal file", async () => {
    await ackAll(queryWith(repoFiles()));
    expect(await stampOf(OFF)).toBe(fileContentHash(TREE_TEXT[OFF]));
  });

  it("stamps every tree target with the tree hash when the attribute read fails", async () => {
    await ackAll(
      queryWith({
        generatedPaths: async () => {
          throw new Error("git check-attr failed");
        },
        readCommittedText: async () => undefined,
      }),
    );
    expect(await stampOf(GEN)).toBe(fileContentHash(TREE_TEXT[GEN]));
  });

  it("review_docs' tree view judges a generated file's section against the committed hash", async () => {
    const query = queryWith(repoFiles());
    await ackAll(query);
    const dirty = (await query.reviewDocs({ ...addr, kinds: ["dirty"] })).dirty?.rows.map((row) => row.headingPath);
    expect(dirty ?? []).not.toContainEqual(headingOf(GEN));
    // The same stamp against the tree's regenerated copy reads dirty.
    const treeOnly = (await queryWith(filesOf([])).reviewDocs({ ...addr, kinds: ["dirty"] })).dirty?.rows.map(
      (row) => row.headingPath,
    );
    expect(treeOnly).toContainEqual(headingOf(GEN));
  });
});
