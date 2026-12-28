import { describe, expect, it } from "vitest";

import { identifierEntry, overlayIdentifierRecord } from "../../../src/core/contracts/identifier-record.js";

describe("overlayIdentifierRecord", () => {
  it("reads like a spread of the base and the overlay", () => {
    const base = Object.freeze({ a: 1, b: 2 });
    const view = overlayIdentifierRecord(base, { b: 20, c: 30 });
    const spread = { ...base, b: 20, c: 30 };

    expect({ ...view }).toEqual(spread);
    expect(Object.entries(view).sort()).toEqual(Object.entries(spread).sort());
    for (const key of ["a", "b", "c", "absent"]) {
      expect(identifierEntry(view, key)).toBe(identifierEntry(spread, key));
      expect(key in view).toBe(key in spread);
    }
  });

  it("answers no inherited member as an entry", () => {
    const view = overlayIdentifierRecord<number>({ a: 1 }, {});
    expect(identifierEntry(view, "constructor")).toBeUndefined();
    expect(identifierEntry(overlayIdentifierRecord({ constructor: 1 }, {}), "constructor")).toBe(1);
  });

  it("stacks, the last overlay winning", () => {
    const view = overlayIdentifierRecord(overlayIdentifierRecord({ a: 1, b: 1, c: 1 }, { b: 2, c: 2 }), { c: 3 });
    expect({ ...view }).toEqual({ a: 1, b: 2, c: 3 });
  });

  it("refuses a write, so nothing reaches the base through the view", () => {
    const base: Record<string, number> = { a: 1 };
    const view = overlayIdentifierRecord(base, { b: 2 });
    expect(() => {
      view.a = 5;
    }).toThrow(TypeError);
    expect(() => {
      delete view.b;
    }).toThrow(TypeError);
    expect(base).toEqual({ a: 1 });
    expect(view.b).toBe(2);
  });

  it("is the overlay itself when there is no base", () => {
    const top = { a: 1 };
    expect(overlayIdentifierRecord(undefined, top)).toBe(top);
  });
});
