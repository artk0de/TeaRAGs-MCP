import type { LanguageCapability } from "../../../contracts/types/language.js";
import { testFiles } from "./test-files.js";

export const capability: LanguageCapability = {
  language: "java",
  languageVersion: {
    policy: "grammar-bounded",
    evidence: "tests/core/domains/language/capability/version-policy.test.ts",
    limitations:
      "Installed grammar and project fixtures bound Java syntax; no JDK release range, preview-feature support or compiler conformance certified",
  },
  ast: { tier: "full", engine: "tree-sitter", grammarPackage: "tree-sitter-java" },
  tests: { tier: "medium", detection: "*Test.java / *IT.java", tech: "generic AST" },
  testFiles,
  codegraph: {
    tier: "moderate",
    tech: "6-strategy + java.lang stdlib whitelist + overload disambiguation",
    // Kind roles (bd tea-rags-mcp-jqvbn, spec §1a).
    // An interface is a receiver of its static members (`Comparator.naturalOrder()`),
    // never a callee; an enum and a `static final` field likewise.
    symbolKindRoles: {
      callee: new Set(["class", "function", "method"]),
      receiver: new Set(["class", "interface", "enum", "constant", "function", "method"]),
    },
  },
  // codegraphSchema 2: bd tea-rags-mcp-ex28m — see typescript/capability.ts.
  // walker 2: bd tea-rags-mcp-f11nz — innermost-chunk call attribution. Every
  // in-method call used to be emitted a second time from its enclosing class
  // chunk; commons-lang measured 17,641 sites collapsing to 8,719, so an already
  // indexed Java project carries duplicate call rows until it recomputes.
  // walker 4: bd tea-rags-mcp-jwjyr.1. The walker records the DECLARED
  // visibility on `ChunkExtraction.visibility` — `private` / `protected` / `public` (package-private unrecorded) — persisted in
  // `cg_symbols.visibility`. Needs `--force-enrichments codegraph` to fill.
  // walker 5: bd tea-rags-mcp-ezm9o. The test-file classifier matches
  // `*Test.java` / `*IT.java` case-sensitively, so `Latest.java` / `Audit.java`
  // enter the graph they were excluded from, and lose `skippedAs: "test"`.
  // `payload.isTest` moves too but is chunker-owned static payload, which only
  // `--force` rewrites; not bumping `chunking` for a false-positive repair.
  // walker 6: bd tea-rags-mcp-4p3sb.6 — the walker publishes
  // `identifierDeclarations` (params, locals, fields; annotation and `new X()`
  // types) for the naming lexicon. Rows written by walker 5 carry none, so only
  // the recompute adds them.
  // walker 8: bd tea-rags-mcp-4p3sb.17 — an `identifierDeclarations` annotation
  // of `List / Set / Collection / Iterable / Optional / Stream<T>` names its
  // element, so a walker-7 row types `docs` as `List`.
  // walker 9: bd tea-rags-mcp-4p3sb.21 — `identifierDeclarations` carries each
  // method's declared return type as a `return`, so a walker-8 index has no
  // return row for call-return to join.
  // walker 3: release v1.44.2 shipped walker 2 and a release cycle gets ONE
  // walker bump, so every branch-local number above collapses into 3.
  // Same walker 3, bd tea-rags-mcp-52gqn: a call on a `new X()` receiver binds
  // that receiver to X in `localBindings`, so `new Latest().version()` resolves
  // like a typed local instead of dropping as an untyped chain.
  // walker 4: bd tea-rags-mcp-44cpv (c-1=a). A type whose members are only
  // constructors, fields and static initializers — an Exception subclass, a
  // record, an enum of constants — leaves the type-abstractness census.
  // Recompute: `--force-enrichments codegraph --languages java`.
  // walker 5: bd tea-rags-mcp-h7xrd. An unresolved call on a receiver a
  // DECLARATION types to a class outside the project — `reference.get()` on an
  // `AtomicReference<T>` field, `line.length()` on a `String` — is
  // `externalSkipped`, not a miss: the residual closure then no longer
  // constrains that receiver, where `get` ∩ `set` had narrowed `reference` to
  // the one project class answering both (`FluentBitSet`, an exact edge at
  // confidence 1). On commons-lang 17 such edges leave.
  // Recompute: `--force-enrichments codegraph --languages java`.
  // walker 6: bd tea-rags-mcp-329tb. Every resolver lookup is restricted to the
  // JVM family, so a call no longer lands on (or is declined because of) a
  // TypeScript / Python / Swift namesake; Java and Kotlin targets are kept.
  // Same walker 6, bd tea-rags-mcp-329tb.1: an import of a Kotlin class maps to
  // the Kotlin file declaring it instead of leaving the project, and a call
  // whose only namesake is outside the JVM family is no longer a miss.
  // walker 6 (bd tea-rags-mcp-rgogz): the walk publishes `envVariableReads`; a
  // walker-5 index holds no env read of a java file.
  // Recompute: `--force-enrichments codegraph --languages java`.
  versions: { chunking: 1, walker: 6, codegraphSchema: 2 },
  // Google Java Style / Oracle conventions: classes and interfaces
  // UpperCamelCase, methods / parameters / locals / non-constant fields
  // lowerCamelCase, `static final` constants CONSTANT_CASE. A package name is
  // all-lowercase dotted words without underscores; `snake` is the nearest
  // casing (a single lowercase word classifies as it).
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
    // Primitives, their boxes, `Object`, `var`; maps keep their head through
    // collection unwrapping, so the map heads are listed too.
    nonConceptTypes: [
      "String",
      "int",
      "long",
      "short",
      "byte",
      "char",
      "float",
      "double",
      "boolean",
      "void",
      "var",
      "Object",
      "Integer",
      "Long",
      "Short",
      "Byte",
      "Character",
      "Float",
      "Double",
      "Boolean",
      "Void",
      "Map",
      "HashMap",
    ],
  },
};
