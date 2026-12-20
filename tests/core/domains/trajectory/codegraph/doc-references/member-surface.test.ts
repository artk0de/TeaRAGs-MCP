/**
 * Member surface (bd tea-rags-mcp-bwilt.2): what a doc section citing a type
 * is stamped against. The type's own text with each direct member replaced by
 * that member's header, so a body edit keeps the hash and a signature, member
 * set, field or property change moves it. Built from real walker symbol rows.
 */
import { beforeAll, describe, expect, it } from "vitest";

import type { SymbolDefinition } from "../../../../../../src/core/contracts/types/codegraph.js";
import { LanguageFactory } from "../../../../../../src/core/domains/language/index.js";
import { collectSymbols } from "../../../../../../src/core/domains/language/kernel/collect-symbols.js";
import { DefaultSymbolIdComposer } from "../../../../../../src/core/domains/language/kernel/symbol-id.js";
import {
  memberHeader,
  memberSurfaceHash,
  MemberSurfaceIndex,
} from "../../../../../../src/core/domains/trajectory/codegraph/doc-references/member-surface.js";
import {
  extractFileInMemory,
  symbolDefinitionsOf,
} from "../../../../../../src/core/domains/trajectory/codegraph/index.js";
import { fileContentHash } from "../../../../../../src/core/primitives/ids/index.js";

const NUL = String.fromCharCode(0);

const deps = {
  languageFactory: await LanguageFactory.preloaded(),
  collectSymbols,
  composer: new DefaultSymbolIdComposer(),
};

type Files = Record<string, string>;

function definitionsOf(files: Files): SymbolDefinition[] {
  return Object.entries(files).flatMap(([relPath, text]) => {
    const extraction = extractFileInMemory(deps, relPath, text);
    return extraction === null ? [] : symbolDefinitionsOf(extraction);
  });
}

function indexOf(files: Files): MemberSurfaceIndex {
  return new MemberSurfaceIndex({ definitions: definitionsOf(files), readFile: (relPath) => files[relPath] });
}

function linesOf(files: Files, relPath: string, symbolId: string): string[] | undefined {
  return indexOf(files).linesOf(relPath, symbolId);
}

function hashOf(files: Files, relPath: string, symbolId: string): string | undefined {
  const lines = linesOf(files, relPath, symbolId);
  return lines === undefined ? undefined : memberSurfaceHash(lines);
}

const m = (memberKey: string, header: string): string => ["m", memberKey, header].join(NUL);

const TS_CLASS = [
  "export class Svc {",
  "  private field: string = 'x';",
  "  handler = (a: number) => a + 1;",
  "  constructor(private readonly dep: number) {}",
  "  foo(a: string): void;",
  "  foo(a: any): void {",
  "    return;",
  "  }",
  "  async load<U extends { id: string }>(x: U): Promise<{ a: number }> {",
  "    return { a: 1 };",
  "  }",
  "  static make(): Svc {",
  "    return new Svc(1);",
  "  }",
  "}",
  "",
].join("\n");

const tsHash = (text: string): string | undefined => hashOf({ "src/svc.ts": text }, "src/svc.ts", "Svc");

describe("memberSurfaceHash", () => {
  it("is fileContentHash over the lines joined by newline", () => {
    expect(memberSurfaceHash(["a", "b"])).toBe(fileContentHash("a\nb"));
  });
});

