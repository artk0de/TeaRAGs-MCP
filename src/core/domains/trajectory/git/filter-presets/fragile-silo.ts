import type { FilterPresetDef } from "../../../../contracts/types/filter-preset.js";

export const fragileSiloFilterPreset: FilterPresetDef = {
  name: "fragileSilo",
  description:
    "Established single-owner files with frequently-churning chunks; missing or zero blame ownership is excluded.",
  requires: ["git"],
  conditions: [
    { signal: "git.file.blameContributorCount", op: "eq", value: 1 },
    { signal: "git.chunk.commitCount", op: "gte", value: { percentile: "p75", fallback: 5 } },
  ],
};
