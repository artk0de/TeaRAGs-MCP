/**
 * Private members leave the member surface (bd tea-rags-mcp-lfj89): a direct
 * member whose walker-recorded visibility is `private` has no `m` line and its
 * range is cut from the residual like any member's, so neither its header nor
 * its body reaches the hash. Protected and public members stay; a language
 * whose walker records no visibility keeps every member. Built from real
 * walker symbol rows, and the replay oracle agrees on each case.
 */
import { describe, expect, it } from "vitest";

import { oracleSurfaceOf } from "../../../../../../scripts/doc-surface-replay.js";
import type { SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import { LanguageFactory } from "../../../../../../src/core/domains/language/index.js";
import { collectSymbols } from "../../../../../../src/core/domains/language/kernel/collect-symbols.js";
import { DefaultSymbolIdComposer } from "../../../../../../src/core/domains/language/kernel/symbol-id.js";
import {
  memberSurfaceHash,
  MemberSurfaceIndex,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/member-surface.js";
import {
  extractFileInMemory,
  symbolDefinitionsOf,
} from "../../../../../../src/core/domains/trajectory/codegraph/index.js";

const deps = {
  languageFactory: await LanguageFactory.preloaded(),
  collectSymbols,
  composer: new DefaultSymbolIdComposer(),
};

function definitionsOf(relPath: string, text: string): SymbolDefinition[] {
  const extraction = extractFileInMemory(deps, relPath, text);
  return extraction === null ? [] : symbolDefinitionsOf(extraction);
}

function surfaceHash(relPath: string, text: string, symbolId: string, includesPrivateMembers?: boolean): string {
  const index = new MemberSurfaceIndex({
    definitions: definitionsOf(relPath, text),
    readFile: (path) => (path === relPath ? text : undefined),
    ...(includesPrivateMembers === undefined ? {} : { includesPrivateMembers }),
  });
  const lines = index.linesOf(relPath, symbolId);
  if (lines === undefined) throw new Error(`no surface for ${symbolId}`);
  return memberSurfaceHash(lines);
}

function oracleLines(relPath: string, text: string, symbolId: string): string[] {
  const lines = oracleSurfaceOf(deps, relPath, text, symbolId)?.lines;
  if (lines === undefined) throw new Error(`no oracle surface for ${symbolId}`);
  return lines;
}

/** Whether both the surface and the oracle read `after` the same as `before` (`true`) or both read a change (`false`). */
function verdicts(
  relPath: string,
  before: string,
  after: string,
  symbolId: string,
): { surface: boolean; oracle: boolean } {
  return {
    surface: surfaceHash(relPath, before, symbolId) === surfaceHash(relPath, after, symbolId),
    oracle:
      JSON.stringify(oracleLines(relPath, before, symbolId)) === JSON.stringify(oracleLines(relPath, after, symbolId)),
  };
}

const TS = "src/svc.ts";
const TS_BASE = ["export class Svc {", "  run(a: number): number {", "    return a;", "  }", "}", ""].join("\n");
const tsAdding = (member: string): string =>
  ["export class Svc {", "  run(a: number): number {", "    return a;", "  }", member, "}", ""].join("\n");

describe("MemberSurfaceIndex — private members (TypeScript)", () => {
  it("a class gaining a private method keeps the hash", () => {
    const after = tsAdding("  private helper(x: string): void {\n    void x;\n  }");
    expect(verdicts(TS, TS_BASE, after, "Svc")).toEqual({ surface: true, oracle: true });
  });

  it("a class gaining a #private method or a private function field keeps the hash", () => {
    const hashMethod = tsAdding("  #helper(x: string): void {\n    void x;\n  }");
    const privateField = tsAdding("  private helper = (x: string): void => {\n    void x;\n  };");
    expect(verdicts(TS, TS_BASE, hashMethod, "Svc")).toEqual({ surface: true, oracle: true });
    expect(verdicts(TS, TS_BASE, privateField, "Svc")).toEqual({ surface: true, oracle: true });
  });

  it("a #private function field has no symbol row, so it stays residual text and moves the hash", () => {
    const after = tsAdding("  #helper = (x: string): void => {\n    void x;\n  };");
    expect(definitionsOf(TS, after).some((def) => def.symbolId.includes("helper"))).toBe(false);
    expect(verdicts(TS, TS_BASE, after, "Svc")).toEqual({ surface: false, oracle: false });
  });

  it("a class gaining a protected method moves the hash", () => {
    const after = tsAdding("  protected helper(x: string): void {\n    void x;\n  }");
    expect(verdicts(TS, TS_BASE, after, "Svc")).toEqual({ surface: false, oracle: false });
  });

  it("a class gaining a public method moves the hash", () => {
    const after = tsAdding("  helper(x: string): void {\n    void x;\n  }");
    expect(verdicts(TS, TS_BASE, after, "Svc")).toEqual({ surface: false, oracle: false });
  });

  it("a private method's header and body edits keep the hash", () => {
    const before = tsAdding("  private helper(x: string): void {\n    void x;\n  }");
    const body = tsAdding("  private helper(x: string): void {\n    console.log(x);\n  }");
    const header = tsAdding("  private helper(x: number, y: number): void {\n    void x;\n  }");
    expect(verdicts(TS, before, body, "Svc")).toEqual({ surface: true, oracle: true });
    expect(verdicts(TS, before, header, "Svc")).toEqual({ surface: true, oracle: true });
  });

  it("a private method's doc comment goes with it: added with the method, or edited, keeps the hash", () => {
    const withDoc = tsAdding("  /**\n   * Internal.\n   */\n  private helper(x: string): void {\n    void x;\n  }");
    const edited = tsAdding("  // Internal, reworded.\n  private helper(x: string): void {\n    void x;\n  }");
    expect(verdicts(TS, TS_BASE, withDoc, "Svc")).toEqual({ surface: true, oracle: true });
    expect(verdicts(TS, withDoc, edited, "Svc")).toEqual({ surface: true, oracle: true });
  });

  it("near miss: a comment above a public method stays residual text", () => {
    const withDoc = tsAdding("  // Public.\n  helper(x: string): void {\n    void x;\n  }");
    const edited = tsAdding("  // Public, reworded.\n  helper(x: string): void {\n    void x;\n  }");
    expect(surfaceHash(TS, withDoc, "Svc")).not.toBe(surfaceHash(TS, edited, "Svc"));
  });

  it("a public method turning private moves the hash", () => {
    const before = tsAdding("  helper(x: string): void {\n    void x;\n  }");
    const after = tsAdding("  private helper(x: string): void {\n    void x;\n  }");
    expect(verdicts(TS, before, after, "Svc")).toEqual({ surface: false, oracle: false });
  });

  it("the revision-11 recipe (includesPrivateMembers) still counts a private method", () => {
    const after = tsAdding("  private helper(x: string): void {\n    void x;\n  }");
    expect(surfaceHash(TS, after, "Svc", true)).not.toBe(surfaceHash(TS, TS_BASE, "Svc", true));
  });
});

const RB = "lib/svc.rb";
const RB_BASE = ["class Svc", "  def run(a)", "    a", "  end", "end", ""].join("\n");
const rbAdding = (lines: string): string =>
  ["class Svc", "  def run(a)", "    a", "  end", lines, "end", ""].join("\n");

describe("MemberSurfaceIndex — private members (Ruby)", () => {
  it("a method added under an existing `private` section keeps the hash", () => {
    const before = rbAdding("  private\n  def helper(x)\n    x\n  end");
    const after = rbAdding("  private\n  def helper(x)\n    x\n  end\n  def other(y)\n    y\n  end");
    expect(verdicts(RB, before, after, "Svc")).toEqual({ surface: true, oracle: true });
  });

  it("a private method removed with its comment block keeps the hash", () => {
    const before = rbAdding("  private\n  # keeps relationships\n  # e.g. a => b\n  def helper(x)\n    x\n  end");
    const after = rbAdding("  private");
    expect(verdicts(RB, before, after, "Svc")).toEqual({ surface: true, oracle: true });
  });

  it("a public method added moves the hash", () => {
    const after = rbAdding("  def other(y)\n    y\n  end");
    expect(verdicts(RB, RB_BASE, after, "Svc")).toEqual({ surface: false, oracle: false });
  });
});

const PY = "pkg/svc.py";
const PY_BASE = ["class Svc:", "    def run(self, a):", "        return a", ""].join("\n");
const pyAdding = (lines: string): string => `${PY_BASE}${lines}\n`;

describe("MemberSurfaceIndex — private members (Python)", () => {
  it("a name-mangled __helper method added keeps the hash (the walker marks it private)", () => {
    const after = pyAdding("    def __helper(self, x):\n        return x");
    expect(verdicts(PY, PY_BASE, after, "Svc")).toEqual({ surface: true, oracle: true });
  });

  it("a single-underscore _helper is not marked private by the walker and moves the hash", () => {
    const after = pyAdding("    def _helper(self, x):\n        return x");
    expect(verdicts(PY, PY_BASE, after, "Svc")).toEqual({ surface: false, oracle: false });
  });
});

const OBJC = "src/Svc.m";
const OBJC_BASE = ["@implementation Svc", "- (int)run:(int)a {", "  return a;", "}", "@end", ""].join("\n");

describe("MemberSurfaceIndex — a language whose walker records no visibility", () => {
  it("Objective-C rows carry no visibility, and every added method still moves the hash", () => {
    const after = OBJC_BASE.replace("@end", "- (void)helper {\n  return;\n}\n@end");
    expect(definitionsOf(OBJC, after).every((def) => def.visibility === undefined)).toBe(true);
    expect(surfaceHash(OBJC, after, "Svc")).not.toBe(surfaceHash(OBJC, OBJC_BASE, "Svc"));
  });
});
