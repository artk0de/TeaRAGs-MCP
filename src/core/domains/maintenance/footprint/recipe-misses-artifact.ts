import { rmSync } from "node:fs";

import type { CollectionArtifact, FootprintContext } from "./artifact.js";

/**
 * The `find_recipe` lookups a project had no sure rule for. A linked worktree's
 * lookups are written to its parent project's file, so a clone copies nothing
 * and only the project's own removal deletes the file.
 */
export class RecipeMissesArtifact implements CollectionArtifact {
  readonly id = "recipe-misses" as const;
  readonly addressing = "logical" as const;
  constructor(private readonly fileFor: (logicalName: string) => string) {}

  async clone(): Promise<void> {
    // Nothing to copy — see the class docblock.
  }

  async remove(ctx: FootprintContext): Promise<void> {
    rmSync(this.fileFor(ctx.target.logicalName), { force: true });
  }
}
