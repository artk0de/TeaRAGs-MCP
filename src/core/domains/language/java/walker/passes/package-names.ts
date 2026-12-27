/**
 * The package a Java file declares, its package-level types, and the names a
 * package wildcard may have brought in (bd tea-rags-mcp-d9z2r.2).
 *
 * Every type name counts, wherever it stands. An identifier counts only in front
 * of a dot or `::` (`Util.go()`, `Conf.K`, `Repo::new`): elsewhere it is a value,
 * and Java imports no value from a package. Of a qualified name only the first
 * segment is looked up by the imports.
 */

import type { AstNode } from "../../../../../contracts/types/ast.js";
import type { FileExtraction, PackageLevelName } from "../../../../../contracts/types/codegraph.js";
import { JvmUsedNames, type ExtractionFacetPass } from "../../../kernel/index.js";

const TYPE_DECLARATIONS: ReadonlySet<string> = new Set([
  "class_declaration",
  "interface_declaration",
  "enum_declaration",
  "record_declaration",
  "annotation_type_declaration",
]);

/** Nodes whose `name` child declares a variable. */
const VARIABLE_DECLARATIONS: ReadonlySet<string> = new Set([
  "variable_declarator",
  "formal_parameter",
  "catch_formal_parameter",
  "enhanced_for_statement",
  "resource",
  "instanceof_expression",
]);

/** Nodes that read a member off their `object` child. */
const MEMBER_READS: ReadonlySet<string> = new Set(["method_invocation", "field_access"]);

function packageLevelTypes(root: AstNode): PackageLevelName[] {
  return root.namedChildren.flatMap((declaration) => {
    const name = TYPE_DECLARATIONS.has(declaration.type) ? declaration.childForFieldName("name") : null;
    if (name === null) return [];
    const modifiers = declaration.children.find((child) => child.type === "modifiers");
    const isPublic = modifiers?.children.some((child) => child.type === "public") === true;
    return [{ name: name.text, ...(isPublic ? {} : { hidden: true as const }) }];
  });
}

function firstIdentifierOf(node: AstNode): AstNode {
  const [first] = node.namedChildren;
  return node.type.startsWith("scoped_") && first !== undefined ? firstIdentifierOf(first) : node;
}

function collectUsedNames(node: AstNode, names: JvmUsedNames): void {
  if (node.type === "package_declaration" || node.type === "import_declaration") return;
  if (node.type === "type_identifier" || node.type === "scoped_type_identifier") {
    names.useType(firstIdentifierOf(node).text);
    return;
  }
  if (node.type === "type_parameter") {
    const name = node.namedChildren.find((child) => child.type === "type_identifier");
    if (name !== undefined) names.declareType(name.text);
  } else if (TYPE_DECLARATIONS.has(node.type)) {
    names.declareType(node.childForFieldName("name")?.text ?? "");
  } else if (VARIABLE_DECLARATIONS.has(node.type)) {
    names.declareValue(node.childForFieldName("name")?.text ?? "");
  } else if (node.type === "marker_annotation" || node.type === "annotation") {
    const name = node.childForFieldName("name");
    if (name !== null) names.useType(firstIdentifierOf(name).text);
  }
  if (node.type === "method_reference" || MEMBER_READS.has(node.type)) {
    const owner = node.type === "method_reference" ? node.namedChildren[0] : node.childForFieldName("object");
    if (owner?.type === "identifier") names.useValue(owner.text);
  }
  for (const child of node.namedChildren) collectUsedNames(child, names);
}

/** Names bound by single-type and single-static imports; a wildcard binds none. */
function explicitlyImportedNames(root: AstNode): { imported: Set<string>; hasPackageWildcard: boolean } {
  const imported = new Set<string>();
  let hasPackageWildcard = false;
  for (const node of root.namedChildren) {
    if (node.type !== "import_declaration") continue;
    if (node.namedChildren.some((child) => child.type === "asterisk")) {
      hasPackageWildcard ||= !node.children.some((child) => child.type === "static");
      continue;
    }
    const path = node.namedChildren.find((child) => child.type.endsWith("identifier"));
    if (path !== undefined) imported.add(path.text.slice(path.text.lastIndexOf(".") + 1).trim());
  }
  return { imported, hasPackageWildcard };
}

export const javaPackageNamesFacetPass: ExtractionFacetPass = {
  run: (root): Partial<FileExtraction> => {
    const packageClause = root.namedChildren.find((child) => child.type === "package_declaration");
    const packageName = packageClause?.namedChildren
      .find((child) => child.type.endsWith("identifier"))
      ?.text.replace(/\s/g, "");
    const declaration =
      packageName === undefined ? {} : { packageDeclaration: { packageName, names: packageLevelTypes(root) } };
    const { imported, hasPackageWildcard } = explicitlyImportedNames(root);
    if (!hasPackageWildcard) return declaration;
    const names = new JvmUsedNames();
    collectUsedNames(root, names);
    return { ...declaration, packageQualifiedNames: names.wildcardNames(imported) };
  },
};
