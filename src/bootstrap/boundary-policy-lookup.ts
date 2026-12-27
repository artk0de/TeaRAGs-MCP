/** Live reads of a working tree's declared boundaries, or of their draft, for the composition root. */
import { ProjectConfigDir } from "../core/adapters/filesystem/project-config-dir.js";
import type { BoundaryPolicy, BoundaryPolicyRead } from "../core/contracts/types/boundary-policy.js";

/**
 * The one place a failed read becomes an answer. It never throws: a caller judges
 * more than the boundaries, and a bad declaration costs only their part.
 * `ProjectConfigDir` puts the file and the reason in the message.
 */
function answerOf(read: () => BoundaryPolicy | undefined): BoundaryPolicyRead {
  try {
    const policy = read();
    return policy ? { state: "declared", policy } : { state: "absent" };
  } catch (error) {
    return { state: "invalid", message: error instanceof Error ? error.message : String(error) };
  }
}

export function readBoundaryPolicy(root: string): BoundaryPolicyRead {
  return answerOf(() => new ProjectConfigDir(root).readBoundaries());
}

/** The same answer for `.tea-rags/boundaries.draft.yml`, whatever boundaries.yml holds. */
export function readBoundaryDraftPolicy(root: string): BoundaryPolicyRead {
  return answerOf(() => new ProjectConfigDir(root).readBoundaryDraft());
}
