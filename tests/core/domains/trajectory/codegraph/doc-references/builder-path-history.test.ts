/**
 * `DocReferenceBuilder` judges a dead inline path against git history (bd
 * tea-rags-mcp-ze483), over a real temp git repo (`openGitDocHistory`) and a
 * real DuckDB store: a path the history once tracked stays broken, a path it
 * never knew is not, and without history every miss stays broken.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import { openGitDocHistory } from "../../../../../../src/core/adapters/vcs/git/git-cli/doc-history.js";
import type { CodegraphCollectionCompletionContext } from "../../../../../../src/core/contracts/types/codegraph-collection-completion.js";
import type { DocSectionSplitter } from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import { DATABASE_MIGRATIONS } from "../../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";
import { DocReferenceBuilder } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";
import { fileContentHash } from "../../../../../../src/core/primitives/ids/index.js";

const wholeDoc: DocSectionSplitter = {
  split: async (relPath, content) => [
    { relPath, headingPath: [], startLine: 1, endLine: content.split("\n").length, text: content },
  ],
};

const DOC = "docs/guide.md";
const KEEP = "src/core/keep.ts";
const KEEP_TEST = "tests/core/keep.test.ts";
const DOC_TEXT = [
  "# Guide",
  "",
  "Deleted: src/core/api/errors.ts and tests/core/enrichment/.",
  "Moved: src/core/old/name.ts.",
  "Placeholders: src/auth/ and docs/billing.md, `workingTree.project`, <x.y.z>.",
  "Link: [billing](./billing.md).",
  "",
].join("\n");

describe("DocReferenceBuilder — broken inline paths need git history (bd tea-rags-mcp-ze483)", () => {
  let dir: string;
  let repo: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-path-history-"));
    repo = join(dir, "repo");
    mkdirSync(repo);
    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const write = (relPath: string, text: string) => {
    mkdirSync(dirname(join(repo, relPath)), { recursive: true });
    writeFileSync(join(repo, relPath), text);
  };
  const git = (args: string[]) =>
    execFileSync("git", args, {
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
  const commitAll = (message: string) => {
    git(["add", "-A"]);
    git(["commit", "-q", "-m", message]);
  };

  /** A repo whose history once held the deleted file, the deleted directory and the moved file's old path. */
  function seedRepo(): void {
    git(["init", "-q", "-b", "main"]);
    write(KEEP, "export const keep = 1;\n");
    write(KEEP_TEST, "it('keep', () => {});\n");
    write("src/core/api/errors.ts", "export class E {}\n");
    write("tests/core/enrichment/a.test.ts", "it('x', () => {});\n");
    write("src/core/old/name.ts", "export const n = 1;\n");
    commitAll("seed");
    rmSync(join(repo, "src/core/api/errors.ts"));
    rmSync(join(repo, "tests/core/enrichment"), { recursive: true });
    git(["mv", "src/core/old/name.ts", "src/core/new-name.ts"]);
    write(DOC, DOC_TEXT);
    commitAll("delete, move, document");
  }

  async function brokenMentions(withHistory: boolean): Promise<string[]> {
    const files = [DOC, KEEP, KEEP_TEST, "src/core/new-name.ts"];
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
      splitter: wholeDoc,
      readProjectFile: (root, relPath) => readFileSync(join(root, relPath), "utf8"),
      ...(withHistory ? { history: openGitDocHistory } : {}),
    });
    await builder.onCollectionComplete({
      projectRoot: repo,
      graphDb,
      fileContentHashes: hashes,
      runCoversCorpus: true,
    });
    const { rows } = await db.docBrokenReferences({ limit: 100 });
    return rows.map((row) => row.mention).sort();
  }

  it("keeps once-tracked paths and markdown links broken, drops never-tracked placeholders", async () => {
    seedRepo();
    expect(await brokenMentions(true)).toEqual(
      ["./billing.md", "src/core/api/errors.ts", "src/core/old/name.ts", "tests/core/enrichment/"].sort(),
    );
  });

  it("keeps every path-shaped miss broken when history is unavailable", async () => {
    seedRepo();
    expect(await brokenMentions(false)).toEqual(
      [
        "./billing.md",
        "docs/billing.md",
        "src/auth/",
        "src/core/api/errors.ts",
        "src/core/old/name.ts",
        "tests/core/enrichment/",
      ].sort(),
    );
  });
});
