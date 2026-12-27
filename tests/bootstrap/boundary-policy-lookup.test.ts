/** `readBoundaryPolicy` (bd tea-rags-mcp-r8hme.55.6): a tree's boundaries.yml as absent, invalid or declared. */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readBoundaryDraftPolicy, readBoundaryPolicy } from "../../src/bootstrap/boundary-policy-lookup.js";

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

  describe("a declaration that cannot be read is invalid, never absent and never thrown", () => {
    const expectInvalid = (file: string, reason: RegExp) => {
      const read = readBoundaryPolicy(root);
      expect(read).toEqual({ state: "invalid", message: expect.stringContaining(join(root, ".tea-rags", file)) });
      expect(read).toEqual({ state: "invalid", message: expect.stringMatching(reason) });
    };

    it("a directory in the place of boundaries.yml", () => {
      mkdirSync(yml());
      expectInvalid("boundaries.yml", /EISDIR/);
    });

    it("a boundaries.yml without read permission", () => {
      writeFileSync(yml(), VALID);
      chmodSync(yml(), 0o000);
      expectInvalid("boundaries.yml", /EACCES/);
    });

    it("a .tea-rags/ that cannot be entered", () => {
      writeFileSync(yml(), VALID);
      chmodSync(join(root, ".tea-rags"), 0o000);
      try {
        expectInvalid("boundaries.yml", /EACCES/);
      } finally {
        chmodSync(join(root, ".tea-rags"), 0o755);
      }
    });

    it("a boundaries/ directory, or a file of it, without read permission", () => {
      const domains = join(root, ".tea-rags", "boundaries");
      writeFileSync(yml(), VALID);
      mkdirSync(domains);
      writeFileSync(join(domains, "core.yml"), "");
      chmodSync(join(domains, "core.yml"), 0o000);
      expectInvalid("boundaries/core.yml", /EACCES/);

      chmodSync(domains, 0o000);
      try {
        expectInvalid("boundaries", /EACCES/);
      } finally {
        chmodSync(domains, 0o755);
      }
    });

    it.each([
      ["dangles", "nowhere.yml"],
      ["loops", "boundaries.yml"],
    ])("a boundaries.yml symlink that %s", (_how, target) => {
      symlinkSync(target, yml());
      expectInvalid("boundaries.yml", /symlink/);
    });

    it("a glob the matcher cannot compile", () => {
      writeFileSync(yml(), VALID.replace("src/core/**", '"{}"'));
      expectInvalid("boundaries.yml", /layers\.core\.paths/);
    });
  });
});

describe("readBoundaryDraftPolicy (bd tea-rags-mcp-sb7uw)", () => {
  let root: string;
  const write = (name: string, text: string) => {
    writeFileSync(join(root, ".tea-rags", name), text);
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "boundary-draft-policy-"));
    mkdirSync(join(root, ".tea-rags"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("answers the draft, whatever boundaries.yml holds", () => {
    write("boundaries.draft.yml", VALID);
    write("boundaries.yml", "layers: 7\n");

    expect(readBoundaryDraftPolicy(root)).toMatchObject({
      state: "declared",
      policy: { ruleSets: [{ source: ".tea-rags/boundaries.draft.yml", layers: [{ name: "core" }] }] },
    });
  });

  it("answers absent without a draft, and invalid with a message naming the draft", () => {
    write("boundaries.yml", VALID);
    expect(readBoundaryDraftPolicy(root)).toEqual({ state: "absent" });

    write("boundaries.draft.yml", "version: 1\nlayers: 7\n");
    expect(readBoundaryDraftPolicy(root)).toEqual({
      state: "invalid",
      message: expect.stringMatching(/boundaries\.draft\.yml: layers/),
    });
  });
});
