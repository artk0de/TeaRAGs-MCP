/**
 * Doc drift ignore declarations of `.tea-rags/` (docDrift.ignore): the
 * `config.yml` ⊕ `config.local.yml` glob list, the per-collection
 * `docDrift.ignore: true` flag of `collections.yml`, and the scopes both
 * resolve to.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  PROJECT_CONFIG_DIR_NAME,
  ProjectConfigDir,
  type ProjectConfigDirFs,
} from "../../../../src/core/adapters/filesystem/project-config-dir.js";
import { ProjectConfigError } from "../../../../src/core/adapters/filesystem/project-config-errors.js";

const ROOT = "/virtual/project";
const DIR = join(ROOT, PROJECT_CONFIG_DIR_NAME);

function configDir(files: Record<string, string>): ProjectConfigDir {
  const byPath = new Map(Object.entries(files).map(([name, text]) => [join(DIR, name), text]));
  const fs: ProjectConfigDirFs = { readFile: (path) => byPath.get(path) ?? null };
  return new ProjectConfigDir(ROOT, fs);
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

const collection = (name: string, extra: string[] = []): string[] => [
  `  ${name}:`,
  "    description: D",
  "    type: docs",
  "    include:",
  `      - "${name}/**"`,
  ...extra,
];

describe("ProjectConfigDir#readDocDrift", () => {
  it("answers an empty ignore list when neither file declares docDrift", () => {
    expect(configDir({}).readDocDrift()).toEqual({ ignore: [] });
    expect(configDir({ "config.yml": "env:\n  EMBEDDING_MODEL: m\n" }).readDocDrift()).toEqual({ ignore: [] });
  });

  it("unions config.yml and config.local.yml ignore globs, committed first, without duplicates", () => {
    const dir = configDir({
      "config.yml": ["docDrift:", "  ignore:", '    - "docs/researches/**"', '    - "research/**"'].join("\n"),
      "config.local.yml": ["docDrift:", "  ignore:", '    - "research/**"', '    - "notes/**"'].join("\n"),
    });
    expect(dir.readDocDrift()).toEqual({ ignore: ["docs/researches/**", "research/**", "notes/**"] });
  });

  it("rejects a docDrift that is not a map", () => {
    const error = captureError(() => configDir({ "config.yml": "docDrift: yes\n" }).readDocDrift());
    expect(error.message).toContain("docDrift: must be a map");
  });

  it("rejects an ignore that is not a list of glob strings", () => {
    for (const ignore of ['"docs/**"', "\n    - 3"]) {
      const text = `docDrift:\n  ignore: ${ignore}\n`;
      const error = captureError(() => configDir({ "config.local.yml": text }).readDocDrift());
      expect(error.message).toContain("docDrift.ignore: must be a list of glob strings");
      expect(error.file).toBe(join(DIR, "config.local.yml"));
    }
  });

  it("rejects an unknown key under docDrift", () => {
    const text = 'docDrift:\n  ignore: ["a/**"]\n  include: ["b/**"]\n';
    const error = captureError(() => configDir({ "config.yml": text }).readDocDrift());
    expect(error.message).toContain("docDrift.include: unknown key");
  });

  it("leaves readEnv untouched by a docDrift block", () => {
    const text = 'env:\n  EMBEDDING_MODEL: m\ndocDrift:\n  ignore: ["a/**"]\n';
    expect(configDir({ "config.yml": text }).readEnv().env).toEqual({ EMBEDDING_MODEL: "m" });
  });
});

describe("ProjectConfigDir#readCollections — docDrift.ignore", () => {
  it("parses docDrift.ignore: true onto the declaration and leaves undeclared ones without it", () => {
    const text = [
      "collections:",
      ...collection("plans", ["    docDrift:", "      ignore: true"]),
      ...collection("docs"),
    ];
    const { collections } = configDir({ "collections.yml": text.join("\n") }).readCollections();
    expect(collections[0]?.docDrift).toEqual({ ignore: true });
    expect(collections[1]).not.toHaveProperty("docDrift");
  });

  it("keeps an explicit ignore: false", () => {
    const text = ["collections:", ...collection("plans", ["    docDrift:", "      ignore: false"])];
    const { collections } = configDir({ "collections.yml": text.join("\n") }).readCollections();
    expect(collections[0]?.docDrift).toEqual({ ignore: false });
  });

  it("rejects a non-boolean ignore, a non-map docDrift and an unknown key, naming the field", () => {
    const cases: [string[], string][] = [
      [["    docDrift:", "      ignore: yes-please"], "plans.docDrift.ignore: must be true or false"],
      [["    docDrift: true"], "plans.docDrift: must be a map"],
      [["    docDrift:", "      ignore: true", "      globs: []"], "plans.docDrift.globs: unknown key"],
    ];
    for (const [extra, message] of cases) {
      const text = ["collections:", ...collection("plans", extra)].join("\n");
      const error = captureError(() => configDir({ "collections.yml": text }).readCollections());
      expect(error.message).toContain(message);
    }
  });
});

describe("ProjectConfigDir#readDocDriftIgnoreScopes", () => {
  it("is empty with no docDrift config anywhere", () => {
    const text = ["collections:", ...collection("docs")].join("\n");
    expect(configDir({ "collections.yml": text }).readDocDriftIgnoreScopes()).toEqual([]);
  });

  it("resolves the config.yml globs to one scope and each ignoring collection to its own route", () => {
    const collections = [
      "collections:",
      ...collection("plans", ["    exclude:", '      - "plans/keep/**"', "    docDrift:", "      ignore: true"]),
      ...collection("docs", ["    docDrift:", "      ignore: false"]),
    ].join("\n");
    const dir = configDir({
      "config.yml": 'docDrift:\n  ignore: ["research/**"]\n',
      "collections.yml": collections,
    });
    expect(dir.readDocDriftIgnoreScopes()).toEqual([
      { include: ["research/**"], exclude: [] },
      { include: ["plans/**"], exclude: ["plans/keep/**"] },
    ]);
  });
});
