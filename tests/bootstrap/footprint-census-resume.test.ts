import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { logicalNameOfStoreEntry, readStoreEntries } from "../../src/bootstrap/footprint-census.js";

describe("footprint census — first-index resume directories (x25us)", () => {
  let appDataDir: string;

  beforeEach(() => {
    appDataDir = mkdtempSync(join(tmpdir(), "footprint-census-resume-"));
  });

  afterEach(() => {
    rmSync(appDataDir, { recursive: true, force: true });
  });

  it("attributes a <logical>.resume directory to <logical>, not to a collection named '<logical>.resume'", () => {
    expect(logicalNameOfStoreEntry("code_18c52e13.resume", true)).toBe("code_18c52e13");
    expect(logicalNameOfStoreEntry("code_73b90798__agent-docs.resume", true)).toBe("code_73b90798__agent-docs");
  });

  it("groups the resume directory with the sharded snapshot of the same collection", () => {
    mkdirSync(join(appDataDir, "snapshots", "code_a"), { recursive: true });
    mkdirSync(join(appDataDir, "snapshots", "code_a.resume"));

    const grouped = readStoreEntries(appDataDir);

    expect([...grouped.keys()]).toEqual(["code_a"]);
    expect([...(grouped.get("code_a") ?? [])].sort()).toEqual(["code_a", "code_a.resume"]);
  });
});
