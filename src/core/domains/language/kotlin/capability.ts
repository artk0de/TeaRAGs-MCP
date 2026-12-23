import type { LanguageCapability } from "../../../contracts/types/language.js";
import { testFiles } from "./test-files.js";

export const capability: LanguageCapability = {
  language: "kotlin",
  languageVersion: {
    policy: "grammar-bounded",
    evidence: "tests/core/domains/language/capability/version-policy.test.ts",
    limitations:
      "Installed grammar and project fixtures bound Kotlin syntax; no Kotlin release range or compiler conformance certified",
  },
  ast: { tier: "full", engine: "tree-sitter", grammarPackage: "@tree-sitter-grammars/tree-sitter-kotlin" },
  tests: {
    tier: "medium",
    detection: "*Test.kt",
    tech: "generic AST",
  },
  testFiles,
  codegraph: {
    tier: "moderate",
    tech: "same-file chain and import file edges; no global short-name or extension-receiver resolution",
    symbolKindRoles: {
      callee: new Set(["function", "method"]),
      receiver: new Set(["class", "interface", "enum", "function", "method"]),
    },
  },
  // walker 2: bd tea-rags-mcp-329tb. A typed receiver's member is looked up in
  // the JVM family only, so `repo.save()` no longer lands on (or is declined
  // because of) another language's `Repo#save`; Java targets are kept.
  // Same walker 2, bd tea-rags-mcp-329tb.1: an import maps to a Java file, or to
  // a Kotlin file of another name, and a call whose only namesake is outside
  // the JVM family is no longer a miss.
  // walker 2 (bd tea-rags-mcp-rgogz): the walk publishes `envVariableReads`; a
  // walker-1 index holds no env read of a kotlin file.
  // Recompute: `--force-enrichments codegraph --languages kotlin`.
  versions: { chunking: 1, walker: 2, codegraphSchema: 2 },
  naming: {
    casing: {
      type: ["pascal"],
      module: ["snake"],
      method: ["camel"],
      param: ["camel"],
      local: ["camel"],
      field: ["camel"],
      constant: ["screamingSnake"],
    },
    implicitSelf: true,
    nonConceptTypes: [
      "String",
      "Int",
      "Long",
      "Short",
      "Byte",
      "Char",
      "Float",
      "Double",
      "Boolean",
      "Unit",
      "Any",
      "Nothing",
      "List",
      "Set",
      "Map",
      "MutableList",
      "MutableSet",
      "MutableMap",
      "Array",
    ],
  },
};
