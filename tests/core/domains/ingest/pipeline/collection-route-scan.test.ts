/**
 * Collection route seam of the scan (sub-collections, bd tea-rags-mcp-fl2q.2.4).
 *
 * An index run handed `IndexOptions.collectionRun` indexes only the project's
 * admitted files its route matches: the remainder (main) route drops what a
 * child scope takes, a child route keeps only its own. A pre-scanned project
 * list replaces the walk, but never widens admission. A file that leaves the
 * route on a later run is deleted from the collection, and a quarantined file
 * routed out is no longer retried. Without `collectionRun` the scan is today's.
 *
 * Driven through `IngestFacade` on a real tmp tree and scanner, with the fake
 * Qdrant, like `operations/reindex-registry-stamp.test.ts`.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  cleanupTempDir,
  createTempTestDir,
  defaultTestConfig,
  defaultTrajectoryConfig,
  MockEmbeddingProvider,
  MockQdrantManager,
} from "../__helpers__/test-helpers.js";
import { IngestFacade } from "../../../../../src/core/api/index.js";
import type { IndexOptions } from "../../../../../src/core/api/public/dto/ingest.js";
import type { CollectionRouteSpec } from "../../../../../src/core/contracts/types/collection-route.js";
import { FileScanner } from "../../../../../src/core/domains/ingest/pipeline/scanner.js";
import {
  childCollectionName,
  resolveCollectionName,
} from "../../../../../src/core/primitives/ids/collection-identity.js";

vi.mock("tree-sitter", () => ({
  default: class MockParser {
    setLanguage() {}
    parse() {
      return {
        rootNode: {
          type: "program",
          startPosition: { row: 0, column: 0 },
          endPosition: { row: 0, column: 0 },
          children: [],
          text: "",
          namedChildren: [],
        },
      };
    }
  },
}));
vi.mock("tree-sitter-bash", () => ({ default: {} }));
vi.mock("tree-sitter-go", () => ({ default: {} }));
vi.mock("tree-sitter-java", () => ({ default: {} }));
vi.mock("tree-sitter-javascript", () => ({ default: {} }));
vi.mock("tree-sitter-python", () => ({ default: {} }));
vi.mock("tree-sitter-rust", () => ({ default: {} }));
vi.mock("tree-sitter-typescript", () => ({
  default: { typescript: {}, tsx: {} },
}));

/** A module body substantial enough to survive chunking as its own point. */
function moduleBody(name: string): string {
  return [
    `export const ${name}Config = {`,
    "  port: 3000,",
    "  host: 'localhost',",
    "  apiUrl: 'https://api.example.com',",
    "};",
    `export function ${name}Describe(): string {`,
    `  return JSON.stringify(${name}Config);`,
    "}",
    `console.log('${name} loaded', ${name}Describe());`,
  ].join("\n");
}

const noBlobReads = async (): Promise<never> => {
  throw new Error("blob reads are not expected with enrichment off");
};

const NAVIGATORS = { include: ["**/CLAUDE.md"], exclude: [] };
const CHILD_ROUTE: CollectionRouteSpec = { kind: "child", scope: NAVIGATORS };
const REMAINDER_ROUTE: CollectionRouteSpec = { kind: "remainder", childScopes: [NAVIGATORS] };

/** Every admitted file of the fixture tree, repo-relative — the golden list of an unrouted run. */
const GOLDEN_PATHS = ["CLAUDE.md", "src/a.ts", "src/b.ts", "src/sub/CLAUDE.md", "src/sub/c.ts"];

