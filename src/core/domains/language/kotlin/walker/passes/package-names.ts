/**
 * The package a Kotlin file declares, its package-level names, and the names a
 * package wildcard may have brought in (bd tea-rags-mcp-d9z2r.2).
 *
 * A package holds types, type aliases, functions, properties and extensions. A
 * `private` one is left out: no other file sees it. `x.name` is recorded as
 * `.name`, because from a package only an extension can answer it.
 *
 * The grammar takes a type behind two annotations with arguments for an
 * expression, `annotation class X` for `annotation.class(X)`; it is read from the
 * keyword, which no expression can hold.
 *
 * Read by child position, not by field name: this grammar names few fields.
 */

import type { AstNode } from "../../../../../contracts/types/ast.js";
import type {
  FileExtraction,
  PackageDeclarationFact,
  PackageLevelName,
} from "../../../../../contracts/types/codegraph.js";
import {
  hasPackageLevelError,
  JvmTypeShapes,
  JvmUsedNames,
  packageLevelNodesOf,
  type ExtractionFacetPass,
  type JvmTypeShape,
} from "../../../kernel/index.js";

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

/** The types a class body can nest, and the objects that only have members. */
const TYPES_WITH_MEMBERS: ReadonlySet<string> = new Set([
  "class_declaration",
  "object_declaration",
  "companion_object",
  "object_literal",
]);

const TYPE_BODIES: ReadonlySet<string> = new Set(["class_body", "enum_class_body"]);

const DECLARATION_MODIFIERS: ReadonlySet<string> = new Set([
  "public",
  "internal",
  "annotation",
  "data",
  "sealed",
  "open",
  "abstract",
  "enum",
  "value",
  "inline",
  "expect",
  "actual",
]);

/** The types whose literals can stand in front of a dot. */
const LITERAL_TYPES: Readonly<Record<string, string>> = {
  string_literal: "String",
  multiline_string_literal: "String",
  number_literal: "Int",
  float_literal: "Double",
  character_literal: "Char",
};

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

/** The segments of the type a type node names, `Map.Entry` for `Map.Entry<K, V>?`; none for a function type. */
function typeSegmentsOf(node: AstNode | undefined): string[] {
  if (node?.type === "nullable_type") return typeSegmentsOf(node.namedChildren.find((c) => c.type.endsWith("_type")));
  if (node?.type !== "user_type") return [];
  return node.namedChildren.filter((c) => c.type === "identifier").map((c) => withoutBackticks(c.text));
}

/** The receiver type stands before the name: `fun Sink.write()`, `val Sink.size`. */
function callableKindOf(declaration: AstNode, nameNodeType: string): Pick<PackageLevelName, "kind" | "receiverType"> {
  const nameAt = declaration.namedChildren.findIndex((child) => child.type === nameNodeType);
  const receiver = declaration.namedChildren.slice(0, nameAt).find((child) => child.type.endsWith("_type"));
  if (receiver === undefined) return { kind: "callable" };
  const receiverType = typeSegmentsOf(receiver).at(-1);
  const typeParameters = declaration.namedChildren
    .filter((child) => child.type === "type_parameters")
    .flatMap((child) => child.namedChildren.map(identifierOf));
  const isKnown = receiverType !== undefined && !typeParameters.includes(receiverType);
  return { kind: "extension", ...(isKnown ? { receiverType } : {}) };
}

function variablesOf(property: AstNode): AstNode[] {
  return property.namedChildren
    .flatMap((child) => (child.type === "multi_variable_declaration" ? [...child.namedChildren] : [child]))
    .filter((child) => child.type === "variable_declaration");
}

function leafIdentifiersOf(node: AstNode): string[] {
  return node.type === "identifier" ? [node.text] : node.namedChildren.flatMap(leafIdentifiersOf);
}

/** The type an `annotated_expression` declares in truth; a `private` one is no modifier of the list. */
function typeNameReadAsExpression(node: AstNode): string | undefined {
  if (node.type === "annotated_expression") {
    const annotated = node.namedChildren.at(-1);
    return annotated === undefined ? undefined : typeNameReadAsExpression(annotated);
  }
  if (node.type !== "infix_expression") return undefined;
  const words = leafIdentifiersOf(node);
  const keywordAt = words.findIndex((word) => word === "class" || word === "interface");
  const isDeclaration = words.slice(0, keywordAt).every((word) => DECLARATION_MODIFIERS.has(word));
  return keywordAt !== -1 && isDeclaration ? words[keywordAt + 1] : undefined;
}

function packageLevelNamesOf(declaration: AstNode): PackageLevelName[] {
  const named = (name: string | undefined, facts: Omit<PackageLevelName, "name"> = {}): PackageLevelName[] =>
    name === undefined ? [] : [{ name, ...facts }];
  switch (declaration.type) {
    case "class_declaration":
    case "object_declaration":
      return named(identifierOf(declaration));
    case "type_alias":
      return named(identifierOf(declaration), { kind: "alias" });
    case "annotated_expression":
      return named(typeNameReadAsExpression(declaration));
    case "function_declaration":
      return named(identifierOf(declaration), callableKindOf(declaration, "identifier"));
    case "property_declaration": {
      const kind = callableKindOf(declaration, "variable_declaration");
      return variablesOf(declaration).flatMap((variable) => named(identifierOf(variable), kind));
    }
    default:
      return [];
  }
}

