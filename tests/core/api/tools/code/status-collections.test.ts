import { describe, expect, it, vi } from "vitest";

import { ProjectCollectionsStatusOps } from "../../../../../src/core/api/internal/ops/project-collections-status-ops.js";
import type { App, ProjectCollectionsStatus } from "../../../../../src/core/api/public/index.js";
import { registerStatusTools } from "../../../../../src/core/api/tools/code/register-status-tools.js";
import type { CollectionsConfig } from "../../../../../src/core/contracts/types/project-config.js";
import type { CollectionEntry } from "../../../../../src/core/contracts/types/registry.js";
import { collectionRoutingFingerprint } from "../../../../../src/core/primitives/paths/index.js";

const ROOT = "/tmp/tea-rags-fake-status-fl2q29";
const PARENT = "code_sta00001";
const DIGEST = "digest-1";

function entry(fields: Partial<CollectionEntry>): CollectionEntry {
  return {
    collectionName: PARENT,
    path: ROOT,
    name: "proj",
    indexedAt: "2026-12-16T10:00:00.000Z",
    ...fields,
  } as CollectionEntry;
}

const docsScope = { include: ["docs/**"], exclude: [] };
const config: CollectionsConfig = {
  collections: [{ name: "docs", description: "docs", type: "docs", include: ["docs/**"], exclude: [], env: {} }],
  main: { description: "everything else", type: "code" },
};
const mainStamp = collectionRoutingFingerprint({
  own: { kind: "remainder", childScopes: [docsScope] },
  admissionDigest: DIGEST,
});
const docsStamp = collectionRoutingFingerprint({ own: { kind: "child", scope: docsScope }, admissionDigest: DIGEST });

function statusOps(entries: CollectionEntry[], collections: CollectionsConfig = config) {
  const admissionDigest = vi.fn(async () => DIGEST);
  const ops = new ProjectCollectionsStatusOps({
    registry: {
      findByPath: (path) => entries.find((e) => e.path === path && !e.parent) ?? null,
      childrenOf: (parent) => entries.filter((e) => e.parent === parent),
    },
    readCollections: () => collections,
    admissionDigest,
  });
  return { ops, admissionDigest };
}

const docsChild = (fields: Partial<CollectionEntry> = {}) =>
  entry({
    collectionName: `${PARENT}__docs`,
    name: null,
    parent: PARENT,
    childName: "docs",
    filesCount: 12,
    routingFingerprint: docsStamp,
    ...fields,
  });

describe("ProjectCollectionsStatusOps#statusOf (fl2q.2.9)", () => {
  it("a project without children and declarations reports nothing", async () => {
    const { ops, admissionDigest } = statusOps([entry({})], { collections: [], main: config.main });
    expect(await ops.statusOf(ROOT)).toBeNull();
    expect(admissionDigest).not.toHaveBeenCalled();
  });

  it("reports each child with files and indexedAt; matching stamps → no routing change", async () => {
    const { ops, admissionDigest } = statusOps([entry({ routingFingerprint: mainStamp }), docsChild()]);
    expect(await ops.statusOf(ROOT)).toEqual({
      alias: "proj",
      children: [{ name: "docs", filesCount: 12, indexedAt: "2026-12-16T10:00:00.000Z", routingChanged: false }],
      orphans: [],
      routingChanged: false,
    });
    expect(admissionDigest).toHaveBeenCalledWith(ROOT);
  });

  it("flags a child whose stamp differs from the recomputed fingerprint", async () => {
    const { ops } = statusOps([entry({ routingFingerprint: mainStamp }), docsChild({ routingFingerprint: "old" })]);
    const report = await ops.statusOf(ROOT);
    expect(report?.children[0]?.routingChanged).toBe(true);
    expect(report?.routingChanged).toBe(true);
  });

  it("flags main when its remainder stamp is stale", async () => {
    const { ops } = statusOps([entry({ routingFingerprint: "old" }), docsChild()]);
    expect((await ops.statusOf(ROOT))?.routingChanged).toBe(true);
  });

  it("reports a registered child no longer declared as an orphan", async () => {
    const orphan = docsChild({ collectionName: `${PARENT}__old`, childName: "old" });
    const { ops } = statusOps([entry({ routingFingerprint: mainStamp }), docsChild(), orphan]);
    const report = await ops.statusOf(ROOT);
    expect(report?.orphans).toEqual(["old"]);
    expect(report?.children.map((c) => c.name)).toEqual(["docs"]);
  });
});

