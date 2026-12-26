/**
 * `DocReferenceBuilder` stamps a section's FIRST stamp from git history (bd
 * tea-rags-mcp-ltqx3 follow-up, spec decision 5), over a real temp git repo
 * (`openGitDocHistory`) and a real DuckDB store: a cited target whose newest
 * commit is newer than the section's text is dirty from the first build.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DuckDbGraphClient } from "../../../../../../src/core/adapters/duckdb/client.js";
import { openGitDocHistory } from "../../../../../../src/core/adapters/vcs/git/git-cli/doc-history.js";
import type { CodegraphCollectionCompletionContext } from "../../../../../../src/core/contracts/types/codegraph-collection-completion.js";
import type { SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import type {
  DocSection,
  DocSectionSplitter,
} from "../../../../../../src/core/contracts/types/doc-section-splitter.js";
import { DATABASE_MIGRATIONS } from "../../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../../src/core/domains/maintenance/migration/database/runner.js";
import {
  decodeDocTargetKey,
  decodeHistoricalStamp,
  DocReferenceBuilder,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";
import { fileContentHash } from "../../../../../../src/core/primitives/ids/index.js";

/** `## ` headings → one section each. */
class HeadingSplitter implements DocSectionSplitter {
  split = async (relPath: string, content: string): Promise<DocSection[]> => {
    const lines = content.split("\n");
    const sections: DocSection[] = [];
    let start = 0;
    for (let i = 1; i <= lines.length; i++) {
      if (i === lines.length || lines[i]?.startsWith("## ")) {
        const heading = lines[start]?.startsWith("## ") ? [lines[start]?.slice(3) ?? ""] : [];
        sections.push({
          relPath,
          headingPath: heading,
          startLine: start + 1,
          endLine: i,
          text: lines.slice(start, i).join("\n"),
        });
        start = i;
      }
    }
    return sections;
  };
}

const CODE = "app/shop/cart.rb";
const DOC = "docs/shop.md";
const cart = (totalVersion: number) =>
  [
    "class Cart",
    "  def total",
    `    total_v${totalVersion}`,
    "  end",
    "  def tax",
    "    tax_v0",
    "  end",
    "end",
    "",
  ].join("\n");
const SYMBOLS: SymbolDefinition[] = [
  {
    symbolId: "Shop::Cart",
    fqName: "Shop::Cart",
    shortName: "Cart",
    relPath: CODE,
    scope: ["Shop"],
    startLine: 1,
    endLine: 8,
  },
  {
    symbolId: "Shop::Cart#total",
    fqName: "Shop::Cart#total",
    shortName: "total",
    relPath: CODE,
    scope: ["Shop", "Cart"],
    startLine: 2,
    endLine: 4,
  },
  {
    symbolId: "Shop::Cart#tax",
    fqName: "Shop::Cart#tax",
    shortName: "tax",
    relPath: CODE,
    scope: ["Shop", "Cart"],
    startLine: 5,
    endLine: 7,
  },
];
const DOC_TEXT = [
  "# Shop",
  "",
  "## Total",
  "",
  "Totals via `Shop::Cart#total`.",
  "",
  "## Tax",
  "",
  "Taxes via `Shop::Cart#tax`.",
  "",
  "## Files",
  "",
  "See [cart](../app/shop/cart.rb).",
  "",
].join("\n");

