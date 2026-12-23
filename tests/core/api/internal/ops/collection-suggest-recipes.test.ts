/** `collections suggest` and the declared env of a recipes collection (hyp8y.1.2). */
import { describe, expect, it } from "vitest";

import {
  suggestCollections,
  withCollectionEnvDefaults,
  type SuggestInputFile,
} from "../../../../../src/core/api/internal/ops/collection-suggest-ops.js";
import type { CollectionDeclaration } from "../../../../../src/core/contracts/types/project-config.js";

const files = (...paths: string[]): SuggestInputFile[] => paths.map((relativePath) => ({ relativePath, lines: 10 }));
const guides = Array.from({ length: 10 }, (_, i) => `docs/guide-${i}.md`);

describe("suggestCollections — recipes", () => {
  it("proposes one for a recipes directory holding markdown", () => {
    const [proposal, ...rest] = suggestCollections(files("recipes/api/retry.md", "src/a.ts"), []);

    expect(rest).toEqual([]);
    expect(proposal).toMatchObject({
      name: "recipes",
      type: "recipes",
      include: ["recipes/**/*.md"],
      exclude: [],
      files: 1,
      model: "ibm-granite/granite-embedding-english-r2",
    });
    expect(proposal.description).not.toBe("");
  });

  it("proposes none for a recipes directory without markdown", () => {
    expect(suggestCollections(files("src/recipes/soup.ts"), [])).toEqual([]);
  });

  it("proposes none for a recipes directory below the root", () => {
    expect(suggestCollections(files("packages/api/recipes/retry.md"), [])).toEqual([]);
  });

  it("counts a recipe file for the recipes proposal only", () => {
    const proposals = suggestCollections(files(...guides, "recipes/retry.md"), []);

    expect(proposals.map(({ name, files: routed }) => [name, routed])).toEqual([
      ["docs", 10],
      ["recipes", 1],
    ]);
  });

  it("counts a docs proposal without the files a declared recipes collection takes", () => {
    const declared: CollectionDeclaration = {
      name: "team-rules",
      description: "rules",
      type: "recipes",
      include: ["team/**/*.md"],
      exclude: [],
      env: {},
    };

    const docs = suggestCollections(files(...guides, "team/retry.md"), [declared]).find(({ name }) => name === "docs");

    expect(docs).toMatchObject({ files: 10, include: ["**/*.md"], exclude: ["**/CLAUDE.md", "**/AGENTS.md"] });
  });
});

describe("withCollectionEnvDefaults — recipes", () => {
  it("declares codegraph off beside the embedding runtime", () => {
    expect(withCollectionEnvDefaults("recipes", {}, () => ({ LLAMA_SERVER_MANAGED: "true" }))).toEqual({
      EMBEDDING_MODEL: "ibm-granite/granite-embedding-english-r2",
      CODEGRAPH_ENABLED: "false",
    });
  });

  it("declares codegraph off without a project env", () => {
    expect(withCollectionEnvDefaults("recipes", {})).toEqual({ CODEGRAPH_ENABLED: "false" });
  });

  it("keeps a hand-written value", () => {
    expect(withCollectionEnvDefaults("recipes", { CODEGRAPH_ENABLED: "true" })).toEqual({ CODEGRAPH_ENABLED: "true" });
  });
});
