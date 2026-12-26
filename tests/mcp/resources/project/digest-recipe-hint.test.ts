import { describe, expect, it } from "vitest";

import type { CollectionEntry } from "../../../../src/core/api/public/index.js";
import { collectionCatalogRowsOf } from "../../../../src/core/api/public/project-format.js";
import {
  DIGEST_COLLECTION_ADDRESSING_HINT,
  DIGEST_COLLECTION_ADDRESSING_HINT_SKIPPING_RECIPES,
  DIGEST_RECIPE_LOOKUP_HINT,
  formatAgentDigest,
} from "../../../../src/mcp/resources/project/digest.js";

const NOW = new Date("2026-12-23T12:00:00Z");
const PARENT = "code_recipe001";

function entry(fields: Partial<CollectionEntry> = {}): CollectionEntry {
  return {
    collectionName: PARENT,
    path: "/repo",
    name: "proj",
    embeddingModel: "m1",
    embeddingDimensions: 384,
    qdrantUrl: "http://q",
    indexedAt: "2026-12-23T11:00:00.000Z",
    teaRagsVersion: "1.0.0",
    chunksCount: 10,
    filesCount: 40,
    ...fields,
  };
}

function child(name: string, collectionType: "docs" | "recipes", filesCount: number): CollectionEntry {
  return entry({
    collectionName: `${PARENT}__${name}`,
    name: null,
    parent: PARENT,
    childName: name,
    description: `${name} collection`,
    collectionType,
    filesCount,
  });
}

function digestLines(children: CollectionEntry[]): string[] {
  const data: Parameters<typeof formatAgentDigest>[0] = {
    path: "/repo",
    projectName: "proj",
    registry: entry(),
    status: null,
    metrics: null,
    drift: null,
    ...(children.length > 0 ? { collections: collectionCatalogRowsOf(entry(), children) } : {}),
  };
  return formatAgentDigest(data, NOW).trimEnd().split("\n");
}

describe("formatAgentDigest — recipe lookup hint (hyp8y.1.9)", () => {
  it("adds one hint line after the catalog and keeps the recipes collection's line", () => {
    const lines = digestLines([child("docs", "docs", 7), child("rules", "recipes", 3)]);
    expect(lines.slice(lines.indexOf(DIGEST_COLLECTION_ADDRESSING_HINT_SKIPPING_RECIPES) + 1)).toEqual([
      "main [code] — everything not in a sub-collection · 40 files · m1",
      "docs [docs] — docs collection · 7 files · m1",
      "rules [recipes] — rules collection · 3 files · m1",
      DIGEST_RECIPE_LOOKUP_HINT,
    ]);
    expect(lines).not.toContain(DIGEST_COLLECTION_ADDRESSING_HINT);
  });

  it("excuses an edit that changes no behaviour, which no project rule covers", () => {
    expect(DIGEST_RECIPE_LOOKUP_HINT).toContain("typo/comment → skip");
  });

  it("tells the call, its arguments and what a miss means", () => {
    expect(DIGEST_RECIPE_LOOKUP_HINT).toContain("1st edit in a folder → `find_recipe(");
    expect(DIGEST_RECIPE_LOOKUP_HINT).toContain("intent: <change there>");
    expect(DIGEST_RECIPE_LOOKUP_HINT).toContain("relativePath: <target>");
    expect(DIGEST_RECIPE_LOOKUP_HINT).toContain("`match: none`");
    expect(DIGEST_RECIPE_LOOKUP_HINT.length).toBeLessThanOrEqual(140);
  });

  it('the legend no longer promises recipes under "*"', () => {
    expect(DIGEST_COLLECTION_ADDRESSING_HINT_SKIPPING_RECIPES).toContain('`"*"` (skips recipes)');
    // Both lines survive the Codex digest fitter's 240-character clip.
    expect(DIGEST_COLLECTION_ADDRESSING_HINT_SKIPPING_RECIPES.length).toBeLessThanOrEqual(240);
  });

  it("a project without a recipes collection prints a byte-identical digest", () => {
    expect(digestLines([child("docs", "docs", 7)])).toEqual([
      "# tea-rags digest — proj",
      `project \`proj\` · collection \`${PARENT}\` — pass \`project: "proj"\` + \`path\` on tea-rags calls`,
      "index readiness and freshness unconfirmed; use get_index_status if needed",
      'collections — a call without `collection` reads `main` only; question about what another one holds (code included) → `collection: "<name>"` (graph tools too), unsure where → `"*"`',
      "main [code] — everything not in a sub-collection · 40 files · m1",
      "docs [docs] — docs collection · 7 files · m1",
    ]);
    expect(digestLines([])).toHaveLength(3);
  });
});
