import Parser from "tree-sitter";
import Ruby from "tree-sitter-ruby";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_AMBIGUOUS_RESOLVE_MODE,
  type CallContext,
  type SymbolDefinition,
} from "../../../../../../src/core/contracts/types/codegraph.js";
import { resolveBoundCallTarget } from "../../../../../../src/core/domains/language/ruby/resolver/strategies/ruby-return-type-binding.js";
import { extractFromRubyFile } from "../../../../../../src/core/domains/language/ruby/walker/walker.js";
import { InMemoryGlobalSymbolTable } from "../../../../../../src/core/domains/trajectory/codegraph/symbols/symbol-table.js";

function fixture(body: string, extra: Partial<CallContext> = {}) {
  const code = `class Reader\n  def render\n${body}\n  end\nend`;
  const parser = new Parser();
  parser.setLanguage(Ruby);
  const chunk = extractFromRubyFile({
    tree: parser.parse(code),
    code,
    relPath: "reader.rb",
    language: "ruby",
    chunks: [{ symbolId: "Reader#render", startLine: 2, endLine: code.split("\n").length - 1, scope: ["Reader"] }],
  }).chunks[0];
  const symbolTable = new InMemoryGlobalSymbolTable();
  for (const name of ["TaxReturn", "TaxReturnIntro", "OtherIntro", "OtherOwner"]) {
    const symbols: SymbolDefinition[] = [
      { symbolId: name, fqName: name, shortName: name, relPath: `${name}.rb`, scope: [], symbolKind: "class" },
    ];
    if (name.endsWith("Intro")) {
      symbols.push({
        symbolId: `${name}#title`,
        fqName: `${name}#title`,
        shortName: "title",
        relPath: `${name}.rb`,
        scope: [name],
        symbolKind: "method",
      });
    }
    symbolTable.upsertFile(`${name}.rb`, symbols);
  }
  const ctx = {
    callerFile: "reader.rb",
    callerScope: ["Reader"],
    callerSymbolId: "Reader#render",
    imports: [],
    symbolTable,
    localBindings: chunk.localBindings,
    localCallBindings: chunk.localCallBindings,
    callResultBindings: chunk.callResultBindings,
    localAssignmentLines: chunk.localAssignmentLines,
    functionReturnTypes: { intro: "OtherIntro" },
    structuredReturnTypes: {
      "TaxReturn#intro": { form: "instance", name: "TaxReturnIntro" },
      "OtherOwner#intro": { form: "instance", name: "OtherIntro" },
    },
    ...extra,
  } as CallContext;
  const call = chunk.calls.find((c) => c.callText === "intro.title")!;
  return { ctx, call, chunk };
}
function target(body: string, extra: Partial<CallContext> = {}) {
  const { ctx, call } = fixture(body, extra);
  return resolveBoundCallTarget(call, ctx, DEFAULT_AMBIGUOUS_RESOLVE_MODE)?.targetSymbolId;
}
describe("owner-preserving convention call results (m99j1.2.8)", () => {
  it("pins a completed unconditional assignment through its owner's declared return", () => {
    expect(target("    intro = @tax_return.intro\n    intro.title")).toBe("TaxReturnIntro#title");
  });
  it.each([
    ["same-line noncall rewrite", "    intro = @tax_return.intro; intro = nil\n    intro.title"],
    ["same-line call rewrite", "    intro = @tax_return.intro; intro = @other_owner.intro\n    intro.title"],
    ["rescue read", "    raise\n    intro = @tax_return.intro\n  rescue\n    intro.title"],
    ["ensure read", "    intro = @tax_return.intro\n  ensure\n    intro.title"],
    [
      "loop revisits after rewrite",
      "    intro = @tax_return.intro\n    2.times do\n      intro.title\n      intro = opaque()\n    end",
    ],
    ["future write", "    intro.title\n    intro = @tax_return.intro"],
    ["modifier write", "    intro = @tax_return.intro if enabled?\n    intro.title"],
    ["branch write", "    if enabled?\n      intro = @tax_return.intro\n    end\n    intro.title"],
    ["loop write", "    while enabled?\n      intro = @tax_return.intro\n    end\n    intro.title"],
    ["block write", "    items.each do\n      intro = @tax_return.intro\n    end\n    intro.title"],
    ["intervening noncall write", "    intro = @tax_return.intro\n    intro = nil\n    intro.title"],
    ["unknown receiver", "    intro = @opaque.intro\n    intro.title"],
  ])("does not recover through a %s", (_name, body) => {
    expect(target(body)).not.toBe("TaxReturnIntro#title");
  });
  it("an explicit receiver type outranks its spelling", () => {
    expect(
      target("    intro = @tax_return.intro\n    intro.title", {
        classFieldTypes: { Reader: { "@tax_return": "OtherOwner" } },
      }),
    ).toBe("OtherIntro#title");
  });
  it("an explicit local type prevents convention recovery", () => {
    expect(
      target("    intro = @tax_return.intro\n    intro.title", {
        localBindings: { intro: [{ line: 1, type: "OtherIntro" }] },
      }),
    ).not.toBe("TaxReturnIntro#title");
  });
  it("a flat-only return cannot establish an owner fact", () => {
    expect(target("    intro = @tax_return.intro\n    intro.title", { structuredReturnTypes: {} })).toBe(
      "OtherIntro#title",
    );
  });
  it("an instance result cannot pin a class-only member", () => {
    const { ctx, call } = fixture("    intro = @tax_return.intro\n    intro.title");
    ctx.symbolTable.upsertFile("TaxReturnIntro.rb", [
      {
        symbolId: "TaxReturnIntro",
        fqName: "TaxReturnIntro",
        shortName: "TaxReturnIntro",
        relPath: "TaxReturnIntro.rb",
        scope: [],
        symbolKind: "class",
      },
      {
        symbolId: "TaxReturnIntro.title",
        fqName: "TaxReturnIntro.title",
        shortName: "title",
        relPath: "TaxReturnIntro.rb",
        scope: ["TaxReturnIntro"],
        symbolKind: "method",
      },
    ]);
    expect(resolveBoundCallTarget(call, ctx, DEFAULT_AMBIGUOUS_RESOLVE_MODE)?.targetSymbolId).toBe("OtherIntro#title");
  });
  it("prototype-shaped receiver names do not read inherited map entries", () => {
    const { ctx, call } = fixture("    intro = @tax_return.intro\n    intro.title");
    expect(() =>
      resolveBoundCallTarget(
        { ...call, receiver: "constructor" },
        { ...ctx, localBindings: {}, localAssignmentLines: {}, callResultBindings: {} },
        DEFAULT_AMBIGUOUS_RESOLVE_MODE,
      ),
    ).not.toThrow();
  });
  it("a declared return with no pinned member cannot introduce a file-only answer", () => {
    expect(
      target("    intro = @tax_return.intro\n    intro.title", {
        structuredReturnTypes: { "TaxReturn#intro": { form: "instance", name: "OtherOwner" } },
      }),
    ).toBe("OtherIntro#title");
  });
});
