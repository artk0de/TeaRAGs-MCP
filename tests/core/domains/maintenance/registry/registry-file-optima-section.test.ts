/**
 * The registry-level `embeddingThroughputOptima` section is a runtime hint: a
 * malformed one is dropped on load (and relearnt) instead of condemning the
 * whole registry as corrupt — no backup is taken and every collection survives.
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadRegistryFile } from "../../../../../src/core/domains/maintenance/registry/registry-file.js";

describe("loadRegistryFile — embeddingThroughputOptima section", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tea-rags-registry-optima-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const collections = { code_a: { collectionName: "code_a", path: "/repo/a" } };

  it.each([
    ["an array", []],
    ["a string", "fast"],
    ["null", null],
  ])("drops a section that is %s and keeps the collections", (_shape, optima) => {
    writeFileSync(
      join(dir, "registry.json"),
      JSON.stringify({ version: 1, collections, embeddingThroughputOptima: optima }),
    );

    const file = loadRegistryFile(dir);

    expect(file).not.toBeNull();
    expect(file).not.toHaveProperty("embeddingThroughputOptima");
    expect(Object.keys(file?.collections ?? {})).toEqual(["code_a"]);
    expect(readdirSync(dir).some((name) => name.includes(".corrupt-"))).toBe(false);
  });

  it("keeps a well-formed section as-is", () => {
    const optima = { "llama-server|http://127.0.0.1:8081|nomic": { concurrency: 4 } };
    writeFileSync(
      join(dir, "registry.json"),
      JSON.stringify({ version: 1, collections, embeddingThroughputOptima: optima }),
    );

    expect(loadRegistryFile(dir)?.embeddingThroughputOptima).toEqual(optima);
  });
});
