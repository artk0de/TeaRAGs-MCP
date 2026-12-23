/**
 * The run maps are filled in place and may outlive a run, so an index built over
 * one must not answer the next run (bd tea-rags-mcp-39xca.6).
 */
import { describe, expect, it } from "vitest";

import type { CallContext } from "../../../../../../src/core/contracts/types/codegraph.js";
import { projectSubtypesOf } from "../../../../../../src/core/domains/language/ruby/resolver/strategies/shared.js";

describe("projectSubtypesOf across index runs", () => {
  it("sees a subclass that appeared after the previous run", () => {
    const classAncestors: Record<string, readonly string[]> = { Circle: ["Shape"] };
    const contextOfRun = (runSeq: number): CallContext =>
      ({ classAncestors, runScope: { runSeq } }) as unknown as CallContext;

    expect(projectSubtypesOf("Shape", contextOfRun(1))).toEqual(["Circle"]);

    classAncestors.Square = ["Shape"];

    expect(projectSubtypesOf("Shape", contextOfRun(2))).toEqual(["Circle", "Square"]);
  });
});