describe("DocReferenceBuilder — historical first stamp (bd tea-rags-mcp-ltqx3)", () => {
  let dir: string;
  let repo: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-history-"));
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
  const git = (args: string[], when = "2026-01-01T00:00:00Z") =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "a",
        GIT_AUTHOR_EMAIL: "a@x",
        GIT_COMMITTER_NAME: "a",
        GIT_COMMITTER_EMAIL: "a@x",
        GIT_AUTHOR_DATE: when,
        GIT_COMMITTER_DATE: when,
      },
    });
  const commitAll = (message: string, when: string) => {
    git(["add", "-A"], when);
    git(["commit", "-q", "-m", message], when);
  };
  const initRepo = () => git(["init", "-q", "-b", "main"]);

  async function build(withHistory = true) {
    const hashes = new Map(
      [CODE, DOC].map((relPath) => [relPath, fileContentHash(readFileSync(join(repo, relPath), "utf8"))]),
    );
    const graphDb = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "listAllSymbols") return async () => SYMBOLS;
        const value: unknown = Reflect.get(target, property, receiver);
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    }) as unknown as CodegraphCollectionCompletionContext["graphDb"];
    const builder = new DocReferenceBuilder({
      splitter: new HeadingSplitter(),
      readProjectFile: (root, relPath) => readFileSync(join(root, relPath), "utf8"),
      ...(withHistory ? { history: openGitDocHistory } : {}),
    });
    return builder.onCollectionComplete({
      projectRoot: repo,
      graphDb,
      fileContentHashes: hashes,
      runCoversCorpus: true,
    });
  }

  /** Dirty sections → heading → changed targets, each with its historical stamp decoded. */
  async function dirty() {
    const { rows } = await db.listDirtyDocSections({ excludeGlobs: [], limit: 100, offset: 0 });
    return Object.fromEntries(
      rows.map((row) => [
        row.headingPath.join("/"),
        row.changedTargets.map((t) => {
          const target = decodeDocTargetKey(t.targetKey);
          return {
            target:
              target?.kind === "symbol" ? target.symbolId : target?.kind === "env" ? target.name : target?.relPath,
            history: decodeHistoricalStamp(t.stampedHash),
          };
        }),
      ]),
    );
  }

  const T1 = Date.parse("2026-03-01T00:00:00Z") / 1000;
  const T2 = Date.parse("2026-11-01T00:00:00Z") / 1000;

  it("a target body changed after the section was written is dirty with its commit; an untouched sibling symbol is clean", async () => {
    initRepo();
    write(CODE, cart(0));
    write(DOC, DOC_TEXT);
    commitAll("doc and code", "2026-03-01T00:00:00Z");
    write(CODE, cart(1));
    commitAll("change total", "2026-11-01T00:00:00Z");
    const sha = git(["rev-parse", "HEAD"]).trim();

    const outcome = await build();

    expect(outcome).toMatchObject({ status: "built", historyBaseline: "git" });
    expect(await dirty()).toEqual({
      Total: [{ target: "Shop::Cart#total", history: { targetCommit: sha, targetTime: T2, sectionTime: T1 } }],
      Files: [{ target: CODE, history: { targetCommit: sha, targetTime: T2, sectionTime: T1 } }],
    });
  });

  it("a target that changed before the section was written is clean", async () => {
    initRepo();
    write(CODE, cart(0));
    commitAll("code", "2026-01-01T00:00:00Z");
    write(CODE, cart(1));
    commitAll("change total", "2026-02-01T00:00:00Z");
    write(DOC, DOC_TEXT);
    commitAll("doc", "2026-03-01T00:00:00Z");

    await build();

    expect(await dirty()).toEqual({});
  });

  it("a section whose text is not committed yet is clean against a committed target", async () => {
    initRepo();
    write(CODE, cart(0));
    commitAll("code", "2026-11-01T00:00:00Z");
    write(DOC, DOC_TEXT);

    await build();

    expect(await dirty()).toEqual({});
  });

  it("without git every section is stamped from the current code and the outcome says so", async () => {
    write(CODE, cart(1));
    write(DOC, DOC_TEXT);

    const outcome = await build();

    expect(outcome).toMatchObject({ status: "built", historyBaseline: "unavailable" });
    expect(await dirty()).toEqual({});
  });
});

