import { describe, expect, it, vi } from "vitest";

import { BoundaryLinterRegistry } from "../../../../src/core/adapters/boundary-linters/index.js";
import type {
  BoundaryLinterAdapter,
  BoundaryLinterDetection,
} from "../../../../src/core/contracts/types/boundary-linter.js";
import { describeBoundaryLinterContract } from "./boundary-linter-contract.js";
import { separateFileHarness, separateFileLinter, sharedFileHarness } from "./in-memory-boundary-linters.js";

describeBoundaryLinterContract("linter with a separate generated file", separateFileHarness);
describeBoundaryLinterContract("linter with files shared with the user", sharedFileHarness);

const SUPPORTED: BoundaryLinterDetection = { state: "supported", configPath: "linter.json" };
const UNSUPPORTED: BoundaryLinterDetection = { state: "unsupported", configPath: ".linterrc", reason: "legacy format" };

function linterDetecting(id: string, detection: BoundaryLinterDetection): BoundaryLinterAdapter {
  return { ...separateFileLinter, id, detect: vi.fn(() => detection) };
}

describe("BoundaryLinterRegistry", () => {
  it("answers the detected linters in the order it was given, unsupported ones included", () => {
    const zeta = linterDetecting("zeta", SUPPORTED);
    const absent = linterDetecting("middle", { state: "absent" });
    const alpha = linterDetecting("alpha", UNSUPPORTED);

    expect(new BoundaryLinterRegistry([zeta, absent, alpha]).detected("/repo")).toEqual([
      { adapter: zeta, detection: SUPPORTED },
      { adapter: alpha, detection: UNSUPPORTED },
    ]);
    expect(absent.detect).toHaveBeenCalledWith("/repo");
  });

  it("finds an adapter by id, whatever its detection", () => {
    const absent = linterDetecting("absent-linter", { state: "absent" });
    const registry = new BoundaryLinterRegistry([linterDetecting("other", SUPPORTED), absent]);

    expect(registry.get("absent-linter")).toBe(absent);
    expect(registry.get("unknown")).toBeUndefined();
  });

  it("refuses two adapters with the same id, naming it", () => {
    const twins = [linterDetecting("twin", SUPPORTED), linterDetecting("twin", { state: "absent" })];
    expect(() => new BoundaryLinterRegistry(twins)).toThrow(/duplicate.*"twin"/i);
  });
});
