/**
 * The package-qualified names a Go file uses (bd tea-rags-mcp-anc5i) — the
 * `FileExtraction.packageQualifiedNames` channel, from which the resolver draws
 * the import → file edges. Read off the whole tree, file scope included: every
 * `pkg.Name` written as a value (`selector_expression`) or as a type
 * (`qualified_type`), wherever it stands.
 *
 * Kept is a name whose qualifier no enclosing function declares: a local,
 * parameter, receiver, type parameter, local constant or local type of that name
 * hides the package. The walk follows Go's scope rules by POSITION (Go spec,
 * "Declarations and scope"), not by line as the per-chunk bindings do: a
 * variable or constant is in scope after its declaration, a parameter in the
 * body, a local type from its own name on.
 *
 * Which import a qualifier names is the resolver's to say: only it can read the
 * `package` clause of a package whose name its path does not spell. So a
 * qualifier that is no import at all — a package-level variable, `cfg.Path` — is
 * kept too; the compiler rejects a file where such a name is also an import's.
 * An unexported name is dropped: no other package can declare it for this file.
 */

import type { AstNode } from "../../../../../contracts/types/ast.js";
import type { ImportRef } from "../../../../../contracts/types/codegraph.js";
import type { ExtractionFacetPass } from "../../../kernel/index.js";
import { goImportNameClaims, goImportsByClaimedName } from "../../import-binding.js";
import { collectGoImports } from "../walker.js";

const GO_EXPORTED_NAME = /^\p{Lu}/u;

/** Nodes opening a block of their own (Go spec, "Blocks"); functions and type switches are walked apart. */
const GO_BLOCK_NODE_TYPES: ReadonlySet<string> = new Set([
  "block",
  "for_statement",
  "if_statement",
  "expression_switch_statement",
  "select_statement",
  "expression_case",
  "default_case",
  "communication_case",
]);

const GO_FUNCTION_NODE_TYPES: ReadonlySet<string> = new Set([
  "function_declaration",
  "method_declaration",
  "func_literal",
]);

const GO_PARAMETER_NODE_TYPES: ReadonlySet<string> = new Set([
  "parameter_declaration",
  "variadic_parameter_declaration",
]);

/**
 * The standard library's one-element import paths. The compiler takes such a
 * path from the standard library whatever the project holds, so its names never
 * lead to a project file, and they are most of the qualified names a Go file
 * writes. Longer paths (`net/http`) stay listed: without a go.mod they may be a
 * project directory. A package missing here costs a listed name nobody reads.
 */
const GO_STANDARD_IMPORT_PATHS: ReadonlySet<string> = new Set(
  (
    "bufio bytes cmp context crypto embed errors expvar flag fmt hash html image io iter log maps math mime net os " +
    "path plugin reflect regexp runtime slices sort strconv strings structs sync syscall testing time unicode " +
    "unique unsafe weak"
  ).split(" "),
);

function isGoStandardImport(imp: ImportRef): boolean {
  return GO_STANDARD_IMPORT_PATHS.has(imp.importText);
}

/** The qualifiers that name a standard package in this file. */
function goStandardQualifiers(imports: readonly ImportRef[]): ReadonlySet<string> {
  const byName = goImportsByClaimedName(imports, goImportNameClaims);
  return new Set([...byName].filter(([, imp]) => isGoStandardImport(imp)).map(([name]) => name));
}

class GoPackageQualifiedNameCollector {
  private readonly names = new Set<string>();
  /** The names each enclosing block declares, innermost last. Empty at package level. */
  private readonly blocks: Set<string>[] = [];

  constructor(private readonly ignoredQualifiers: ReadonlySet<string>) {}

  collect(root: AstNode): string[] {
    this.visit(root);
    return [...this.names].sort();
  }

  private visit(node: AstNode): void {
    if (GO_FUNCTION_NODE_TYPES.has(node.type)) {
      this.visitFunction(node);
      return;
    }
    switch (node.type) {
      case "type_switch_statement":
        this.visitTypeSwitch(node);
        return;
      case "type_spec":
      case "type_alias":
        this.visitTypeSpec(node);
        return;
      case "selector_expression":
        this.record(node.childForFieldName("operand"), node.childForFieldName("field"));
        break;
      case "qualified_type":
        this.record(node.childForFieldName("package"), node.childForFieldName("name"));
        break;
      default:
        break;
    }
    if (GO_BLOCK_NODE_TYPES.has(node.type)) {
      this.inBlock(() => {
        this.visitChildren(node);
      });
      return;
    }
    this.visitChildren(node);
    this.declareNamesOf(node);
  }

