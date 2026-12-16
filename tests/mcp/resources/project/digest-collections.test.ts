import { describe, expect, it } from "vitest";

import type { CollectionEntry } from "../../../../src/core/api/public/index.js";
import { collectionCatalogRowsOf } from "../../../../src/core/api/public/project-format.js";
import { formatAgentDigest } from "../../../../src/mcp/resources/project/digest.js";
import type { ProjectDigestData } from "../../../../src/mcp/resources/project/types.js";

const NOW = new Date("2026-12-16T12:00:00Z");
const PARENT = "code_dig00001";

function entry(fields: Partial<CollectionEntry> = {}): CollectionEntry {
  return {
    collectionName: PARENT,
    path: "/repo",
    name: "proj",
    embeddingModel: "m1",
    embeddingDimensions: 384,
    qdrantUrl: "http://q",
    indexedAt: "2026-12-16T11:00:00.000Z",
    teaRagsVersion: "1.0.0",
    chunksCount: 10,
    filesCount: 40,
    ...fields,
  };
}

function child(name: string, filesCount: number, description = `${name} collection`): CollectionEntry {
  return entry({
    collectionName: `${PARENT}__${name}`,
    name: null,
    parent: PARENT,
    childName: name,
    description,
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

const TAIL = /^\+(\d+) more — list_projects\(project, collection: "<name>"\)$/;

describe("formatAgentDigest — collection lines (fl2q.2.9)", () => {
  it("a project without children prints no collection line (pin)", () => {
    expect(formatAgentDigest(data(), NOW)).toBe(formatAgentDigest(data([]), NOW));
    expect(formatAgentDigest(data(), NOW)).not.toContain("[code]");
  });

  it("prints one registry line per collection, main included, sorted by files desc", () => {
    const rows = collectionCatalogRowsOf(entry({ filesCount: 40 }), [child("docs", 7), child("tests", 90)]);
    const out = formatAgentDigest(data(rows), NOW);
    const lines = out.trimEnd().split("\n").slice(-3);
    expect(lines).toEqual([
      "tests [docs] — tests collection · 90 files · m1",
      "main [code] — everything not in a sub-collection · 40 files · m1",
      "docs [docs] — docs collection · 7 files · m1",
    ]);
  });

  it("caps at 8 collection lines plus the more-tail", () => {
    const children = Array.from({ length: 12 }, (_, i) => child(`c${String(i).padStart(2, "0")}`, 100 - i, "d"));
    const out = formatAgentDigest(data(collectionCatalogRowsOf(entry({ filesCount: 0 }), children)), NOW);
    const lines = out.trimEnd().split("\n");
    const tailIndex = lines.findIndex((line) => TAIL.test(line));
    expect(tailIndex).toBeGreaterThan(0);
    const shown = lines.slice(0, tailIndex).filter((line) => line.endsWith(" files · m1"));
    expect(shown).toHaveLength(8);
    expect(Number(TAIL.exec(lines[tailIndex] ?? "")?.[1])).toBe(13 - 8);
  });

  it("caps the collection lines at 800 characters", () => {
    const children = Array.from({ length: 8 }, (_, i) => child(`c${i}`, 100 - i, "x".repeat(100)));
    const out = formatAgentDigest(data(collectionCatalogRowsOf(entry({ filesCount: 0 }), children)), NOW);
    const lines = out.trimEnd().split("\n");
    const first = lines.findIndex((line) => line.startsWith("c0 "));
    const block = lines.slice(first).join("\n");
    expect(block.length).toBeLessThanOrEqual(800);
    expect(lines.at(-1)).toMatch(TAIL);
  });
});
