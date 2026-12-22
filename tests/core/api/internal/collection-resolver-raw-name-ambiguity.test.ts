/**
 * A raw collection name never needs a family (spec §6, "Part 3 is additive"):
 * beside a path the working-tree chain cannot settle — a repository indexed
 * under several projects, an unindexed submodule — it passes through as it did
 * before the family owner (bd tea-rags-mcp-duzh1). Only a name that needs the
 * family (`main`, a registered child's name, a list or `*`) surfaces the error.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  createGitWorkingTreeFixture,
  prebuildGitWorkingTreeFixture,
  type GitWorkingTreeFixture,
} from "../../__helpers__/git-working-tree-fixture.js";
import { resolveCollection } from "../../../../src/core/api/internal/collection-resolver.js";
import { resolveSearchTargets } from "../../../../src/core/api/internal/search-target-resolver.js";
import { InvalidParameterError, SubmoduleNotIndexedError } from "../../../../src/core/api/public/errors.js";
import type { ProjectGroupLookup, RecordEntryInput } from "../../../../src/core/contracts/types/registry.js";
import { CollectionRegistry } from "../../../../src/core/domains/maintenance/registry/index.js";

const NO_GROUPS: ProjectGroupLookup = { groupMembers: () => null, groupNames: () => [] };

describe("a raw collection name beside an unsettled path (duzh1)", { timeout: 60_000 }, () => {
  let fixture: GitWorkingTreeFixture;
  let registryDir: string;
  let registry: CollectionRegistry;

  beforeAll(() => {
    prebuildGitWorkingTreeFixture();
  });

  beforeEach(() => {
    fixture = createGitWorkingTreeFixture();
    registryDir = mkdtempSync(join(tmpdir(), "raw-name-registry-"));
    registry = new CollectionRegistry(registryDir);
  });

  afterEach(() => {
    fixture.cleanup();
    rmSync(registryDir, { recursive: true, force: true });
  });

  function record(collectionName: string, path: string, child?: { parent: string; childName: string }): void {
    const entry: RecordEntryInput = {
      collectionName,
      path,
      embeddingModel: "m",
      embeddingDimensions: 1,
      qdrantUrl: "u",
      indexedAt: "t",
      teaRagsVersion: "v",
      chunksCount: 0,
      ...(child ?? {}),
    };
    registry.record(entry);
  }

  describe("a repository indexed under several projects", () => {
    let tree: string;

    beforeEach(() => {
      fixture.commit(fixture.mainRoot, { "a/x.ts": "export const x = 1;\n", "b/y.ts": "export const y = 1;\n" });
      record("code_a", join(fixture.mainRoot, "a"));
      record("code_a__docs", join(fixture.mainRoot, "a"), { parent: "code_a", childName: "docs" });
      record("code_b", join(fixture.mainRoot, "b"));
      tree = fixture.addWorktree("t");
    });

    it("resolveCollection passes a raw name through", () => {
      expect(resolveCollection(registry, { collection: "code_raw", path: tree })).toEqual({
        collectionName: "code_raw",
        path: tree,
      });
    });

    it("a raw name alone in a search stays a single-collection read", () => {
      expect(
        resolveSearchTargets(registry, NO_GROUPS, { collection: "code_raw", path: tree }, () => undefined),
      ).toEqual({ kind: "single", input: { project: undefined, path: tree, collection: "code_raw" } });
    });

    it("a name that needs the family surfaces the ambiguity", () => {
      expect(() => resolveCollection(registry, { collection: "docs", path: tree })).toThrow(InvalidParameterError);
      expect(() => resolveCollection(registry, { collection: "main", path: tree })).toThrow(/several projects/);
      expect(() => resolveSearchTargets(registry, NO_GROUPS, { collection: "*", path: tree })).toThrow(
        /several projects/,
      );
    });
  });

  describe("an unindexed submodule of an indexed superproject", () => {
    let submodule: string;

    beforeEach(() => {
      const upstream = join(fixture.mainRoot, "..", "upstream");
      mkdirSync(upstream);
      fixture.git(upstream, "init", "-q", "-b", "main");
      fixture.commit(upstream, { "lib.ts": "export const lib = 1;\n" });
      fixture.git(fixture.mainRoot, "-c", "protocol.file.allow=always", "submodule", "add", "-q", upstream, "subm");
      fixture.git(fixture.mainRoot, "commit", "-q", "-m", "add submodule");
      submodule = join(fixture.mainRoot, "subm");
      record("code_main", fixture.mainRoot);
      record("code_main__docs", fixture.mainRoot, { parent: "code_main", childName: "docs" });
    });

    it("resolveCollection passes a raw name through", () => {
      expect(resolveCollection(registry, { collection: "code_raw", path: submodule }).collectionName).toBe("code_raw");
    });

    it("a child's name surfaces the submodule refusal", () => {
      expect(() => resolveCollection(registry, { collection: "docs", path: submodule })).toThrow(
        SubmoduleNotIndexedError,
      );
    });
  });
});
