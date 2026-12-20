import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createGitWorkingTreeFixture,
  prebuildGitWorkingTreeFixture,
  type GitWorkingTreeFixture,
  type GitWorkingTreeSeedStep,
} from "../../../__helpers__/git-working-tree-fixture.js";
import type { WorkingTree } from "../../../../../src/core/contracts/types/working-tree.js";
import {
  createWorkingTreeDeltaReader,
  WorkingTreeMeasurements,
  WorkingTreeOverlay,
  type WorkingTreeDeltaReader,
} from "../../../../../src/core/domains/explore/working-tree/index.js";
import { CollectionRegistry } from "../../../../../src/core/domains/maintenance/registry/index.js";

/**
 * One request's views of a project FAMILY (bd tea-rags-mcp-zfchm): main and
 * its sub-collections are indexed from one tree, so a federated find_symbol
 * reads that tree's delta (`git status` + the change list) once, and each
 * collection's route narrows the shared read afterwards. Measured live, the
 * per-collection reads were the bulk of a 4-child contains fan-out.
 */
describe("WorkingTreeOverlay — one delta read per family request", { timeout: 60_000 }, () => {
  let fixture: GitWorkingTreeFixture;
  let registryDir: string;
  let registry: CollectionRegistry;
  let tree: string;

  const MAIN = "code_family";
  const DOCS = "code_family__docs";

  const admitsAll = async (): Promise<(relativePath: string) => boolean> => () => true;
  /** The docs child owns markdown; main keeps everything else. */
  const collectionRoute = (collectionName: string) =>
    collectionName === DOCS
      ? (relativePath: string) => relativePath.endsWith(".md")
      : (relativePath: string) => !relativePath.endsWith(".md");

  const countingReader = (): { reader: WorkingTreeDeltaReader; read: ReturnType<typeof vi.fn> } => {
    const inner = createWorkingTreeDeltaReader();
    const read = vi.fn(inner.read);
    return { reader: { read }, read };
  };

  const overlayWith = (deltaReader: WorkingTreeDeltaReader): WorkingTreeOverlay =>
    new WorkingTreeOverlay({ registry, deltaReader, createFileFilter: admitsAll, collectionRoute });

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
    { commit: { "src/keep.ts": "export const keep = 1;\n", "docs/guide.md": "# Guide\n" }, message: "A" },
    { addWorktree: "feature" },
  ] satisfies readonly GitWorkingTreeSeedStep[];

  beforeAll(() => {
    prebuildGitWorkingTreeFixture(SEED);
  });

  beforeEach(() => {
    fixture = createGitWorkingTreeFixture(SEED);
    tree = fixture.seeded.worktrees.feature;
    registryDir = mkdtempSync(join(tmpdir(), "wto-family-registry-"));
    registry = new CollectionRegistry(registryDir);
    record(MAIN, fixture.seeded.commits[0]);
    record(DOCS, fixture.seeded.commits[0]);
    writeFileSync(join(tree, "src/keep.ts"), "export const keep = 2;\n");
    writeFileSync(join(tree, "docs/guide.md"), "# Guide, edited\n");
  });

  afterEach(() => {
    fixture.cleanup();
    rmSync(registryDir, { recursive: true, force: true });
  });

  it("reads the tree's delta once for the views of every collection of one request", async () => {
    const { reader, read } = countingReader();
    const overlay = overlayWith(reader);
    const measurements = new WorkingTreeMeasurements();

    const [main, docs] = await Promise.all([
      overlay.view(workingTree(MAIN), "family", measurements),
      overlay.view(workingTree(DOCS), "family", measurements),
    ]);

    expect(read).toHaveBeenCalledTimes(1);
    // Each collection's route narrows the shared read: main keeps the code, docs the markdown.
    expect([...main.touchedPaths]).toEqual(["src/keep.ts"]);
    expect([...docs.touchedPaths]).toEqual(["docs/guide.md"]);
    expect(main.marker.changedFiles).toBe(1);
    expect(docs.marker.changedFiles).toBe(1);
  });

  it("reads again for another request", async () => {
    const { reader, read } = countingReader();
    const overlay = overlayWith(reader);

    await overlay.view(workingTree(MAIN), "family", new WorkingTreeMeasurements());
    await overlay.view(workingTree(DOCS), "family", new WorkingTreeMeasurements());

    expect(read).toHaveBeenCalledTimes(2);
  });

  it("reads once per indexed commit: a collection indexed at another commit measures its own delta", async () => {
    const { reader, read } = countingReader();
    const overlay = overlayWith(reader);
    const measurements = new WorkingTreeMeasurements();
    record(DOCS, "0000000000000000000000000000000000000000");

    await Promise.all([
      overlay.view(workingTree(MAIN), "family", measurements),
      overlay.view(workingTree(DOCS), "family", measurements),
    ]);

    expect(read).toHaveBeenCalledTimes(2);
  });
});
