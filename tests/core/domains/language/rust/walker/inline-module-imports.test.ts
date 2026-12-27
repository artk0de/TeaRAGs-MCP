import RustLang from "tree-sitter-rust";
import { describe, expect, it } from "vitest";

import { walkedExtractionOf, type WalkedTreeForm } from "../../__helpers__/walked-extraction.js";
import { RustLanguage } from "../../../../../../src/core/domains/language/rust/index.js";

const extract = (src: string, form: WalkedTreeForm) =>
  walkedExtractionOf(new RustLanguage(), RustLang, { src, relPath: "src/lib.rs", languageId: "rust", form });

describe.each<WalkedTreeForm>(["native", "materialized"])("Rust inline-module imports (%s tree)", (form) => {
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
    expect(extract(src, form).rustInlineModuleImports).toEqual([
      { importText: "super::a", startLine: 3, modulePath: ["outer"] },
      { importText: "super::b", startLine: 4, modulePath: ["outer"] },
      { importText: "super::super::{c, d}", startLine: 6, modulePath: ["outer", "inner"] },
    ]);
  });

  it("leaves the imports as they were and records nothing for a file without inline modules", () => {
    const extraction = extract("mod a;\nuse crate::top::Item;\n", form);
    expect(extraction).not.toHaveProperty("rustInlineModuleImports");
    expect(extraction.imports).toEqual([{ importText: "crate::top::Item", startLine: 2 }]);
  });
});
