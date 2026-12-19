/**
 * `suggestCollections` (bd tea-rags-mcp-ghdvs.2, spec §9 "suggest"): deterministic
 * sub-collection proposals over the admitted file set — docs, agent docs, tests and
 * a backend/frontend split — each with the embedding model its own code-line shares
 * select. Pure: the caller supplies `{ relativePath, lines }`.
 */

import { describe, expect, it } from "vitest";

import { selectEmbeddingModelForLanguages } from "../../../../../src/core/adapters/embeddings/model-choice.js";
import {
  SUGGEST_MIN_AGENT_FILES,
  SUGGEST_MIN_DOC_FILES,
  SUGGEST_MIN_SPLIT_SHARE,
  SUGGEST_MIN_TEST_FILES,
  suggestCollections,
  type CollectionSuggestion,
  type SuggestInputFile,
} from "../../../../../src/core/api/internal/ops/collection-suggest-ops.js";
import type { CollectionDeclaration } from "../../../../../src/core/contracts/types/project-config.js";
import { languageTestFileConventions } from "../../../../../src/core/domains/language/index.js";
import { testPathPatterns } from "../../../../../src/core/primitives/paths/index.js";

function many(count: number, path: (i: number) => string, lines = 10): SuggestInputFile[] {
  return Array.from({ length: count }, (_, i) => ({ relativePath: path(i), lines }));
}

function declaration(name: string, include: string[]): CollectionDeclaration {
  return { name, description: name, type: "other", include, exclude: [], env: {} };
}

const markdownChoice = {
  model: { id: "ibm-granite/granite-embedding-311m-multilingual-r2" },
  rule: "docs collection → granite-embedding-311m-multilingual-r2 (text model)",
};
const rubyChoice = selectEmbeddingModelForLanguages({ ruby: 1 });
const typescriptChoice = selectEmbeddingModelForLanguages({ typescript: 1 });

const DOCS: CollectionSuggestion = {
  name: "docs",
  description: "Markdown documentation",
  type: "docs",
  include: ["**/*.md"],
  exclude: ["**/CLAUDE.md", "**/AGENTS.md"],
  files: 10,
  model: markdownChoice.model.id,
  rule: markdownChoice.rule,
};

const AGENT_DOCS: CollectionSuggestion = {
  name: "agent-docs",
  description: "agent instruction files (CLAUDE.md, AGENTS.md)",
  type: "docs",
  include: ["**/CLAUDE.md", "**/AGENTS.md"],
  exclude: [],
  files: 2,
  model: markdownChoice.model.id,
  rule: markdownChoice.rule,
};

describe("suggestCollections", () => {
  it("exports the thresholds the rules apply", () => {
    expect([SUGGEST_MIN_DOC_FILES, SUGGEST_MIN_AGENT_FILES, SUGGEST_MIN_TEST_FILES, SUGGEST_MIN_SPLIT_SHARE]).toEqual([
      10, 2, 20, 0.2,
    ]);
  });

  it("proposes docs and agent-docs at their thresholds, sorted by files desc", () => {
    const files = [
      ...many(10, (i) => `docs/page-${i}.md`),
      { relativePath: "CLAUDE.md", lines: 40 },
      { relativePath: "src/AGENTS.md", lines: 40 },
    ];

    expect(suggestCollections(files, [])).toEqual([DOCS, AGENT_DOCS]);
  });

  it("proposes neither just below the doc and agent thresholds", () => {
    const files = [...many(9, (i) => `docs/page-${i}.md`), { relativePath: "CLAUDE.md", lines: 40 }];

    expect(suggestCollections(files, [])).toEqual([]);
  });

  it("proposes tests over the test globs of the languages present", () => {
    const files = [...many(20, (i) => `spec/models/m${i}_spec.rb`), { relativePath: "lib/app.rb", lines: 100 }];
    const include = testPathPatterns({ ruby: languageTestFileConventions().ruby }).all;

    expect(suggestCollections(files, [])).toEqual([
      {
        name: "tests",
        description: "test files",
        type: "tests",
        include,
        exclude: [],
        files: 20,
        model: rubyChoice.model.id,
        rule: rubyChoice.rule,
      },
    ]);
  });

  it("proposes no tests collection just below the test threshold", () => {
    const files = [...many(19, (i) => `spec/models/m${i}_spec.rb`), { relativePath: "lib/app.rb", lines: 100 }];

    expect(suggestCollections(files, [])).toEqual([]);
  });

  it("splits top-level dirs whose majority languages differ, one collection per dir", () => {
    const files = [
      ...many(4, (i) => `backend/app/m${i}.rb`, 150),
      ...many(3, (i) => `Web_App/src/c${i}.ts`, 100),
      { relativePath: "README.md", lines: 30 },
    ];

    expect(suggestCollections(files, [])).toEqual([
      {
        name: "backend",
        description: "backend/ — ruby code",
        type: "code",
        include: ["backend/**"],
        exclude: [],
        files: 4,
        model: rubyChoice.model.id,
        rule: rubyChoice.rule,
      },
      {
        name: "web-app",
        description: "Web_App/ — typescript code",
        type: "code",
        include: ["Web_App/**"],
        exclude: [],
        files: 3,
        model: typescriptChoice.model.id,
        rule: typescriptChoice.rule,
      },
    ]);
  });

  it("routes a ruby-majority dir to the model the catalog selects for ruby", () => {
    const files = [...many(4, (i) => `backend/m${i}.rb`, 150), ...many(3, (i) => `frontend/c${i}.ts`, 100)];

    const backend = suggestCollections(files, []).find((s) => s.name === "backend");

    expect(backend?.model).toBe(selectEmbeddingModelForLanguages({ ruby: 1 }).model.id);
  });

  it("does not split two dirs sharing a majority language", () => {
    const files = [...many(4, (i) => `api/m${i}.rb`, 150), ...many(3, (i) => `worker/w${i}.rb`, 100)];

    expect(suggestCollections(files, [])).toEqual([]);
  });

  it("does not split when only one dir holds the minimum share of code lines", () => {
    const files = [...many(17, (i) => `backend/m${i}.rb`, 50), ...many(3, (i) => `frontend/c${i}.ts`, 50)];

    expect(suggestCollections(files, [])).toEqual([]);
  });

  it("keeps the first rule's proposal when a split dir sanitises to an earlier name", () => {
    const files = [
      ...many(10, (i) => `handbook/page-${i}.md`),
      ...many(4, (i) => `Docs/m${i}.rb`, 150),
      ...many(3, (i) => `web/c${i}.ts`, 100),
    ];

    expect(suggestCollections(files, []).map((s) => [s.name, s.type])).toEqual([
      ["docs", "docs"],
      ["web", "code"],
    ]);
  });

  it("drops a proposal whose name is already declared", () => {
    const files = [
      ...many(10, (i) => `docs/page-${i}.md`),
      { relativePath: "CLAUDE.md", lines: 40 },
      { relativePath: "src/AGENTS.md", lines: 40 },
    ];

    expect(suggestCollections(files, [declaration("docs", ["handbook/**"])])).toEqual([AGENT_DOCS]);
  });

  it("drops a proposal whose include set equals a declared collection's", () => {
    const files = [
      ...many(10, (i) => `docs/page-${i}.md`),
      { relativePath: "CLAUDE.md", lines: 40 },
      { relativePath: "src/AGENTS.md", lines: 40 },
    ];

    expect(suggestCollections(files, [declaration("instructions", ["**/AGENTS.md", "**/CLAUDE.md"])])).toEqual([DOCS]);
  });
});
