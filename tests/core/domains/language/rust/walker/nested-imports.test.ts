import RustLang from "tree-sitter-rust";
import { describe, expect, it } from "vitest";

import { walkedExtractionOf, type WalkedTreeForm } from "../../__helpers__/walked-extraction.js";
import { RustLanguage } from "../../../../../../src/core/domains/language/rust/index.js";

const extract = (src: string, form: WalkedTreeForm) =>
  walkedExtractionOf(new RustLanguage(), RustLang, { src, relPath: "src/lib.rs", languageId: "rust", form });

describe.each<WalkedTreeForm>(["native", "materialized"])("Rust nested imports (%s tree)", (form) => {
  it("records the modules around each use of an inline module, outermost first", () => {
    const src = [
      "use crate::top::Item;",
      "mod outer {",
      "    pub(crate) use super::a;",
      "    fn run() { use super::b; }",
      "    mod inner {",
      "        use super::super::{c, d};",
      "    }",
      "}",
      "",
    ].join("\n");
    expect(extract(src, form).rustNestedImports).toEqual([
      { importText: "super::a", startLine: 3, modulePath: ["outer"] },
      { importText: "super::b", startLine: 4, modulePath: ["outer"], blockLines: { startLine: 4, endLine: 4 } },
      { importText: "super::super::{c, d}", startLine: 6, modulePath: ["outer", "inner"] },
    ]);
  });

  it("records the innermost block around a use of a function body, and nothing of a block around its module", () => {
    const src = [
      "fn run() {",
      "    use crate::a;",
      "    if true {",
      "        use crate::b;",
      "    }",
      "    mod inner {",
      "        use crate::c;",
      "    }",
      "}",
      "",
    ].join("\n");
    expect(extract(src, form).rustNestedImports).toEqual([
      { importText: "crate::a", startLine: 2, modulePath: [], blockLines: { startLine: 1, endLine: 9 } },
      { importText: "crate::b", startLine: 4, modulePath: [], blockLines: { startLine: 3, endLine: 5 } },
      { importText: "crate::c", startLine: 7, modulePath: ["inner"] },
    ]);
  });

  it("names the inline module a `pub use` is written in, and leaves a file-level one as it was", () => {
    const src = "pub use a::X;\nmod hidden {\n    pub use crate::b::*;\n}\n";
    expect(extract(src, form).moduleReexports).toEqual([
      { exportedName: "X", sourceModule: "a", sourceName: "X" },
      { exportedName: "*", sourceModule: "crate::b", modulePath: ["hidden"] },
    ]);
  });

  it("leaves the imports as they were and records nothing for a file without inline modules", () => {
    const extraction = extract("mod a;\nuse crate::top::Item;\n", form);
    expect(extraction).not.toHaveProperty("rustNestedImports");
    expect(extraction.imports).toEqual([{ importText: "crate::top::Item", startLine: 2 }]);
  });
});