type ToolHandler = (args: Record<string, unknown>, extra: unknown) => Promise<{ content: { text: string }[] }>;

function statusTool(status: Record<string, unknown>) {
  const captured = new Map<string, ToolHandler>();
  const register = vi.fn((_server: unknown, name: string, _config: unknown, handler: ToolHandler) => {
    captured.set(name, handler);
  });
  const app = {
    getIndexStatus: vi.fn().mockResolvedValue(status),
    checkIndexDrift: vi.fn().mockResolvedValue(null),
  } as unknown as App;
  registerStatusTools({} as Parameters<typeof registerStatusTools>[0], { app, register: register as never });
  return captured.get("get_index_status")!;
}

const indexed = { status: "indexed", isIndexed: true, collectionName: PARENT, chunksCount: 3 };

describe("ProjectCollectionsStatusOps#statusOf — collection scope (a9b3.5)", () => {
  const testsDecl = {
    name: "tests",
    description: "t",
    type: "code" as const,
    include: ["tests/**"],
    exclude: [],
    env: {},
  };
  const twoChildren: CollectionsConfig = { collections: [...config.collections, testsDecl], main: config.main };
  const testsChild = entry({
    collectionName: `${PARENT}__tests`,
    name: null,
    parent: PARENT,
    childName: "tests",
    filesCount: 3,
    routingFingerprint: "stale",
  });

  it("a name scopes children to that one; routingChanged covers only the scoped rows", async () => {
    const { ops } = statusOps([entry({ routingFingerprint: "stale-main" }), docsChild(), testsChild], twoChildren);
    const report = await ops.statusOf(ROOT, "docs");
    expect(report?.children.map((c) => c.name)).toEqual(["docs"]);
    expect(report?.routingChanged).toBe(false);
  });

  it("a list scopes to those children", async () => {
    const { ops } = statusOps([entry({}), docsChild(), testsChild], twoChildren);
    const report = await ops.statusOf(ROOT, ["tests"]);
    expect(report?.children.map((c) => c.name)).toEqual(["tests"]);
    expect(report?.routingChanged).toBe(true);
  });

  it("main scopes to the parent row: no children, routing judged by main's stamp", async () => {
    const { ops } = statusOps([entry({ routingFingerprint: "stale-main" }), docsChild()], config);
    const report = await ops.statusOf(ROOT, "main");
    expect(report).toMatchObject({ children: [], orphans: [], routingChanged: true });
  });

  it("an unknown name throws UnknownSubCollectionError listing main + declared names", async () => {
    const { ops } = statusOps([entry({}), docsChild()], config);
    await expect(ops.statusOf(ROOT, ["docs", "nope"])).rejects.toMatchObject({
      code: "INPUT_UNKNOWN_SUB_COLLECTION",
      message: expect.stringContaining("Declared: main, docs"),
    });
  });
});

describe("get_index_status — collection param (a9b3.5)", () => {
  function capture(status: Record<string, unknown>) {
    const captured = new Map<string, ToolHandler>();
    const register = vi.fn((_s: unknown, name: string, _c: unknown, handler: ToolHandler) => {
      captured.set(name, handler);
    });
    const getIndexStatus = vi.fn().mockResolvedValue(status);
    const app = { getIndexStatus, checkIndexDrift: vi.fn().mockResolvedValue(null) } as unknown as App;
    registerStatusTools({} as Parameters<typeof registerStatusTools>[0], { app, register: register as never });
    return { handler: captured.get("get_index_status")!, getIndexStatus };
  }

  it("passes a name or list to app.getIndexStatus as the collection scope", async () => {
    const { handler, getIndexStatus } = capture(indexed);
    await handler({ path: ROOT, collection: ["docs", "main"] }, {});
    expect(getIndexStatus).toHaveBeenCalledWith(ROOT, { collection: ["docs", "main"] });
  });

  it("calls getIndexStatus without a scope argument when collection is omitted (pin)", async () => {
    const { handler, getIndexStatus } = capture(indexed);
    await handler({ path: ROOT }, {});
    expect(getIndexStatus).toHaveBeenCalledWith(ROOT);
  });
});

