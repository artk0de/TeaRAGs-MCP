/**
 * Project groups are ONE registry-level section — group name → member project
 * aliases (bd tea-rags-mcp-a9b3, spec 2026-12-15 §8). Written per group under
 * the cross-process CAS, like the embedding throughput optima: a flush of an
 * unrelated entry and a concurrent writer's flush lose no group.
 */

import fs, { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ProjectGroupLookup,
  RecordEntryInput,
  RegistryFileV1,
} from "../../../../../src/core/contracts/types/registry.js";
import { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/collection-registry.js";
import { saveRegistryFile } from "../../../../../src/core/domains/maintenance/registry/registry-file.js";

function recordInput(collectionName: string): RecordEntryInput {
  return {
    collectionName,
    path: `/repo/${collectionName}`,
    embeddingModel: "m",
    embeddingDimensions: 384,
    qdrantUrl: "http://q",
    indexedAt: "2026-12-01T00:00:00.000Z",
    teaRagsVersion: "1.0.0",
    chunksCount: 10,
  };
}

function readDisk(dir: string): RegistryFileV1 {
  return JSON.parse(readFileSync(join(dir, "registry.json"), "utf-8")) as RegistryFileV1;
}

describe("CollectionRegistry — project groups (a9b3)", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "creg-groups-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("implements ProjectGroupLookup: an unknown group reads null, no groups list empty", () => {
    const lookup: ProjectGroupLookup = new CollectionRegistry(dir);
    expect(lookup.groupMembers("stack")).toBeNull();
    expect(lookup.groupNames()).toEqual([]);
  });

  it("setGroup persists the section at the registry top level and another instance reads it", () => {
    new CollectionRegistry(dir).setGroup("stack", ["web", "api"]);

    expect(readDisk(dir).groups).toEqual({ stack: ["web", "api"] });
    const reader = new CollectionRegistry(dir);
    expect(reader.groupMembers("stack")).toEqual(["web", "api"]);
    expect(reader.groupNames()).toEqual(["stack"]);
  });

  it("re-setting a group overwrites its members", () => {
    const r = new CollectionRegistry(dir);
    r.setGroup("stack", ["web", "api"]);
    r.setGroup("stack", ["docs"]);
    expect(r.groupMembers("stack")).toEqual(["docs"]);
    expect(readDisk(dir).groups).toEqual({ stack: ["docs"] });
  });

  it("removeGroup drops the group and reports whether it existed", () => {
    const r = new CollectionRegistry(dir);
    r.setGroup("stack", ["web"]);
    r.setGroup("docs", ["api"]);

    expect(r.removeGroup("stack")).toBe(true);
    expect(r.removeGroup("stack")).toBe(false);
    expect(r.groupMembers("stack")).toBeNull();
    expect(readDisk(dir).groups).toEqual({ docs: ["api"] });
  });

  it("removing the last group drops the section", () => {
    const r = new CollectionRegistry(dir);
    r.setGroup("stack", ["web"]);
    r.removeGroup("stack");
    expect(readDisk(dir).groups).toBeUndefined();
  });

  it("groupNames are sorted", () => {
    const r = new CollectionRegistry(dir);
    r.setGroup("zeta", ["a"]);
    r.setGroup("alpha", ["b"]);
    expect(r.groupNames()).toEqual(["alpha", "zeta"]);
  });

  it("survives a flush of an unrelated entry field (setName) by another instance", () => {
    const writer = new CollectionRegistry(dir);
    writer.record(recordInput("code_a"));
    const renamer = new CollectionRegistry(dir);
    renamer.get("code_a"); // load before the group write
    writer.setGroup("stack", ["web"]);

    renamer.setName("code_a", "proj-a");

    expect(readDisk(dir).groups).toEqual({ stack: ["web"] });
  });

  it("survives an entry record() and remove() on the same instance", () => {
    const r = new CollectionRegistry(dir);
    r.setGroup("stack", ["web"]);
    r.record(recordInput("code_a"));
    r.remove("code_a");
    expect(readDisk(dir).groups).toEqual({ stack: ["web"] });
  });

  it("a malformed groups section is dropped on read, not treated as corruption", () => {
    writeFileSync(join(dir, "registry.json"), JSON.stringify({ version: 1, collections: {}, groups: ["bad"] }));
    const r = new CollectionRegistry(dir);
    expect(r.groupNames()).toEqual([]);
    expect(r.list()).toEqual([]);
  });

  describe("concurrent writers (CAS, applied against the CURRENT disk section)", () => {
    it("two processes writing different groups both survive", () => {
      const a = new CollectionRegistry(dir);
      const b = new CollectionRegistry(dir);
      a.list();
      b.list(); // both caches loaded before either write

      a.setGroup("stack", ["web"]);
      b.setGroup("docs", ["api"]);

      expect(readDisk(dir).groups).toEqual({ stack: ["web"], docs: ["api"] });
      expect(b.groupNames()).toEqual(["docs", "stack"]);
    });

    it("a remove by one process keeps the group another process wrote meanwhile", () => {
      const a = new CollectionRegistry(dir);
      a.setGroup("stack", ["web"]);
      const b = new CollectionRegistry(dir);
      b.list();
      a.setGroup("docs", ["api"]);

      b.removeGroup("stack");

      expect(readDisk(dir).groups).toEqual({ docs: ["api"] });
    });

    it("loses no update when another process writes between the CAS read and the rename", () => {
      const r = new CollectionRegistry(dir);
      r.setGroup("docs", ["api"]);

      const realStat = fs.statSync.bind(fs);
      let calls = 0;
      const spy = vi.spyOn(fs, "statSync").mockImplementation(((p: string) => {
        calls++;
        if (calls === 2) {
          // The competing process lands its group mid-flush.
          const disk = readDisk(dir);
          saveRegistryFile(dir, { ...disk, groups: { ...disk.groups, other: ["x"] } });
        }
        return realStat(p);
      }) as typeof fs.statSync);
      try {
        r.setGroup("stack", ["web"]);
      } finally {
        spy.mockRestore();
      }

      expect(readDisk(dir).groups).toEqual({ docs: ["api"], other: ["x"], stack: ["web"] });
    });
  });
});
