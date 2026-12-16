/**
 * Registry child entries (sub-collections, bd tea-rags-mcp-fl2q.2.3). A child
 * shares its parent's `path`, so every path-based lookup must skip it — the
 * parent is the unit a path addresses.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fixtureCollectionAlias } from "../../../__helpers__/collection-identity.js";
import { CodegraphDbFiles } from "../../../../../src/core/adapters/duckdb/codegraph-db-files.js";
import { ProjectRegistryOps } from "../../../../../src/core/api/internal/ops/project-registry-ops.js";
import type { RecordEntryInput } from "../../../../../src/core/contracts/types/registry.js";
import {
  entriesSharingRepo,
  pickRegistryEntry,
} from "../../../../../src/core/domains/maintenance/registry/env-resolution.js";
import { CollectionRegistry, isChildEntry } from "../../../../../src/core/domains/maintenance/registry/index.js";
import {
  childCollectionName,
  versionedPhysicalCollectionName,
} from "../../../../../src/core/primitives/ids/collection-identity.js";

const ROOT = "/repo/root";
const PARENT = "code_ab12cd34";

function topLevel(collectionName: string, path: string, overrides: Partial<RecordEntryInput> = {}): RecordEntryInput {
  return {
    collectionName,
    path,
    embeddingModel: "jina",
    embeddingDimensions: 768,
    qdrantUrl: "http://127.0.0.1:6333",
    indexedAt: "2026-12-16T00:00:00Z",
    teaRagsVersion: "1.52.0",
    chunksCount: 10,
    ...overrides,
  };
}

function child(childName: string, overrides: Partial<RecordEntryInput> = {}): RecordEntryInput {
  return topLevel(`${PARENT}__${childName}`, ROOT, {
    parent: PARENT,
    childName,
    scope: { include: [`${childName}/**`], exclude: [] },
    description: `${childName} collection`,
    collectionType: "docs",
    routingFingerprint: "fp-1",
    filesCount: 3,
    ...overrides,
  });
}

describe("CollectionRegistry child entries", () => {
  let dir: string;
  let reg: CollectionRegistry;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "reg-children-"));
    reg = new CollectionRegistry(dir);
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  describe("isChildEntry", () => {
    it("is true only for an entry naming a parent", () => {
      reg.record(topLevel(PARENT, ROOT));
      reg.record(child("docs"));
      expect(isChildEntry(reg.get(PARENT)!)).toBe(false);
      expect(isChildEntry(reg.get(`${PARENT}__docs`)!)).toBe(true);
    });
  });

  describe("findByPath", () => {
    it("returns the parent when the child was recorded after it", () => {
      reg.record(topLevel(PARENT, ROOT));
      reg.record(child("docs"));
      expect(reg.findByPath(ROOT)?.collectionName).toBe(PARENT);
    });

    it("returns the parent when the child was recorded BEFORE it", () => {
      reg.record(child("docs"));
      reg.record(topLevel(PARENT, ROOT));
      expect(reg.findByPath(ROOT)?.collectionName).toBe(PARENT);
    });

    it("returns the parent with two children recorded on both sides of it", () => {
      reg.record(child("docs"));
      reg.record(topLevel(PARENT, ROOT));
      reg.record(child("tests", { collectionType: "tests" }));
      expect(reg.findByPath(ROOT)?.collectionName).toBe(PARENT);
    });

    it("never returns a child whose parent was removed", () => {
      reg.record(topLevel(PARENT, ROOT));
      reg.record(child("docs"));
      reg.remove(PARENT);
      expect(reg.findByPath(ROOT)).toBeNull();
    });

    it("returns an unrelated top-level project at the same path, never a child that names another parent", () => {
      reg.record(child("docs"));
      reg.record(topLevel("code_unrelated", ROOT));
      expect(reg.findByPath(ROOT)?.collectionName).toBe("code_unrelated");
    });
  });

  describe("childrenOf / findChild", () => {
    it("lists a parent's children sorted by childName, nothing else", () => {
      reg.record(topLevel(PARENT, ROOT));
      reg.record(child("tests", { collectionType: "tests" }));
      reg.record(child("docs"));
      reg.record(topLevel("code_other", "/other"));
      reg.record(topLevel("code_other__docs", "/other", { parent: "code_other", childName: "docs" }));

      expect(reg.childrenOf(PARENT).map((e) => e.childName)).toEqual(["docs", "tests"]);
      expect(reg.childrenOf("code_other").map((e) => e.collectionName)).toEqual(["code_other__docs"]);
      expect(reg.childrenOf("code_missing")).toEqual([]);
    });

    it("finds one child by parent and childName", () => {
      reg.record(topLevel(PARENT, ROOT));
      reg.record(child("docs"));
      expect(reg.findChild(PARENT, "docs")?.collectionName).toBe(`${PARENT}__docs`);
      expect(reg.findChild(PARENT, "tests")).toBeUndefined();
      expect(reg.findChild("code_other", "docs")).toBeUndefined();
    });
  });

  describe("record() stickiness", () => {
    it("keeps the declared child fields when a re-record omits them", () => {
      reg.record(child("docs"));
      reg.record(topLevel(`${PARENT}__docs`, ROOT, { chunksCount: 99 }));

      const entry = reg.get(`${PARENT}__docs`)!;
      expect(entry.chunksCount).toBe(99);
      expect(entry.parent).toBe(PARENT);
      expect(entry.childName).toBe("docs");
      expect(entry.scope).toEqual({ include: ["docs/**"], exclude: [] });
      expect(entry.description).toBe("docs collection");
      expect(entry.collectionType).toBe("docs");
    });

    it("overwrites the run-stamped routingFingerprint and filesCount", () => {
      reg.record(child("docs"));
      reg.record(topLevel(`${PARENT}__docs`, ROOT, { routingFingerprint: "fp-2", filesCount: 7 }));

      const entry = reg.get(`${PARENT}__docs`)!;
      expect(entry.routingFingerprint).toBe("fp-2");
      expect(entry.filesCount).toBe(7);
    });

    it("replaces a declared field the caller passes", () => {
      reg.record(child("docs"));
      reg.record(child("docs", { description: "rewritten", scope: { include: ["doc/**"], exclude: ["doc/x"] } }));

      const entry = reg.get(`${PARENT}__docs`)!;
      expect(entry.description).toBe("rewritten");
      expect(entry.scope).toEqual({ include: ["doc/**"], exclude: ["doc/x"] });
    });

    it("never turns a top-level entry into a child on re-record", () => {
      reg.record(topLevel(PARENT, ROOT));
      reg.record(topLevel(PARENT, ROOT, { chunksCount: 1 }));
      expect(isChildEntry(reg.get(PARENT)!)).toBe(false);
    });
  });

  describe("remove / CAS", () => {
    it("removing a child leaves the parent", () => {
      reg.record(topLevel(PARENT, ROOT));
      reg.record(child("docs"));
      expect(reg.remove(`${PARENT}__docs`)).toBe(true);
      expect(reg.get(PARENT)?.collectionName).toBe(PARENT);
      expect(reg.childrenOf(PARENT)).toEqual([]);
      expect(new CollectionRegistry(dir).get(`${PARENT}__docs`)).toBeNull();
    });

    it("a second instance's flush keeps the child fields another instance wrote", () => {
      reg.record(topLevel(PARENT, ROOT));
      const other = new CollectionRegistry(dir);
      other.list();
      reg.record(child("docs"));
      other.setName(PARENT, "alpha");

      const reloaded = new CollectionRegistry(dir);
      expect(reloaded.get(PARENT)?.name).toBe("alpha");
      const entry = reloaded.findChild(PARENT, "docs")!;
      expect(entry.scope).toEqual({ include: ["docs/**"], exclude: [] });
      expect(entry.collectionType).toBe("docs");
      expect(entry.routingFingerprint).toBe("fp-1");
    });
  });

  describe("worktree lookups", () => {
    it("children never appear as worktree clones", () => {
      reg.record(topLevel(PARENT, ROOT));
      reg.record(child("docs"));
      expect(reg.listWorktrees()).toEqual([]);
      expect(reg.findWorktree("docs")).toBeNull();
    });
  });

  describe("pickRegistryEntry", () => {
    it("a foreign-repository borrow takes the newest parent, never a newer child", () => {
      reg.record(topLevel(PARENT, ROOT, { indexedAt: "2026-12-01T00:00:00Z" }));
      reg.record(child("docs", { indexedAt: "2026-12-15T00:00:00Z" }));
      expect(pickRegistryEntry(reg, { path: "/elsewhere" })?.collectionName).toBe(PARENT);
    });

    it("own-path lookup returns the parent", () => {
      reg.record(child("docs"));
      reg.record(topLevel(PARENT, ROOT));
      expect(pickRegistryEntry(reg, { path: ROOT })?.collectionName).toBe(PARENT);
    });
  });

  describe("entriesSharingRepo", () => {
    it("excludes children of a same-repository parent", () => {
      const repo = realpathSync(mkdtempSync(join(tmpdir(), "reg-children-repo-")));
      try {
        execFileSync("git", ["init", "-q"], { cwd: repo, stdio: "pipe" });
        reg.record(topLevel(PARENT, repo));
        reg.record(topLevel(`${PARENT}__docs`, repo, { parent: PARENT, childName: "docs" }));
        expect(entriesSharingRepo(reg.list(), repo).map((e) => e.collectionName)).toEqual([PARENT]);
      } finally {
        rmSync(repo, { recursive: true, force: true });
      }
    });
  });
});

describe("childCollectionName", () => {
  it("is the parent's alias + `__` + the declared name", () => {
    expect(childCollectionName(fixtureCollectionAlias(PARENT), "docs")).toBe("code_ab12cd34__docs");
  });

  it("versions like any collection", () => {
    const name = childCollectionName(fixtureCollectionAlias(PARENT), "docs");
    expect(versionedPhysicalCollectionName(name, 1)).toBe("code_ab12cd34__docs_v1");
  });
});

// The generation rules are `^<logical>(_v\d+)?$`; a child name is never a
// generation of its parent. Asserted through the public surfaces that apply
// them — nothing in them changes for sub-collections.
describe("generation rules do not treat a child as a parent generation", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "reg-children-gen-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("an unregistered child collection is not claimed by its registered parent", () => {
    const reg = new CollectionRegistry(dir);
    reg.record(topLevel(PARENT, dir));
    const ops = new ProjectRegistryOps({ registry: reg });
    expect(ops.unclaimedCollectionFor({ collection: `${PARENT}__docs` })).toBe(`${PARENT}__docs`);
    expect(ops.unclaimedCollectionFor({ collection: `${PARENT}__docs_v1` })).toBe(`${PARENT}__docs_v1`);
    expect(ops.unclaimedCollectionFor({ collection: `${PARENT}_v2` })).toBeNull();
  });

  it("the parent's codegraph generation listing never includes a child database", () => {
    const files = new CodegraphDbFiles(dir);
    const parentDb = files.pathFor(versionedPhysicalCollectionName(fixtureCollectionAlias(PARENT), 1));
    mkdirSync(dirname(parentDb), { recursive: true });
    for (const stem of [`${PARENT}_v1`, `${PARENT}__docs_v1`, `${PARENT}__docs`]) {
      writeFileSync(join(dirname(parentDb), `${stem}.duckdb`), "");
    }
    expect(files.listCollectionDbNames(PARENT)).toEqual([`${PARENT}_v1`]);
  });
});
