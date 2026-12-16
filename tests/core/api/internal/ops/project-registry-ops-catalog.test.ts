import { describe, expect, it, vi } from "vitest";

import { ProjectRegistryOps } from "../../../../../src/core/api/internal/ops/project-registry-ops.js";
import { InvalidParameterError } from "../../../../../src/core/api/public/errors.js";
import type { CollectionEntry } from "../../../../../src/core/api/public/index.js";
import type { Distributions } from "../../../../../src/core/contracts/types/trajectory.js";
import type { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/collection-registry.js";

const PARENT = "code_cat00001";

function entry(fields: Partial<CollectionEntry>): CollectionEntry {
  return {
    collectionName: PARENT,
    path: "/repo",
    name: "proj",
    embeddingModel: "m1",
    embeddingDimensions: 384,
    qdrantUrl: "http://q",
    indexedAt: "2026-12-16T10:00:00.000Z",
    teaRagsVersion: "1.0.0",
    chunksCount: 100,
    filesCount: 50,
    ...fields,
  };
}

function child(name: string, fields: Partial<CollectionEntry> = {}): CollectionEntry {
  return entry({
    collectionName: `${PARENT}__${name}`,
    name: null,
    parent: PARENT,
    childName: name,
    description: `${name} collection`,
    collectionType: "docs",
    scope: { include: [`${name}/**`], exclude: [] },
    ...fields,
  });
}

function fakeRegistry(entries: CollectionEntry[]): CollectionRegistry {
  return {
    list: () => entries,
    childrenOf: (parent: string) =>
      entries.filter((e) => e.parent === parent).sort((a, b) => ((a.childName ?? "") < (b.childName ?? "") ? -1 : 1)),
    findChild: (parent: string, name: string) => entries.find((e) => e.parent === parent && e.childName === name),
  } as unknown as CollectionRegistry;
}

function ops(entries: CollectionEntry[], readDistributions = vi.fn(() => null as Distributions | null)) {
  return new ProjectRegistryOps({ registry: fakeRegistry(entries), readDistributions });
}

const MORE_TAIL = /\+(\d+) more — list_projects\(project, collection: "<name>"\)$/;

describe("ProjectRegistryOps#listing — collection catalog (fl2q.2.9)", () => {
  it("a project without children answers exactly as before: no collections block", async () => {
    const parent = entry({});
    const out = await ops([parent]).listing({ project: "proj" });
    expect(out).toEqual({ projects: [parent] });
  });

  it("lists main and every child, sorted by files desc with ties by name", async () => {
    const out = await ops([
      entry({ filesCount: 10, collectionType: "code" }),
      child("docs", { filesCount: 30 }),
      child("beta", { filesCount: 10 }),
      child("alpha", { filesCount: 10 }),
    ]).listing({ project: "proj" });
    const names = (out.collections ?? "").split("\n").map((line) => line.split(" ")[0]);
    expect(names).toEqual(["docs", "alpha", "beta", "main"]);
  });

  it("renders a row with type, description, files, chunks, model and freshness; main gets the default description", async () => {
    const out = await ops([
      entry({ filesCount: 5, chunksCount: 9 }),
      child("docs", { filesCount: 7, chunksCount: 21 }),
    ]).listing({ project: "proj" });
    const lines = (out.collections ?? "").split("\n");
    expect(lines[0]).toBe(
      "docs [docs] — docs collection · 7 files · 21 chunks · m1 · indexed 2026-12-16T10:00:00.000Z",
    );
    expect(lines[1]).toBe(
      "main [code] — everything not in a sub-collection · 5 files · 9 chunks · m1 · indexed 2026-12-16T10:00:00.000Z",
    );
  });

  it("cuts descriptions at 100 characters with …", async () => {
    const out = await ops([entry({}), child("docs", { description: "x".repeat(150), filesCount: 99 })]).listing({
      project: "proj",
    });
    const first = (out.collections ?? "").split("\n")[0];
    expect(first).toContain(`— ${"x".repeat(99)}… ·`);
  });

  it("caps the block at 1,500 characters with the more-tail", async () => {
    const children = Array.from({ length: 40 }, (_, i) =>
      child(`c${String(i).padStart(2, "0")}`, { filesCount: 100 - i }),
    );
    const out = await ops([entry({ filesCount: 0 }), ...children]).listing({ project: "proj" });
    const block = out.collections ?? "";
    expect(block.length).toBeLessThanOrEqual(1500);
    const tail = MORE_TAIL.exec(block);
    expect(tail).not.toBeNull();
    const shown = block.split("\n").length - 1;
    expect(shown + Number(tail?.[1])).toBe(41);
  });

  it("a block of exactly 1,500 characters fits whole; one character more triggers the tail", async () => {
    const parent = entry({ filesCount: 0 });
    const names = Array.from({ length: 12 }, (_, i) => `c${String(i).padStart(2, "0")}`);
    const build = (pads: number[]) =>
      ops([parent, ...names.map((n, i) => child(n, { filesCount: 100 - i, description: "d".repeat(pads[i] ?? 0) }))]);
    const base = (await build([]).listing({ project: "proj" })).collections ?? "";
    let missing = 1500 - base.length;
    expect(missing).toBeGreaterThan(0);
    expect(missing).toBeLessThan(names.length * 100);
    const pads = names.map(() => {
      const take = Math.min(99, missing);
      missing -= take;
      return take;
    });
    const exact = (await build(pads).listing({ project: "proj" })).collections ?? "";
    expect(exact.length).toBe(1500);
    expect(exact).not.toMatch(MORE_TAIL);
    const overPads = [...pads];
    const slack = overPads.findIndex((p) => p < 99);
    overPads[slack] = (overPads[slack] ?? 0) + 1;
    const over = (await build(overPads).listing({ project: "proj" })).collections ?? "";
    expect(over).toMatch(MORE_TAIL);
    expect(over.length).toBeLessThanOrEqual(1500);
  });
});

describe("ProjectRegistryOps#listing — collection card (fl2q.2.9)", () => {
  const distributions = {
    totalFiles: 7,
    language: { markdown: 60, typescript: 20, yaml: 10, json: 5, toml: 3, ini: 2 },
    chunkType: {},
    documentation: { docs: 0, code: 0 },
    topAuthors: [],
    topBlameAuthors: [],
    othersCount: 0,
    topDirs: [{ dir: "docs", files: 7 }],
  } as Distributions;

  it("returns the child's full card: scope, top-5 language shares in % of chunks, topDirs, model, files, chunks, indexedAt", async () => {
    const readDistributions = vi.fn(() => distributions);
    const out = await ops(
      [
        entry({}),
        child("docs", { filesCount: 7, chunksCount: 21, scope: { include: ["docs/**"], exclude: ["docs/tmp/**"] } }),
      ],
      readDistributions,
    ).listing({ project: "proj", collection: "docs" });
    expect(readDistributions).toHaveBeenCalledWith(`${PARENT}__docs`);
    expect(out.collection).toEqual({
      name: "docs",
      collectionName: `${PARENT}__docs`,
      type: "docs",
      description: "docs collection",
      model: "m1",
      files: 7,
      chunks: 21,
      indexedAt: "2026-12-16T10:00:00.000Z",
      include: ["docs/**"],
      exclude: ["docs/tmp/**"],
      languages: [
        { language: "markdown", percent: 60 },
        { language: "typescript", percent: 20 },
        { language: "yaml", percent: 10 },
        { language: "json", percent: 5 },
        { language: "toml", percent: 3 },
      ],
      topDirs: [{ dir: "docs", files: 7 }],
    });
  });

  it('collection: "main" answers the parent card without scope', async () => {
    const out = await ops([entry({}), child("docs")]).listing({ project: "proj", collection: "main" });
    expect(out.collection?.name).toBe("main");
    expect(out.collection?.collectionName).toBe(PARENT);
    expect(out.collection?.include).toBeUndefined();
  });

  it("an unknown collection answers empty listing the registered names", async () => {
    const out = await ops([entry({}), child("docs"), child("tests")]).listing({ project: "proj", collection: "nope" });
    expect(out.collection).toBeUndefined();
    expect(out.empty?.reason).toBe("unknownCollection");
    expect(out.empty?.suggestions).toEqual(["main", "docs", "tests"]);
  });

  it("collection without project is rejected", async () => {
    await expect(ops([entry({})]).listing({ collection: "docs" })).rejects.toThrow(InvalidParameterError);
  });
});
