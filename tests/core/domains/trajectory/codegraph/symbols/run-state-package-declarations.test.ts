/**
 * `CodegraphRunState.packageDeclarationsByFile` (bd tea-rags-mcp-d9z2r.2) - what
 * each JVM file adds to its package, the run-global view the import file edges
 * read. It describes the file as it is NOW.
 */

import { describe, expect, it } from "vitest";

import type { FileExtraction, PackageDeclarationFact } from "../../../../../../src/core/contracts/types/codegraph.js";
import { CodegraphRunState } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/run-state.js";

const file = (packageDeclaration?: PackageDeclarationFact): FileExtraction => ({
  relPath: "a.kt",
  language: "kotlin",
  imports: [],
  fileScope: [],
  chunks: [],
  ...(packageDeclaration === undefined ? {} : { packageDeclaration }),
});

describe("CodegraphRunState - package declarations by file", () => {
  it("replaces a re-walked file's declaration, and drops it with the package clause", () => {
    const state = new CodegraphRunState();
    state.absorb(file({ packageName: "old", names: [] }), []);
    state.absorb(file({ packageName: "lib", names: [{ name: "Repo" }] }), []);
    expect(state.packageDeclarationsByFile).toEqual({ "a.kt": { packageName: "lib", names: [{ name: "Repo" }] } });
    state.absorb(file(), []);
    expect(state.packageDeclarationsByFile).toEqual({});
  });

  it("is emptied by every run-reset seam", () => {
    for (const reset of ["clearForNextRun", "clearAll"] as const) {
      const state = new CodegraphRunState();
      state.absorb(file({ packageName: "lib", names: [] }), []);
      state[reset]();
      expect(state.packageDeclarationsByFile, reset).toEqual({});
    }
  });
});
