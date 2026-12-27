/**
 * The package a Kotlin file declares, its package-level names, and the names a
 * package wildcard may have brought in (bd tea-rags-mcp-d9z2r.2).
 *
 * A package holds types, type aliases, functions, properties and extensions. A
 * `private` one is left out: no other file sees it. `x.name` is recorded as
 * `.name`, because from a package only an extension can answer it.
 *
 * Read by child position, not by field name: this grammar names few fields.
 */

import type { AstNode } from "../../../../../contracts/types/ast.js";
import type { FileExtraction, PackageLevelName } from "../../../../../contracts/types/codegraph.js";
import { JvmUsedNames, type ExtractionFacetPass } from "../../../kernel/index.js";

const VALUE_DECLARATIONS: ReadonlySet<string> = new Set([
  "variable_declaration",
  "parameter",
  "class_parameter",
  "catch_block",
  "enum_entry",
]);

const TYPE_DECLARATIONS: ReadonlySet<string> = new Set([
  "class_declaration",
  "object_declaration",
  "type_alias",
  "type_parameter",
]);

/** Nodes whose identifiers name no declaration a wildcard could bring in. */
const SKIPPED_NODES: ReadonlySet<string> = new Set([
  "package_header",
  "import",
  "label",
  "this_expression",
  "super_expression",
]);

const withoutBackticks = (text: string): string => text.replace(/[`\s]/g, "");

function identifierOf(node: AstNode | undefined): string | undefined {
  const identifier = node?.namedChildren.find((child) => child.type === "identifier");
  return identifier === undefined ? undefined : withoutBackticks(identifier.text);
}

function isPrivate(declaration: AstNode): boolean {
  const modifiers = declaration.namedChildren.find((child) => child.type === "modifiers");
  return (
    modifiers?.namedChildren.some((child) => child.type === "visibility_modifier" && child.text === "private") === true
  );
}

/** The receiver type stands before the name: `fun Sink.write()`, `val Sink.size`. */
function hasReceiverType(declaration: AstNode, nameNodeType: string): boolean {
  const nameAt = declaration.namedChildren.findIndex((child) => child.type === nameNodeType);
  return declaration.namedChildren.slice(0, nameAt).some((child) => child.type.endsWith("_type"));
}

function packageLevelNamesOf(declaration: AstNode): PackageLevelName[] {
  const named = (name: string | undefined, kind?: PackageLevelName["kind"]): PackageLevelName[] =>
    name === undefined ? [] : [{ name, ...(kind === undefined ? {} : { kind }) }];
  switch (declaration.type) {
    case "class_declaration":
    case "object_declaration":
      return named(identifierOf(declaration));
    case "type_alias":
      return named(identifierOf(declaration), "alias");
    case "function_declaration":
      return named(identifierOf(declaration), hasReceiverType(declaration, "identifier") ? "extension" : "callable");
    case "property_declaration": {
      const kind = hasReceiverType(declaration, "variable_declaration") ? "extension" : "callable";
      const variables = declaration.namedChildren.flatMap((child) =>
        child.type === "multi_variable_declaration" ? child.namedChildren : [child],
      );
      return variables
        .filter((child) => child.type === "variable_declaration")
        .flatMap((variable) => named(identifierOf(variable), kind));
    }
    default:
      return [];
  }
}

function packageLevelNames(root: AstNode): PackageLevelName[] {
  const byKey = new Map<string, PackageLevelName>();
  for (const declaration of root.namedChildren) {
    if (isPrivate(declaration)) continue;
    // Overloads in one file say the same thing once.
    for (const declared of packageLevelNamesOf(declaration)) {
      byKey.set(`${declared.kind ?? "type"} ${declared.name}`, declared);
    }
  }
  return [...byKey.values()];
}

/** The identifier children of `node` that are no value it reads: its own name, a member, an argument's label. */
function consumeOwnIdentifiers(node: AstNode, names: JvmUsedNames): readonly AstNode[] {
  const children = node.namedChildren;
  const ownName = identifierOf(node);
  const withoutOwnName = (): AstNode[] => {
    const nameAt = children.findIndex((child) => child.type === "identifier");
    return children.filter((_child, at) => at !== nameAt);
  };
  const withoutMemberAt = (at: number): AstNode[] => {
    if (children[at]?.type !== "identifier") return [...children];
    names.useMember(withoutBackticks(children[at].text));
    return children.filter((_child, index) => index !== at);
  };
  if (node.type === "user_type") {
    // Of `Outer.Inner` only the first segment is looked up by the imports.
    if (ownName !== undefined) names.useType(ownName);
    return children.filter((child) => child.type !== "identifier");
  }
  if (TYPE_DECLARATIONS.has(node.type)) {
    if (ownName !== undefined) names.declareType(ownName);
    return withoutOwnName();
  }
  if (VALUE_DECLARATIONS.has(node.type)) {
    if (ownName !== undefined) names.declareValue(ownName);
    return withoutOwnName();
  }
  if (node.type === "function_declaration") {
    if (ownName !== undefined) names.declareFunction(ownName);
    return withoutOwnName();
  }
  if (node.type === "navigation_expression") return withoutMemberAt(children.length - 1);
  if (node.type === "callable_reference") return children.length > 1 ? withoutMemberAt(children.length - 1) : children;
  if (node.type === "infix_expression") return withoutMemberAt(1);
  if (node.type === "value_argument" && node.children.some((child) => child.type === "=")) return withoutOwnName();
  return children;
}

function collectUsedNames(node: AstNode, names: JvmUsedNames): void {
  if (SKIPPED_NODES.has(node.type)) return;
  if (node.type === "identifier") {
    names.useValue(withoutBackticks(node.text));
    return;
  }
  for (const child of consumeOwnIdentifiers(node, names)) collectUsedNames(child, names);
}

/** Names bound by explicit imports, under their alias when they have one; a wildcard binds none. */
function explicitlyImportedNames(root: AstNode): { imported: Set<string>; hasWildcard: boolean } {
  const imported = new Set<string>();
  let hasWildcard = false;
  for (const node of root.namedChildren) {
    if (node.type !== "import") continue;
    if (node.children.some((child) => child.text === "*" || child.text === ".*")) {
      hasWildcard = true;
      continue;
    }
    const path = node.namedChildren.find((child) => child.type === "qualified_identifier");
    const bound = identifierOf(node) ?? path?.text.slice(path.text.lastIndexOf(".") + 1);
    if (bound !== undefined) imported.add(withoutBackticks(bound));
  }
  return { imported, hasWildcard };
}

export const kotlinPackageNamesFacetPass: ExtractionFacetPass = {
  run: (root): Partial<FileExtraction> => {
    const header = root.namedChildren.find((child) => child.type === "package_header");
    const packageClause = header?.namedChildren.find((child) => child.type === "qualified_identifier");
    const declaration =
      packageClause === undefined
        ? {}
        : {
            packageDeclaration: {
              packageName: withoutBackticks(packageClause.text),
              names: packageLevelNames(root),
            },
          };
    const { imported, hasWildcard } = explicitlyImportedNames(root);
    if (!hasWildcard) return declaration;
    const names = new JvmUsedNames();
    collectUsedNames(root, names);
    return { ...declaration, packageQualifiedNames: names.wildcardNames(imported) };
  },
};
