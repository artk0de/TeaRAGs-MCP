/**
 * A sub-collection's embedding-identity drift renders with its remedy scoped
 * to that collection (bd tea-rags-mcp-bp46g.2): the force rebuild of a child
 * is `--collection <name> --force`, never a rebuild of the whole project.
 */

import { describe, expect, it } from "vitest";

import { formatEmbeddingIdentityDriftLine } from "../../../../src/core/api/public/index.js";
import { formatCollectionIdentityDriftLines } from "../../../../src/core/api/public/project-format.js";
import type { EmbeddingIdentityDrift } from "../../../../src/core/contracts/types/project-config.js";

const drift: EmbeddingIdentityDrift = {
  key: "EMBEDDING_MODEL",
  declared: "model-docs-next",
  indexed: "model-docs",
  source: "collections.yml",
};

describe("formatEmbeddingIdentityDriftLine — collection target (bp46g.2)", () => {
  it("scopes the remedy to the named collection", () => {
    expect(formatEmbeddingIdentityDriftLine(drift, { project: "proj", path: "/repo", collection: "docs" })).toBe(
      "[config] declared EMBEDDING_MODEL=model-docs-next (collections.yml), index built with model-docs" +
        " — Run: tea-rags index-codebase --project proj --collection docs --force",
    );
  });

  it("without a collection the remedy is the project's rebuild (pin)", () => {
    expect(formatEmbeddingIdentityDriftLine(drift, { project: "proj", path: "/repo" })).toBe(
      "[config] declared EMBEDDING_MODEL=model-docs-next (collections.yml), index built with model-docs" +
        " — Run: tea-rags index-codebase --project proj --force",
    );
  });
});

describe("formatCollectionIdentityDriftLines (bp46g.2)", () => {
  it("tags each drift line with the collection name", () => {
    expect(formatCollectionIdentityDriftLines("docs", [drift], { project: "proj", path: "/repo" })).toEqual([
      "docs: [config] declared EMBEDDING_MODEL=model-docs-next (collections.yml), index built with model-docs" +
        " — Run: tea-rags index-codebase --project proj --collection docs --force",
    ]);
  });

  it("no drift → no line", () => {
    expect(formatCollectionIdentityDriftLines("docs", undefined, { project: "proj", path: "/repo" })).toEqual([]);
    expect(formatCollectionIdentityDriftLines("docs", [], { project: "proj", path: "/repo" })).toEqual([]);
  });
});
