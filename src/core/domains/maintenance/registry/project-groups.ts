/**
 * The registry-level project groups section (bd tea-rags-mcp-a9b3, spec
 * 2026-12-15 §8): group name → member project aliases.
 *
 * Written per group inside the cross-process CAS, like the embedding
 * throughput optima: a write names ONE group and is applied to the section on
 * disk at commit time, so two processes editing different groups both land and
 * a flush that carries no group write leaves the section as disk has it.
 */

/** One group write: `members` replaces the group, `null` removes it. */
export interface ProjectGroupWrite {
  name: string;
  members: readonly string[] | null;
}

export type ProjectGroupsSection = Record<string, string[]>;

/** The section as read from disk; anything but an object of string arrays is dropped, never fatal. */
export function readProjectGroupsSection(raw: unknown): ProjectGroupsSection {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: ProjectGroupsSection = {};
  for (const [name, members] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(members) && members.every((m) => typeof m === "string")) out[name] = [...members];
  }
  return out;
}

/** The section with the writes applied in order; every group no write names is kept. */
export function applyProjectGroupWrites(
  section: ProjectGroupsSection,
  writes: readonly ProjectGroupWrite[],
): ProjectGroupsSection {
  const out: ProjectGroupsSection = { ...section };
  for (const write of writes) {
    if (write.members === null) delete out[write.name];
    else out[write.name] = [...write.members];
  }
  return out;
}
