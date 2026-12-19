/**
 * `CollectionsYamlEditor#update` — replaces named fields of one declaration (bd tea-rags-mcp-ghdvs).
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

function memoryFs(files: Record<string, string>): CollectionsYamlEditorFs & { files: Map<string, string> } {
  const byPath = new Map(Object.entries(files).map(([name, text]) => [join(DIR, name), text]));
  return {
    files: byPath,
    readFile: (path) => byPath.get(path) ?? null,
    writeFile: (path, text) => void byPath.set(path, text),
    mkdir: () => undefined,
  };
}

const YAML = [
  "# header comment",
  "collections:",
  "  api: # inline comment",
  "    description: API code",
  "    type: code",
  "    docDrift:",
  "      ignore: false",
  "    include:",
  '      - "src/api/**"',
  "    env:",
  "      EMBEDDING_MODEL: m1",
  "  docs:",
  "    description: Docs",
  "    type: docs",
  "    include:",
  '      - "docs/**"',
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

const declared = (fs: CollectionsYamlEditorFs, name: string) =>
  new ProjectConfigDir(ROOT, fs).readCollections().collections.find((c) => c.name === name);

describe("CollectionsYamlEditor#update", () => {
  it("replaces the whole include list", () => {
    const fs = memoryFs({ "collections.yml": YAML });
    const result = new CollectionsYamlEditor(ROOT, fs).update("api", { include: ["a/**", "b/**"] });
    expect(result).toEqual({ path: COLLECTIONS });
    expect(declared(fs, "api")?.include).toEqual(["a/**", "b/**"]);
  });

  it("replaces an existing exclude list", () => {
    const fs = memoryFs({
      "collections.yml": YAML.replace("  docs:", '    exclude:\n      - "x/**"\n  docs:'),
    });
    new CollectionsYamlEditor(ROOT, fs).update("api", { exclude: ["y/**"] });
    expect(declared(fs, "api")?.exclude).toEqual(["y/**"]);
  });

  it("adds an exclude list where none existed", () => {
    const fs = memoryFs({ "collections.yml": YAML });
    new CollectionsYamlEditor(ROOT, fs).update("docs", { exclude: ["docs/old/**"] });
    expect(declared(fs, "docs")?.exclude).toEqual(["docs/old/**"]);
  });

  it("replaces the env map wholesale", () => {
    const fs = memoryFs({ "collections.yml": YAML });
    new CollectionsYamlEditor(ROOT, fs).update("api", { env: { EMBEDDING_MODEL: "m2" } });
    const text = fs.files.get(COLLECTIONS) ?? "";
    expect(text).toContain("EMBEDDING_MODEL: m2");
    expect(text).not.toContain("EMBEDDING_MODEL: m1");
  });

  it("replaces description and type only", () => {
    const fs = memoryFs({ "collections.yml": YAML });
    new CollectionsYamlEditor(ROOT, fs).update("api", { description: "New", type: "other" });
    const api = declared(fs, "api");
    expect(api?.description).toBe("New");
    expect(api?.type).toBe("other");
    expect(api?.include).toEqual(["src/api/**"]);
  });

  it("keeps comments, unknown keys and other collections", () => {
    const fs = memoryFs({ "collections.yml": YAML });
    new CollectionsYamlEditor(ROOT, fs).update("api", { description: "New" });
    const text = fs.files.get(COLLECTIONS) ?? "";
    expect(text).toContain("# header comment");
    expect(text).toContain("# inline comment");
    expect(text).toContain("docDrift:");
    expect(text).toContain("ignore: false");
    expect(declared(fs, "docs")?.include).toEqual(["docs/**"]);
  });

  it("unknown name lists the declared names and leaves bytes unchanged", () => {
    const fs = memoryFs({ "collections.yml": YAML });
    const error = throwsConfigError(() => new CollectionsYamlEditor(ROOT, fs).update("nope", { description: "x" }));
    expect(error.message).toContain("nope");
    expect(error.message).toContain("api, docs");
    expect(fs.files.get(COLLECTIONS)).toBe(YAML);
  });

  it("unknown name with no collections.yml reports (none)", () => {
    const fs = memoryFs({});
    const error = throwsConfigError(() => new CollectionsYamlEditor(ROOT, fs).update("nope", { description: "x" }));
    expect(error.message).toContain("(none)");
    expect(fs.files.has(COLLECTIONS)).toBe(false);
  });

  it("refuses main", () => {
    const fs = memoryFs({ "collections.yml": YAML });
    throwsConfigError(() => new CollectionsYamlEditor(ROOT, fs).update("main", { description: "x" }));
    expect(fs.files.get(COLLECTIONS)).toBe(YAML);
  });

  it("refuses an empty patch", () => {
    const fs = memoryFs({ "collections.yml": YAML });
    const error = throwsConfigError(() => new CollectionsYamlEditor(ROOT, fs).update("api", {}));
    expect(error.message).toContain("nothing to update");
    expect(fs.files.get(COLLECTIONS)).toBe(YAML);
  });

  it.each([
    ["invalid type", { type: "bogus" as never }],
    ["empty include list", { include: [] }],
    ["secret env", { env: { OPENAI_API_KEY: "x" } }],
  ])("rejects %s and leaves the file untouched", (_label, patch) => {
    const fs = memoryFs({ "collections.yml": YAML });
    throwsConfigError(() => new CollectionsYamlEditor(ROOT, fs).update("api", patch));
    expect(fs.files.get(COLLECTIONS)).toBe(YAML);
  });
});

describe("CollectionsYamlEditor#update — docDrift.ignore", () => {
  const IGNORED = [
    "# header comment",
    "collections:",
    "  api: # inline comment",
    "    description: API code",
    "    type: code",
    "    docDrift:",
    "      ignore: true",
    "    include:",
    '      - "src/api/**"',
    "",
  ].join("\n");

  it("true on a collection without docDrift writes docDrift.ignore", () => {
    const fs = memoryFs({ "collections.yml": YAML });
    new CollectionsYamlEditor(ROOT, fs).update("docs", { docDriftIgnore: true });
    expect(declared(fs, "docs")?.docDrift).toEqual({ ignore: true });
    expect(fs.files.get(COLLECTIONS) ?? "").toContain("docDrift:");
  });

  it("false removes the docDrift block when it holds nothing else", () => {
    const fs = memoryFs({ "collections.yml": IGNORED });
    new CollectionsYamlEditor(ROOT, fs).update("api", { docDriftIgnore: false });
    expect(fs.files.get(COLLECTIONS) ?? "").not.toContain("docDrift");
    expect(declared(fs, "api")?.docDrift).toBeUndefined();
  });

  it("false keeps any other docDrift key (the reader then rejects it, file untouched)", () => {
    const withOther = IGNORED.replace("      ignore: true", "      ignore: true\n      future: true");
    const fs = memoryFs({ "collections.yml": withOther });
    const error = throwsConfigError(() => new CollectionsYamlEditor(ROOT, fs).update("api", { docDriftIgnore: false }));
    expect(error.message).toContain("docDrift.future");
    expect(fs.files.get(COLLECTIONS)).toBe(withOther);
  });

  it("a patch holding only the flag is not 'nothing to update'", () => {
    const fs = memoryFs({ "collections.yml": YAML });
    expect(() => new CollectionsYamlEditor(ROOT, fs).update("docs", { docDriftIgnore: false })).not.toThrow();
  });

  it("preserves comments and unrelated keys", () => {
    const fs = memoryFs({ "collections.yml": IGNORED });
    new CollectionsYamlEditor(ROOT, fs).update("api", { docDriftIgnore: false });
    const text = fs.files.get(COLLECTIONS) ?? "";
    expect(text).toContain("# header comment");
    expect(text).toContain("# inline comment");
    expect(declared(fs, "api")?.include).toEqual(["src/api/**"]);
  });
});
