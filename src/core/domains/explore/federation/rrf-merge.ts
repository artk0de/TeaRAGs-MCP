/**
 * Client-side Reciprocal Rank Fusion over per-target ranked lists of a
 * federated search (spec 2026-12-15 §7). Pure: no I/O, rows stay opaque.
 */

/** RRF smoothing constant of the federated merge. */
export const FEDERATED_RRF_K = 60;

export interface FederatedRankedList<R> {
  target: { project: string; collection: string };
  rows: readonly R[];
}

export interface FederatedRow<R> {
  row: R;
  project: string;
  collection: string;
  /** Every source collection of the collapsed rows, first-seen order. */
  collections: string[];
  fusedScore: number;
}

interface RowLocation {
  relativePath?: string;
  startLine?: number;
  endLine?: number;
}

interface FusionGroup<R> {
  kept: R;
  keptRank: number;
  project: string;
  collection: string;
  collections: string[];
  fusedScore: number;
  /** Line ranges of every collapsed member, matched against later rows. */
  ranges: { start: number; end: number }[];
  relativePath: string | undefined;
}

function rangeOf(loc: RowLocation): { start: number; end: number } | undefined {
  return loc.startLine === undefined || loc.endLine === undefined
    ? undefined
    : { start: loc.startLine, end: loc.endLine };
}

function overlaps(group: FusionGroup<unknown>, range: { start: number; end: number }): boolean {
  return group.ranges.some((r) => r.start <= range.end && range.start <= r.end);
}

/**
 * Fuse ranked lists: contribution `1 / (k + rank)` per list, rows of one file
 * with overlapping line ranges collapse into the best-ranked one carrying the
 * summed score. Rows without a path or line range never collapse.
 */
export function mergeFederatedLists<R>(
  lists: readonly FederatedRankedList<R>[],
  locate: (row: R) => RowLocation,
  limit: number,
): FederatedRow<R>[] {
  const groups: FusionGroup<R>[] = [];
  const byPath = new Map<string, FusionGroup<R>[]>();

  for (const list of lists) {
    list.rows.forEach((row, index) => {
      const rank = index + 1;
      const contribution = 1 / (FEDERATED_RRF_K + rank);
      const loc = locate(row);
      const range = rangeOf(loc);
      const candidates = loc.relativePath !== undefined && range ? (byPath.get(loc.relativePath) ?? []) : [];
      const group = range ? candidates.find((g) => overlaps(g, range)) : undefined;

      if (group && range) {
        group.fusedScore += contribution;
        group.ranges.push(range);
        if (!group.collections.includes(list.target.collection)) group.collections.push(list.target.collection);
        if (rank < group.keptRank) {
          group.kept = row;
          group.keptRank = rank;
          group.project = list.target.project;
          group.collection = list.target.collection;
        }
        return;
      }

      const created: FusionGroup<R> = {
        kept: row,
        keptRank: rank,
        project: list.target.project,
        collection: list.target.collection,
        collections: [list.target.collection],
        fusedScore: contribution,
        ranges: range ? [range] : [],
        relativePath: loc.relativePath,
      };
      groups.push(created);
      if (loc.relativePath !== undefined && range) {
        byPath.set(loc.relativePath, [...candidates, created]);
      }
    });
  }

  return groups
    .map((g, order) => ({ g, order }))
    .sort((a, b) => b.g.fusedScore - a.g.fusedScore || a.order - b.order)
    .slice(0, limit)
    .map(({ g }) => ({
      row: g.kept,
      project: g.project,
      collection: g.collection,
      collections: g.collections,
      fusedScore: g.fusedScore,
    }));
}