  private visitChildren(node: AstNode): void {
    for (const child of node.children) this.visit(child);
  }

  /** The names a statement declares, once its own right-hand side has been read. */
  private declareNamesOf(node: AstNode): void {
    switch (node.type) {
      case "var_spec":
      case "const_spec":
        this.declareIdentifiersOf(node);
        break;
      case "short_var_declaration":
        this.declareIdentifiersOf(node.childForFieldName("left"));
        break;
      case "range_clause":
      case "receive_statement":
        // `for k, v = range m` assigns; only `:=` declares.
        if (node.children.some((child) => child.type === ":=")) {
          this.declareIdentifiersOf(node.childForFieldName("left"));
        }
        break;
      default:
        break;
    }
  }

  /**
   * A type parameter is in scope in the signature and the body; a receiver, a
   * parameter and a named result in the body alone, so
   * `func f(storage storage.Config)` still names the package in its own list.
   */
  private visitFunction(fn: AstNode): void {
    this.inBlock(() => {
      this.declareTypeParametersOf(fn);
      const receiver = fn.childForFieldName("receiver");
      if (receiver) this.declareReceiverTypeParameters(receiver);
      for (const child of fn.children) if (child.type !== "block") this.visit(child);
      const nameLists = [receiver, fn.childForFieldName("parameters"), fn.childForFieldName("result")];
      for (const nameList of nameLists) {
        for (const parameter of nameList?.children ?? []) {
          if (GO_PARAMETER_NODE_TYPES.has(parameter.type)) this.declareIdentifiersOf(parameter);
        }
      }
      const body = fn.childForFieldName("body");
      if (body) this.visit(body);
    });
  }

  /** `func (b *Box[K])` declares `K`: a receiver's type arguments are names, never types. */
  private declareReceiverTypeParameters(node: AstNode): void {
    if (node.type === "type_arguments") {
      for (const argument of node.namedChildren) this.declare(argument.text);
      return;
    }
    for (const child of node.children) this.declareReceiverTypeParameters(child);
  }

  private declareTypeParametersOf(node: AstNode): void {
    for (const parameter of node.childForFieldName("type_parameters")?.namedChildren ?? []) {
      this.declareIdentifiersOf(parameter);
    }
  }

  /** `switch v := x.(type)`: `v` is declared in each clause, after the clause's own case types. */
  private visitTypeSwitch(node: AstNode): void {
    this.inBlock(() => {
      for (const child of node.children) {
        if (child.type !== "type_case" && child.type !== "default_case") {
          this.visit(child);
          continue;
        }
        this.inBlock(() => {
          for (const part of child.children) {
            this.visit(part);
            if (part.type === ":") this.declareIdentifiersOf(node.childForFieldName("alias"));
          }
        });
      }
    });
  }

  /** A local type is in scope from its own name on; its type parameters only inside it. */
  private visitTypeSpec(node: AstNode): void {
    const name = node.childForFieldName("name");
    if (name) this.declare(name.text);
    this.inBlock(() => {
      this.declareTypeParametersOf(node);
      this.visitChildren(node);
    });
  }

  private inBlock(visitBlock: () => void): void {
    this.blocks.push(new Set());
    visitBlock();
    this.blocks.pop();
  }

  private declareIdentifiersOf(node: AstNode | null): void {
    for (const child of node?.children ?? []) if (child.type === "identifier") this.declare(child.text);
  }

  /** A package-level declaration has no enclosing block here, and hides no import. */
  private declare(name: string): void {
    this.blocks.at(-1)?.add(name);
  }

  private record(qualifier: AstNode | null, name: AstNode | null): void {
    if (qualifier === null || name === null) return;
    if (qualifier.type !== "identifier" && qualifier.type !== "package_identifier") return;
    if (!GO_EXPORTED_NAME.test(name.text) || this.ignoredQualifiers.has(qualifier.text)) return;
    if (this.blocks.some((block) => block.has(qualifier.text))) return;
    this.names.add(`${qualifier.text}.${name.text}`);
  }
}

export const goPackageQualifiedNamesFacetPass: ExtractionFacetPass = {
  run: (root) => {
    const imports = collectGoImports(root);
    const mayBindProjectPackage = imports.some((imp) => !isGoStandardImport(imp) && goImportNameClaims(imp).length > 0);
    if (!mayBindProjectPackage) return {};
    const packageQualifiedNames = new GoPackageQualifiedNameCollector(goStandardQualifiers(imports)).collect(root);
    return packageQualifiedNames.length === 0 ? {} : { packageQualifiedNames };
  },
};
