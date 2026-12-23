/**
 * Ad-hoc project groups (bd tea-rags-mcp-xjw2c): the federated search tools take
 * `project` as a list of aliases or `path` as a list of working trees. A project
 * list federates like a group but fails fast on an unregistered alias; a path
 * list resolves each tree's index the way a single `path` does and carries that
 * tree on its own targets.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveSearchTargets } from "../../../../src/core/api/internal/search-target-resolver.js";
import { InvalidParameterError, ProjectNotRegisteredError } from "../../../../src/core/api/public/errors.js";
import type {
  CollectionEntry,
  ProjectGroupLookup,
  RegistryLookup,
} from "../../../../src/core/contracts/types/registry.js";

function entry(fields: Partial<CollectionEntry> & Pick<CollectionEntry, "collectionName" | "path">): CollectionEntry {
  return {
    name: null,
    embeddingModel: "m",
    embeddingDimensions: 8,
    qdrantUrl: "http://localhost:6333",
    indexedAt: "2026-12-17T00:00:00.000Z",
    teaRagsVersion: "1.53.0",
    chunksCount: 1,
    ...fields,
  };
}

function fakeRegistry(entries: CollectionEntry[]): RegistryLookup {
  return {
    findByName: (name) => entries.find((e) => e.name === name) ?? null,
    findByPath: (path) => entries.find((e) => e.path === path && e.parent === undefined) ?? null,
    list: () => entries,
    get: (collectionName) => entries.find((e) => e.collectionName === collectionName) ?? null,
  };
}

const NO_GROUPS: ProjectGroupLookup = { groupMembers: () => null, groupNames: () => [] };

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

describe("resolveSearchTargets — project and path lists (ad-hoc group)", () => {
  let alphaRoot: string;
  let betaRoot: string;
  let registry: RegistryLookup;

  beforeEach(() => {
    alphaRoot = realpathSync(mkdtempSync(join(tmpdir(), "rctl-alpha-")));
    betaRoot = realpathSync(mkdtempSync(join(tmpdir(), "rctl-beta-")));
    registry = fakeRegistry([
      entry({ collectionName: "alpha", name: "alpha", path: alphaRoot }),
      entry({
        collectionName: "alpha__docs",
        name: "alpha__docs",
        path: alphaRoot,
        parent: "alpha",
        childName: "docs",
        collectionType: "docs",
      }),
      entry({ collectionName: "beta", name: "beta", path: betaRoot }),
    ]);
  });

  afterEach(() => {
    rmSync(alphaRoot, { recursive: true, force: true });
    rmSync(betaRoot, { recursive: true, force: true });
  });

  describe("project list", () => {
    it("without collection → each project's main, not explicit, each read at its registered root", () => {
      const resolution = resolveSearchTargets(registry, NO_GROUPS, { project: ["alpha", "beta"] });
      expect(resolution).toEqual({
        kind: "federated",
        degraded: [],
        targets: [
          {
            project: "alpha",
            collection: "main",
            collectionName: "alpha",
            path: alphaRoot,
            type: "code",
            explicit: false,
          },
          {
            project: "beta",
            collection: "main",
            collectionName: "beta",
            path: betaRoot,
            type: "code",
            explicit: false,
          },
        ],
      });
    });

    it("+ * → main and every child of each project", () => {
      const resolution = resolveSearchTargets(registry, NO_GROUPS, { project: ["alpha", "beta"], collection: "*" });
      if (resolution.kind !== "federated") throw new Error("expected federated");
      expect(resolution.targets.map((t) => t.collectionName)).toEqual(["alpha", "alpha__docs", "beta"]);
    });

    it("+ a name → only the projects declaring it; the others are skipped silently", () => {
      const resolution = resolveSearchTargets(registry, NO_GROUPS, {
        project: ["alpha", "beta"],
        collection: ["docs"],
      });
      expect(resolution).toEqual({
        kind: "federated",
        degraded: [],
        targets: [
          {
            project: "alpha",
            collection: "docs",
            collectionName: "alpha__docs",
            path: alphaRoot,
            type: "docs",
            explicit: true,
          },
        ],
      });
    });

    it("an unregistered alias → ProjectNotRegisteredError naming the registered aliases (fail fast, not degraded)", () => {
      expect(() => resolveSearchTargets(registry, NO_GROUPS, { project: ["alpha", "ghost"] })).toThrow(
        ProjectNotRegisteredError,
      );
      expect(() => resolveSearchTargets(registry, NO_GROUPS, { project: ["alpha", "ghost"] })).toThrow(/alpha/);
    });

    it("a repeated alias collapses to one target", () => {
      const resolution = resolveSearchTargets(registry, NO_GROUPS, { project: ["alpha", "alpha", "beta"] });
      if (resolution.kind !== "federated") throw new Error("expected federated");
      expect(resolution.targets.map((t) => t.collectionName)).toEqual(["alpha", "beta"]);
    });

    it("a list of one behaves exactly like the scalar", () => {
      expect(resolveSearchTargets(registry, NO_GROUPS, { project: ["alpha"] })).toEqual(
        resolveSearchTargets(registry, NO_GROUPS, { project: "alpha" }),
      );
      expect(resolveSearchTargets(registry, NO_GROUPS, { project: ["alpha"], collection: "*" })).toEqual(
        resolveSearchTargets(registry, NO_GROUPS, { project: "alpha", collection: "*" }),
      );
    });

    it("an empty list → InvalidParameterError", () => {
      expect(() => resolveSearchTargets(registry, NO_GROUPS, { project: [] })).toThrow(InvalidParameterError);
    });
  });

  describe("path list", () => {
    it("each path resolves its project; each target carries its own tree", () => {
      const resolution = resolveSearchTargets(registry, NO_GROUPS, { path: [alphaRoot, betaRoot] });
      expect(resolution).toEqual({
        kind: "federated",
        degraded: [],
        targets: [
          {
            project: "alpha",
            collection: "main",
            collectionName: "alpha",
            path: alphaRoot,
            type: "code",
            explicit: false,
            workingTreePath: alphaRoot,
          },
          {
            project: "beta",
            collection: "main",
            collectionName: "beta",
            path: betaRoot,
            type: "code",
            explicit: false,
            workingTreePath: betaRoot,
          },
        ],
      });
    });

    it("+ * → every target of a path carries that path's tree", () => {
      const resolution = resolveSearchTargets(registry, NO_GROUPS, { path: [alphaRoot, betaRoot], collection: "*" });
      if (resolution.kind !== "federated") throw new Error("expected federated");
      expect(resolution.targets.map((t) => [t.collectionName, t.workingTreePath])).toEqual([
        ["alpha", alphaRoot],
        ["alpha__docs", alphaRoot],
        ["beta", betaRoot],
      ]);
    });

    it("a path no registered project claims → InvalidParameterError naming that path", () => {
      const stray = realpathSync(mkdtempSync(join(tmpdir(), "rctl-stray-")));
      try {
        expect(() => resolveSearchTargets(registry, NO_GROUPS, { path: [alphaRoot, stray] })).toThrow(
          InvalidParameterError,
        );
        expect(() => resolveSearchTargets(registry, NO_GROUPS, { path: [alphaRoot, stray] })).toThrow(stray);
      } finally {
        rmSync(stray, { recursive: true, force: true });
      }
    });

    it("the same tree twice collapses to one target", () => {
      const resolution = resolveSearchTargets(registry, NO_GROUPS, { path: [alphaRoot, `${alphaRoot}/`, betaRoot] });
      if (resolution.kind !== "federated") throw new Error("expected federated");
      expect(resolution.targets.map((t) => t.collectionName)).toEqual(["alpha", "beta"]);
    });

    it("a list of one behaves exactly like the scalar", () => {
      expect(resolveSearchTargets(registry, NO_GROUPS, { path: [alphaRoot] })).toEqual(
        resolveSearchTargets(registry, NO_GROUPS, { path: alphaRoot }),
      );
      expect(resolveSearchTargets(registry, NO_GROUPS, { path: [alphaRoot], collection: "*" })).toEqual(
        resolveSearchTargets(registry, NO_GROUPS, { path: alphaRoot, collection: "*" }),
      );
    });

    it("an unregistered linked worktree resolves to its repository's registered entry, read at the worktree", () => {
      const repo = realpathSync(mkdtempSync(join(tmpdir(), "rctl-repo-")));
      const linked = join(realpathSync(tmpdir()), `rctl-linked-${process.pid}-${Date.now()}`);
      try {
        git(repo, ["init", "-q", "-b", "main"]);
        mkdirSync(join(repo, "src"));
        writeFileSync(join(repo, "src", "a.ts"), "export const a = 1;\n");
        git(repo, ["add", "."]);
        git(repo, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"]);
        git(repo, ["worktree", "add", "-q", "-b", "side", linked]);
        const withRepo = fakeRegistry([
          entry({ collectionName: "repo", name: "repo", path: repo }),
          entry({ collectionName: "beta", name: "beta", path: betaRoot }),
        ]);

        const resolution = resolveSearchTargets(withRepo, NO_GROUPS, { path: [linked, betaRoot] });
        if (resolution.kind !== "federated") throw new Error("expected federated");
        expect(resolution.targets.map((t) => [t.project, t.collectionName, t.workingTreePath])).toEqual([
          ["repo", "repo", linked],
          ["beta", "beta", betaRoot],
        ]);
      } finally {
        rmSync(linked, { recursive: true, force: true });
        rmSync(repo, { recursive: true, force: true });
      }
    });
  });

  describe("exclusions", () => {
    it("a project list with a path (list or not) → InvalidParameterError", () => {
      expect(() =>
        resolveSearchTargets(registry, NO_GROUPS, { project: ["alpha", "beta"], path: [alphaRoot] }),
      ).toThrow(InvalidParameterError);
      expect(() =>
        resolveSearchTargets(registry, NO_GROUPS, { project: ["alpha", "beta"], path: [alphaRoot, betaRoot] }),
      ).toThrow(InvalidParameterError);
      expect(() => resolveSearchTargets(registry, NO_GROUPS, { project: ["alpha", "beta"], path: alphaRoot })).toThrow(
        InvalidParameterError,
      );
    });

    it("a path list with one project → that project's index, each path its own tree (single addressing, per tree)", () => {
      const checkout = realpathSync(mkdtempSync(join(tmpdir(), "rctl-checkout-")));
      try {
        const resolution = resolveSearchTargets(registry, NO_GROUPS, {
          project: "alpha",
          path: [alphaRoot, checkout],
          collection: "*",
        });
        if (resolution.kind !== "federated") throw new Error("expected federated");
        expect(resolution.targets.map((t) => [t.project, t.collectionName, t.workingTreePath])).toEqual([
          ["alpha", "alpha", alphaRoot],
          ["alpha", "alpha__docs", alphaRoot],
          ["alpha", "alpha", checkout],
          ["alpha", "alpha__docs", checkout],
        ]);
      } finally {
        rmSync(checkout, { recursive: true, force: true });
      }
    });

    it("a path list with an unregistered project → ProjectNotRegisteredError", () => {
      expect(() =>
        resolveSearchTargets(registry, NO_GROUPS, { project: "ghost", path: [alphaRoot, betaRoot] }),
      ).toThrow(ProjectNotRegisteredError);
    });

    it("a list with group → InvalidParameterError", () => {
      const groups: ProjectGroupLookup = { groupMembers: () => ["alpha"], groupNames: () => ["g"] };
      expect(() => resolveSearchTargets(registry, groups, { group: "g", project: ["alpha", "beta"] })).toThrow(
        InvalidParameterError,
      );
      expect(() => resolveSearchTargets(registry, groups, { group: "g", path: [alphaRoot, betaRoot] })).toThrow(
        InvalidParameterError,
      );
    });
  });
});
