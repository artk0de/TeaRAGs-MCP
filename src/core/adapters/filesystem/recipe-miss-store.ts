import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { RecipeMiss } from "../../contracts/types/recipe.js";
import { writeFileAtomicSync } from "./atomic-file-write.js";

/** Entries kept per collection; the oldest go first. */
const MAX_RECIPE_MISSES = 500;

/**
 * The `find_recipe` lookups a project had no sure rule for (bd
 * tea-rags-mcp-hyp8y.5): one JSONL file per project collection beside the
 * snapshots, the newest entry last. Two processes writing at once may lose an
 * entry, never tear the file. A line that does not parse is skipped and leaves
 * the file with the next write; a file that cannot be read or written throws,
 * so a lookup must catch what {@link record} raises.
 */
export class RecipeMissStore {
  constructor(private readonly snapshotsDir: string) {}

  static pathFor(snapshotsDir: string, collectionName: string): string {
    return join(snapshotsDir, `${collectionName}.recipe-misses.jsonl`);
  }

  /** Adds the lookup as the newest entry, in place of an older one of the same intent and path. */
  record(collectionName: string, miss: RecipeMiss): void {
    const others = this.readMisses(collectionName).filter(
      ({ intent, relativePath }) => intent !== miss.intent || relativePath !== miss.relativePath,
    );
    const kept = [...others, miss].slice(-MAX_RECIPE_MISSES);
    mkdirSync(this.snapshotsDir, { recursive: true });
    writeFileAtomicSync(
      RecipeMissStore.pathFor(this.snapshotsDir, collectionName),
      kept.map((entry) => `${JSON.stringify(entry)}\n`).join(""),
    );
  }

  /** Newest first. */
  list(collectionName: string): RecipeMiss[] {
    return this.readMisses(collectionName).reverse();
  }

  clear(collectionName: string): void {
    rmSync(RecipeMissStore.pathFor(this.snapshotsDir, collectionName), { force: true });
  }

  private readMisses(collectionName: string): RecipeMiss[] {
    let source: string;
    try {
      source = readFileSync(RecipeMissStore.pathFor(this.snapshotsDir, collectionName), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return source.split("\n").flatMap(parseRecipeMiss);
  }
}

/** The line as an entry; empty for a blank, cut off or foreign one. */
function parseRecipeMiss(line: string): RecipeMiss[] {
  let value: Partial<RecipeMiss> | null;
  try {
    value = JSON.parse(line) as Partial<RecipeMiss> | null;
  } catch {
    return [];
  }
  const isMiss =
    typeof value?.intent === "string" &&
    typeof value.recordedAt === "string" &&
    (value.match === "none" || value.match === "possible");
  return isMiss ? [value as RecipeMiss] : [];
}
