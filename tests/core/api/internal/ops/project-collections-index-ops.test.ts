import { describe, expect, it, vi } from "vitest";

import { validateForceEnrichments } from "../../../../../src/core/api/internal/facades/ingest-facade.js";
import {
  ProjectCollectionsIndexOps,
  type CollectionIndexRunner,
  type ProjectCollectionsIndexOpsDeps,
} from "../../../../../src/core/api/internal/ops/project-collections-index-ops.js";
import type { IndexOptions, IndexStats } from "../../../../../src/core/api/public/dto/ingest.js";
import { InvalidParameterError } from "../../../../../src/core/api/public/errors.js";
import type {
  CollectionDeclaration,
  CollectionsConfig,
} from "../../../../../src/core/contracts/types/project-config.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";

const ROOT = "/tmp/tea-rags-fake-project-fl2q27";
const MAIN = "code_fake0001";

function declaration(name: string, include: string[], exclude: string[] = []): CollectionDeclaration {
  return { name, description: `${name} collection`, type: "docs", include, exclude, env: {} };
}

function entry(fields: Partial<CollectionEntry> & { collectionName: string }): CollectionEntry {
  return { path: ROOT, ...fields } as CollectionEntry;
}

function stats(overrides: Partial<IndexStats> = {}): IndexStats {
  return {
    filesScanned: 3,
    filesRouted: 3,
    filesIndexed: 3,
    chunksCreated: 7,
    durationMs: 1,
    status: "completed",
    ...overrides,
  };
}

interface Harness {
  ops: ProjectCollectionsIndexOps;
  deps: ProjectCollectionsIndexOpsDeps;
  calls: { target: string; mode?: string; options?: IndexOptions }[];
  entries: Map<string, CollectionEntry>;
  runners: Map<string, CollectionIndexRunner>;
  scan: ReturnType<typeof vi.fn>;
  childScan: ReturnType<typeof vi.fn>;
}

function harness(opts: {
  declarations?: CollectionDeclaration[];
  registered?: CollectionEntry[];
  mainRegistered?: boolean;
  failChild?: Record<string, Error>;
  failMain?: Error;
  enrichmentWait?: Record<string, () => Promise<void>>;
  mainAdmits?: string[];
  /** Main's run: this run's created chunks vs the registry's recorded total. */
  mainRun?: { chunksCreated: number; registryChunksCount: number };
}): Harness {
  const entries = new Map<string, CollectionEntry>();
  if (opts.mainRegistered !== false) entries.set(MAIN, entry({ collectionName: MAIN }));
  for (const e of opts.registered ?? []) entries.set(e.collectionName, e);
  const calls: Harness["calls"] = [];
  const runners = new Map<string, CollectionIndexRunner>();

  const runnerFor = (key: string, mode?: string): CollectionIndexRunner => {
    const runner: CollectionIndexRunner = {
      indexCodebase: async (_path, options) => {
        const target = options?.collectionRun?.targetCollection ?? "?";
        calls.push({ target, mode, options });
        if (target === MAIN) {
          if (opts.failMain) throw opts.failMain;
          entries.set(
            MAIN,
            entry({
              collectionName: MAIN,
              ...(opts.mainRun ? { chunksCount: opts.mainRun.registryChunksCount } : {}),
            }),
          );
          return stats({ filesRouted: 10, chunksCreated: opts.mainRun?.chunksCreated ?? 40 });
        }
        const childName = target.slice(`${MAIN}__`.length);
        const failure = opts.failChild?.[childName];
        if (failure) throw failure;
        return stats({ filesRouted: 2, chunksCreated: 5 });
      },
      whenEnrichmentComplete: opts.enrichmentWait?.[key] ?? (async () => {}),
      scanProject: key === "main" ? scan : childScan,
    };
    runners.set(key, runner);
    return runner;
  };

  // Main's facade admits by ITS env's rules — the process config may lack an extension it adds.
  const scan = vi.fn(async () => ({
    files: opts.mainAdmits ?? [`${ROOT}/a.ts`, `${ROOT}/docs/b.md`],
    admissionDigest: "digest-1",
  }));
  const childScan = vi.fn(async () => ({ files: [], admissionDigest: "child-digest" }));
  const config: CollectionsConfig = {
    collections: opts.declarations ?? [],
    main: { description: "everything else", type: "code" },
  };
  const deps: ProjectCollectionsIndexOpsDeps = {
    registry: {
      findByPath: (path) => [...entries.values()].find((e) => e.path === path && !e.parent) ?? null,
      findByName: () => null,
      list: () => [...entries.values()],
      get: (name) => entries.get(name) ?? null,
      childrenOf: (parent) => [...entries.values()].filter((e) => e.parent === parent),
      findChild: (parent, childName) =>
        [...entries.values()].find((e) => e.parent === parent && e.childName === childName),
    },
    readCollections: () => config,
    ingestForMain: async (_path, run) => runnerFor("main", run?.mode),
    ingestForCollection: async (child, run) =>
      runnerFor(child.entry?.childName ?? `new:${child.parent.collectionName}`, run?.mode),
  };
  return { ops: new ProjectCollectionsIndexOps(deps), deps, calls, entries, runners, scan, childScan };
}

