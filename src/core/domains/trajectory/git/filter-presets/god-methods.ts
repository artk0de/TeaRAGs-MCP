import type { FilterPresetDef } from "../../../../contracts/types/filter-preset.js";

export const godMethodsFilterPreset: FilterPresetDef = {
  name: "godMethods",
  description:
    "Chunks concentrating file commits (churnRatio >= 0.8) in frequently-committed files; not a size or complexity filter.",
  requires: ["git"],
  conditions: [
    { signal: "git.chunk.churnRatio", op: "gte", value: 0.8 },
    { signal: "git.file.commitCount", op: "gte", value: { percentile: "p50", fallback: 5 } },
  ],
};
