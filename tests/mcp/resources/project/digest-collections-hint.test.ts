import { describe, expect, it } from "vitest";

import type { CollectionEntry } from "../../../../src/core/api/public/index.js";
import { collectionCatalogRowsOf } from "../../../../src/core/api/public/project-format.js";
import {
  DIGEST_COLLECTION_ADDRESSING_HINT,
  formatAgentDigest,
  formatFullDigest,
} from "../../../../src/mcp/resources/project/digest.js";
import type { ProjectDigestData } from "../../../../src/mcp/resources/project/types.js";

const NOW = new Date("2026-12-17T12:00:00Z");
const PARENT = "code_hint0001";

function entry(fields: Partial<CollectionEntry> = {}): CollectionEntry {
  return {
    collectionName: PARENT,
    path: "/repo",
    name: "proj",
    embeddingModel: "m1",
    embeddingDimensions: 384,
    qdrantUrl: "http://q",
    indexedAt: "2026-12-17T11:00:00.000Z",
    teaRagsVersion: "1.0.0",
    chunksCount: 10,
    filesCount: 40,
    ...fields,
  };
}

function child(name: string, filesCount: number): CollectionEntry {
  return entry({
    collectionName: `${PARENT}__${name}`,
    name: null,
    parent: PARENT,
    childName: name,
    description: `${name} collection`,
    collectionType: "docs",
    filesCount,
  });
}

function data(collections?: ProjectDigestData["collections"]): Parameters<typeof formatAgentDigest>[0] {
  return {
    path: "/repo",
    projectName: "proj",
    registry: entry(),
    status: null,
    metrics: null,
    drift: null,
    ...(collections ? { collections } : {}),
  };
}

describe("formatAgentDigest — collection addressing hint (1gc6b)", () => {
  it("the hint tells the agent a search without collection reads main, and how to address the others", () => {
    expect(DIGEST_COLLECTION_ADDRESSING_HINT).toContain("without `collection`");
    expect(DIGEST_COLLECTION_ADDRESSING_HINT).toContain("`main` only");
    expect(DIGEST_COLLECTION_ADDRESSING_HINT).toContain('`collection: "<name>"`');
    expect(DIGEST_COLLECTION_ADDRESSING_HINT).toContain('`"*"`');
    // The Codex digest fitter clips any line past 240 characters.
    expect(DIGEST_COLLECTION_ADDRESSING_HINT.length).toBeLessThanOrEqual(240);
    expect(DIGEST_COLLECTION_ADDRESSING_HINT).not.toContain("\n");
  });

  it("prints the hint once, right before the catalog, when the project has sub-collections", () => {
    const rows = collectionCatalogRowsOf(entry(), [child("docs", 7), child("agent-docs", 3)]);
    const lines = formatAgentDigest(data(rows), NOW).trimEnd().split("\n");
    const hintAt = lines.indexOf(DIGEST_COLLECTION_ADDRESSING_HINT);
    expect(hintAt).toBeGreaterThan(0);
    expect(lines.filter((line) => line === DIGEST_COLLECTION_ADDRESSING_HINT)).toHaveLength(1);
    expect(lines.slice(hintAt + 1)).toEqual([
      "main [code] — everything not in a sub-collection · 40 files · m1",
      "docs [docs] — docs collection · 7 files · m1",
      "agent-docs [docs] — agent-docs collection · 3 files · m1",
    ]);
  });

  it("a project without sub-collections prints no hint", () => {
    expect(formatAgentDigest(data(), NOW)).not.toContain(DIGEST_COLLECTION_ADDRESSING_HINT);
    expect(formatAgentDigest(data([]), NOW)).not.toContain(DIGEST_COLLECTION_ADDRESSING_HINT);
  });

  it("the human full digest carries no catalog, so no hint either", () => {
    const rows = collectionCatalogRowsOf(entry(), [child("docs", 7)]);
    const full = formatFullDigest(
      {
        ...data(rows),
        status: { isIndexed: true, status: "indexed", collectionName: PARENT, lastUpdated: NOW } as never,
      },
      NOW,
    );
    expect(full).not.toContain(DIGEST_COLLECTION_ADDRESSING_HINT);
  });
});

describe("formatAgentDigest — code-type children and graph tools (bp46g.5)", () => {
  it("the hint does not confine code to main: a child's code and its graph calls take the child's name", () => {
    // A `[code]` child (e.g. `frontend`, globs web/**) holds code absent from main.
    expect(DIGEST_COLLECTION_ADDRESSING_HINT).toContain("code included");
    expect(DIGEST_COLLECTION_ADDRESSING_HINT).toContain("graph tools too");
    expect(DIGEST_COLLECTION_ADDRESSING_HINT).not.toMatch(/a search without/);
  });
});
