/**
 * `type: recipes` declarations of collections.yml (hyp8y.1.2): the type's
 * default include, and the doc-drift scope of a sibling whose globs also match
 * recipe files.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { CollectionsYamlEditor } from "../../../../src/core/adapters/filesystem/collections-yaml-editor.js";
import {
  PROJECT_CONFIG_DIR_NAME,
  ProjectConfigDir,
} from "../../../../src/core/adapters/filesystem/project-config-dir.js";
import { ProjectConfigError } from "../../../../src/core/adapters/filesystem/project-config-errors.js";
import { COLLECTION_CONTENT_TYPES } from "../../../../src/core/contracts/types/project-config.js";

const ROOT = "/virtual/project";
const PATH = join(ROOT, PROJECT_CONFIG_DIR_NAME, "collections.yml");
const RECIPES_INCLUDE = ["**/recipes/**/*.md"];
const OTHER_TYPES = COLLECTION_CONTENT_TYPES.filter((type) => type !== "recipes");

function virtualProject(initial: string | null = null) {
  const file = { text: initial };
  const fs = {
    readFile: (path: string) => (path === PATH ? file.text : null),
    writeFile: (_path: string, text: string) => {
      file.text = text;
    },
    mkdir: () => {},
  };
  return { file, dir: new ProjectConfigDir(ROOT, fs), editor: new CollectionsYamlEditor(ROOT, fs) };
}

const declared = (type: string, extra = ""): string =>
  `collections:\n  rules:\n    description: Project rules\n    type: ${type}\n${extra}`;

describe("collections.yml — a recipes declaration", () => {
  it("takes the type's default include when none is written", () => {
    const [rules] = virtualProject(declared("recipes")).dir.readCollections().collections;

    expect(rules).toMatchObject({ name: "rules", type: "recipes", include: RECIPES_INCLUDE, exclude: [] });
  });

  it("keeps a written include", () => {
    const text = declared("recipes", "    include: [team/recipes/**]\n");

    expect(virtualProject(text).dir.readCollections().collections[0].include).toEqual(["team/recipes/**"]);
  });

  it("rejects an include that is written but empty", () => {
    const { dir } = virtualProject(declared("recipes", "    include: []\n"));

    expect(() => dir.readCollections()).toThrow(ProjectConfigError);
  });

  it.each(OTHER_TYPES)("a missing include stays an error for type %s", (type) => {
    expect(() => virtualProject(declared(type)).dir.readCollections()).toThrow(/rules\.include/);
  });
});

describe("CollectionsYamlEditor#add — include omitted", () => {
  it("writes the default include of a recipes collection", () => {
    const { file, dir, editor } = virtualProject();

    editor.add({ name: "rules", description: "Project rules", type: "recipes" });

    expect(file.text).toContain("**/recipes/**/*.md");
    expect(dir.readCollections().collections[0].include).toEqual(RECIPES_INCLUDE);
  });

  it("rejects any other type and writes nothing", () => {
    const { file, editor } = virtualProject();

    expect(() => editor.add({ name: "wiki", description: "Wiki", type: "docs" })).toThrow(/wiki\.include/);
    expect(file.text).toBeNull();
  });
});

describe("ProjectConfigDir#readDocDriftIgnoreScopes — beside a recipes collection", () => {
  it("an ignoring sibling's scope yields the recipe files it does not index", () => {
    const text = [
      "collections:",
      "  docs:",
      "    description: Docs",
      "    type: docs",
      '    include: ["**/*.md"]',
      "    docDrift: { ignore: true }",
      "  rules:",
      "    description: Project rules",
      "    type: recipes",
      "    exclude: [old/**]",
      "",
    ].join("\n");

    expect(virtualProject(text).dir.readDocDriftIgnoreScopes()).toEqual([
      { include: ["**/*.md"], exclude: [], yieldsTo: [{ include: RECIPES_INCLUDE, exclude: ["old/**"] }] },
    ]);
  });
});

describe("collections.yml — the main collection", () => {
  const mainOf = (type: string) => virtualProject(`collections:\n  main:\n    type: ${type}\n`).dir;

  it("rejects type recipes: recipes are a sub-collection", () => {
    const read = () => mainOf("recipes").readCollections();

    expect(read).toThrow(ProjectConfigError);
    expect(read).toThrow(/main\.type: recipes must be a sub-collection/);
  });

  it.each(OTHER_TYPES)("accepts type %s", (type) => {
    expect(mainOf(type).readCollections().main.type).toBe(type);
  });
});
