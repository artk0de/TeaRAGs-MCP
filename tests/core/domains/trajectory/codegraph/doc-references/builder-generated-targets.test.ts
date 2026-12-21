/**
 * The index's doc-target hashes read a linguist-generated file at its
 * COMMITTED text (bd tea-rags-mcp-yvicp), the rule the tree view already
 * follows (bd tea-rags-mcp-rjoki): a build regenerates such a file in place,
 * so an index taken over the regenerated copy would stamp and judge a hash no
 * doc cites, and the index view would disagree with the tree view. A generated
 * file HEAD lacks keeps its working copy; a failed attribute read, or no
 * generated-file source wired, keeps today's hashes. Real temp git repo, real
 * DuckDB store.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import type { GraphDbClientPool } from "../../../../../../src/core/adapters/duckdb/pool.js";
import { readHeadFileText, readLinguistGeneratedPaths } from "../../../../../../src/core/adapters/vcs/index.js";
import { DocDriftQuery, workingTreeDocTargetTree } from "../../../../../../src/core/api/internal/ops/doc-drift-ops.js";
import type { CodegraphCollectionCompletionContext } from "../../../../../../src/core/contracts/types/codegraph-collection-completion.js";
import type { DocSectionSplitter } from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import type { LinguistGeneratedFiles } from "../../../../../../src/core/contracts/types/linguist-generated-files.js";
import type { RegistryLookup } from "../../../../../../src/core/contracts/types/registry.js";
import type { WorkingTreeOverlay } from "../../../../../../src/core/domains/explore/index.js";
import { DATABASE_MIGRATIONS } from "../../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";
import {
  DocReferenceBuilder,
  encodeDocTargetKey,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";
import { fileContentHash } from "../../../../../../src/core/primitives/ids/index.js";

const GEN = "gen.ts";
const NEW_GEN = "new-gen.ts";
const NORMAL = "normal.ts";
const DOC = "docs/guide.md";
const HEADING = ["Guide"];
const COMMITTED_GEN = "export const committed = 1;\n";
const REGENERATED_GEN = "export const regenerated = 2;\n";
const REGENERATED_AGAIN_GEN = "export const regenerated = 3;\n";
const COMMITTED_NORMAL = "export const normal = 1;\n";
const EDITED_NORMAL = "export const normal = 2;\n";
const NEW_GEN_TEXT = "export const fresh = 1;\n";
const DOC_TEXT = ["# Guide", "", "See [gen](../gen.ts), [normal](../normal.ts), [new](../new-gen.ts).", ""].join("\n");

const keyOf = (relPath: string): string => encodeDocTargetKey({ kind: "file", relPath });

const oneSection: DocSectionSplitter = {
  split: async (relPath, content) => [
    { relPath, headingPath: HEADING, startLine: 1, endLine: content.split("\n").length, text: content },
  ],
};

const registry: RegistryLookup = {
  findByName: () => null,
  findByPath: () => null,
  list: () => [],
  get: () => null,
};

describe("DocReferenceBuilder — linguist-generated targets hash at HEAD (bd tea-rags-mcp-yvicp)", () => {
  let dir: string;
  let repo: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-generated-"));
    repo = join(dir, "repo");
    mkdirSync(repo);
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    git(["init", "-q", "-b", "main"]);
    write(".gitattributes", `${GEN} linguist-generated\n${NEW_GEN} linguist-generated\n`);
    write(GEN, COMMITTED_GEN);
    write(NORMAL, COMMITTED_NORMAL);
    write(DOC, DOC_TEXT);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "seed"]);
    // A build regenerated GEN and created NEW_GEN; a developer edited NORMAL.
    write(GEN, REGENERATED_GEN);
    write(NEW_GEN, NEW_GEN_TEXT);
    write(NORMAL, EDITED_NORMAL);
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function write(relPath: string, text: string): void {
    mkdirSync(dirname(join(repo, relPath)), { recursive: true });
    writeFileSync(join(repo, relPath), text);
  }
  function git(args: string[]): string {
    return execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "a",
        GIT_AUTHOR_EMAIL: "a@x",
        GIT_COMMITTER_NAME: "a",
        GIT_COMMITTER_EMAIL: "a@x",
      },
    });
  }

  /** The real `git check-attr` and HEAD reads over the temp repository (the tree view's root is not it). */
  const repoFiles = (): LinguistGeneratedFiles => ({
    generatedPaths: vi.fn(async (_root: string, relPaths: readonly string[]) =>
      readLinguistGeneratedPaths(repo, relPaths),
    ),
    readCommittedText: vi.fn(async (_root: string, relPath: string) => readHeadFileText(repo, relPath)),
  });

  /** One completion over the working copy, hashed the way the ingest pipeline hashes it. */
  async function build(generatedFiles?: LinguistGeneratedFiles): Promise<void> {
    const files = [DOC, GEN, NEW_GEN, NORMAL];
    const hashes = new Map(
      files.map((relPath) => [relPath, fileContentHash(readFileSync(join(repo, relPath), "utf8"))]),
    );
    const graphDb = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "listAllSymbols") return async () => [];
        const value: unknown = Reflect.get(target, property, receiver);
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    }) as unknown as CodegraphCollectionCompletionContext["graphDb"];
    const builder = new DocReferenceBuilder({
      splitter: oneSection,
      readProjectFile: (root, relPath) => readFileSync(join(root, relPath), "utf8"),
      ...(generatedFiles ? { generatedFiles } : {}),
    });
    await builder.onCollectionComplete({
      projectRoot: repo,
      graphDb,
      fileContentHashes: hashes,
      runCoversCorpus: true,
    });
  }

  async function targetHashOf(relPath: string): Promise<string | undefined> {
    return (await db.listDocTargetHashes([keyOf(relPath)]))[0]?.targetHash;
  }

  it("hashes a generated file the working copy regenerated at its committed text", async () => {
    await build(repoFiles());
    expect(await targetHashOf(GEN)).toBe(fileContentHash(COMMITTED_GEN));
  });

  it("keeps the working-copy hash of a file that is not generated", async () => {
    await build(repoFiles());
    expect(await targetHashOf(NORMAL)).toBe(fileContentHash(EDITED_NORMAL));
  });

  it("keeps the working-copy hash of a generated file HEAD does not hold", async () => {
    await build(repoFiles());
    expect(await targetHashOf(NEW_GEN)).toBe(fileContentHash(NEW_GEN_TEXT));
  });

  it("keeps today's working-copy hash when the attribute read fails", async () => {
    const failing: LinguistGeneratedFiles = {
      generatedPaths: async () => {
        throw new Error("git check-attr failed");
      },
      readCommittedText: vi.fn(async () => "never"),
    };
    await build(failing);
    expect(await targetHashOf(GEN)).toBe(fileContentHash(REGENERATED_GEN));
    expect(failing.readCommittedText).not.toHaveBeenCalled();
  });

  it("keeps today's working-copy hash with no generated-file source wired", async () => {
    await build();
    expect(await targetHashOf(GEN)).toBe(fileContentHash(REGENERATED_GEN));
  });

  it("rehashes a stored target an earlier index took over a regenerated copy", async () => {
    await build();
    expect(await targetHashOf(GEN)).toBe(fileContentHash(REGENERATED_GEN));
    await build(repoFiles());
    expect(await targetHashOf(GEN)).toBe(fileContentHash(COMMITTED_GEN));
  });

  it("asks for the attribute once per completion and reads HEAD only for the generated files", async () => {
    const files = repoFiles();
    await build(files);
    expect(files.generatedPaths).toHaveBeenCalledTimes(1);
    expect(files.readCommittedText).toHaveBeenCalledTimes(2);
    expect(
      vi
        .mocked(files.readCommittedText)
        .mock.calls.map(([, relPath]) => relPath)
        .sort(),
    ).toEqual([GEN, NEW_GEN]);
  });

  it("agrees with the tree view: a section acked in the tree reads clean in the index view after a rebuild", async () => {
    await build(repoFiles());
    const handleDb = Object.assign(Object.create(db) as DuckDbGraphClient, { close: async () => undefined });
    const pool = {
      acquireReader: async () => ({ graphDb: handleDb }),
      hasDatabase: () => true,
    } as unknown as Pick<GraphDbClientPool, "acquireReader" | "hasDatabase">;
    const overlay: Pick<WorkingTreeOverlay, "view"> = {
      view: async () =>
        ({
          marker: {},
          touchedPaths: [GEN, NORMAL, NEW_GEN],
          deletedPaths: new Set<string>(),
          readTreeFile: async (relPath: string) => readFileSync(join(repo, relPath), "utf8"),
        }) as unknown as Awaited<ReturnType<WorkingTreeOverlay["view"]>>,
    };
    const extraction = { languageFactory: { create: () => ({}) } } as unknown as Parameters<
      typeof workingTreeDocTargetTree
    >[1];
    const treeQuery = new DocDriftQuery({
      pool,
      collectionRegistry: registry,
      readDocTargetTree: workingTreeDocTargetTree(overlay, extraction, repoFiles()),
    });
    await treeQuery.acknowledgeDocSections({
      collection: "code_t",
      sections: [{ docRelPath: DOC, headingPath: HEADING }],
    });
    // The build regenerates GEN once more; the next index runs over that copy.
    write(GEN, REGENERATED_AGAIN_GEN);
    await build(repoFiles());
    const indexView = new DocDriftQuery({ pool, collectionRegistry: registry });
    const dirty = (await indexView.reviewDocs({ collection: "code_t", kinds: ["dirty"] })).dirty?.rows ?? [];
    expect(dirty.map((row) => row.headingPath)).not.toContainEqual(HEADING);
  });
});
