import { existsSync } from "node:fs";
import { join } from "node:path";

import type { BoundaryFileOwnership, BoundaryLinterDetection } from "../../../contracts/types/boundary-linter.js";
import { findLegacyConfig, findNestedConfigs, FLAT_CONFIG_FILES } from "./config-files.js";

const flatConfigIn = (directory: string): string | undefined =>
  FLAT_CONFIG_FILES.find((fileName) => existsSync(join(directory, fileName)));

/** Nested configs are looked for only when the root has none. */
export function detectEslintConfig(root: string, ownsFile?: BoundaryFileOwnership): BoundaryLinterDetection {
  const flatConfig = flatConfigIn(root);
  if (flatConfig !== undefined) return { state: "supported", configPath: flatConfig };
  const legacyConfig = findLegacyConfig(root);
  if (legacyConfig !== undefined) {
    return {
      state: "unsupported",
      configPath: legacyConfig,
      reason: "the generated rule needs ESLint's flat config (eslint.config.js); this project uses the legacy format",
    };
  }
  const [nestedConfig] = findNestedConfigs(
    root,
    (directory) => flatConfigIn(directory) ?? findLegacyConfig(directory),
    ownsFile,
  );
  if (nestedConfig === undefined) return { state: "absent" };
  return {
    state: "unsupported",
    configPath: nestedConfig,
    reason:
      "ESLint is configured only below the project root; the generated rule needs a flat config at the project root (eslint.config.js)",
  };
}

/** Every flat config that may have to load the generated rule, root first. */
export function findEslintFlatConfigs(root: string, ownsFile?: BoundaryFileOwnership): string[] {
  const rootConfig = flatConfigIn(root);
  const nested = findNestedConfigs(root, flatConfigIn, ownsFile);
  return rootConfig === undefined ? nested : [rootConfig, ...nested];
}