describe("MemberSurfaceIndex — bodies and headers", () => {
  let base: string | undefined;
  beforeAll(() => {
    base = tsHash(TS_CLASS);
  });

  it("a member body edit keeps the hash", () => {
    expect(base).toBeDefined();
    expect(tsHash(TS_CLASS.replace("return { a: 1 };", "return { a: 2 };"))).toBe(base);
    expect(tsHash(TS_CLASS.replace("return new Svc(1);", "return new Svc(2);"))).toBe(base);
  });

  it("an arrow-field body edit keeps the hash", () => {
    expect(tsHash(TS_CLASS.replace("(a: number) => a + 1", "(a: number) => a + 2"))).toBe(base);
  });

  it("a member header change moves the hash", () => {
    expect(
      tsHash(TS_CLASS.replace("load<U extends { id: string }>(x: U)", "load<U extends { id: number }>(x: U)")),
    ).not.toBe(base);
    expect(tsHash(TS_CLASS.replace("Promise<{ a: number }>", "Promise<{ a: string }>"))).not.toBe(base);
    expect(tsHash(TS_CLASS.replace("handler = (a: number)", "handler = (a: string)"))).not.toBe(base);
  });

  it("a member add, remove and rename each move the hash", () => {
    expect(tsHash(TS_CLASS.replace("  static make", "  extra(): void {\n    return;\n  }\n  static make"))).not.toBe(
      base,
    );
    expect(tsHash(TS_CLASS.replace("  static make(): Svc {\n    return new Svc(1);\n  }\n", ""))).not.toBe(base);
    expect(tsHash(TS_CLASS.replace("static make()", "static build()"))).not.toBe(base);
  });

  it("an overload signature change moves the hash", () => {
    expect(tsHash(TS_CLASS.replace("foo(a: string): void;", "foo(a: number): void;"))).not.toBe(base);
  });

  it("emits one m line per direct member keyed by the symbolId tail", () => {
    const lines = linesOf({ "src/svc.ts": TS_CLASS }, "src/svc.ts", "Svc") ?? [];
    expect(lines).toEqual(
      expect.arrayContaining([
        m("#handler", "handler = (a: number)"),
        m("#load", "async load<U extends { id: string }>(x: U): Promise<{ a: number }>"),
        m(".make", "static make(): Svc"),
        m("#foo", "foo(a: any): void"),
      ]),
    );
    expect(lines.some((line) => line.includes("return { a: 1 }"))).toBe(false);
  });

  it("returns lines sorted by UTF-16 code unit", () => {
    const lines = linesOf({ "src/svc.ts": TS_CLASS }, "src/svc.ts", "Svc") ?? [];
    expect(lines).toEqual([...lines].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  });

  it("numbers residual lines in order, whitespace runs collapsed", () => {
    const lines = linesOf({ "src/svc.ts": TS_CLASS }, "src/svc.ts", "Svc") ?? [];
    expect(lines).toContain(["r", "0", "export class Svc {"].join(NUL));
    expect(lines).toContain(["r", "1", "private field: string = 'x';"].join(NUL));
  });

  it("a header change still moves the hash in a class with no explicit constructor", () => {
    // The walker gives such a class an implicit constructor row spanning the
    // whole class; it must not swallow the surface.
    const plain = ["class Plain {", "  run(a: string): void {", "    return;", "  }", "}", ""].join("\n");
    const h = (text: string): string | undefined => hashOf({ "src/p.ts": text }, "src/p.ts", "Plain");
    expect(h(plain.replace("run(a: string)", "run(a: number)"))).not.toBe(h(plain));
    expect(h(plain.replace("    return;", "    return void 0;"))).toBe(h(plain));
  });
});

describe("MemberSurfaceIndex — fields and types", () => {
  let base: string | undefined;
  beforeAll(() => {
    base = tsHash(TS_CLASS);
  });

  it("a class field add, remove and retype each move the hash", () => {
    expect(tsHash(TS_CLASS.replace("  private field", "  extra = 1;\n  private field"))).not.toBe(base);
    expect(tsHash(TS_CLASS.replace("  private field: string = 'x';\n", ""))).not.toBe(base);
    expect(tsHash(TS_CLASS.replace("field: string", "field: number"))).not.toBe(base);
  });

  it("an interface property change moves the hash and the body is kept", () => {
    const shape = ["export interface Shape {", "  a: number;", "  m(): void;", "}", ""].join("\n");
    const h = (text: string): string | undefined => hashOf({ "src/shape.ts": text }, "src/shape.ts", "Shape");
    expect(h(shape)).toBeDefined();
    expect(h(shape.replace("a: number", "a: string"))).not.toBe(h(shape));
    expect(linesOf({ "src/shape.ts": shape }, "src/shape.ts", "Shape")).toContain(["r", "1", "a: number;"].join(NUL));
  });

  it("an enum variant change moves the hash", () => {
    const color = ["pub enum Color {", "    Red,", "    Green,", "}", ""].join("\n");
    const h = (text: string): string | undefined => hashOf({ "src/color.rs": text }, "src/color.rs", "Color");
    expect(h(color)).toBeDefined();
    expect(h(color.replace("    Green,", "    Green,\n    Blue,"))).not.toBe(h(color));
  });

  it("a type-alias change moves the hash", () => {
    const alias = ["package p", "type Alias = map[string]int", ""].join("\n");
    const h = (text: string): string | undefined => hashOf({ "p/alias.go": text }, "p/alias.go", "Alias");
    expect(h(alias)).toBeDefined();
    expect(h(alias.replace("map[string]int", "map[string]string"))).not.toBe(h(alias));
  });
});

const RUBY = [
  "module M",
  "  class C",
  "    def self.build(a)",
  "      new",
  "    end",
  "    def x=(v)",
  "      @x = v",
  "    end",
  "    def ==(o)",
  "      true",
  "    end",
  "    def []=(k, v)",
  "      1",
  "    end",
  "    class Nested",
  "      def inner",
  "        1",
  "      end",
  "    end",
  "  end",
  "end",
  "class M::C",
  "  def reopened(a)",
  "    1",
  "  end",
  "end",
  "",
].join("\n");

const rbHash = (text: string): string | undefined => hashOf({ "lib/c.rb": text }, "lib/c.rb", "M::C");

describe("MemberSurfaceIndex — Ruby names and nesting", () => {
  it("keeps Ruby operator and setter names intact in member keys and headers", () => {
    const lines = linesOf({ "lib/c.rb": RUBY }, "lib/c.rb", "M::C") ?? [];
    expect(lines).toEqual(
      expect.arrayContaining([
        m(".build", "def self.build(a)"),
        m("#x=", "def x=(v)"),
        m("#==", "def ==(o)"),
        m("#[]=", "def []=(k, v)"),
        m("::Nested", "class Nested"),
      ]),
    );
  });

  it("a nested type contributes its header only — its members are not direct", () => {
    const base = rbHash(RUBY);
    expect(rbHash(RUBY.replace("      def inner", "      def inner2"))).toBe(base);
    expect(rbHash(RUBY.replace("    class Nested", "    class Nested2"))).not.toBe(base);
    const lines = linesOf({ "lib/c.rb": RUBY }, "lib/c.rb", "M::C") ?? [];
    expect(lines.some((line) => line.startsWith(["m", "::Nested#inner"].join(NUL)))).toBe(false);
  });

  it("an out-of-range same-file member (a reopen) is appended", () => {
    const base = rbHash(RUBY);
    expect(linesOf({ "lib/c.rb": RUBY }, "lib/c.rb", "M::C")).toContain(m("#reopened", "def reopened(a)"));
    expect(rbHash(RUBY.replace("def reopened(a)", "def reopened(a, b)"))).not.toBe(base);
    expect(rbHash(RUBY.replace("  def reopened(a)\n    1", "  def reopened(a)\n    2"))).toBe(base);
  });

  it("a member in another file is not part of the surface", () => {
    const other = ["class M::C", "  def elsewhere(a)", "    1", "  end", "end", ""].join("\n");
    const h = (otherText: string): string | undefined =>
      hashOf({ "lib/c.rb": RUBY, "lib/c_ext.rb": otherText }, "lib/c.rb", "M::C");
    expect(h(other)).toBe(rbHash(RUBY));
    expect(h(other.replace("def elsewhere(a)", "def elsewhere(a, b)"))).toBe(h(other));
  });
});

describe("MemberSurfaceIndex — Rust impl and Python decorators", () => {
  it("a Rust impl member outside the struct is appended", () => {
    const rust = [
      "pub struct S { a: u32 }",
      "impl S {",
      "    pub fn new() -> Self {",
      "        S { a: 1 }",
      "    }",
      "}",
      "",
    ].join("\n");
    const h = (text: string): string | undefined => hashOf({ "src/s.rs": text }, "src/s.rs", "S");
    expect(linesOf({ "src/s.rs": rust }, "src/s.rs", "S")).toContain(m(".new", "pub fn new() -> Self"));
    expect(h(rust.replace("pub fn new()", "pub fn new(a: u32)"))).not.toBe(h(rust));
    expect(h(rust.replace("S { a: 1 }", "S { a: 2 }"))).toBe(h(rust));
  });

  it("a Python class keeps decorators in the surface and body edits out", () => {
    const py = [
      "class Outer:",
      "    @property",
      "    def name(self) -> str:",
      '        return "x"',
      "",
      "    class Inner:",
      "        def deep(self):",
      "            pass",
      "",
    ].join("\n");
    const h = (text: string): string | undefined => hashOf({ "app/outer.py": text }, "app/outer.py", "Outer");
    expect(h(py)).toBeDefined();
    expect(h(py.replace('return "x"', 'return "y"'))).toBe(h(py));
    expect(h(py.replace("@property", "@cached_property"))).not.toBe(h(py));
    expect(h(py.replace("def deep(self)", "def deeper(self)"))).toBe(h(py));
    expect(h(py.replace("class Inner:", "class Inner(Base):"))).not.toBe(h(py));
  });
});

describe("MemberSurfaceIndex — kinds and overloads", () => {
  it("a kind change makes linesOf return undefined", () => {
    const fn = ["export function Svc(): void {", "  return;", "}", ""].join("\n");
    expect(linesOf({ "src/svc.ts": TS_CLASS }, "src/svc.ts", "Svc")).toBeDefined();
    expect(linesOf({ "src/svc.ts": fn }, "src/svc.ts", "Svc")).toBeUndefined();
  });

  it("an unknown id or another file's id is undefined", () => {
    expect(linesOf({ "src/svc.ts": TS_CLASS }, "src/svc.ts", "Nope")).toBeUndefined();
    expect(linesOf({ "src/svc.ts": TS_CLASS }, "src/other.ts", "Svc")).toBeUndefined();
  });

  it("overload rows sharing an id get ~2, ~3 in source order", () => {
    const text = ["class D", "  def foo(a)", "    1", "  end", "  def foo(a, b)", "    2", "  end", "end", ""].join(
      "\n",
    );
    const row = (symbolId: string, startLine: number, endLine: number, scope: string[]): SymbolDefinition => ({
      symbolId,
      fqName: symbolId,
      shortName: symbolId,
      relPath: "d.rb",
      scope,
      startLine,
      endLine,
      symbolKind: scope.length === 0 ? "class" : "method",
    });
    const index = new MemberSurfaceIndex({
      definitions: [row("D", 1, 8, []), row("D#foo", 5, 7, ["D"]), row("D#foo", 2, 4, ["D"])],
      readFile: () => text,
    });
    expect(index.linesOf("d.rb", "D")).toEqual(
      expect.arrayContaining([m("#foo", "def foo(a)"), m("#foo~2", "def foo(a, b)")]),
    );
  });
});

describe("MemberSurfaceIndex#rangesOf", () => {
  it("covers the residual lines and member headers, never member bodies", () => {
    const text = ["class Plain {", "  run(a: string): void {", "    return;", "  }", "  x = 1;", "}", ""].join("\n");
    const ranges = indexOf({ "src/p.ts": text }).rangesOf("src/p.ts", "Plain");
    expect(ranges).toEqual([
      { startLine: 1, endLine: 2 },
      { startLine: 5, endLine: 6 },
    ]);
  });

  it("is undefined when no type-kind definition exists", () => {
    expect(indexOf({ "src/svc.ts": TS_CLASS }).rangesOf("src/svc.ts", "Nope")).toBeUndefined();
  });
});

describe("memberHeader — brace languages", () => {
  const cases: [string, string, string, string][] = [
    ["decorator line", "typescript", "@Input()\nfoo(a: string): void {\n  x();\n}", "@Input() foo(a: string): void"],
    ["Rust attribute line", "rust", "#[inline]\nfn new() -> Self {\n    S {}\n}", "#[inline] fn new() -> Self"],
    ["C# attribute line", "csharp", "[HttpGet]\npublic int Get() {\n  return 1;\n}", "[HttpGet] public int Get()"],
    ["overload signature (no body)", "typescript", "foo(a: string): void;", "foo(a: string): void;"],
    ["getter", "typescript", "get v(): number {\n  return 1;\n}", "get v(): number"],
    ["setter", "typescript", "set v(x: number) {\n  this.x = x;\n}", "set v(x: number)"],
    [
      "return-type object literal",
      "typescript",
      "foo(): { a: number } {\n  return { a: 1 };\n}",
      "foo(): { a: number }",
    ],
    [
      "Promise of an object literal",
      "typescript",
      "async load(): Promise<{ write: W; sections?: S }> {\n  return x;\n}",
      "async load(): Promise<{ write: W; sections?: S }>",
    ],
    [
      "T extends an object literal",
      "typescript",
      "foo<T extends { id: string }>(x: T) {\n  return x;\n}",
      "foo<T extends { id: string }>(x: T)",
    ],
    ["generic default T = string", "typescript", "foo<T = string>(a: T) {\n  return a;\n}", "foo<T = string>(a: T)"],
    [
      "defaults inside the parameter list",
      "typescript",
      "foo(a = 1, b = { c: 2 }) {\n  return a;\n}",
      "foo(a = 1, b = { c: 2 })",
    ],
    [
      "arrow-typed parameter",
      "typescript",
      "run(cb: (x: number) => void): void {\n  cb(1);\n}",
      "run(cb: (x: number) => void): void",
    ],
    ["arrow-field expression body", "typescript", "handler = (a: number) => a + 1;", "handler = (a: number)"],
    ["Kotlin expression-bodied member", "kotlin", "fun twice(x: Int) = x * 2", "fun twice(x: Int)"],
    ["Go receiver", "go", "func (t *T) Run(x int) error {\n\treturn nil\n}", "func (t *T) Run(x int) error"],
    ["braces inside strings", "typescript", 'foo(a = "}{"): void {\n  return;\n}', 'foo(a = "}{"): void'],
    ["Rust lifetimes", "rust", "fn get<'a>(&'a self) -> &'a str {\n    &self.s\n}", "fn get<'a>(&'a self) -> &'a str"],
  ];

  it.each(cases)("%s", (_name, language, text, expected) => {
    expect(memberHeader(text, language)).toBe(expected);
  });

  it("a 13-line signature is the whole signature", () => {
    const params = Array.from({ length: 11 }, (_, i) => `  p${i}: number,`);
    const text = ["foo(", ...params, "): void {", "  return;", "}"].join("\n");
    expect(memberHeader(text, "typescript")).toBe(`foo( ${params.map((p) => p.trim()).join(" ")} ): void`);
  });

  it("a header past 40 lines falls back to the whole text", () => {
    const params = Array.from({ length: 45 }, (_, i) => `  p${i}: number,`);
    const text = ["foo(", ...params, "): void {", "  return;", "}"].join("\n");
    expect(memberHeader(text, "typescript")).toBe(text.replace(/\s+/gu, " ").trim());
  });

  it("a 40-line header is still a header", () => {
    const params = Array.from({ length: 38 }, (_, i) => `  p${i}: number,`);
    const text = ["foo(", ...params, "): void {", "  return;", "}"].join("\n");
    expect(memberHeader(text, "typescript")).not.toContain("return;");
  });
});

const GO = [
  "package p",
  "type T struct { A int }",
  "func (t *T) Ptr(x int) error {",
  "\treturn nil",
  "}",
  "func (t T) Val() int {",
  "\treturn 1",
  "}",
  "func Run() {}",
  "type U struct{}",
  "func (u U) Run() {}",
  "",
].join("\n");

const goHash = (text: string): string | undefined => hashOf({ "p/t.go": text }, "p/t.go", "T");

describe("MemberSurfaceIndex — Go receiver methods (scope-less rows)", () => {
  it("a same-file pointer-receiver and value-receiver method are both members", () => {
    const lines = linesOf({ "p/t.go": GO }, "p/t.go", "T") ?? [];
    expect(lines).toEqual(
      expect.arrayContaining([m("#Ptr", "func (t *T) Ptr(x int) error"), m("#Val", "func (t T) Val() int")]),
    );
  });

  it("a receiver method header change moves the hash", () => {
    expect(goHash(GO.replace("Ptr(x int) error", "Ptr(x string) error"))).not.toBe(goHash(GO));
  });

  it("a receiver method body edit keeps the hash", () => {
    expect(goHash(GO.replace("\treturn 1", "\treturn 2"))).toBe(goHash(GO));
  });

  it("a same-file free function is not a member", () => {
    const lines = linesOf({ "p/t.go": GO }, "p/t.go", "T") ?? [];
    expect(lines.some((line) => line.includes("func Run()"))).toBe(false);
    expect(goHash(GO.replace("func Run() {}", "func Run(a int) {}"))).toBe(goHash(GO));
  });

  it("a method on another type is not a member", () => {
    const lines = linesOf({ "p/t.go": GO }, "p/t.go", "T") ?? [];
    expect(lines.some((line) => line.includes("func (u U) Run()"))).toBe(false);
    expect(goHash(GO.replace("func (u U) Run() {}", "func (u U) Run(a int) {}"))).toBe(goHash(GO));
  });

  it("a scope-less row whose tail holds another separator is not a member", () => {
    const text = ["type T struct{}", "func x() {}", ""].join("\n");
    const row = (symbolId: string, symbolKind: SymbolDefinition["symbolKind"], line: number): SymbolDefinition => ({
      symbolId,
      fqName: symbolId,
      shortName: symbolId,
      relPath: "p/t.go",
      scope: [],
      startLine: line,
      endLine: line,
      symbolKind,
    });
    const index = new MemberSurfaceIndex({
      definitions: [row("T", "class", 1), row("T#Inner.x", "method", 2)],
      readFile: () => text,
    });
    expect(index.linesOf("p/t.go", "T")?.some((line) => line.startsWith("m"))).toBe(false);
  });

  it("a receiver method in another file of the package stays excluded", () => {
    const other = ["package p", "func (t *T) Far() {}", ""].join("\n");
    const h = (otherText: string): string | undefined => hashOf({ "p/t.go": GO, "p/far.go": otherText }, "p/t.go", "T");
    expect(h(other)).toBe(goHash(GO));
  });
});

describe("memberHeader — indentation and end-delimited languages", () => {
  const cases: [string, string, string, string][] = [
    ["Python nested class", "python", "class Inner(Base):\n    def deep(self):\n        pass", "class Inner(Base)"],
    [
      "Python decorator and multi-line parameters",
      "python",
      '@staticmethod\ndef make(a: int,\n         b: int) -> "Outer":\n    return Outer()',
      '@staticmethod def make(a: int, b: int) -> "Outer"',
    ],
    ["Python colon inside a string default", "python", 'def f(a="x:y"):\n    pass', 'def f(a="x:y")'],
    ["Ruby def self.x", "ruby", "def self.x\n  1\nend", "def self.x"],
    ["Ruby setter def x=(v)", "ruby", "def x=(v)\n  @x = v\nend", "def x=(v)"],
    ["Ruby def ==(o)", "ruby", "def ==(o)\n  true\nend", "def ==(o)"],
    ["Ruby def []=(k, v)", "ruby", "def []=(k, v)\n  1\nend", "def []=(k, v)"],
    ["Ruby multi-line parameters", "ruby", "def foo(a,\n        b)\n  1\nend", "def foo(a, b)"],
    ["Ruby one-liner", "ruby", "def inner; end", "def inner"],
  ];

  it.each(cases)("%s", (_name, language, text, expected) => {
    expect(memberHeader(text, language)).toBe(expected);
  });
});
