/**
 * The symbol strategy scrolls a lean payload over its filter superset and reads
 * the survivors back whole with `getPoints` (bd tea-rags-mcp-4qdj0). A Qdrant
 * fake that only knows `scrollFiltered` gets the point read here: `getPoints`
 * answers each id with the row a scroll of this fake last returned for it, so
 * the fake's index stays the one place the test declares its rows.
 */

import { vi, type Mock } from "vitest";

interface PointRow {
  id: string | number;
  payload?: Record<string, unknown>;
}

/** `qdrant` with a `getPoints` reading from its own scroll answers; a plain `scrollFiltered` becomes a spy. */
export function withScrolledPointReads<Q extends object>(qdrant: Q): Q & { getPoints: Mock } {
  const fake = qdrant as Q & { scrollFiltered?: (...args: unknown[]) => unknown; getPoints?: Mock };
  if (typeof fake.scrollFiltered === "function" && !vi.isMockFunction(fake.scrollFiltered)) {
    fake.scrollFiltered = vi.fn(fake.scrollFiltered);
  }
  fake.getPoints = vi.fn(async (_collection: string, ids: readonly (string | number)[]) => {
    const scroll = fake.scrollFiltered as Mock | undefined;
    const answers = await Promise.allSettled((scroll?.mock.results ?? []).map((result) => result.value));
    const rows = answers.flatMap((answer) =>
      answer.status === "fulfilled" && Array.isArray(answer.value) ? (answer.value as PointRow[]) : [],
    );
    return ids.flatMap((id) => {
      const row = rows.findLast((candidate) => candidate.id === id);
      return row ? [{ id: row.id, payload: row.payload ?? {} }] : [];
    });
  });
  return fake as Q & { getPoints: Mock };
}
