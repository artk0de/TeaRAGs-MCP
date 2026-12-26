import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { BoundaryLinterFile } from "../../../../src/core/contracts/types/boundary-linter.js";

export interface TemporaryBoundaryProject {
  root: string;
  /** Creates missing directories and replaces files that exist. */
  writeFiles: (files: readonly BoundaryLinterFile[]) => void;
  cleanup: () => void;
}

export function createTemporaryBoundaryProject(files: readonly BoundaryLinterFile[]): TemporaryBoundaryProject {
  const root = mkdtempSync(join(tmpdir(), "boundary-linter-"));
  const project: TemporaryBoundaryProject = {
    root,
    writeFiles: (written) => {
      for (const { relPath, content } of written) {
        const path = join(root, relPath);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
      }
    },
    cleanup: () => {
      rmSync(root, { recursive: true, force: true });
    },
  };
  project.writeFiles(files);
  return project;
}
