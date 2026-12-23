/**
 * `tea-rags recipes misses`: the `find_recipe` lookups a project had no sure
 * rule for, kept on this machine (bd tea-rags-mcp-hyp8y.5). Reads the registry
 * and one file: no Qdrant, embedding server or daemon.
 */

import { appDataDir, resolveRegistryEnvCodeDefaults, snapshotsDir } from "../../bootstrap/config/index.js";
import {
  collectionHoldsCodegraphData,
  CollectionRegistry,
  listRecipeMisses,
  RecipeMissStore,
  resolveDomainEnvCodeDefaults,
  type RecipeMissReport,
} from "../../core/api/index.js";

export interface RecipesMissesArgs {
  project?: string;
  /** Any directory of the project, a linked worktree included; default: the current one. */
  path?: string;
  limit?: number;
  json?: boolean;
}

function formatRecipeMisses({ project, total, misses }: RecipeMissReport): string {
  if (total === 0) return `No lookups without a sure rule recorded for ${project}.\n`;
  const lines = misses.map(({ recordedAt, match, relativePath, mode, intent, firstRecipe }) => {
    const place = relativePath === undefined ? undefined : relativePath + (mode ? ` (${mode})` : "");
    const row = [recordedAt.slice(0, 10), match, place, intent.replace(/\s+/g, " ")];
    const first = firstRecipe === undefined ? "" : `  first listed: ${firstRecipe}\n`;
    return `${row.filter((cell) => cell !== undefined).join("  ")}\n${first}`;
  });
  return `${lines.join("")}${misses.length} of ${total} lookups without a sure rule\n`;
}

export function runRecipesMisses({ project, path, limit, json }: RecipesMissesArgs): void {
  const registry = new CollectionRegistry(appDataDir(), {
    envCodeDefaults: () => resolveRegistryEnvCodeDefaults(resolveDomainEnvCodeDefaults()),
    codegraphDataProbe: collectionHoldsCodegraphData,
  });
  try {
    const report = listRecipeMisses(
      { registry, missStore: new RecipeMissStore(snapshotsDir()) },
      { project, path: path ?? (project === undefined ? process.cwd() : undefined), limit },
    );
    process.stdout.write(json ? `${JSON.stringify(report, null, 2)}\n` : formatRecipeMisses(report));
  } catch (error) {
    process.stderr.write(`recipes misses: ${(error as Error).message}\n`);
    process.exitCode = 1;
  }
}
