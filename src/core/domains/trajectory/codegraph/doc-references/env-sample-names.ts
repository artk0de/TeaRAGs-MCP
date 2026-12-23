/**
 * The names an env sample file (`.env.example`) declares (bd
 * tea-rags-mcp-rgogz). A commented-out assignment counts: that is how a sample
 * lists an optional variable. Pure.
 */
import type { EnvSampleNameRow } from "../../../../contracts/types/codegraph-storage.js";

const DECLARATION = /^\s*(?:#+\s*)?(?:export\s+)?([A-Z][A-Z0-9_]{2,})\s*=/u;

/** The declared names of one sample file, each once, in file order. */
export function envSampleNamesOf(relPath: string, text: string): EnvSampleNameRow[] {
  const names = text.split("\n").flatMap((line) => DECLARATION.exec(line)?.[1] ?? []);
  return [...new Set(names)].map((name) => ({ relPath, name }));
}
