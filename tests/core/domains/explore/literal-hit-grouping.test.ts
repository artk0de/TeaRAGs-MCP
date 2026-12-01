/**
 * `groupHitsByChunk` (bd tea-rags-mcp-d0z7b.6): the hit lines `find_symbol(contains:)`
 * matched, folded into the members that enclose them — the smallest covering
 * chunk, a `#partN` window rather than its whole, a class header for a class-body
 * line no member covers — and the lines no chunk encloses reported per file.
 */

import { describe, expect, it } from "vitest";

import { CONTAINS_UNCOVERED_TEXT_MAX_LINES } from "../../../../src/core/contracts/types/contains-match.js";
import type { ScrollChunk } from "../../../../src/core/domains/explore/chunk-grouping/types.js";
import { groupHitsByChunk } from "../../../../src/core/domains/explore/literal-hit-grouping.js";

const FILE = "src/foo.ts";

function chunk(id: string, startLine: number, endLine: number, extra: Record<string, unknown> = {}): ScrollChunk {
  return { id, payload: { relativePath: FILE, startLine, endLine, ...extra } };
}

function byFile(...chunks: ScrollChunk[]): Map<string, ScrollChunk[]> {
  return new Map([[FILE, chunks]]);
}

const ids = (members: { chunk: ScrollChunk }[]) => members.map((m) => m.chunk.id);

describe("groupHitsByChunk", () => {
  it("answers the smallest chunk covering a hit line", () => {
    const klass = chunk("class", 1, 40, { symbolId: "Foo" });
    const method = chunk("method", 10, 20, { symbolId: "Foo#bar", parentSymbolId: "Foo" });

    const { members, uncovered } = groupHitsByChunk([{ relativePath: FILE, line: 12 }], byFile(klass, method));

    expect(ids(members)).toEqual(["method"]);
    expect(members[0].hitLines).toEqual([12]);
    expect(uncovered).toEqual([]);
  });

  it("answers the #partN window holding the line, not another part", () => {
    const part1 = chunk("p1", 10, 59, { symbolId: "Foo#big#part1", parentSymbolId: "Foo" });
    const part2 = chunk("p2", 60, 110, { symbolId: "Foo#big#part2", parentSymbolId: "Foo" });

    const { members } = groupHitsByChunk([{ relativePath: FILE, line: 75 }], byFile(part1, part2));

    expect(ids(members)).toEqual(["p2"]);
  });

  it("answers the class header chunk for a class-body line between members", () => {
    const header = chunk("header", 1, 4, { symbolId: "Foo" });
    const first = chunk("first", 6, 10, { symbolId: "Foo#a", parentSymbolId: "Foo" });
    const second = chunk("second", 14, 20, { symbolId: "Foo#b", parentSymbolId: "Foo" });

    const { members, uncovered } = groupHitsByChunk([{ relativePath: FILE, line: 12 }], byFile(header, first, second));

    expect(ids(members)).toEqual(["header"]);
    expect(members[0].hitLines).toEqual([12]);
    expect(uncovered).toEqual([]);
  });

  it("dedupes hits of one chunk into one member with every hit line, in line order", () => {
    const method = chunk("method", 10, 20, { symbolId: "bar" });

    const { members } = groupHitsByChunk(
      [
        { relativePath: FILE, line: 18 },
        { relativePath: FILE, line: 11 },
        { relativePath: FILE, line: 18 },
      ],
      byFile(method),
    );

    expect(members).toHaveLength(1);
    expect(members[0].hitLines).toEqual([11, 18]);
  });

  it("reports hits no chunk covers as uncovered, per file, lines in order", () => {
    const method = chunk("method", 10, 20, { symbolId: "bar" });
    const hits = [
      { relativePath: FILE, line: 30 },
      { relativePath: FILE, line: 2 },
      { relativePath: "config/app.yml", line: 4 },
    ];

    const { members, uncovered } = groupHitsByChunk(hits, byFile(method));

    expect(members).toEqual([]);
    expect(uncovered).toEqual([
      { relativePath: "config/app.yml", lines: [4] },
      { relativePath: FILE, lines: [2, 30] },
    ]);
  });

  // bd tea-rags-mcp-84flz: config/DSL hits close without a read; a lockfile hit must not flood the answer.
  it("quotes uncovered line texts aligned with lines, up to the per-answer quota across files", () => {
    const first = Array.from({ length: CONTAINS_UNCOVERED_TEXT_MAX_LINES - 1 }, (_, i) => ({
      relativePath: "a/config.yml",
      line: i + 1,
      text: `key_${String(i + 1)}: needle`,
    }));
    const second = [1, 2, 3].map((line) => ({ relativePath: "b/lock.json", line, text: `"needle_${String(line)}"` }));

    const { uncovered } = groupHitsByChunk([...second, ...first], new Map());

    expect(uncovered[0]).toEqual({
      relativePath: "a/config.yml",
      lines: first.map((hit) => hit.line),
      lineTexts: first.map((hit) => hit.text),
    });
    expect(uncovered[1]).toEqual({ relativePath: "b/lock.json", lines: [1, 2, 3], lineTexts: ['"needle_1"'] });
  });

  it("quotes a repeated hit line once", () => {
    const hits = [
      { relativePath: "a.yml", line: 4, text: "x: needle" },
      { relativePath: "a.yml", line: 4, text: "x: needle" },
    ];

    expect(groupHitsByChunk(hits, new Map()).uncovered).toEqual([
      { relativePath: "a.yml", lines: [4], lineTexts: ["x: needle"] },
    ]);
  });

  it("orders members by relativePath, then startLine", () => {
    const later = chunk("later", 30, 40, { symbolId: "later" });
    const earlier = chunk("earlier", 1, 5, { symbolId: "earlier" });
    const other: ScrollChunk = { id: "other", payload: { relativePath: "src/a.ts", startLine: 50, endLine: 60 } };
    const chunksByFile = new Map([
      [FILE, [later, earlier]],
      ["src/a.ts", [other]],
    ]);

    const { members } = groupHitsByChunk(
      [
        { relativePath: FILE, line: 35 },
        { relativePath: FILE, line: 2 },
        { relativePath: "src/a.ts", line: 55 },
      ],
      chunksByFile,
    );

    expect(ids(members)).toEqual(["other", "earlier", "later"]);
  });

  it("orders code members before documentation members, each group by relativePath then startLine", () => {
    const plan: ScrollChunk = {
      id: "plan",
      payload: { relativePath: "docs/plan.md", startLine: 1, endLine: 10, isDocumentation: true },
    };
    const guide: ScrollChunk = {
      id: "guide",
      payload: { relativePath: "docs/guide.md", startLine: 1, endLine: 10, isDocumentation: true },
    };
    const code = chunk("code", 1, 10, { symbolId: "code" });
    const chunksByFile = new Map([
      ["docs/plan.md", [plan]],
      ["docs/guide.md", [guide]],
      [FILE, [code]],
    ]);

    const { members } = groupHitsByChunk(
      [
        { relativePath: "docs/plan.md", line: 2 },
        { relativePath: "docs/guide.md", line: 2 },
        { relativePath: FILE, line: 2 },
      ],
      chunksByFile,
    );

    expect(ids(members)).toEqual(["code", "guide", "plan"]);
  });

  it("ignores chunks without a line range", () => {
    const rangeless: ScrollChunk = { id: "doc", payload: { relativePath: FILE } };

    const { members, uncovered } = groupHitsByChunk([{ relativePath: FILE, line: 3 }], byFile(rangeless));

    expect(members).toEqual([]);
    expect(uncovered).toEqual([{ relativePath: FILE, lines: [3] }]);
  });
});
