import { describe, expect, it } from "vitest";

import type { PayloadSignalDescriptor } from "../../../../../src/core/contracts/types/trajectory.js";
import { computeCollectionStats } from "../../../../../src/core/domains/ingest/infra/collection-stats.js";
import { CODE_LANGUAGES } from "../../../../../src/core/domains/ingest/pipeline/chunker/language-config/index.js";
import { staticStatsAccumulators } from "../../../../../src/core/domains/trajectory/static/stats/index.js";

const signals: PayloadSignalDescriptor[] = [
  {
    key: "git.file.commitCount",
    type: "number",
    treeDependence: "history-only",
    description: "test",
    stats: { labels: { p25: "low", p50: "typical", p75: "high", p95: "extreme" } },
  },
];

function point(relativePath: string) {
  return { payload: { "git.file.commitCount": 1, language: "typescript", chunkType: "function", relativePath } };
}

describe("computeCollectionStats distributions.topDirs", () => {
  it("collects distinct files per top-level dir, root files under '.'", () => {
    const points = [
      point("src/a.ts"),
      point("src/a.ts"),
      point("src/b.ts"),
      point("src/c.ts"),
      point("tests/a.test.ts"),
      point("tests/b.test.ts"),
      point("docs/x.md"),
      point("README.md"),
    ];
    const result = computeCollectionStats(points, signals, staticStatsAccumulators, CODE_LANGUAGES);
    expect(result.distributions.topDirs).toEqual([
      { dir: "src", files: 3 },
      { dir: "tests", files: 2 },
      { dir: ".", files: 1 },
      { dir: "docs", files: 1 },
    ]);
  });

  it("yields an empty list for a collection with zero points", () => {
    const result = computeCollectionStats([], signals, staticStatsAccumulators, CODE_LANGUAGES);
    expect(result.distributions.topDirs).toEqual([]);
  });
});
