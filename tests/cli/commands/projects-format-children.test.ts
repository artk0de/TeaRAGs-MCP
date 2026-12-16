import { describe, expect, it } from "vitest";

import { formatProjectsTable } from "../../../src/cli/commands/projects-format.js";
import { createColorizer } from "../../../src/cli/infra/color.js";
import type { CollectionEntry } from "../../../src/core/api/public/index.js";

const NOW = new Date("2026-12-16T12:00:00Z");
const plain = createColorizer({ env: { NO_COLOR: "1" }, isTTY: false });

function entry(over: Partial<CollectionEntry>): CollectionEntry {
  return {
    collectionName: "code_par",
    path: "/home/u/proj",
    embeddingModel: "m",
    embeddingDimensions: 768,
    qdrantUrl: "http://127.0.0.1:50000",
    indexedAt: NOW.toISOString(),
    teaRagsVersion: "1.28.0",
    chunksCount: 100,
    name: "proj",
    ...over,
  };
}

const child = (name: string): CollectionEntry =>
  entry({ collectionName: `code_par__${name}`, name: null, parent: "code_par", childName: name });

describe("formatProjectsTable — sub-collection children (fl2q.2.9)", () => {
  const rows = (out: string) => out.split("\n").filter((line) => line.trim() !== "");

  it("prints each child indented under its parent, whatever the registry order", () => {
    const out = formatProjectsTable(
      [
        child("tests"),
        entry({ name: "other", collectionName: "code_oth", path: "/home/u/other" }),
        entry({}),
        child("docs"),
      ],
      { now: NOW, colorizer: plain, home: "/home/u" },
    );
    const body = rows(out).slice(1);
    const at = (needle: RegExp) => body.findIndex((line) => needle.test(line));
    expect(at(/^ *other\b/)).toBe(0);
    expect(at(/^ *proj\b/)).toBe(1);
    expect(body[2]).toMatch(/^ {2}└ docs\b/);
    expect(body[3]).toMatch(/^ {2}└ tests\b/);
  });

  it("children sharing the parent's path are not flagged as duplicate paths", () => {
    const out = formatProjectsTable([entry({}), child("docs")], { now: NOW, colorizer: plain, home: "/home/u" });
    expect(out).not.toContain("⧉");
    expect(out).not.toContain("(no name)");
  });

  it("a registry without children renders as before", () => {
    const out = formatProjectsTable([entry({})], { now: NOW, colorizer: plain, home: "/home/u" });
    expect(out).not.toContain("└");
  });
});
