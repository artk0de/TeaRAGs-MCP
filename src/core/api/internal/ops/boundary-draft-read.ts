import { BOUNDARY_DRAFT_FILE, ProjectConfigDir } from "../../../adapters/filesystem/project-config-dir.js";
import type { BoundaryPolicy } from "../../../contracts/types/boundary-policy.js";
import { BoundaryDraftMissingError } from "../../public/errors.js";

/** The draft of the project at `root`, validated like a declaration; a missing one throws, for it was asked for by name. */
export function requireBoundaryDraft(root: string): BoundaryPolicy {
  const draft = new ProjectConfigDir(root).readBoundaryDraft();
  if (draft === undefined) throw new BoundaryDraftMissingError(root, BOUNDARY_DRAFT_FILE);
  return draft;
}
