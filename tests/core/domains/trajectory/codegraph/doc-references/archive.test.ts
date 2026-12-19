import { describe, expect, it } from "vitest";

import { isArchiveDoc } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

describe("isArchiveDoc", () => {
  it("takes plans, specs and the plugin benchmark records as archive, nothing else", () => {
    expect(isArchiveDoc("docs/superpowers/plans/2026-01-01-x.md")).toBe(true);
    expect(isArchiveDoc("docs/superpowers/specs/2026-01-01-x.md")).toBe(true);
    expect(isArchiveDoc(".claude-plugin/.benchmarks/2026-12-01/report.md")).toBe(true);
    expect(isArchiveDoc(".claude-plugin/tea-rags/skills/explore/SKILL.md")).toBe(false);
    expect(isArchiveDoc("docs/guide.md")).toBe(false);
  });
});
