/**
 * A class built by `Class.new(Base)` and registered with `const_set` is a
 * declaration the walker sees (bd tea-rags-mcp-m99j1.2.5): a class symbol under
 * the registered name, the block's `def`s as its members, `Base` as its
 * superclass. Only literal-derived names and a constant `Base` count.
 */
import Parser from "tree-sitter";
import RbLang from "tree-sitter-ruby";
import { describe, expect, it } from "vitest";

import { collectSymbols } from "../../../../../../src/core/domains/language/kernel/collect-symbols.js";
import { DefaultSymbolIdComposer } from "../../../../../../src/core/domains/language/kernel/symbol-id.js";
import { rbNameOf } from "../../../../../../src/core/domains/language/ruby/walker/name-of.js";
import { extractFromRubyFile } from "../../../../../../src/core/domains/language/ruby/walker/walker.js";

const composer = new DefaultSymbolIdComposer();

function extract(src: string) {
  const parser = new Parser();
  parser.setLanguage(RbLang);
  const tree = parser.parse(src);
  const chunks = collectSymbols(tree, (n) => rbNameOf(n), "::", false, composer);
  const ex = extractFromRubyFile({ tree, code: src, relPath: "lib/x.rb", language: "ruby", chunks });
  return {
    kinds: Object.fromEntries(ex.chunks.map((c) => [c.symbolId, c.symbolKind])),
    scopes: Object.fromEntries(chunks.map((c) => [c.symbolId, c.scope])),
    ancestors: ex.classAncestors ?? {},
    superclasses: ex.classExtends ?? {},
  };
}

describe("const_set + Class.new synthetic classes (m99j1.2.5)", () => {
  it("declares the class, its block members and its superclass for an inline literal name", () => {
    const { kinds, scopes, ancestors, superclasses } = extract(`module Outer
  class Registry
    def self.build
      const_set(:Widget, Class.new(Base) { def render; end })
    end
  end
end
`);
    expect(kinds["Outer::Registry::Widget"]).toBe("class");
    expect(kinds["Outer::Registry::Widget#render"]).toBe("method");
    expect(ancestors["Outer::Registry::Widget"]).toEqual(["Base"]);
    expect(superclasses["Outer::Registry::Widget"]).toBe("Base");
    expect(scopes["Outer::Registry::Widget"]).toEqual(["Outer", "Registry"]);
    expect(scopes["Outer::Registry::Widget#render"]).toEqual(["Outer", "Registry", "Widget"]);
  });

  it("places the class under an explicit receiver, Object meaning top level", () => {
    const { kinds } = extract(`class Job
  def run
    first = Class.new(Base)
    Object.const_set(:Top, first)
    second = Class.new(Base)
    Store.const_set("Kept", second)
  end
end
`);
    expect(kinds.Top).toBe("class");
    expect(kinds["Store::Kept"]).toBe("class");
  });

  it("names the class from a literal symbol at a same-file call of a builder method", () => {
    const { kinds, ancestors } = extract(`class Host
  def self.define_part(name, &block)
    const_set(name.to_s.camelize, Class.new(Base, &block))
  end

  define_part :engine_room do
    def start; end
  end
end
`);
    expect(kinds["Host::EngineRoom"]).toBe("class");
    expect(kinds["Host::EngineRoom#start"]).toBe("method");
    expect(ancestors["Host::EngineRoom"]).toEqual(["Base"]);
  });

  it.each([
    [
      "a dynamic name",
      `class A\n  def self.b(x)\n    const_set(name_for(x), Class.new(Base) { def zap; end })\n  end\nend\n`,
    ],
    ["no superclass", `class A\n  def self.b\n    const_set(:Plain, Class.new { def zap; end })\n  end\nend\n`],
    [
      "a computed superclass",
      `class A\n  def self.b(base)\n    const_set(:Plain, Class.new(base) { def zap; end })\n  end\nend\n`,
    ],
    [
      "a non-Class value",
      `class A\n  def self.b\n    const_set(:Plain, Module.new { def zap; end })\n    const_set(:LIMIT, 10)\n  end\nend\n`,
    ],
    [
      "a local reassigned before registration",
      `class A\n  def b\n    k = Class.new(Base) { def zap; end }\n    k = other\n    Object.const_set(:Plain, k)\n  end\nend\n`,
    ],
    [
      "a builder called with a non-literal name",
      `class A\n  def self.part(name, &block)\n    const_set(name.to_s.camelize, Class.new(Base, &block))\n  end\n  part some_name do\n    def zap; end\n  end\nend\n`,
    ],
  ])("declares nothing for %s", (_label, src) => {
    const { kinds, ancestors } = extract(src);
    expect(
      Object.entries(kinds)
        .filter(([, kind]) => kind === "class")
        .map(([id]) => id),
    ).toEqual(["A"]);
    expect(ancestors).toEqual({});
  });

  it("leaves a constant the same file declares with the class keyword to that declaration", () => {
    const { kinds, ancestors } = extract(`class Scratch < Other
  def purge; end
end
Object.const_set(:Scratch, Class.new(Base) { def purge; end })
`);
    expect(ancestors.Scratch).toEqual(["Other"]);
    expect(Object.keys(kinds).filter((id) => id === "Scratch")).toHaveLength(1);
  });
});
