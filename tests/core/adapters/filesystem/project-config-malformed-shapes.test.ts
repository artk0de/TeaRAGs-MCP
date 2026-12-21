/**
 * `.tea-rags/` files whose SHAPE is wrong: every one is refused with a typed
 * `ProjectConfigError` naming the offending file and key, never read as an
 * empty or partial config — and the empty-but-valid shapes (an empty file, a
 * bare `docDrift:` map) read as "nothing set".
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

const DOCS = "    description: the docs\n    type: docs\n    include: [docs/**]\n";

describe("ProjectConfigDir — malformed shapes are refused", () => {
  it("collections.yml whose collections is a list", () => {
    const error = captureError(() => configDir({ "collections.yml": "collections:\n  - docs\n" }).readCollections());
    expect(error.message).toContain("collections must be a map of name → declaration");
    expect(error.message).toContain("collections.yml");
  });

  it("a reserved main entry that is not a map", () => {
    const error = captureError(() =>
      configDir({ "collections.yml": "collections:\n  main: the code\n" }).readCollections(),
    );
    expect(error.message).toContain("main must be a map");
  });

  it("a collection declared as a scalar", () => {
    const error = captureError(() => configDir({ "collections.yml": "collections:\n  docs: 5\n" }).readCollections());
    expect(error.message).toContain("docs: must be a map");
  });

  it("a collection whose description is blank", () => {
    const error = captureError(() =>
      configDir({
        "collections.yml": "collections:\n  docs:\n    description: '  '\n    type: docs\n    include: [docs/**]\n",
      }).readCollections(),
    );
    expect(error.message).toContain("must be a non-empty string");
  });

  it("config.yml whose top level is a list", () => {
    const error = captureError(() => configDir({ "config.yml": "- EMBEDDING_MODEL\n" }).readEnv());
    expect(error.message).toContain("top level must be a map");
  });

  it("an env value that is a list", () => {
    const error = captureError(() => configDir({ "config.yml": "env:\n  EMBEDDING_MODEL: [a, b]\n" }).readEnv());
    expect(error.message).toContain("value must be a string, number or boolean");
  });
});

describe("ProjectConfigDir — empty-but-valid shapes read as nothing set", () => {
  it("an empty config.yml and a docDrift map without ignore", () => {
    expect(configDir({ "config.yml": "" }).readEnv()).toEqual({ env: {}, sourceOf: {} });
    expect(configDir({ "config.yml": "docDrift: {}\n" }).readDocDrift()).toEqual({ ignore: [] });
  });

  it("a collection docDrift map without ignore does not ignore the collection", () => {
    const config = configDir({
      "collections.yml": `collections:\n  docs:\n${DOCS}    docDrift: {}\n`,
    }).readCollections();
    expect(config.collections[0]).toMatchObject({ name: "docs", docDrift: { ignore: false } });
  });
});

describe("ProjectConfigDir — a non-map local overlay entry", () => {
  it("passes the local-only-env check and is refused as the merged declaration it replaces", () => {
    const error = captureError(() =>
      configDir({
        "collections.yml": `collections:\n  docs:\n${DOCS}`,
        "collections.local.yml": "collections:\n  docs: 5\n",
      }).readCollections(),
    );
    expect(error.message).toContain("docs: must be a map");
    expect(error.message).not.toContain("env");
  });
});
