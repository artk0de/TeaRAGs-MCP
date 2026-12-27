import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readProjectTerms } from "../../src/bootstrap/collection-declarations.js";

describe("readProjectTerms", () => {
  let root: string;
  const write = (yaml: string) => {
    writeFileSync(join(root, ".tea-rags", "terms.yml"), yaml);
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "terms-lookup-"));
    mkdirSync(join(root, ".tea-rags"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("answers with no terms and no refusal when the file is absent", () => {
    expect(readProjectTerms(root)).toEqual({ terms: [] });
  });

  it("reads the tree's table, and reads it again after an edit", () => {
    write("misc:\n  - { term: DDG, means: a skill }\n");
    expect(readProjectTerms(root).terms.map((entry) => entry.term)).toEqual(["DDG"]);

    write("misc:\n  - { term: prime, means: a command }\n");
    expect(readProjectTerms(root).terms.map((entry) => entry.term)).toEqual(["prime"]);
  });

  it("counts an invalid file as no file and hands the reason over", () => {
    write("misc:\n  - { term: DDG }\n");
    expect(readProjectTerms(root)).toEqual({
      terms: [],
      refusal: `${join(root, ".tea-rags", "terms.yml")}: misc[0].means: required`,
    });
  });
});
