/**
 * `get_naming_lexicon` and the `naming` section of `review_changes` read the
 * owner's declared terms (bd tea-rags-mcp-in1yu.2): matches are handed over
 * beside the verdict, never change it, and an answer without a table stays
 * byte-identical.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DuckDbGraphClient } from "../../../../../src/core/adapters/duckdb/client.js";
import { readDiffScope } from "../../../../../src/core/api/internal/ops/diff-scope-reader.js";
import { NamingLexiconOps } from "../../../../../src/core/api/internal/ops/naming-lexicon-ops.js";
import { createNamingReviewExtractor } from "../../../../../src/core/api/internal/ops/naming-review-extraction.js";
import type { ReviewSectionContext } from "../../../../../src/core/api/internal/ops/review-sections/index.js";
import { namingSectionProvider } from "../../../../../src/core/api/internal/ops/review-sections/naming-section.js";
import type {
  ExploreResponse,
  NamingLexiconRequest,
  NamingReviewResult,
  SemanticSearchRequest,
} from "../../../../../src/core/api/public/dto/index.js";
import type { IdentifierNamingConvention } from "../../../../../src/core/contracts/types/language.js";
import type { ProjectTerm, ProjectTermsReading } from "../../../../../src/core/contracts/types/project-terms.js";
import { LanguageFactory } from "../../../../../src/core/domains/language/index.js";
import { capability as typescriptCapability } from "../../../../../src/core/domains/language/typescript/capability.js";
import { DATABASE_MIGRATIONS } from "../../../../../src/core/domains/maintenance/migration/database/migrations/index.js";
import { runMigrations } from "../../../../../src/core/domains/maintenance/migration/database/runner.js";

const NAMING = new Map<string, IdentifierNamingConvention>([
  ["typescript", typescriptCapability.naming as IdentifierNamingConvention],
]);

const entry = (term: string, extra: Partial<ProjectTerm> = {}): ProjectTerm => ({
  category: "technical",
  term,
  means: `meaning of ${term}`,
  aliases: [],
  avoid: [],
  paths: [],
  ...extra,
});
const TERMS: ProjectTerm[] = [
  entry("signals", { avoid: ["metadata"], paths: ["src/trajectory/**"] }),
  entry("mapper"),
  entry("DDG", { category: "misc" }),
];

const typeDraft = (name: string, path: string) => ({ name, kind: "type" as const, path });
const GIT_DRAFT = typeDraft("GitFileMetadata", "src/trajectory/git/types.ts");
const SYNC_DRAFT = typeDraft("FileMetadata", "src/ingest/sync/types.ts");
const DECLARED_SIGNALS = {
  word: "signals",
  replaces: "metadata",
  source: "declared",
  means: "meaning of signals",
  heads: [],
  domains: [],
  lift: 0,
};

describe("NamingLexiconOps — declared project terms", { timeout: 60_000 }, () => {
  let dir: string;
  let repo: string;
  let db: DuckDbGraphClient;
  let semanticSearch: ReturnType<typeof vi.fn<(req: SemanticSearchRequest) => Promise<ExploreResponse>>>;

  async function build(reading?: ProjectTermsReading) {
    const graphDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "close") return async () => undefined;
        const value: unknown = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    const projectTermsOf = vi.fn((_root: string) => reading ?? { terms: [] });
    const ops = new NamingLexiconOps({
      pool: { acquireReader: vi.fn(async () => ({ graphDb, symbolTable: {} })) } as never,
      collectionRegistry: {} as never,
      resolveActiveCollection: async (name: string) => name as never,
      explore: { semanticSearch },
      namingConventions: NAMING,
      extractDeclarations: createNamingReviewExtractor(await LanguageFactory.preloaded({})),
      ...(reading !== undefined ? { projectTermsOf } : {}),
    });
    return { ops, projectTermsOf };
  }

  async function ask(request: Partial<NamingLexiconRequest>, reading?: ProjectTermsReading) {
    const { ops } = await build(reading);
    return ops.getNamingLexicon({ collection: "c", path: repo, ...request });
  }

  /** The `naming` section as `review_changes` runs it. */
  async function review(reading?: ProjectTermsReading): Promise<NamingReviewResult> {
    const { ops } = await build(reading);
    const context = {
      lexiconOps: ops,
      addressing: { collection: "c", path: repo },
      diffRequest: {},
      scope: await readDiffScope(repo, {}),
    } as unknown as ReviewSectionContext;
    return (await namingSectionProvider.run(context)) as NamingReviewResult;
  }

  function writeSource(relPath: string, text: string): void {
    mkdirSync(dirname(join(repo, relPath)), { recursive: true });
    writeFileSync(join(repo, relPath), text);
  }

  beforeEach(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "naming-lexicon-terms-")));
    repo = join(dir, "repo");
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "-q", "-b", "main");
    git("-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "--allow-empty", "-m", "init");

    db = new DuckDbGraphClient({ path: join(dir, "g.duckdb") });
    await db.init();
    await runMigrations(db, DATABASE_MIGRATIONS);
    // `…Metadata` is a project suffix, so a `…Metadata` draft CONFORMS on mined evidence alone.
    const names = ["ChunkMetadata", "IndexMetadata", "PathMetadata", "RunMetadata", "TreeMetadata"];
    await db.replaceTypeDeclarationsBulk(
      [...names, ...Array.from({ length: 20 }, (_, i) => `Filler${String.fromCharCode(97 + i)}`)].map((name, i) => ({
        relPath: `src/f${i}/x.ts`,
        rows: [
          {
            language: "typescript",
            typeId: name,
            shortName: name,
            symbolKind: "interface" as const,
            line: 1,
            reopens: false,
            supertypes: [],
          },
        ],
      })),
    );
    semanticSearch = vi.fn(async () => ({ results: [], driftWarning: null }));
  });

  afterEach(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("offers the declared term where its paths apply, and the verdict stays what it was", async () => {
    const names = [GIT_DRAFT, SYNC_DRAFT];
    const plain = await ask({ names });
    const result = await ask({ names }, { terms: TERMS });
    expect(plain.names.map((n) => n.verdict)).toEqual(["CONFORMS", "CONFORMS"]);
    expect(result.names[0]).toEqual({ ...plain.names[0], alternatives: [DECLARED_SIGNALS] });
    expect(result.names[1]).toEqual(plain.names[1]);
  });

  it("carries the meaning of a declared term the type names spell, value drafts left out", async () => {
    const names = [
      typeDraft("ImportPathMapper", "src/language/mapper.ts"),
      typeDraft("DDGMapper", "src/language/ddg.ts"),
    ];
    expect((await ask({ names }, { terms: TERMS })).declaredTerms).toEqual([
      { term: "mapper", means: "meaning of mapper" },
    ]);
    const value = await ask({ names: [{ name: "mapper", kind: "local" }] }, { terms: TERMS });
    expect(value).not.toHaveProperty("declaredTerms");
  });

  it("offers the declared term when the embedding backend fails", async () => {
    semanticSearch.mockRejectedValue(new Error("ollama unreachable"));
    const request = { names: [GIT_DRAFT], concept: "mapper of paths", language: "typescript" };
    const result = await ask(request, { terms: TERMS });
    expect(result.names[0]).toMatchObject({ verdict: "CONFORMS", alternatives: [DECLARED_SIGNALS] });
    expect(result.concept).toEqual({ terms: [], declared: [{ term: "mapper", means: "meaning of mapper" }] });
    expect(result.notices).toContain("concept step skipped: ollama unreachable");
  });

  it("a concept none of the declared phrases occur in names the file; one that speaks of a term does not", async () => {
    const missed = await ask({ concept: "billing math", language: "typescript" }, { terms: TERMS });
    expect(missed.concept).toEqual({ terms: [] });
    expect(missed.notices).toEqual([expect.stringContaining(".tea-rags/terms.yml")]);

    const found = await ask({ concept: "file metadata", language: "typescript" }, { terms: TERMS });
    expect(found.concept).toEqual({ terms: [], declared: [{ term: "signals", means: "meaning of signals" }] });
    expect(found).not.toHaveProperty("notices");
  });

  it("a refused file is a notice with its reason, and the answer is the one without a file", async () => {
    const plain = await ask({ names: [GIT_DRAFT] });
    const refused = await ask({ names: [GIT_DRAFT] }, { terms: [], refusal: "terms.yml: technical[0].term: required" });
    expect(refused).toEqual({ ...plain, notices: [expect.stringContaining("technical[0].term: required")] });
  });

  it("reads the terms once per request, from the tree the request addresses", async () => {
    writeSource(GIT_DRAFT.path, "export interface GitFileMetadata { a: string }\n");
    const { ops, projectTermsOf } = await build({ terms: TERMS });
    await ops.getNamingLexicon({ collection: "c", path: repo, names: [GIT_DRAFT, SYNC_DRAFT], changes: {} });
    expect(projectTermsOf.mock.calls).toEqual([[repo]]);
  });

  it("answers without a terms file are byte-identical", async () => {
    writeSource(GIT_DRAFT.path, "export interface GitFileMetadata { a: string }\n");
    const request = { names: [GIT_DRAFT, SYNC_DRAFT], concept: "file metadata", language: "typescript", changes: {} };
    const unwired = JSON.stringify(await ask(request));
    expect(JSON.stringify(await ask(request, { terms: [] }))).toBe(unwired);
    expect(unwired).not.toMatch(/declared/i);
    expect(JSON.stringify(await review({ terms: [] }))).toBe(JSON.stringify(await review()));
  });

  describe("the naming section of review_changes", () => {
    it("reports a CONFORMS row whose only finding is a declared alternative", async () => {
      writeSource(GIT_DRAFT.path, "export interface GitFileMetadata { a: string }\n");
      writeSource(SYNC_DRAFT.path, "export interface FileMetadata { a: string }\n");
      const plain = await review();
      expect(plain).toMatchObject({ checked: 2, findings: [] });

      const result = await review({ terms: TERMS });
      expect(result.findings).toEqual([
        {
          relPath: GIT_DRAFT.path,
          line: 1,
          name: "GitFileMetadata",
          kind: "interface",
          verdict: "CONFORMS",
          role: expect.anything(),
          alternatives: [DECLARED_SIGNALS],
        },
      ]);
      expect(result.checked).toBe(result.conforming + result.novel + result.findings.length);
      expect(result.conforming).toBe(plain.conforming - 1);
    });

    it("lists each declared term the new type names spell once, conforming names included", async () => {
      writeSource("src/a/one.ts", "export class PathMapper {}\n");
      writeSource("src/b/two.ts", "export class NameMapper {}\n");
      expect((await review({ terms: TERMS })).declaredTerms).toEqual([{ term: "mapper", means: "meaning of mapper" }]);
    });

    it("judges each file by its own path when one directory declares the name twice", async () => {
      const terms = [entry("signals", { avoid: ["metadata"], paths: ["src/a/two.ts"] })];
      writeSource("src/a/one.ts", "export interface GitFileMetadata {}\n");
      writeSource("src/a/two.ts", "export interface GitFileMetadata {}\n");
      expect((await review({ terms })).findings.map((f) => f.relPath)).toEqual(["src/a/two.ts"]);
    });

    it("says why a terms file was refused", async () => {
      writeSource("src/a/one.ts", "export class PathMapper {}\n");
      const result = await review({ terms: [], refusal: "bad terms" });
      expect(result.declaredTermsRefusal).toBe("bad terms");
      expect(result).not.toHaveProperty("declaredTerms");
    });
  });
});