describe("collection route seam of the index scan (fl2q.2.4)", () => {
  let ingest: IngestFacade;
  let qdrant: MockQdrantManager;
  let tempDir: string;
  let codebaseDir: string;
  let snapshotDir: string;

  const write = (relativePath: string, content: string): void => {
    const target = join(codebaseDir, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  };

  beforeEach(async () => {
    ({ tempDir, codebaseDir } = await createTempTestDir());
    codebaseDir = realpathSync(codebaseDir);
    snapshotDir = mkdtempSync(join(tmpdir(), "tea-rags-route-snapshots-"));
    write("CLAUDE.md", "# Root navigator\n\nThe root rules of the project, long enough to chunk.\n");
    write("src/sub/CLAUDE.md", "# Sub navigator\n\nRules for the sub directory, long enough to chunk.\n");
    write("src/a.ts", moduleBody("a"));
    write("src/b.ts", moduleBody("b"));
    write("src/sub/c.ts", moduleBody("c"));
    write("generated/skip.ts", moduleBody("skip"));
    write(".contextignore", "generated/\n");

    qdrant = new MockQdrantManager();
    ingest = new IngestFacade({
      qdrant: qdrant as any,
      embeddings: new MockEmbeddingProvider(),
      config: { ...defaultTestConfig(), supportedExtensions: [".ts", ".md"] },
      trajectoryConfig: defaultTrajectoryConfig(),
      blobReaderFactory: noBlobReads,
      snapshotDir,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupTempDir(tempDir);
    rmSync(snapshotDir, { recursive: true, force: true });
  });

  const target = (name: string) => childCollectionName(resolveCollectionName(codebaseDir), name);

  function routedRun(name: string, route: CollectionRouteSpec, extra: Partial<IndexOptions> = {}): IndexOptions {
    return { ...extra, collectionRun: { targetCollection: target(name), route } };
  }

  async function indexedPaths(collectionName: string): Promise<string[]> {
    return [...(await qdrant.scrollFieldValues(collectionName, "relativePath"))].sort();
  }

  it("an unrouted run indexes exactly today's admitted set (golden list)", async () => {
    const stats = await ingest.indexCodebase(codebaseDir);

    expect(stats.filesScanned).toBe(GOLDEN_PATHS.length);
    expect(stats.filesRouted).toBeUndefined();
    expect(await indexedPaths(resolveCollectionName(codebaseDir))).toEqual(GOLDEN_PATHS);
  });

  it("the remainder route drops the files a child scope takes", async () => {
    const stats = await ingest.indexCodebase(codebaseDir, routedRun("main", REMAINDER_ROUTE));

    expect(stats.filesRouted).toBe(3);
    expect(await indexedPaths(target("main"))).toEqual(["src/a.ts", "src/b.ts", "src/sub/c.ts"]);
  });

  it("a child route keeps only its own files", async () => {
    const stats = await ingest.indexCodebase(codebaseDir, routedRun("nav", CHILD_ROUTE));

    expect(stats.filesRouted).toBe(2);
    expect(await indexedPaths(target("nav"))).toEqual(["CLAUDE.md", "src/sub/CLAUDE.md"]);
  });

  it("a route matching nothing completes with zero files and no crash", async () => {
    const empty: CollectionRouteSpec = { kind: "child", scope: { include: ["nothing/**"], exclude: [] } };

    const stats = await ingest.indexCodebase(codebaseDir, routedRun("empty", empty));

    expect(stats.status).toBe("completed");
    expect(stats.filesRouted).toBe(0);
  });

  it("pre-scanned files replace the walk, still pass admission, then the route", async () => {
    const walk = vi.spyOn(FileScanner.prototype, "scanDirectory");
    const preScannedFiles = [...GOLDEN_PATHS, "generated/skip.ts"].map((rel) => join(codebaseDir, rel));

    const stats = await ingest.indexCodebase(codebaseDir, {
      collectionRun: { targetCollection: target("main"), route: REMAINDER_ROUTE, preScannedFiles },
    });

    expect(walk).not.toHaveBeenCalled();
    expect(stats.filesRouted).toBe(3);
    // `generated/` is ignored by `.contextignore`: a pre-scanned list never widens admission.
    expect(await indexedPaths(target("main"))).toEqual(["src/a.ts", "src/b.ts", "src/sub/c.ts"]);
  });

  it("includeIgnored scans only the opted-in child, even with a shared pre-scan, and can be turned off", async () => {
    write(".git/info/exclude", "/.tea-rags/\n");
    write(".gitignore", "private/\n");
    write(".tea-rags/reciepes/rule.ts", moduleBody("rule"));
    write(".tea-rags/reciepes/skip.ts", moduleBody("skip"));
    write(".tea-rags/other.ts", moduleBody("other"));
    write("private/extra.ts", moduleBody("extra"));
    const scope = {
      include: [".tea-rags/reciepes/**", "private/**", "generated/**", "src/a.ts"],
      exclude: ["**/skip.ts"],
    };
    const preScannedFiles = GOLDEN_PATHS.map((rel) => join(codebaseDir, rel));
    const run = async (name: string, includeIgnored: boolean) => {
      const route: CollectionRouteSpec = { kind: "child", scope, includeIgnored };
      await ingest.indexCodebase(codebaseDir, {
        collectionRun: { targetCollection: target(name), route, preScannedFiles },
      });
      return indexedPaths(target(name));
    };
    expect(await run("opt-in", true)).toEqual([".tea-rags/reciepes/rule.ts", "private/extra.ts", "src/a.ts"]);
    expect(await run("sibling", false)).toEqual(["src/a.ts"]);
    expect(await run("opt-in", false)).toEqual(["src/a.ts"]);
  });

  it("a file that leaves the route on the next run is deleted from the collection", async () => {
    const both: CollectionRouteSpec = { kind: "child", scope: { include: ["src/a.ts", "src/b.ts"], exclude: [] } };
    const onlyA: CollectionRouteSpec = { kind: "child", scope: { include: ["src/a.ts"], exclude: [] } };
    await ingest.indexCodebase(codebaseDir, routedRun("pair", both));
    expect(await indexedPaths(target("pair"))).toEqual(["src/a.ts", "src/b.ts"]);

    const stats = await ingest.indexCodebase(codebaseDir, routedRun("pair", onlyA));

    // Still on disk, so the synchronizer reports it deleted AND newly ignored.
    expect(stats.changeDetails?.filesDeleted).toBe(1);
    expect(stats.changeDetails?.filesNewlyIgnored).toBe(1);
    expect(await indexedPaths(target("pair"))).toEqual(["src/a.ts"]);
  });

  it("a quarantined file the route no longer takes is not retried", async () => {
    await ingest.indexCodebase(codebaseDir, routedRun("main", REMAINDER_ROUTE));
    const now = new Date().toISOString();
    const entry = {
      errorCode: "INGEST_FILE_PARSE",
      errorMessage: "poison",
      phase: "parse",
      firstFailedAt: now,
      lastFailedAt: now,
      attempts: 1,
    };
    writeFileSync(
      join(snapshotDir, `${target("main")}.quarantine.json`),
      JSON.stringify({ version: 1, updatedAt: now, files: { "CLAUDE.md": entry, "src/a.ts": entry } }),
    );

    const stats = await ingest.indexCodebase(codebaseDir, routedRun("main", REMAINDER_ROUTE));

    // `src/a.ts` is routed here and retried; `CLAUDE.md` belongs to the child.
    expect(stats.changeDetails?.filesRetried).toBe(1);
    expect(await indexedPaths(target("main"))).not.toContain("CLAUDE.md");
  });

  it("route + forceReindex rebuilds only the routed files", async () => {
    await ingest.indexCodebase(codebaseDir, routedRun("nav", CHILD_ROUTE));

    const stats = await ingest.indexCodebase(codebaseDir, routedRun("nav", CHILD_ROUTE, { forceReindex: true }));

    expect(stats.filesRouted).toBe(2);
    expect(await indexedPaths(target("nav"))).toEqual(["CLAUDE.md", "src/sub/CLAUDE.md"]);
  });

  it("declared test files are read over the project's admitted set, not the route's", async () => {
    const finder = vi.fn(async (_root: string, _relativePaths: readonly string[]) => new Set<string>());
    const withFinder = new IngestFacade({
      qdrant: qdrant as any,
      embeddings: new MockEmbeddingProvider(),
      config: { ...defaultTestConfig(), supportedExtensions: [".ts", ".md"] },
      trajectoryConfig: defaultTrajectoryConfig(),
      blobReaderFactory: noBlobReads,
      snapshotDir,
      declaredTestFileFinder: finder,
    });

    await withFinder.indexCodebase(codebaseDir, routedRun("nav", CHILD_ROUTE));

    expect(finder).toHaveBeenCalledTimes(1);
    expect([...finder.mock.calls[0][1]].sort()).toEqual(GOLDEN_PATHS);
  });

  it("route + scoped rechunk selector re-chunks only their conjunction", async () => {
    await ingest.indexCodebase(codebaseDir, routedRun("main", REMAINDER_ROUTE));

    const stats = await ingest.indexCodebase(
      codebaseDir,
      routedRun("main", REMAINDER_ROUTE, { forceReindex: true, pathPattern: "src/**" }),
    );

    // `src/sub/CLAUDE.md` matches the selector but is routed to the child.
    expect(stats.changeDetails?.filesRechunked).toBe(3);
    expect(await indexedPaths(target("main"))).toEqual(["src/a.ts", "src/b.ts", "src/sub/c.ts"]);
  });
});

describe("FileScanner#admissionDigest (fl2q.2.4)", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "tea-rags-admission-"));
    writeFileSync(join(root, ".contextignore"), "generated/\n");
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  async function digestOf(extensions: string[]): Promise<string> {
    const scanner = new FileScanner({ supportedExtensions: extensions, ignorePatterns: [] });
    await scanner.loadIgnorePatterns(root);
    return scanner.admissionDigest();
  }

  it("is a stable sha256 over the same inputs, independent of extension order", async () => {
    const digest = await digestOf([".ts", ".md"]);

    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await digestOf([".md", ".ts"])).toBe(digest);
  });

  it("moves when an ignore file or the extension set changes", async () => {
    const before = await digestOf([".ts"]);
    expect(await digestOf([".ts", ".md"])).not.toBe(before);

    writeFileSync(join(root, ".contextignore"), "generated/\nvendor/\n");
    expect(await digestOf([".ts"])).not.toBe(before);
  });
});
