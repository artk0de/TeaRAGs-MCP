/** `readBoundaryPolicy` (bd tea-rags-mcp-r8hme.55.6): a tree's boundaries.yml as absent, invalid or declared. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readBoundaryPolicy } from "../../src/bootstrap/boundary-policy-lookup.js";

const VALID = "version: 1\nlayers:\n  core:\n    paths: [src/core/**]\n    mayDependOn: []\n";

describe("readBoundaryPolicy", () => {
  let root: string;
  const yml = () => join(root, ".tea-rags", "boundaries.yml");

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "boundary-policy-"));
    mkdirSync(join(root, ".tea-rags"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("answers absent for a tree without the file", () => {
    expect(readBoundaryPolicy(root)).toEqual({ state: "absent" });
  });

  it("answers the declared policy, read afresh on every call", () => {
    writeFileSync(yml(), VALID);
    expect(readBoundaryPolicy(root)).toMatchObject({
      state: "declared",
      policy: { ruleSets: [{ layers: [{ name: "core" }] }] },
    });

    writeFileSync(yml(), VALID.replaceAll("core", "domain"));
    expect(readBoundaryPolicy(root)).toMatchObject({ policy: { ruleSets: [{ layers: [{ name: "domain" }] }] } });
  });

  it("answers an invalid declaration with a message naming the file", () => {
    writeFileSync(yml(), "version: 1\nlayers: 7\n");

    expect(readBoundaryPolicy(root)).toEqual({
      state: "invalid",
      message: expect.stringContaining("boundaries.yml"),
    });
  });

  it("lets a failure that is not a config error through", () => {
    mkdirSync(yml());

    expect(() => readBoundaryPolicy(root)).toThrow(/EISDIR/);
  });
});
