import {
  STATS_ACCUMULATOR_KEYS,
  type PointContext,
  type StatsAccumulator,
  type StatsAccumulatorDescriptor,
  type StatsPoint,
} from "../../../../contracts/types/stats-accumulator.js";

export interface TopDirEntry {
  dir: string;
  files: number;
}

const MAX_TOP_DIRS = 5;

/** Distinct files per top-level directory ("." for files at the root). */
export class TopDirsAccumulator implements StatsAccumulator<TopDirEntry[]> {
  private readonly filesByDir: Map<string, Set<string>> = new Map();

  accept(_point: StatsPoint, ctx: PointContext): void {
    if (!ctx.relPath) return;
    const slash = ctx.relPath.indexOf("/");
    const dir = slash === -1 ? "." : ctx.relPath.slice(0, slash);
    let files = this.filesByDir.get(dir);
    if (!files) {
      files = new Set();
      this.filesByDir.set(dir, files);
    }
    files.add(ctx.relPath);
  }

  result(): TopDirEntry[] {
    return [...this.filesByDir]
      .map(([dir, files]) => ({ dir, files: files.size }))
      .sort((a, b) => b.files - a.files || (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0))
      .slice(0, MAX_TOP_DIRS);
  }
}

export const topDirsDescriptor: StatsAccumulatorDescriptor<TopDirEntry[]> = {
  key: STATS_ACCUMULATOR_KEYS.TOP_DIRS,
  factory: () => new TopDirsAccumulator(),
};