describe("DocReferenceBuilder — revision 8 stamps directory targets on an acked index (bd tea-rags-mcp-bwilt)", () => {
  const COUPON = "app/shop/coupon.rb";
  const DIR_DOC_TEXT = [DOC_TEXT, "## Dir", "", "The shop lives in [shop](../app/shop/).", ""].join("\n");
  let dir: string;
  let repo: string;
  let db: DuckDbGraphClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "cg-doc-rev8-"));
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
  const git = (args: string[], when = "2026-01-01T00:00:00Z") =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "a",
        GIT_AUTHOR_EMAIL: "a@x",
        GIT_COMMITTER_NAME: "a",
        GIT_COMMITTER_EMAIL: "a@x",
        GIT_AUTHOR_DATE: when,
        GIT_COMMITTER_DATE: when,
      },
    });
  const commitAll = (message: string, when: string) => {
    git(["add", "-A"], when);
    git(["commit", "-q", "-m", message], when);
  };

  async function build() {
    const hashes = new Map(
      [CODE, COUPON, DOC].map((relPath) => [relPath, fileContentHash(readFileSync(join(repo, relPath), "utf8"))]),
    );
    const graphDb = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "listAllSymbols") return async () => SYMBOLS;
        const value: unknown = Reflect.get(target, property, receiver);
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    }) as unknown as CodegraphCollectionCompletionContext["graphDb"];
    const builder = new DocReferenceBuilder({
      splitter: new HeadingSplitter(),
      readProjectFile: (root, relPath) => readFileSync(join(root, relPath), "utf8"),
      history: openGitDocHistory,
    });
    return builder.onCollectionComplete({
      projectRoot: repo,
      graphDb,
      fileContentHashes: hashes,
      runCoversCorpus: true,
    });
  }

  async function dirtyHeadings() {
    const { rows } = await db.listDirtyDocSections({ excludeGlobs: [], limit: 100, offset: 0 });
    return Object.fromEntries(
      rows.map((row) => [
        row.headingPath.join("/"),
        row.changedTargets.map((t) => {
          const target = decodeDocTargetKey(t.targetKey);
          return { kind: target?.kind, history: decodeHistoricalStamp(t.stampedHash) };
        }),
      ]),
    );
  }

  /** Rewind the store to what revision 7 wrote: no directory key stamped or hashed, meta at 7. */
  async function rewindToRevision7() {
    await db.run("DELETE FROM cg_doc_section_stamps WHERE starts_with(target_key, ?)", ["directory\u0000"]);
    await db.run("DELETE FROM cg_doc_target_hashes WHERE starts_with(target_key, ?)", ["directory\u0000"]);
    const meta = await db.readDocReferenceMeta();
    if (!meta) throw new Error("no doc reference meta after the first build");
    await db.writeDocReferenceMeta({ ...meta, revision: 7 });
  }

  it("rebuilds a revision-7 index at 8: acks survive and a section citing a newer-membership directory turns dirty", async () => {
    const T1 = Date.parse("2026-03-01T00:00:00Z") / 1000;
    const T2 = Date.parse("2026-11-01T00:00:00Z") / 1000;
    git(["init", "-q", "-b", "main"]);
    write(CODE, cart(0));
    write(DOC, DIR_DOC_TEXT);
    commitAll("doc and code", "2026-03-01T00:00:00Z");
    write(CODE, cart(1));
    write(COUPON, "class Coupon\nend\n");
    commitAll("change total, add coupon", "2026-11-01T00:00:00Z");
    const sha = git(["rev-parse", "HEAD"]).trim();
    await build();
    await db.acknowledgeDocSections(
      ["Total", "Files", "Dir"].map((heading) => ({ docRelPath: DOC, headingPath: [heading] })),
    );
    expect(await dirtyHeadings()).toEqual({});
    await rewindToRevision7();

    const outcome = await build();

    expect(outcome).toMatchObject({ status: "built", historyBaseline: "git" });
    expect((await db.readDocReferenceMeta())?.revision).toBe(16);
    expect(await dirtyHeadings()).toEqual({
      Dir: [{ kind: "directory", history: { targetCommit: sha, targetTime: T2, sectionTime: T1 } }],
    });
  });
});