describe("get_index_status — sub-collections block (fl2q.2.9)", () => {
  it("prints one line per child, the orphan lines and the routing-changed line", async () => {
    const subCollections: ProjectCollectionsStatus = {
      alias: "proj",
      children: [
        { name: "docs", filesCount: 12, indexedAt: "2026-12-16T10:00:00.000Z", routingChanged: false },
        { name: "tests", filesCount: 40, indexedAt: "2026-12-15T10:00:00.000Z", routingChanged: true },
      ],
      orphans: ["old"],
      routingChanged: true,
    };
    const out = await statusTool({ ...indexed, subCollections })({ path: ROOT }, {});
    const { text } = out.content[0];
    expect(text).toContain(
      [
        "## Collections",
        "docs · 12 files · indexed 2026-12-16T10:00:00.000Z",
        "tests · 40 files · indexed 2026-12-15T10:00:00.000Z · routing changed",
        "orphan collection old — Run: tea-rags collections remove proj old",
        "routing changed since last index — Run: tea-rags index-codebase --project proj",
      ].join("\n"),
    );
    expect(text).not.toContain('"subCollections"');
  });

  it("a project without children prints no collections block (pin)", async () => {
    const out = await statusTool(indexed)({ path: ROOT }, {});
    expect(out.content[0].text).not.toContain("## Collections");
    expect(out.content[0].text).not.toContain("routing changed");
  });
});

describe("ProjectCollectionsStatusOps#subCollectionTargetOf (k40h7)", () => {
  const docsConfig: CollectionsConfig = {
    collections: [{ ...config.collections[0], env: { EMBEDDING_MODEL: "docs-model" } }],
    main: config.main,
  };

  function targetOps(entries: CollectionEntry[], collections: CollectionsConfig = docsConfig) {
    const lookup = {
      findByName: (name: string) => entries.find((e) => e.name === name) ?? null,
      findByPath: (path: string) => entries.find((e) => e.path === path && !e.parent) ?? null,
      list: () => entries,
      get: (collectionName: string) => entries.find((e) => e.collectionName === collectionName) ?? null,
    };
    return new ProjectCollectionsStatusOps({
      registry: { ...lookup, childrenOf: (parent) => entries.filter((e) => e.parent === parent) },
      registryLookup: lookup,
      readCollections: () => collections,
      admissionDigest: vi.fn(async () => DIGEST),
    });
  }

  it("without a registry lookup no selector names a sub-collection", () => {
    const ops = new ProjectCollectionsStatusOps({
      registry: { findByPath: () => entry({}), childrenOf: () => [docsChild()] },
      readCollections: () => docsConfig,
      admissionDigest: vi.fn(async () => DIGEST),
    });
    expect(ops.subCollectionTargetOf(ROOT, "docs")).toBeUndefined();
  });

  it("a declared child resolves to its own collection with the env binding its index runs under", () => {
    const parent = entry({});
    const child = docsChild();
    const target = targetOps([parent, child]).subCollectionTargetOf(ROOT, "docs");
    expect(target).toEqual({
      collectionName: `${PARENT}__docs`,
      binding: { entry: child, parent, declarationEnv: { EMBEDDING_MODEL: "docs-model" } },
    });
  });

  it("main resolves to no target — the project's own status is read as before", () => {
    expect(targetOps([entry({}), docsChild()]).subCollectionTargetOf(ROOT, "main")).toBeUndefined();
  });

  it("an undeclared name throws UnknownSubCollectionError", () => {
    expect(() => targetOps([entry({}), docsChild()]).subCollectionTargetOf(ROOT, "nope")).toThrow(
      expect.objectContaining({ code: "INPUT_UNKNOWN_SUB_COLLECTION" }),
    );
  });
});

describe("get_index_status — a named sub-collection's own status (k40h7)", () => {
  it("prints the child's collection, counts and model, with no catalog block", async () => {
    const childStatus = {
      status: "indexed",
      isIndexed: true,
      collectionName: `${PARENT}__docs`,
      chunksCount: 300,
      filesCount: 20,
      embeddingModel: "nomic-ai/CodeRankEmbed",
    };
    const out = await statusTool(childStatus)({ path: ROOT, collection: "docs" }, {});
    const { text } = out.content[0];
    expect(text).toContain(`"collectionName": "${PARENT}__docs"`);
    expect(text).toContain('"chunksCount": 300');
    expect(text).toContain('"embeddingModel": "nomic-ai/CodeRankEmbed"');
    expect(text).not.toContain("## Collections");
  });
});
