/** Live reads of a working tree's `.tea-rags/boundaries.yml` for the composition root. */
import { ProjectConfigDir } from "../core/adapters/filesystem/project-config-dir.js";
import { ProjectConfigError } from "../core/adapters/filesystem/project-config-errors.js";
import type { BoundaryPolicyRead } from "../core/contracts/types/boundary-policy.js";

/** Only a declaration the project can fix is an answer; any other failure is thrown on. */
export function readBoundaryPolicy(root: string): BoundaryPolicyRead {
  try {
    const policy = new ProjectConfigDir(root).readBoundaries();
    return policy ? { state: "declared", policy } : { state: "absent" };
  } catch (error) {
    if (error instanceof ProjectConfigError) return { state: "invalid", message: error.message };
    throw error;
  }
}
