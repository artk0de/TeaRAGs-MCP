import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fixturePhysicalCollectionName } from "../../../__helpers__/collection-identity.js";
import { SnapshotArtifact } from "../../../../../src/core/domains/maintenance/footprint/snapshot-artifact.js";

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

describe("SnapshotArtifact#remove — first-index resume checkpoints (x25us)", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "snapshot-artifact-resume-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("removes <logical>.resume with every generation's checkpoint, and nothing of another collection", async () => {
    mkdirSync(join(root, "code_a.resume", "code_a_v1"), { recursive: true });
    writeFileSync(join(root, "code_a.resume", "code_a_v1", "meta.json"), "{}");
    mkdirSync(join(root, "code_a__docs.resume"));
    mkdirSync(join(root, "code_ab.resume"));
    const store = { cloneTo: vi.fn(), delete: vi.fn(async () => undefined) };

    await new SnapshotArtifact(root, () => store).remove({ source: resolved("code_a"), target: resolved("code_a") });

    expect(existsSync(join(root, "code_a.resume"))).toBe(false);
    expect(existsSync(join(root, "code_a__docs.resume"))).toBe(true);
    expect(existsSync(join(root, "code_ab.resume"))).toBe(true);
  });

  it("does not clone a resume checkpoint — the clone has no unfinished first index", async () => {
    mkdirSync(join(root, "code_a.resume", "code_a_v1"), { recursive: true });
    const store = { cloneTo: vi.fn(async () => undefined), delete: vi.fn() };

    await new SnapshotArtifact(root, () => store).clone({ source: resolved("code_a"), target: resolved("code_b") });

    expect(existsSync(join(root, "code_b.resume"))).toBe(false);
  });
});