describe("ProjectCollectionsIndexOps — collection lists (a9b3.5)", () => {
  const decls = () => [declaration("docs", ["docs/**"]), declaration("tests", ["tests/**"])];

  it("a list runs only the named collections, in declaration order, without main", async () => {
    const h = harness({ declarations: decls() });
    const result = await h.ops.run(ROOT, { collection: ["tests", "docs"] });
    expect(h.calls.map((c) => c.target)).toEqual([`${MAIN}__docs`, `${MAIN}__tests`]);
    expect(result.collections?.map((c) => c.collection)).toEqual(["docs", "tests"]);
  });

  it("a list naming main runs main first, then the named children", async () => {
    const h = harness({ declarations: decls() });
    await h.ops.run(ROOT, { collection: ["tests", "main"] });
    expect(h.calls.map((c) => c.target)).toEqual([MAIN, `${MAIN}__tests`]);
  });

  it("a list still scans once through main's facade for admission", async () => {
    const h = harness({ declarations: decls() });
    await h.ops.run(ROOT, { collection: ["docs", "tests"] });
    expect(h.scan).toHaveBeenCalledTimes(1);
  });

  it("an undeclared name in a list throws UnknownSubCollectionError listing main + declared names", async () => {
    const h = harness({ declarations: decls() });
    await expect(h.ops.run(ROOT, { collection: ["docs", "nope"] })).rejects.toMatchObject({
      code: "INPUT_UNKNOWN_SUB_COLLECTION",
      message: expect.stringContaining("Declared: main, docs, tests"),
    });
    expect(h.scan).not.toHaveBeenCalled();
    expect(h.calls).toEqual([]);
  });
});

