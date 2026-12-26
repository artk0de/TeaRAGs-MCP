import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ProjectConfigDir } from "../../../../src/core/adapters/filesystem/project-config-dir.js";
import { ProjectConfigError } from "../../../../src/core/adapters/filesystem/project-config-errors.js";
import { parseProjectTerms } from "../../../../src/core/adapters/filesystem/project-terms-file.js";

const parse = (yaml: string) => parseProjectTerms(yaml, "terms.yml");

function refusal(yaml: string): { field: string; reason: string } {
  try {
    parse(yaml);
  } catch (error) {
    expect(error).toBeInstanceOf(ProjectConfigError);
    const { field, reason } = error as ProjectConfigError & { field: string; reason: string };
    return { field, reason };
  }
  throw new Error("the file was accepted");
}

const technical = (...entries: string[]) => `technical:\n${entries.map((entry) => `  - ${entry}\n`).join("")}`;

describe("parseProjectTerms", () => {
  it("reads the three sections and fills absent lists with empty ones", () => {
    const yaml = [
      "business:",
      "  - term: silo",
      "    means: code of one author",
      "technical:",
      "  - term: signals",
      "    means: stored values",
      "    aliases: [chunk metrics]",
      "    avoid: [metadata]",
      '    paths: ["src/**"]',
      "misc:",
      "  - term: DDG",
      "    means: the code writing skill",
    ].join("\n");
    expect(parse(yaml)).toEqual([
      { category: "business", term: "silo", means: "code of one author", aliases: [], avoid: [], paths: [] },
      {
        category: "technical",
        term: "signals",
        means: "stored values",
        aliases: ["chunk metrics"],
        avoid: ["metadata"],
        paths: ["src/**"],
      },
      { category: "misc", term: "DDG", means: "the code writing skill", aliases: [], avoid: [], paths: [] },
    ]);
  });

  it.each(["", "# nothing yet\n", "technical:\n", "technical: []\n"])("reads %j as no terms", (yaml) => {
    expect(parse(yaml)).toEqual([]);
  });

  it("ignores unknown keys of an entry", () => {
    expect(parse(technical("{ term: a, means: b, owner: me }"))).toHaveLength(1);
  });

  it("accepts four words and 160 characters", () => {
    expect(parse(technical(`{ term: one two three four, means: ${"x".repeat(160)} }`))).toHaveLength(1);
  });

  it.each([
    ["technical: [", "file", /invalid YAML/],
    ["- term: a\n", "file", /must be a map/],
    ["glossary:\n  - term: a\n", "glossary", /unknown section/],
    ["technical:\n  term: a\n", "technical", /must be a list/],
    [technical("just text"), "technical[0]", /must be a map/],
    [technical("{ means: b }"), "technical[0].term", /required/],
    [technical("{ term: a }"), "technical[0].means", /required/],
    [technical("{ term: 7, means: b }"), "technical[0].term", /non-empty string/],
    [technical('{ term: "--", means: b }'), "technical[0].term", /1 to 4 words/],
    [technical("{ term: one two three four five, means: b }"), "technical[0].term", /1 to 4 words/],
    [technical(`{ term: a, means: ${"x".repeat(161)} }`), "technical[0].means", /160 characters/],
    [technical('{ term: a, means: "one\\ntwo" }'), "technical[0].means", /one line/],
    [technical("{ term: a, means: b, aliases: c }"), "technical[0].aliases", /must be a list/],
    [technical("{ term: a, means: b, aliases: [one two three four five] }"), "technical[0].aliases[0]", /1 to 4 words/],
    [technical("{ term: a, means: b, avoid: [3] }"), "technical[0].avoid[0]", /non-empty string/],
    [technical('{ term: a, means: b, avoid: [c], paths: "src/**" }'), "technical[0].paths", /must be a list/],
    [technical('{ term: a, means: b, paths: ["src/**"] }'), "technical[0].paths", /without avoid/],
    ["misc:\n  - { term: a, means: b, avoid: [c] }\n", "misc[0].avoid", /misc/],
  ])("refuses %j at %s", (yaml, field, reason) => {
    const verdict = refusal(yaml);
    expect(verdict.field).toBe(field);
    expect(verdict.reason).toMatch(reason);
  });

  it("says that words are Latin letters and digits when a phrase has none", () => {
    expect(refusal(technical("{ term: сигналы, means: b }"))).toEqual({
      field: "technical[0].term",
      reason: "must be 1 to 4 words of Latin letters and digits",
    });
  });

  it.each([
    ["two terms", technical("{ term: signal, means: b }", "{ term: Signals, means: c }"), "technical[1].term"],
    [
      "a term and an alias of another entry",
      technical("{ term: a, means: b }", "{ term: c, means: d, aliases: [a] }"),
      "technical[1].aliases[0]",
    ],
    [
      "two aliases",
      `business:\n  - { term: a, means: b, aliases: [x y] }\n${technical("{ term: c, means: d, aliases: [XY, x-y] }")}`,
      "technical[0].aliases[1]",
    ],
  ])("refuses one phrase declared by %s", (_name, yaml, field) => {
    const verdict = refusal(yaml);
    expect(verdict.field).toBe(field);
    expect(verdict.reason).toMatch(/already declared by/);
  });

  it("refuses a phrase that is both an alias and an avoid of one entry", () => {
    const verdict = refusal(technical("{ term: a, means: b, aliases: [old name], avoid: [OldNames] }"));
    expect(verdict.field).toBe("technical[0].avoid[0]");
    expect(verdict.reason).toMatch(/alias/);
  });

  it("refuses an avoid phrase that equals the term of any entry, its own included", () => {
    const other = refusal(technical("{ term: a, means: b, avoid: [store] }", "{ term: stores, means: d }"));
    expect(other).toEqual({ field: "technical[0].avoid[0]", reason: expect.stringMatching(/is the term of/) });
    expect(refusal(technical("{ term: a, means: b, avoid: [a] }")).field).toBe("technical[0].avoid[0]");
  });

  it("accepts an entry whose alias repeats its term, and one avoid phrase in two entries", () => {
    const yaml = technical(
      "{ term: metrics, means: b, aliases: [metric], avoid: [data] }",
      "{ term: stats, means: c, avoid: [data] }",
    );
    expect(parse(yaml)).toHaveLength(2);
  });
});

describe("ProjectConfigDir#readTerms", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "terms-"));
    mkdirSync(join(root, ".tea-rags"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("answers with no terms when the file is absent", () => {
    expect(new ProjectConfigDir(root).readTerms()).toEqual([]);
  });

  it("reads the committed file and ignores a local one", () => {
    writeFileSync(join(root, ".tea-rags", "terms.yml"), technical("{ term: a, means: b }"));
    writeFileSync(join(root, ".tea-rags", "terms.local.yml"), technical("{ term: c, means: d }"));
    expect(new ProjectConfigDir(root).readTerms().map((entry) => entry.term)).toEqual(["a"]);
  });

  it("throws with the file, the field and the reason", () => {
    writeFileSync(join(root, ".tea-rags", "terms.yml"), technical("{ term: a }"));
    expect(() => new ProjectConfigDir(root).readTerms()).toThrow(
      `${join(root, ".tea-rags", "terms.yml")}: technical[0].means: required`,
    );
  });
});
