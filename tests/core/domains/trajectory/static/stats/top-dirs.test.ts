import { describe, expect, it } from "vitest";

import {
  STATS_ACCUMULATOR_KEYS,
  type PointContext,
  type StatsPoint,
} from "../../../../../../src/core/contracts/types/stats-accumulator.js";
import {
  staticStatsAccumulators,
  TopDirsAccumulator,
} from "../../../../../../src/core/domains/trajectory/static/stats/index.js";

function ctx(relPath: string): PointContext {
  return { pointChunkType: "function", lang: "typescript", isCodeLanguage: true, relPath, scope: "source" };
}

const POINT: StatsPoint = { payload: {} };

describe("TopDirsAccumulator", () => {
  it("counts distinct files per top-level dir (two chunks of one file count once)", () => {
    const acc = new TopDirsAccumulator();
    acc.accept(POINT, ctx("src/a.ts"));
    acc.accept(POINT, ctx("src/a.ts"));
    acc.accept(POINT, ctx("src/b.ts"));
    acc.accept(POINT, ctx("docs/x.md"));
    expect(acc.result()).toEqual([
      { dir: "src", files: 2 },
      { dir: "docs", files: 1 },
    ]);
  });

  it("puts files without a slash under '.'", () => {
    const acc = new TopDirsAccumulator();
    acc.accept(POINT, ctx("README.md"));
    acc.accept(POINT, ctx("package.json"));
    expect(acc.result()).toEqual([{ dir: ".", files: 2 }]);
  });

  it("keeps the top 5 and breaks ties by dir name", () => {
    const acc = new TopDirsAccumulator();
    for (const d of ["g", "f", "e", "d", "c", "b", "a"]) acc.accept(POINT, ctx(`${d}/x.ts`));
    acc.accept(POINT, ctx("z/1.ts"));
    acc.accept(POINT, ctx("z/2.ts"));
    expect(acc.result()).toEqual([
      { dir: "z", files: 2 },
      { dir: "a", files: 1 },
      { dir: "b", files: 1 },
      { dir: "c", files: 1 },
      { dir: "d", files: 1 },
    ]);
  });

  it("ignores points without relPath", () => {
    const acc = new TopDirsAccumulator();
    acc.accept(POINT, ctx(""));
    expect(acc.result()).toEqual([]);
  });

  it("is registered under TOP_DIRS", () => {
    expect(staticStatsAccumulators.map((d) => d.key)).toContain(STATS_ACCUMULATOR_KEYS.TOP_DIRS);
  });
});
