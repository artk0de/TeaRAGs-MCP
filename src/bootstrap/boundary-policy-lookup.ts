/** Live reads of a working tree's `.tea-rags/boundaries.yml` for the composition root. */
import { ProjectConfigDir } from "../core/adapters/filesystem/project-config-dir.js";
import type { BoundaryPolicyRead } from "../core/contracts/types/boundary-policy.js";

/**
 * The one place a failed read becomes an answer. It never throws: a caller judges
 * more than the boundaries, and a bad declaration costs only their part.
 * `ProjectConfigDir#readBoundaries` puts the file and the reason in the message.
 */
export function readBoundaryPolicy(root: string): BoundaryPolicyRead {
  try {
    const policy = new ProjectConfigDir(root).readBoundaries();
    return policy ? { state: "declared", policy } : { state: "absent" };
  } catch (error) {
    return { state: "invalid", message: error instanceof Error ? error.message : String(error) };
  }
}
