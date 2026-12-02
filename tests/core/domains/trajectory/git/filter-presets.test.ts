import { describe, expect, it } from "vitest";

import { payloadMatchesFilter } from "../../../../../src/core/adapters/qdrant/filters/payload-match.js";
import { compileFilterPreset } from "../../../../../src/core/domains/trajectory/filter-presets/compiler.js";
import { GIT_FILTER_PRESETS } from "../../../../../src/core/domains/trajectory/git/filter-presets/index.js";

const byName = (n: string) => GIT_FILTER_PRESETS.find((p) => p.name === n)!;

const NOW = 1_800_000_000;
const DAY = 86_400;

describe("git filter presets", () => {
  it("all require the git trajectory", () => {
    for (const p of GIT_FILTER_PRESETS) expect(p.requires).toContain("git");
  });

  it("godMethods: chunk churnRatio >= 0.8 AND file commitCount >= p50 (fallback 5)", () => {
    const f = compileFilterPreset(byName("godMethods"), undefined, "chunk");
    expect(f.must).toContainEqual({ key: "git.chunk.churnRatio", range: { gte: 0.8 } });
    expect(f.must).toContainEqual({ key: "git.file.commitCount", range: { gte: 5 } });
  });

  it("panicZone: recency required + at-least-one of bugFix/volatility (nested should)", () => {
    const f = compileFilterPreset(byName("panicZone"), undefined, "file");
    expect(f.must).toContainEqual({ key: "git.file.recencyWeightedFreq", range: { gte: 1 } });
    const should = (f.must as { should?: unknown[] }[]).find((c) => "should" in c)?.should;
    expect(should).toContainEqual({ key: "git.file.bugFixRate", range: { gte: 30 } });
    expect(should).toContainEqual({ key: "git.file.churnVolatility", range: { gte: 25 } });
  });

  it("freshLegacyEdits: old file (age p75 fb60 → stamp lte now−60d) + fresh chunk (age ≤7 → stamp gte now−7d)", () => {
    const f = compileFilterPreset(byName("freshLegacyEdits"), undefined, "file", NOW);
    expect(f.must).toContainEqual({ key: "git.file.lastModifiedAt", range: { gt: 0, lte: NOW - 60 * DAY } });
    expect(f.must).toContainEqual({ key: "git.chunk.lastModifiedAt", range: { gte: NOW - 7 * DAY } });
  });

  it("fragileSilo: positively established sole owner + churning chunk", () => {
    const f = compileFilterPreset(byName("fragileSilo"), undefined, "chunk");
    expect(f.must).toContainEqual({ key: "git.file.blameContributorCount", match: { value: 1 } });
    expect(f.must).toContainEqual({ key: "git.chunk.commitCount", range: { gte: 5 } });
  });

  it.each([
    ["unavailable blame", { blameContributorCount: 0, blameDominantAuthor: "unknown", blameAuthors: [] }, false],
    ["missing blame", {}, false],
    ["established sole owner", { blameContributorCount: 1, blameDominantAuthor: "Ada", blameAuthors: ["Ada"] }, true],
    ["shared ownership", { blameContributorCount: 2, blameAuthors: ["Ada", "Lin"] }, false],
  ])("fragileSilo population: %s", (_name, ownership, expected) => {
    const filter = compileFilterPreset(byName("fragileSilo"), undefined, "chunk");
    const payload = { git: { file: ownership, chunk: { commitCount: 20 } } };
    expect(payloadMatchesFilter(payload, { ...filter })).toBe(expected);
    expect(payload.git.file).toEqual(ownership);
  });
});