function packageLevelNames(root: AstNode): PackageLevelName[] {
  const byKey = new Map<string, PackageLevelName>();
  for (const declaration of packageLevelNodesOf(root)) {
    if (isPrivate(declaration)) continue;
    // Overloads in one file say the same thing once.
    for (const declared of packageLevelNamesOf(declaration)) {
      byKey.set(`${declared.kind ?? "type"} ${declared.receiverType ?? ""}.${declared.name}`, declared);
    }
  }
  return [...byKey.values()];
}

/** `Base` of `Base<T>(1)`, `Iface` and `Iface by delegate` in a type's header. */
function supertypesOf(declaration: AstNode): string[] {
  const specifiers = declaration.namedChildren.find((child) => child.type === "delegation_specifiers");
  return (specifiers?.namedChildren ?? []).flatMap((specifier) => {
    const [clause] = specifier.namedChildren;
    const type = clause?.type === "user_type" ? clause : clause?.namedChildren.find((c) => c.type === "user_type");
    return typeSegmentsOf(type).slice(-1);
  });
}

function addMembersOf(declaration: AstNode, shapes: JvmTypeShapes): void {
  if (declaration.type === "function_declaration" || declaration.type === "enum_entry") {
    shapes.addMember(identifierOf(declaration));
  } else if (declaration.type === "property_declaration") {
    for (const variable of variablesOf(declaration)) shapes.addMember(identifierOf(variable));
  }
}

function collectTypeShapes(node: AstNode, shapes: JvmTypeShapes, enclosing?: JvmTypeShape): void {
  const isProperty = node.children.some((child) => child.type === "val" || child.type === "var");
  if (node.type === "class_parameter" && isProperty) shapes.addMember(identifierOf(node));
  const owner = TYPES_WITH_MEMBERS.has(node.type)
    ? shapes.addType(identifierOf(node) ?? "", supertypesOf(node), enclosing)
    : enclosing;
  // After a syntax error the members of the broken type stand beside the package-level nodes, indented.
  const holdsBrokenType = node.type === "ERROR" || (node.type === "source_file" && hasPackageLevelError(node));
  for (const child of node.namedChildren) {
    const isIndentedMember = holdsBrokenType && child.startPosition.column > 0;
    if (isIndentedMember || TYPE_BODIES.has(node.type)) addMembersOf(child, shapes);
    collectTypeShapes(child, shapes, owner);
  }
}

/** Node types a file holds at package level; anything else there is a declaration the grammar misread. */
const isReadAtPackageLevel = (node: AstNode): boolean =>
  /_declaration$|_comment$|^import$|^type_alias$|^package_header$|^file_annotation$|^shebang$/.test(node.type) ||
  typeNameReadAsExpression(node) !== undefined;

/** Undefined when a syntax error may have taken the `package` clause: the file is then in an unknown package. */
function packageDeclarationOf(root: AstNode): PackageDeclarationFact | undefined {
  const header = root.namedChildren.find((child) => child.type === "package_header");
  const packageClause = header?.namedChildren.find((child) => child.type === "qualified_identifier");
  if (packageClause === undefined && hasPackageLevelError(root)) return undefined;
  const isRead = !hasPackageLevelError(root) && root.namedChildren.every(isReadAtPackageLevel);
  const shapes = new JvmTypeShapes();
  collectTypeShapes(root, shapes);
  return {
    packageName: withoutBackticks(packageClause?.text ?? ""),
    names: packageLevelNames(root),
    ...shapes.facts(),
    ...(isRead ? {} : { incomplete: true as const }),
  };
}

/** A literal in front of a dot has its type in hand without naming it. */
function mentionLiteralType(receiver: AstNode | undefined, names: JvmUsedNames): void {
  if (receiver !== undefined && Object.hasOwn(LITERAL_TYPES, receiver.type)) {
    names.mentionType(LITERAL_TYPES[receiver.type]);
  }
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
    for (const segment of typeSegmentsOf(node)) names.mentionType(segment);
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
  if (node.type === "navigation_expression" || node.type === "infix_expression") mentionLiteralType(children[0], names);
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
    const packageDeclaration = packageDeclarationOf(root);
    const declaration = packageDeclaration === undefined ? {} : { packageDeclaration };
    const { imported, hasWildcard } = explicitlyImportedNames(root);
    if (!hasWildcard) return declaration;
    const names = new JvmUsedNames();
    collectUsedNames(root, names);
    return {
      ...declaration,
      packageQualifiedNames: names.wildcardNames(imported),
      mentionedTypeNames: names.mentionedTypeNames(),
    };
  },
};
