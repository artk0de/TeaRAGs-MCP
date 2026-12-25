/**
 * `.tea-rags/collections.yml` parsing and validation (bd tea-rags-mcp-fl2q.2.1):
 * sub-collection declarations keyed by name, a reserved `main` entry limited to
 * description + type, env under the same rules as `config.yml`, and a local
 * overlay (its own rules: project-config-collections-local.test.ts).
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  PROJECT_CONFIG_DIR_NAME,
  ProjectConfigDir,
  type ProjectConfigDirFs,
} from "../../../../src/core/adapters/filesystem/project-config-dir.js";
import { ProjectConfigError } from "../../../../src/core/adapters/filesystem/project-config-errors.js";
import { DEFAULT_MAIN_COLLECTION_DESCRIPTION } from "../../../../src/core/contracts/types/project-config.js";

const ROOT = "/virtual/project";
const DIR = join(ROOT, PROJECT_CONFIG_DIR_NAME);

function memoryFs(files: Record<string, string>): ProjectConfigDirFs {
  const byPath = new Map(Object.entries(files).map(([name, text]) => [join(DIR, name), text]));
  return { readFile: (path) => byPath.get(path) ?? null };
}

function configDir(files: Record<string, string>): ProjectConfigDir {
  return new ProjectConfigDir(ROOT, memoryFs(files));
}

function captureError(fn: () => unknown): ProjectConfigError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ProjectConfigError);
    return error as ProjectConfigError;
  }
  throw new Error("expected ProjectConfigError, nothing was thrown");
}

const DOCS = [
  "collections:",
  "  docs:",
  "    description: Project docs",
  "    type: docs",
  "    include:",
  '      - "docs/**"',
];

describe("ProjectConfigDir#readCollections", () => {
  it("requires an explicit boolean to include ignored files", () => {
    const read = (value: string) =>
      configDir({ "collections.yml": [...DOCS, `    includeIgnored: ${value}`].join("\n") }).readCollections();
    expect(() => read('"false"')).toThrow(/includeIgnored/);
    expect(read("true").collections[0].includeIgnored).toBe(true);
    expect(read("false").collections[0].includeIgnored).toBeFalsy();
  });

  it("returns no collections and the default main for an absent file", () => {
    expect(configDir({}).readCollections()).toEqual({
      collections: [],
      main: { description: DEFAULT_MAIN_COLLECTION_DESCRIPTION, type: "code" },
    });
  });

  it("parses collections in declaration order and defaults exclude to []", () => {
    const text = [
      "collections:",
      "  zeta:",
      "    description: Z",
      "    type: tests",
      "    include:",
      '      - "z/**"',
      "    exclude:",
      '      - "z/skip/**"',
      "  alpha:",
      "    description: A",
      "    type: docs",
      "    include:",
      '      - "a/**"',
    ].join("\n");

    const { collections } = configDir({ "collections.yml": text }).readCollections();

    expect(collections.map((c) => c.name)).toEqual(["zeta", "alpha"]);
    expect(collections[0]).toEqual({
      name: "zeta",
      description: "Z",
      type: "tests",
      include: ["z/**"],
      exclude: ["z/skip/**"],
      env: {},
    });
    expect(collections[1].exclude).toEqual([]);
  });

  it("rejects a collection without description", () => {
    const text = ["collections:", "  docs:", "    type: docs", "    include:", '      - "docs/**"'].join("\n");

    const error = captureError(() => configDir({ "collections.yml": text }).readCollections());

    expect(error.message).toContain("docs.description: required");
  });

  it("rejects a missing or unknown type, listing the five types", () => {
    const unknown = DOCS.join("\n").replace("type: docs", "type: doc");
    const missing = DOCS.filter((line) => !line.includes("type:")).join("\n");

    for (const text of [unknown, missing]) {
      const error = captureError(() => configDir({ "collections.yml": text }).readCollections());
      expect(error.message).toContain("docs.type");
      for (const type of ["code", "tests", "docs", "config", "other"]) expect(error.message).toContain(type);
    }
  });

  it("rejects an empty include, a non-list include and a non-string entry", () => {
    const base = ["collections:", "  docs:", "    description: D", "    type: docs"];
    const variants = [
      [...base, "    include: []"],
      [...base, '    include: "docs/**"'],
      [...base, "    include:", "      - 42"],
    ];

    for (const lines of variants) {
      const error = captureError(() => configDir({ "collections.yml": lines.join("\n") }).readCollections());
      expect(error.message).toContain("docs.include");
    }
  });

  it("rejects invalid names and a main entry carrying globs", () => {
    const named = (name: string): string => DOCS.join("\n").replace("  docs:", `  ${JSON.stringify(name)}:`);

    for (const name of ["Docs", "a_b", "a".repeat(33), "v2", "*"]) {
      const error = captureError(() => configDir({ "collections.yml": named(name) }).readCollections());
      expect(error.message).toContain(name);
    }

    for (const field of ['include:\n      - "src/**"', "exclude: []", "env: {}"]) {
      const main = ["collections:", "  main:", "    description: M", `    ${field}`].join("\n");
      const error = captureError(() => configDir({ "collections.yml": main }).readCollections());
      expect(error.message).toContain("main may carry description and type only");
    }
  });

  it("rejects a top-level key other than collections", () => {
    const text = ["main:", "  description: M", ...DOCS].join("\n");

    const error = captureError(() => configDir({ "collections.yml": text }).readCollections());

    expect(error.message).toContain("main: unknown top-level key — collections.yml holds a collections map");
  });

  it("defaults the missing half of a main entry", () => {
    const text = ["collections:", "  main:", "    description: Only text"].join("\n");

    expect(configDir({ "collections.yml": text }).readCollections().main).toEqual({
      description: "Only text",
      type: "code",
    });
  });

  it("rejects main in collections.local.yml", () => {
    const local = ["collections:", "  main:", "    description: X"].join("\n");

    const error = captureError(() => configDir({ "collections.local.yml": local }).readCollections());

    expect(error.message).toContain("main");
    expect(error.message).toContain("only env may be set in collections.local.yml");
  });

  it("reads main description and type without listing main as a collection", () => {
    const text = ["collections:", "  main:", "    description: Source tree", "    type: docs", ...DOCS.slice(1)].join(
      "\n",
    );

    const config = configDir({ "collections.yml": text }).readCollections();

    expect(config.main).toEqual({ description: "Source tree", type: "docs" });
    expect(config.collections.map((c) => c.name)).toEqual(["docs"]);
  });

  it("canonicalises env aliases and rejects unknown and secret keys like readEnv", () => {
    const withEnv = (...env: string[]): string =>
      [...DOCS, "    env:", ...env.map((line) => `      ${line}`)].join("\n");
    const aliased = configDir({ "collections.yml": withEnv("EMBEDDING_MODEL: m") }).readCollections();
    expect(aliased.collections[0].env).toEqual({ EMBEDDING_MODEL: "m" });

    const unknown = captureError(() => configDir({ "collections.yml": withEnv("NOT_A_KEY: x") }).readCollections());
    expect(unknown.message).toContain("NOT_A_KEY: unknown key — project config accepts registry env keys only");

    const secret = captureError(() => configDir({ "collections.yml": withEnv("OPENAI_API_KEY: x") }).readCollections());
    expect(secret.message).toContain("OPENAI_API_KEY: secrets are never read from project config");
  });

  it("lets collections.local.yml override env per key but not redraw the collection", () => {
    const base = [...DOCS, "    env:", '      EMBEDDING_MODEL: "base"', '      CODEGRAPH_ENABLED: "true"'].join("\n");
    const local = ["collections:", "  docs:", "    env:", '      EMBEDDING_MODEL: "local"'].join("\n");

    const merged = configDir({ "collections.yml": base, "collections.local.yml": local }).readCollections();
    expect(merged.collections[0].env).toEqual({ EMBEDDING_MODEL: "local", CODEGRAPH_ENABLED: "true" });

    const bad = ["collections:", "  docs:", "    include:", '      - "other/**"'].join("\n");
    const error = captureError(() =>
      configDir({ "collections.yml": base, "collections.local.yml": bad }).readCollections(),
    );
    expect(error.message).toContain("docs.include: only env and enabled may be set in collections.local.yml");
  });

  it("accepts a flow-style include list (YAML is YAML)", () => {
    const text = DOCS.slice(0, -2).concat('    include: ["a/**", "b/**"]').join("\n");

    const { collections } = configDir({ "collections.yml": text }).readCollections();

    expect(collections[0].include).toEqual(["a/**", "b/**"]);
  });
});