describe("ProjectCollectionsIndexOps", () => {
  it("includes the opted-in child and reports its own changed files on a project run", async () => {
    const recipes = {
      ...declaration("recipes", [".tea-rags/reciepes/**/*.md"]),
      type: "recipes" as const,
      includeIgnored: true,
    };
    const h = harness({ declarations: [recipes] });
    const result = await h.ops.run(ROOT);
    expect(h.calls[1].options?.collectionRun?.route).toMatchObject({ kind: "child", includeIgnored: true });
    expect(result.collections?.[1]).toMatchObject({ collection: "recipes", filesChanged: 3 });
  });

  it("indexes main first, then every declared child in declaration order", async () => {
    const h = harness({ declarations: [declaration("docs", ["docs/**"]), declaration("tests", ["tests/**"])] });
    const result = await h.ops.run(ROOT);
    expect(h.calls.map((c) => c.target)).toEqual([MAIN, `${MAIN}__docs`, `${MAIN}__tests`]);
    expect(result.collections?.map((c) => c.collection)).toEqual(["main", "docs", "tests"]);
    expect(result.collections?.[0]).toMatchObject({
      collectionName: MAIN,
      status: "completed",
      filesRouted: 10,
      chunksCount: 40,
    });
    expect(result.collections?.[1]).toMatchObject({ collectionName: `${MAIN}__docs`, filesRouted: 2, chunksCount: 5 });
    expect(result.chunksCreated).toBe(40);
  });

  it("scans the project once for N collections and hands every run the same list", async () => {
    const h = harness({ declarations: [declaration("docs", ["docs/**"]), declaration("tests", ["tests/**"])] });
    await h.ops.run(ROOT);
    expect(h.scan).toHaveBeenCalledTimes(1);
    for (const c of h.calls) {
      expect(c.options?.collectionRun?.preScannedFiles).toEqual([`${ROOT}/a.ts`, `${ROOT}/docs/b.md`]);
    }
  });

  it("admits by the main facade's own rules: a file only the project env admits reaches every collection", async () => {
    const h = harness({
      declarations: [declaration("docs", ["docs/**"])],
      mainAdmits: [`${ROOT}/a.ts`, `${ROOT}/docs/spec.adoc`],
    });
    await h.ops.run(ROOT, { extensions: [".adoc"] });
    expect(h.scan).toHaveBeenCalledWith(ROOT, { extensions: [".adoc"] });
    expect(h.childScan).not.toHaveBeenCalled();
    for (const c of h.calls) {
      expect(c.options?.collectionRun?.preScannedFiles).toContain(`${ROOT}/docs/spec.adoc`);
    }
  });

  it("scans through the main facade even when only a child runs", async () => {
    const h = harness({ declarations: [declaration("docs", ["docs/**"])] });
    await h.ops.run(ROOT, { collection: "docs" });
    expect(h.scan).toHaveBeenCalledTimes(1);
    expect(h.calls.map((c) => c.target)).toEqual([`${MAIN}__docs`]);
  });

  it("routes main as the remainder of every child scope and each child by its own scope", async () => {
    const h = harness({
      declarations: [declaration("docs", ["docs/**"], ["docs/tmp/**"]), declaration("tests", ["tests/**"])],
    });
    await h.ops.run(ROOT);
    expect(h.calls[0].options?.collectionRun?.route).toEqual({
      kind: "remainder",
      childScopes: [
        { include: ["docs/**"], exclude: ["docs/tmp/**"] },
        { include: ["tests/**"], exclude: [] },
      ],
    });
    expect(h.calls[1].options?.collectionRun?.route).toEqual({
      kind: "child",
      scope: { include: ["docs/**"], exclude: ["docs/tmp/**"] },
    });
  });

  it("rebuilds a child that is not registered and runs a registered one live", async () => {
    const h = harness({
      declarations: [declaration("docs", ["docs/**"]), declaration("tests", ["tests/**"])],
      registered: [entry({ collectionName: `${MAIN}__tests`, parent: MAIN, childName: "tests" })],
    });
    await h.ops.run(ROOT);
    expect(h.calls[1]).toMatchObject({ target: `${MAIN}__docs`, mode: "rebuild" });
    expect(h.calls[2]).toMatchObject({ target: `${MAIN}__tests`, mode: "live" });
  });

  it("forceReindex rebuilds main and every child", async () => {
    const h = harness({
      declarations: [declaration("tests", ["tests/**"])],
      registered: [entry({ collectionName: `${MAIN}__tests`, parent: MAIN, childName: "tests" })],
    });
    await h.ops.run(ROOT, { forceReindex: true });
    expect(h.calls.map((c) => c.mode)).toEqual(["rebuild", "rebuild"]);
  });

  it("isolates a failing child: it is reported failed with its code and the run continues", async () => {
    const h = harness({
      declarations: [declaration("docs", ["docs/**"]), declaration("tests", ["tests/**"])],
      failChild: { docs: new InvalidParameterError("docs", "is gone"), tests: new Error("boom") },
    });
    const result = await h.ops.run(ROOT);
    expect(result.status).toBe("completed");
    expect(result.collections?.[1]).toMatchObject({
      collection: "docs",
      status: "failed",
      filesRouted: 0,
      error: { code: "INPUT_INVALID_PARAMETER", message: 'Invalid parameter "docs": is gone' },
    });
    expect(result.collections?.[2]).toMatchObject({
      collection: "tests",
      status: "failed",
      error: { code: "UNKNOWN_ERROR", message: "boom" },
    });
  });

  it("propagates a main failure and runs no child", async () => {
    const h = harness({ declarations: [declaration("docs", ["docs/**"])], failMain: new Error("main broke") });
    await expect(h.ops.run(ROOT)).rejects.toThrow("main broke");
    expect(h.calls.map((c) => c.target)).toEqual([MAIN]);
  });

  it("reports a registered child no longer declared as an orphan and does not index it", async () => {
    const h = harness({
      declarations: [declaration("docs", ["docs/**"])],
      registered: [
        entry({ collectionName: `${MAIN}__docs`, parent: MAIN, childName: "docs" }),
        entry({ collectionName: `${MAIN}__legacy`, parent: MAIN, childName: "legacy" }),
      ],
    });
    const result = await h.ops.run(ROOT);
    expect(result.orphanCollections).toEqual(["legacy"]);
    expect(h.calls.map((c) => c.target)).not.toContain(`${MAIN}__legacy`);
  });

  it("collection: a declared name runs that child only", async () => {
    const h = harness({ declarations: [declaration("docs", ["docs/**"]), declaration("tests", ["tests/**"])] });
    const result = await h.ops.run(ROOT, { collection: "docs" });
    expect(h.calls.map((c) => c.target)).toEqual([`${MAIN}__docs`]);
    expect(result.collections?.map((c) => c.collection)).toEqual(["docs"]);
  });

  it('collection: "main" runs main only', async () => {
    const h = harness({ declarations: [declaration("docs", ["docs/**"])] });
    await h.ops.run(ROOT, { collection: "main" });
    expect(h.calls.map((c) => c.target)).toEqual([MAIN]);
  });

  it("collection: an unknown name is rejected listing every declared name", async () => {
    const h = harness({ declarations: [declaration("docs", ["docs/**"]), declaration("tests", ["tests/**"])] });
    await expect(h.ops.run(ROOT, { collection: "nope" })).rejects.toMatchObject({
      code: "INPUT_INVALID_PARAMETER",
      message: expect.stringContaining("unknown collection 'nope' — declared: main, docs, tests"),
    });
    expect(h.scan).not.toHaveBeenCalled();
  });

  it("stamps registry extras with a routing fingerprint that differs between main and a child", async () => {
    const h = harness({ declarations: [declaration("docs", ["docs/**"])] });
    await h.ops.run(ROOT);
    const mainExtras = h.calls[0].options?.collectionRun?.registryExtras;
    const childExtras = h.calls[1].options?.collectionRun?.registryExtras;
    expect(mainExtras).toMatchObject({ description: "everything else", collectionType: "code" });
    expect(mainExtras?.routingFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(childExtras).toEqual({
      parent: MAIN,
      childName: "docs",
      scope: { include: ["docs/**"], exclude: [] },
      description: "docs collection",
      collectionType: "docs",
      routingFingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(childExtras?.routingFingerprint).not.toBe(mainExtras?.routingFingerprint);
  });

  it("whenEnrichmentComplete waits for the enrichment of every facade the run used, children included", async () => {
    let releaseDocs!: () => void;
    const docsSettled = new Promise<void>((resolve) => {
      releaseDocs = resolve;
    });
    const h = harness({
      declarations: [declaration("docs", ["docs/**"])],
      registered: [entry({ collectionName: `${MAIN}__docs`, parent: MAIN, childName: "docs" })],
      enrichmentWait: { docs: async () => docsSettled },
    });
    await h.ops.run(ROOT);
    let settled = false;
    const wait = h.ops.whenEnrichmentComplete().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(settled).toBe(false);
    releaseDocs();
    await wait;
    expect(settled).toBe(true);
  });

  it("reports a collection's total chunks from the registry, not the run's created count", async () => {
    const h = harness({ mainRun: { chunksCreated: 0, registryChunksCount: 61880 } });
    const result = await h.ops.run(ROOT);
    expect(result.collections?.[0]).toMatchObject({ collection: "main", chunksCount: 61880 });
  });

  describe("appliesTo", () => {
    it("is false for a project with no declarations and no registered children", () => {
      expect(harness({}).ops.appliesTo(ROOT)).toBe(false);
    });

    it("is true when collections are declared", () => {
      expect(harness({ declarations: [declaration("docs", ["docs/**"])] }).ops.appliesTo(ROOT)).toBe(true);
    });

    it("is true when only registered children remain (every declaration removed)", () => {
      const h = harness({ registered: [entry({ collectionName: `${MAIN}__docs`, parent: MAIN, childName: "docs" })] });
      expect(h.ops.appliesTo(ROOT)).toBe(true);
    });
  });
});

/**
 * Docs sub-collections (bd tea-rags-mcp-u7z8h). A docs-type child usually runs
 * with codegraph off, so the parent's doc-reference hook covers its markdown:
 * main's run is told which admitted files the project's docs-type children
 * own, through the same route matcher their own runs scan with.
 */
describe("ProjectCollectionsIndexOps — docs sub-collection files reach main's run (bd tea-rags-mcp-u7z8h)", () => {
  const typed = (d: CollectionDeclaration, type: CollectionDeclaration["type"]): CollectionDeclaration => ({
    ...d,
    type,
  });
  const ADMITTED = [
    `${ROOT}/a.ts`,
    `${ROOT}/README.md`,
    `${ROOT}/docs/b.md`,
    `${ROOT}/docs/drafts/old.md`,
    `${ROOT}/docs/logo.svg`,
    `${ROOT}/tests/notes.md`,
  ];

  it("main's run carries the files every docs-type child admits, project-relative", async () => {
    const h = harness({
      declarations: [
        declaration("docs", ["docs/**"], ["docs/drafts/**"]),
        typed(declaration("tests", ["tests/**"]), "tests"),
      ],
      mainAdmits: ADMITTED,
    });

    await h.ops.run(ROOT);

    const main = h.calls.find((c) => c.target === MAIN);
    expect(main?.options?.collectionRun?.subCollectionDocFiles).toEqual(["docs/b.md", "docs/logo.svg"]);
  });

  it("a main-only run still carries them — the declarations, not the selection, decide", async () => {
    const h = harness({ declarations: [declaration("docs", ["docs/**"])], mainAdmits: ADMITTED });

    await h.ops.run(ROOT, { collection: "main" });

    expect(h.calls[0].options?.collectionRun?.subCollectionDocFiles).toEqual([
      "docs/b.md",
      "docs/drafts/old.md",
      "docs/logo.svg",
    ]);
  });

  it("a project with no docs-type child carries no list", async () => {
    const h = harness({
      declarations: [
        typed(declaration("tests", ["tests/**"]), "tests"),
        typed(declaration("cfg", ["docs/**"]), "config"),
      ],
      mainAdmits: ADMITTED,
    });

    await h.ops.run(ROOT);

    const main = h.calls.find((c) => c.target === MAIN);
    expect(main?.options?.collectionRun).not.toHaveProperty("subCollectionDocFiles");
  });

  it("a child's own run never carries the list", async () => {
    const h = harness({
      declarations: [declaration("docs", ["docs/**"])],
      registered: [entry({ collectionName: `${MAIN}__docs`, parent: MAIN, childName: "docs" })],
      mainAdmits: ADMITTED,
    });

    await h.ops.run(ROOT);

    const child = h.calls.find((c) => c.target === `${MAIN}__docs`);
    expect(child?.options?.collectionRun).not.toHaveProperty("subCollectionDocFiles");
  });
});

/**
 * A children-only run of a docs-type child (bd tea-rags-mcp-j4osh). Main never
 * runs, so main's doc-reference pass never sees the child's edited markdown —
 * the run asks main's facade to refresh the parent's doc references over the
 * docs-child files instead. A runner without the seam (the harness's) is
 * never asked, which is what keeps the children-only pins above green.
 */
describe("ProjectCollectionsIndexOps — children-only docs run refreshes the parent's doc references (bd tea-rags-mcp-j4osh)", () => {
  const ADMITTED = [`${ROOT}/a.ts`, `${ROOT}/docs/guide.md`, `${ROOT}/docs/b.md`, `${ROOT}/tests/notes.md`];

  function withRefresh(h: Harness, onRefresh?: () => void): ReturnType<typeof vi.fn> {
    const refresh = vi.fn(async () => {
      onRefresh?.();
      return { status: "refreshed" as const };
    });
    const { ingestForMain } = h.deps;
    h.deps.ingestForMain = async (path, run) => ({
      ...(await ingestForMain(path, run)),
      refreshSubCollectionDocReferences: refresh,
    });
    return refresh;
  }

  it("a children-only docs run refreshes once, after the child ran, with the docs-child files", async () => {
    const h = harness({
      declarations: [declaration("docs", ["docs/**"]), { ...declaration("tests", ["tests/**"]), type: "tests" }],
      mainAdmits: ADMITTED,
    });
    const order: string[] = [];
    const refresh = withRefresh(h, () => order.push(`refresh after ${h.calls.length} run(s)`));

    await h.ops.run(ROOT, { collection: "docs" });

    expect(h.calls.map((c) => c.target)).toEqual([`${MAIN}__docs`]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["refresh after 1 run(s)"]);
    const [path, collectionRun] = refresh.mock.calls[0] as unknown as [
      string,
      NonNullable<IndexOptions["collectionRun"]>,
    ];
    expect(path).toBe(ROOT);
    expect(collectionRun.targetCollection).toBe(MAIN);
    expect(collectionRun.route).toEqual({
      kind: "remainder",
      childScopes: [
        { include: ["docs/**"], exclude: [] },
        { include: ["tests/**"], exclude: [] },
      ],
    });
    expect(collectionRun.subCollectionDocFiles).toEqual(["docs/guide.md", "docs/b.md"]);
  });

  it("a children-only list naming a docs child among others refreshes once", async () => {
    const h = harness({
      declarations: [declaration("docs", ["docs/**"]), { ...declaration("tests", ["tests/**"]), type: "tests" }],
      mainAdmits: ADMITTED,
    });
    const refresh = withRefresh(h);

    await h.ops.run(ROOT, { collection: ["tests", "docs"] });

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("a children-only run of a code-type child does not refresh", async () => {
    const h = harness({
      declarations: [declaration("docs", ["docs/**"]), { ...declaration("tests", ["tests/**"]), type: "tests" }],
      mainAdmits: ADMITTED,
    });
    const refresh = withRefresh(h);

    await h.ops.run(ROOT, { collection: "tests" });

    expect(refresh).not.toHaveBeenCalled();
  });

  it("a run that selects main does not refresh — main's own doc pass covers the docs children", async () => {
    const h = harness({ declarations: [declaration("docs", ["docs/**"])], mainAdmits: ADMITTED });
    const refresh = withRefresh(h);

    await h.ops.run(ROOT);
    await h.ops.run(ROOT, { collection: ["main", "docs"] });

    expect(refresh).not.toHaveBeenCalled();
  });

  it("a docs child that failed still refreshes — the parent's references follow the files, not the child's run", async () => {
    const h = harness({
      declarations: [declaration("docs", ["docs/**"])],
      failChild: { docs: new Error("child boom") },
      registered: [entry({ collectionName: `${MAIN}__docs`, parent: MAIN, childName: "docs" })],
      mainAdmits: ADMITTED,
    });
    const refresh = withRefresh(h);

    const result = await h.ops.run(ROOT, { collection: "docs" });

    expect(result.collections?.[0].status).toBe("failed");
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("ProjectCollectionsIndexOps — the child binding carries the declaration's type", () => {
  it("hands ingestForCollection and identityDriftForCollection the declared collection type", async () => {
    const h = harness({ declarations: [declaration("docs", ["docs/**"])] });
    const ingest = h.deps.ingestForCollection;
    const types: (string | undefined)[] = [];
    h.deps.ingestForCollection = async (child, run) => {
      types.push(child.collectionType);
      return ingest(child, run);
    };
    h.deps.identityDriftForCollection = (child) => {
      types.push(child.collectionType);
      return [];
    };

    await h.ops.run(ROOT, { collection: ["docs"] });

    expect(types).toEqual(["docs", "docs"]);
  });
});

describe("ProjectCollectionsIndexOps — project-wide forceEnrichments per collection (bd tea-rags-mcp-y7swm)", () => {
  // A docs child whose env turns codegraph off enriches with git only.
  const docsWithoutCodegraph = (): CollectionDeclaration => ({
    ...declaration("docs", ["docs/**"]),
    env: { CODEGRAPH_ENABLED: "false" },
  });
  const codeChild = (): CollectionDeclaration => ({ ...declaration("tests", ["tests/**"]), type: "code" });

  /** The harness, with every runner validating `forceEnrichments` the way its IngestFacade does. */
  function providerHarness(opts: { mainKeys?: string[] } = {}): Harness {
    const h = harness({ declarations: [docsWithoutCodegraph(), codeChild()] });
    const withKeys = (runner: CollectionIndexRunner, keys: string[]): CollectionIndexRunner => ({
      ...runner,
      enrichmentProviderKeys: keys,
      indexCodebase: async (path, options, progress, enrichment) => {
        validateForceEnrichments(options ?? {}, keys);
        return runner.indexCodebase(path, options, progress, enrichment);
      },
    });
    const deps: ProjectCollectionsIndexOpsDeps = {
      ...h.deps,
      ingestForMain: async (path, run) =>
        withKeys(await h.deps.ingestForMain(path, run), opts.mainKeys ?? ["git", "codegraph.symbols"]),
      ingestForCollection: async (child, run) =>
        withKeys(
          await h.deps.ingestForCollection(child, run),
          child.declarationEnv.CODEGRAPH_ENABLED === "false" ? ["git"] : ["git", "codegraph.symbols"],
        ),
    };
    return { ...h, deps, ops: new ProjectCollectionsIndexOps(deps) };
  }

  it("skips a child with no provider matching the selection instead of failing it", async () => {
    const h = providerHarness();
    const result = await h.ops.run(ROOT, { forceEnrichments: ["codegraph"] });

    const docs = result.collections?.find((c) => c.collection === "docs");
    expect(docs?.status).toBe("skipped");
    expect(docs?.error).toBeUndefined();
    expect(docs?.skipReason).toMatch(/codegraph/);
    expect(h.calls.map((c) => c.target)).toEqual([MAIN, `${MAIN}__tests`]);
    expect(result.status).toBe("completed");
  });

  it("runs only the matching providers of a child a mixed selection partly matches", async () => {
    const h = providerHarness();
    const result = await h.ops.run(ROOT, { forceEnrichments: ["git", "codegraph"] });

    const docsCall = h.calls.find((c) => c.target === `${MAIN}__docs`);
    expect(docsCall?.options?.forceEnrichments).toEqual(["git"]);
    expect(h.calls.find((c) => c.target === MAIN)?.options?.forceEnrichments).toEqual(["git", "codegraph"]);
    expect(result.collections?.find((c) => c.collection === "docs")?.status).toBe("completed");
  });

  it("an explicit --collection naming that child keeps the INPUT_INVALID_PARAMETER rejection", async () => {
    const h = providerHarness();
    const result = await h.ops.run(ROOT, { collection: "docs", forceEnrichments: ["codegraph"] });

    const docs = result.collections?.find((c) => c.collection === "docs");
    expect(docs?.status).toBe("failed");
    expect(docs?.error?.code).toBe("INPUT_INVALID_PARAMETER");
    expect(result.status).toBe("failed");
  });

  it("rejects a selector no collection of the project matches, before indexing anything", async () => {
    const h = providerHarness();
    await expect(h.ops.run(ROOT, { forceEnrichments: ["codegrap"] })).rejects.toBeInstanceOf(InvalidParameterError);
    expect(h.calls).toEqual([]);
  });

  it("skips main too when only a child has the selected provider", async () => {
    const h = providerHarness({ mainKeys: ["git"] });
    const result = await h.ops.run(ROOT, { forceEnrichments: ["codegraph"] });

    expect(result.collections?.find((c) => c.collection === "main")?.status).toBe("skipped");
    expect(h.calls.map((c) => c.target)).toEqual([`${MAIN}__tests`]);
    expect(result.status).toBe("completed");
  });
});
