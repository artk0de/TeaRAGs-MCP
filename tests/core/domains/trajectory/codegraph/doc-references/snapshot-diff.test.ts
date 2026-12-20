/**
 * `diffDocTargetSnapshots` (bd tea-rags-mcp-bwilt.2, spec §3): what moved
 * between the stamped and the current snapshot of a directory or surface
 * target — names added or removed for a directory; members matched by
 * `memberKey` and residual lines diffed as a sequence for a surface; each list
 * capped at 20.
 */
import { describe, expect, it } from "vitest";

import { diffDocTargetSnapshots } from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/index.js";

const SEP = "\u0000";
const f = (name: string): string => ["f", name].join(SEP);
const d = (name: string): string => ["d", name].join(SEP);
const e = (file: string, fqName: string): string => ["e", file, fqName].join(SEP);
const m = (memberKey: string, header: string): string => ["m", memberKey, header].join(SEP);
const r = (n: number, line: string): string => ["r", String(n), line].join(SEP);
/** Snapshot lines are stored sorted by UTF-16 code unit. */
const sorted = (...lines: string[]): string[] => [...lines].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

describe("diffDocTargetSnapshots — directory", () => {
  it("lists added and removed names, files, subdirectories and declarations; changed stays empty", () => {
    const stamped = sorted(f("a.ts"), e("a.ts", "A"), f("old.ts"), d("legacy"));
    const current = sorted(f("a.ts"), e("a.ts", "A"), e("a.ts", "B"), f("new.ts"), d("fresh"));
    expect(diffDocTargetSnapshots(stamped, current, "directory")).toEqual({
      // In snapshot line order: subdirectories, declarations, files.
      added: ["fresh/", "B (a.ts)", "new.ts"],
      removed: ["legacy/", "old.ts"],
      changed: [],
    });
  });

  it("an unchanged snapshot gives an empty diff", () => {
    const lines = sorted(f("a.ts"), d("sub"));
    expect(diffDocTargetSnapshots(lines, lines, "directory")).toEqual({ added: [], removed: [], changed: [] });
  });

  it("caps each list at 20 and says truncated", () => {
    const current = sorted(...Array.from({ length: 25 }, (_, i) => f(`file-${String(i).padStart(2, "0")}.ts`)));
    const diff = diffDocTargetSnapshots([], current, "directory");
    expect(diff.added).toHaveLength(20);
    expect(diff.added[0]).toBe("file-00.ts");
    expect(diff.truncated).toBe(true);
  });

  it("leaves truncated off when every list fits", () => {
    const diff = diffDocTargetSnapshots([], [f("a.ts")], "directory");
    expect(diff).not.toHaveProperty("truncated");
  });
});

describe("diffDocTargetSnapshots — surface", () => {
  it("matches members by memberKey: one side only is added or removed, another header is changed", () => {
    const stamped = sorted(m("#keep", "keep(): void"), m("#gone", "gone(): void"), m("#retype", "retype(a: number)"));
    const current = sorted(m("#keep", "keep(): void"), m("#fresh", "fresh(): void"), m("#retype", "retype(a: string)"));
    expect(diffDocTargetSnapshots(stamped, current, "surface")).toEqual({
      added: ["fresh(): void"],
      removed: ["gone(): void"],
      changed: ["retype(a: number) → retype(a: string)"],
    });
  });

  it("names a member with an empty header by its memberKey", () => {
    expect(diffDocTargetSnapshots([], [m("#bare", "")], "surface").added).toEqual(["#bare"]);
  });

  it("diffs residual lines as a sequence: an insert is added, a delete removed, an aligned replace changed", () => {
    const stamped = sorted(
      r(0, "export class Foo {"),
      r(1, "a: number;"),
      r(2, "b: string;"),
      r(3, "dropped: boolean;"),
      r(4, "}"),
    );
    const current = sorted(
      r(0, "export class Foo {"),
      r(1, "a: number;"),
      r(2, "b: Buffer;"),
      r(3, "inserted: Date;"),
      r(4, "}"),
    );
    // b retyped and dropped→inserted form one replaced run of two lines: both pair up as changed.
    expect(diffDocTargetSnapshots(stamped, current, "surface")).toEqual({
      added: [],
      removed: [],
      changed: ["b: string; → b: Buffer;", "dropped: boolean; → inserted: Date;"],
    });
  });

  it("orders residual lines by their number, not by the snapshot's code-unit sort", () => {
    // r\u000010 sorts before r\u00002 by code unit; the sequence must still read 0, 1, 2, …, 10.
    const body = Array.from({ length: 11 }, (_, i) => `line ${i}`);
    const stamped = sorted(...body.map((line, i) => r(i, line)));
    const current = sorted(...[...body.slice(0, 2), "line inserted", ...body.slice(2)].map((line, i) => r(i, line)));
    expect(diffDocTargetSnapshots(stamped, current, "surface")).toEqual({
      added: ["line inserted"],
      removed: [],
      changed: [],
    });
  });

  it("a residual line deleted with nothing inserted is removed", () => {
    const stamped = sorted(r(0, "class A {"), r(1, "x: number;"), r(2, "}"));
    const current = sorted(r(0, "class A {"), r(1, "}"));
    expect(diffDocTargetSnapshots(stamped, current, "surface")).toEqual({
      added: [],
      removed: ["x: number;"],
      changed: [],
    });
  });

  it("an unchanged surface gives an empty diff", () => {
    const lines = sorted(r(0, "class A {"), m("#a", "a(): void"), r(1, "}"));
    expect(diffDocTargetSnapshots(lines, lines, "surface")).toEqual({ added: [], removed: [], changed: [] });
  });

  it("caps the changed list at 20 and says truncated", () => {
    const stamped = sorted(...Array.from({ length: 22 }, (_, i) => m(`#m${i}`, `m${i}(a: number)`)));
    const current = sorted(...Array.from({ length: 22 }, (_, i) => m(`#m${i}`, `m${i}(a: string)`)));
    const diff = diffDocTargetSnapshots(stamped, current, "surface");
    expect(diff.changed).toHaveLength(20);
    expect(diff.truncated).toBe(true);
  });
});
