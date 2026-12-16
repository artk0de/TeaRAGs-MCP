import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  createGitWorkingTreeFixture,
  prebuildGitWorkingTreeFixture,
  type GitWorkingTreeFixture,
  type GitWorkingTreeSeedStep,
} from "../../../__helpers__/git-working-tree-fixture.js";
import type { WorkingTree } from "../../../../../src/core/contracts/types/working-tree.js";
import {
  createWorkingTreeDeltaReader,
  WorkingTreeOverlay,
} from "../../../../../src/core/domains/explore/working-tree/index.js";
import { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/index.js";

/**
 * bd tea-rags-mcp-a9b3 live validation 2026-12-17: a sub-collection's overlay
 * served every changed file of the project — `*` + documentation=only tagged a
 * changed spec and a website page as `agent-docs` (include: CLAUDE.md /
 * AGENTS.md). A collection's overlay serves only the changed files its route
 * admits: a child its own scope, a parent the remainder of its children.
 */
describe("WorkingTreeOverlay — collection route", { timeout: 60_000 }, () => {
  let fixture: GitWorkingTreeFixture;
  let registryDir: string;
  let registry: CollectionRegistry;
  let tree: string;

  const MAIN = "code_overlay_route";
  const CHILD = "code_overlay_route__agent-docs";
  const isAgentDoc = (path: string): boolean => path === "CLAUDE.md" || path.endsWith("/CLAUDE.md");

  const accepts = async (): Promise<(relativePath: string) => boolean> => () => true;

  const routes = (collectionName: string): ((relativePath: string) => boolean) | undefined => {
    if (collectionName === CHILD) return isAgentDoc;
    if (collectionName === MAIN) return (path) => !isAgentDoc(path);
    return undefined;
  };

  const workingTree = (collectionName: string): WorkingTree => ({
    root: tree,
    baseIndex: { collectionName, root: fixture.mainRoot },
  });

  const record = (collectionName: string, indexedCommit: string): void => {
    registry.record({
      collectionName,
      path: fixture.mainRoot,
      embeddingModel: "m",
      embeddingDimensions: 1,
      qdrantUrl: "u",
      indexedAt: "t",
      teaRagsVersion: "v",
      chunksCount: 0,
      git: { indexedBranch: "main", indexedCommit, indexedDirty: false },
    });
  };

  const SEED = [
    { commit: { "src/keep.ts": "export const keep = 1;\n", "CLAUDE.md": "# rules\n" }, message: "A" },
    { addWorktree: "feature" },
  ] satisfies readonly GitWorkingTreeSeedStep[];

  beforeAll(() => {
    prebuildGitWorkingTreeFixture(SEED);
  });

  beforeEach(() => {
    fixture = createGitWorkingTreeFixture(SEED);
    tree = fixture.seeded.worktrees.feature;
    registryDir = mkdtempSync(join(tmpdir(), "wto-route-registry-"));
    registry = new CollectionRegistry(registryDir);
    record(MAIN, fixture.seeded.commits[0]);
    record(CHILD, fixture.seeded.commits[0]);
    writeFileSync(join(tree, "src/keep.ts"), "export const keep = 2;\n");
    writeFileSync(join(tree, "CLAUDE.md"), "# rules, edited\n");
  });

  afterEach(() => {
    fixture.cleanup();
    rmSync(registryDir, { recursive: true, force: true });
  });

  it("serves a sub-collection only the changed files its scope admits", async () => {
    const overlay = new WorkingTreeOverlay({
      registry,
      deltaReader: createWorkingTreeDeltaReader(),
      createFileFilter: accepts,
      collectionRoute: routes,
    });

    const view = await overlay.view(workingTree(CHILD), "proj");

    expect([...view.touchedPaths]).toEqual(["CLAUDE.md"]);
    expect(view.marker.changedFiles).toBe(1);
  });

  it("serves the parent only the remainder of its sub-collections", async () => {
    const overlay = new WorkingTreeOverlay({
      registry,
      deltaReader: createWorkingTreeDeltaReader(),
      createFileFilter: accepts,
      collectionRoute: routes,
    });

    const view = await overlay.view(workingTree(MAIN), "proj");

    expect([...view.touchedPaths]).toEqual(["src/keep.ts"]);
  });

  /**
   * Live validation 2026-12-17, second round: the delta reader caches its read
   * per tree, so a federated search that viewed the parent first handed the
   * parent's delta to the sub-collection after it.
   */
  it("keeps a sub-collection's view routed after the parent viewed the same tree", async () => {
    const overlay = new WorkingTreeOverlay({
      registry,
      deltaReader: createWorkingTreeDeltaReader(),
      createFileFilter: accepts,
      collectionRoute: routes,
    });

    await overlay.view(workingTree(MAIN), "proj");
    const view = await overlay.view(workingTree(CHILD), "proj");

    expect([...view.touchedPaths]).toEqual(["CLAUDE.md"]);
    expect(view.marker.changedFiles).toBe(1);
  });

  it("serves every admitted changed file when no route is known", async () => {
    const overlay = new WorkingTreeOverlay({
      registry,
      deltaReader: createWorkingTreeDeltaReader(),
      createFileFilter: accepts,
    });

    const view = await overlay.view(workingTree(MAIN), "proj");

    expect([...view.touchedPaths].sort()).toEqual(["CLAUDE.md", "src/keep.ts"]);
  });
});
