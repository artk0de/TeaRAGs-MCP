import Parser from "tree-sitter";
import GoLang from "tree-sitter-go";
import { describe, expect, it } from "vitest";

import { GoLanguage } from "../../../../../../src/core/domains/language/go/index.js";

/** Through the COMPOSED walker, so the facet is exercised where production runs it. */
function namesOf(body: string, spec = '"example.com/shop/storage"'): readonly string[] | undefined {
  const code = `package app\n\nimport ${spec}\n\n${body}\n`;
  const parser = new Parser();
  parser.setLanguage(GoLang);
  return new GoLanguage().walker.walk({
    tree: parser.parse(code),
    code,
    relPath: "app/app.go",
    language: "go",
    chunks: [],
  }).packageQualifiedNames;
}

// bd tea-rags-mcp-anc5i — the names a file uses through its imports, the source
// of its import → file edges.
describe("Go walker — package-qualified names", () => {
  it.each([
    ["a returned literal", "func F() any { return storage.T{} }"],
    ["a literal argument", "func F() { f(&storage.T{}) }"],
    ["a function passed as a value", "func F() { f(storage.T) }"],
    ["a type assertion", "func F(v any) { _ = v.(storage.T) }"],
    ["a type-switch case", "func F(v any) { switch v.(type) { case *storage.T: } }"],
    ["a slice made", "func F() { _ = make([]storage.T, 0) }"],
    ["a map value", "var m map[string]storage.T"],
    ["a map key", "type M map[storage.T]string"],
    ["a channel element", "func F(c chan storage.T) {}"],
    ["a second result", "func F() (int, *storage.T) { return 0, nil }"],
    ["a generic argument", "func F() { g[storage.T]() }"],
    ["a generic type", "func F() { _ = storage.T[int]{} }"],
    ["a generic instantiation", "func F() { storage.T[int](1) }"],
    ["a type constraint", "func F[K storage.T](k K) {}"],
    ["a function type", "type H func(storage.T) error"],
    ["a defined type", "type A storage.T"],
    ["an alias", "type A = storage.T"],
    ["an embedded struct field", "type A struct { *storage.T }"],
    ["an embedded interface", "type A interface { storage.T }"],
    ["a value read", "func F() int { return storage.T }"],
    ["a chain's head", "func F() { storage.T.Load().Run() }"],
    ["a package-level variable's type", "var a storage.T"],
    ["a package-level initialiser", "var a = storage.T()"],
    ["a constant's value", "const a = storage.T"],
    ["a composite literal's value", "var a = []any{B{Storage: storage.T}}"],
  ])("lists %s", (_use, body) => {
    expect(namesOf(body)).toEqual(["storage.T"]);
  });

  it("lists each name once, sorted", () => {
    expect(namesOf("func F(b storage.B) { storage.C(); storage.A(); storage.C(); _ = storage.B{} }")).toEqual([
      "storage.A",
      "storage.B",
      "storage.C",
    ]);
  });

  it("writes the qualifier as the file spells it", () => {
    expect(namesOf("var a st.T", 'st "example.com/shop/storage"')).toEqual(["st.T"]);
  });

  it("is absent from a file that uses nothing through an import", () => {
    expect(namesOf("func F() {}")).toBeUndefined();
    expect(namesOf("func F(c Conf) { c.Load() }")).toBeUndefined();
  });

  it("is absent from a file whose imports bind no qualifier", () => {
    expect(namesOf("func F() { other.Load() }", '_ "example.com/shop/storage"')).toBeUndefined();
  });

  it("leaves out the standard library, which no project package can stand in for", () => {
    const spec = '(\n\tstr "strings"\n\t"fmt"\n\t"example.com/shop/storage"\n)';
    expect(namesOf("func F() { fmt.Println(str.ToUpper(storage.T())) }", spec)).toEqual(["storage.T"]);
    expect(namesOf("func F() { fmt.Println(1) }", '"fmt"')).toBeUndefined();
  });

  it.each([
    ["a parameter", "func F(storage box) { storage.T() }"],
    ["a receiver", "func (storage box) F() { storage.T() }"],
    ["a generic receiver", "func (storage *B[K]) F() { storage.T() }"],
    ["a named result", "func F() (storage box) { storage.T(); return }"],
    ["a function literal's parameter", "var a = func(storage box) { storage.T() }"],
    ["a local variable", "func F() { var storage box; storage.T() }"],
    ["a grouped local variable", "func F() { var (\n\tx, storage box\n)\n\tstorage.T() }"],
    ["a local constant", "func F() { const storage = box(1); storage.T() }"],
    ["a local type", "func F() { type storage struct{}; storage.T(v) }"],
    ["a short variable", "func F() { storage, err := g(); storage.T(err) }"],
    ["an if header's variable", "func F() { if storage := g(); storage.T() { } else { storage.T() } }"],
    ["a for header's variable", "func F() { for storage := g(); storage.T(); { storage.T() } }"],
    ["a range variable", "func F() { for _, storage := range xs { storage.T() } }"],
    ["a received value", "func F() { select { case storage := <-c: storage.T() } }"],
    ["a type-switch alias", "func F() { switch storage := v.(type) { case int: storage.T(); default: storage.T() } }"],
    ["an enclosing function's variable", "func F() { storage := g(); h(func() { storage.T() }) }"],
  ])("leaves out a use of %s named like the package", (_local, body) => {
    expect(namesOf(body)).toBeUndefined();
  });

  it.each([
    ["the parameter list that declares the name", "func F(storage storage.T) { storage.U() }"],
    ["the right-hand side that defines the name", "func F() { storage := storage.T(); storage.U() }"],
    ["the declaration that defines the name", "func F() { var storage = storage.T(); storage.U() }"],
    ["the range expression that feeds the name", "func F() { for storage := range storage.T() { storage.U() } }"],
    ["the case types beside the alias", "func F() { switch storage := v.(type) { case *storage.T: storage.U() } }"],
    ["the lines after the block that declared the name", "func F() { { storage := g(); storage.U() }; storage.T() }"],
    [
      "the lines after a clause that declared the name",
      "func F() { switch { case a: storage := g(); storage.U(); case b: storage.T() } }",
    ],
    ["the next function", "func F(storage box) { storage.U() }\n\nfunc G() { storage.T() }"],
    ["an assignment that declares nothing", "func F() { x = storage.T() }"],
  ])("still reads the package in %s", (_place, body) => {
    expect(namesOf(body)).toEqual(["storage.T"]);
  });
});
