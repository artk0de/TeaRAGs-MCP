/**
 * Comment-preserving `.tea-rags/collections.yml` editor (bd tea-rags-mcp-ghdvs.1).
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  CollectionsYamlEditor,
  type CollectionsYamlEditorFs,
} from "../../../../src/core/adapters/filesystem/collections-yaml-editor.js";
import {
  PROJECT_CONFIG_DIR_NAME,
  ProjectConfigDir,
} from "../../../../src/core/adapters/filesystem/project-config-dir.js";
import { ProjectConfigError } from "../../../../src/core/adapters/filesystem/project-config-errors.js";

const ROOT = "/virtual/project";
const DIR = join(ROOT, PROJECT_CONFIG_DIR_NAME);
const COLLECTIONS = join(DIR, "collections.yml");
const LOCAL = join(DIR, "collections.local.yml");

function memoryFs(files: Record<string, string>): CollectionsYamlEditorFs & { files: Map<string, string> } {
  const byPath = new Map(Object.entries(files).map(([name, text]) => [join(DIR, name), text]));
  return {
    files: byPath,
    readFile: (path) => byPath.get(path) ?? null,
    writeFile: (path, text) => void byPath.set(path, text),
    mkdir: () => undefined,
  };
}

const DOCS = {
  name: "docs",
  description: "Project docs",
  type: "docs" as const,
  include: ["docs/**"],
};

const WITH_COMMENTS = [
  "# header comment",
  "collections:",
  "  api: # inline comment",
  "    description: API code",
  "    type: code",
  "    include:",
  '      - "src/api/**"',
  "",
].join("\n");

function throwsConfigError(fn: () => unknown): ProjectConfigError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ProjectConfigError);
    return error as ProjectConfigError;
  }
  throw new Error("expected ProjectConfigError, nothing was thrown");
}

describe("CollectionsYamlEditor", () => {
  it("keeps header and inline comments after add", () => {
    const fs = memoryFs({ "collections.yml": WITH_COMMENTS });
    const result = new CollectionsYamlEditor(ROOT, fs).add(DOCS);
    const text = fs.files.get(COLLECTIONS) ?? "";
    expect(result).toEqual({ path: COLLECTIONS, created: false });
    expect(text).toContain("# header comment");
    expect(text).toContain("# inline comment");
    expect(new ProjectConfigDir(ROOT, fs).readCollections().collections.map((c) => c.name)).toEqual(["api", "docs"]);
  });

  it("keeps header and inline comments after remove", () => {
    const fs = memoryFs({
      "collections.yml": `${WITH_COMMENTS}  docs:\n    description: d\n    type: docs\n    include: ["d/**"]\n`,
    });
    const result = new CollectionsYamlEditor(ROOT, fs).remove("docs");
    const text = fs.files.get(COLLECTIONS) ?? "";
    expect(result).toEqual({ path: COLLECTIONS, removed: true });
    expect(text).toContain("# header comment");
    expect(text).toContain("# inline comment");
    expect(text).not.toContain("docs:");
  });

  it("creates collections.yml when absent, parseable by readCollections", () => {
    const fs = memoryFs({});
    const result = new CollectionsYamlEditor(ROOT, fs).add({ ...DOCS, exclude: ["docs/old/**"], env: {} });
    expect(result).toEqual({ path: COLLECTIONS, created: true });
    expect(fs.files.get(COLLECTIONS)).toMatch(/^collections:\n {2}docs:/);
    expect(new ProjectConfigDir(ROOT, fs).readCollections().collections).toEqual([
      { ...DOCS, exclude: ["docs/old/**"], env: {} },
    ]);
  });

  it("throws on a duplicate name and leaves bytes unchanged", () => {
    const fs = memoryFs({ "collections.yml": WITH_COMMENTS });
    const error = throwsConfigError(() => new CollectionsYamlEditor(ROOT, fs).add({ ...DOCS, name: "api" }));
    expect(error.message).toContain("api: already declared");
    expect(fs.files.get(COLLECTIONS)).toBe(WITH_COMMENTS);
  });

  it.each(["V1", "Main_x", "v2"])("rejects invalid name %s and writes nothing", (name) => {
    const fs = memoryFs({});
    throwsConfigError(() => new CollectionsYamlEditor(ROOT, fs).add({ ...DOCS, name }));
    expect(fs.files.has(COLLECTIONS)).toBe(false);
  });

  it("rejects adding or removing main", () => {
    const fs = memoryFs({ "collections.yml": WITH_COMMENTS });
    throwsConfigError(() => new CollectionsYamlEditor(ROOT, fs).add({ ...DOCS, name: "main" }));
    throwsConfigError(() => new CollectionsYamlEditor(ROOT, fs).remove("main"));
    expect(fs.files.get(COLLECTIONS)).toBe(WITH_COMMENTS);
  });

  it("rejects an invalid declaration (secret env) and leaves the file untouched", () => {
    const fs = memoryFs({ "collections.yml": WITH_COMMENTS });
    throwsConfigError(() => new CollectionsYamlEditor(ROOT, fs).add({ ...DOCS, env: { OPENAI_API_KEY: "x" } }));
    expect(fs.files.get(COLLECTIONS)).toBe(WITH_COMMENTS);
  });

  it("remove of an undeclared name returns removed:false and leaves bytes unchanged", () => {
    const fs = memoryFs({ "collections.yml": WITH_COMMENTS });
    expect(new CollectionsYamlEditor(ROOT, fs).remove("nope")).toEqual({ path: COLLECTIONS, removed: false });
    expect(fs.files.get(COLLECTIONS)).toBe(WITH_COMMENTS);
  });

  it("never touches collections.local.yml", () => {
    const local = "collections:\n  api:\n    env:\n      EMBEDDING_MODEL: m\n";
    const fs = memoryFs({ "collections.yml": WITH_COMMENTS, "collections.local.yml": local });
    const editor = new CollectionsYamlEditor(ROOT, fs);
    editor.add(DOCS);
    editor.remove("docs");
    editor.remove("missing");
    expect(fs.files.get(LOCAL)).toBe(local);
  });
});

describe("CollectionsYamlEditor#add — docDrift.ignore", () => {
  it("writes docDrift.ignore: true when the flag is given", () => {
    const fs = memoryFs({ "collections.yml": WITH_COMMENTS });
    new CollectionsYamlEditor(ROOT, fs).add({ ...DOCS, docDriftIgnore: true });
    const docs = new ProjectConfigDir(ROOT, fs).readCollections().collections.find((c) => c.name === "docs");
    expect(docs?.docDrift).toEqual({ ignore: true });
    expect(fs.files.get(COLLECTIONS)).toContain("# inline comment");
  });

  it("writes no docDrift block when the flag is absent", () => {
    const fs = memoryFs({ "collections.yml": WITH_COMMENTS });
    new CollectionsYamlEditor(ROOT, fs).add(DOCS);
    expect(fs.files.get(COLLECTIONS)).not.toContain("docDrift");
  });
});
