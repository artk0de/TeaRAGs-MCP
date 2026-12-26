import { existsSync } from "node:fs";
import { join } from "node:path";

import type { BoundaryLinterDetection } from "../../../contracts/types/boundary-linter.js";

/** In ESLint's own lookup order. */
const FLAT_CONFIG_FILES = ["js", "mjs", "cjs", "ts", "mts", "cts"].map((extension) => `eslint.config.${extension}`);
const LEGACY_CONFIG_FILES = [
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.yaml",
  ".eslintrc.yml",
  ".eslintrc.json",
  ".eslintrc",
];

export function detectEslintConfig(root: string): BoundaryLinterDetection {
  const isPresent = (fileName: string): boolean => existsSync(join(root, fileName));
  const flatConfig = FLAT_CONFIG_FILES.find(isPresent);
  if (flatConfig !== undefined) return { state: "supported", configPath: flatConfig };
  const legacyConfig = LEGACY_CONFIG_FILES.find(isPresent);
  if (legacyConfig === undefined) return { state: "absent" };
  return {
    state: "unsupported",
    configPath: legacyConfig,
    reason: "the generated rule needs ESLint's flat config (eslint.config.js); this project uses the legacy format",
  };
}
