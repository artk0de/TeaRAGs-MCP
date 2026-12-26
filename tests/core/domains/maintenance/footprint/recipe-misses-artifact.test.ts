import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fixturePhysicalCollectionName } from "../../../__helpers__/collection-identity.js";
import { logicalNameOfStoreEntry } from "../../../../../src/bootstrap/footprint-census.js";
import { createCollectionFootprintPurger } from "../../../../../src/bootstrap/footprint-purge.js";
import { RecipeMissStore } from "../../../../../src/core/adapters/filesystem/recipe-miss-store.js";
import { RecipeMissesArtifact } from "../../../../../src/core/domains/maintenance/footprint/recipe-misses-artifact.js";

function resolved(logicalName: string) {
  return {
    logicalName,
    physicalName: fixturePhysicalCollectionName(`${logicalName}_v1`),
    path: "/p",
    embeddingModel: "j",
    embeddingDimensions: 768,
    qdrantUrl: "http://h",
    codegraphEnabled: true,
  };
}

describe("RecipeMissesArtifact", () => {
  let root: string;
  const fileFor = (logicalName: string): string => RecipeMissStore.pathFor(join(root, "snapshots"), logicalName);

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "recipe-misses-artifact-"));
    new RecipeMissStore(join(root, "snapshots")).record("code_src", {
      intent: "x",
      match: "none",
      recordedAt: "2026-12-24",
    });
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("is a logical artifact whose clone copies nothing", async () => {
    const artifact = new RecipeMissesArtifact(fileFor);

    await artifact.clone();

    expect([artifact.id, artifact.addressing]).toEqual(["recipe-misses", "logical"]);
    expect([existsSync(fileFor("code_src")), existsSync(fileFor("code_dst"))]).toEqual([true, false]);
  });

  it("remove deletes the target's file only, and is idempotent", async () => {
    const artifact = new RecipeMissesArtifact(fileFor);
    writeFileSync(fileFor("code_dst"), "");
    const ctx = { source: resolved("code_src"), target: resolved("code_dst") };

    await artifact.remove(ctx);
    await artifact.remove(ctx);

    expect([existsSync(fileFor("code_src")), existsSync(fileFor("code_dst"))]).toEqual([true, false]);
  });

  it("purging the collection deletes the file, wired as `projects unregister --purge` wires it", async () => {
    const purger = createCollectionFootprintPurger({
      qdrant: { listCollections: async () => [], aliases: { listAliases: async () => [] } } as never,
      registry: { listWorktrees: () => [] } as never,
      appDataDir: root,
    });

    const report = await purger.purge({ logicalName: "code_src" });

    expect(report.clearedStores).toContain("recipe-misses");
    expect(existsSync(fileFor("code_src"))).toBe(false);
  });

  it("is attributed to its collection by the footprint census, a dot in the name included", () => {
    expect(logicalNameOfStoreEntry("my.app.recipe-misses.jsonl", false)).toBe("my.app");
  });
});
