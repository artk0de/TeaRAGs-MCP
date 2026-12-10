/**
 * Classes built at runtime with `Class.new(Base)` and registered with
 * `const_set` (bd tea-rags-mcp-m99j1.2.5).
 *
 * `const_set(:Widget, Class.new(Base) { def render; end })` declares
 * `Widget` exactly as `class Widget < Base; def render; end; end` would, but no
 * `class` keyword names it, so the symbol table never sees it and every call on
 * the constant stays unresolved. {@link constSetClassOf} recognises the node
 * that carries the class body and answers the class it declares; `rbNameOf`
 * turns that into a class symbol whose block `def`s compose under it, the
 * declaration index tags it `class`, and the heritage pass records `Base`.
 *
 * Three shapes, all lexical:
 *
 *   - inline: `const_set(<name>, Class.new(Base) { … })` — the `Class.new`
 *     call carries the body;
 *   - through a local: `k = Class.new(Base) { … }` followed, in the same
 *     statement list and with no reassignment of `k` between, by
 *     `<recv>.const_set(<name>, k)`;
 *   - a block-taking builder: `def self.m(name, &block)` registering
 *     `Class.new(Base, &block)` under a name derived from `name`, and a
 *     same-file receiver-less call `m :literal do … end` — the CALL carries the
 *     body, and the class lands in the calling class's namespace, which is
 *     what `self.const_set` reaches when the builder runs on it.
 *
 * Only literal-derived names count (`:Widget`, `"Widget"`, a literal symbol
 * through `to_s` / `camelize`), and only a constant `Base`: a computed name or
 * superclass declares nothing. A constant the file also declares with the
 * `class` / `module` keyword is left to that declaration.
 */

import type { AstNode } from "../../../../contracts/types/ast.js";
import { readScopeResolution } from "./shared/index.js";

/** The class a `Class.new` registration declares. */
export interface ConstSetClass {
  /** Fully-qualified constant: the registering namespace plus the registered name. */
  readonly fq: string;
  /** The constant passed to `Class.new`, as written. */
  readonly superclass: string;
}

const CONSTANT_PATH = /^[A-Z][A-Za-z0-9_]*(?:::[A-Z][A-Za-z0-9_]*)*$/;
const CONSTANT_NAME = /^[A-Z][A-Za-z0-9_]*$/;
/** Name transforms a builder may apply to its parameter — each the identity on a literal it can read. */
const NAME_TRANSFORMS: ReadonlySet<string> = new Set(["to_s", "to_sym", "camelize"]);

interface NameFromParam {
  readonly paramIndex: number;
  readonly camelize: boolean;
}

interface Builder {
  readonly name: NameFromParam;
  readonly superclass: string;
}

interface FileIndex {
  /** Builder method name → how it names and parents the class it registers. */
  readonly builders: ReadonlyMap<string, Builder>;
  /** Every constant FQ the file declares with the `class` / `module` keyword. */
  readonly declared: ReadonlySet<string>;
}

const fileIndexCache = new WeakMap<AstNode, FileIndex>();

/** The class `node` carries the body of, or null when it declares none. */
export function constSetClassOf(node: AstNode): ConstSetClass | null {
  if (node.type !== "call") return null;
  const found = isClassNew(node) ? classNewRegistration(node) : builderCallRegistration(node);
  if (found === null) return null;
  return fileIndexOf(node).declared.has(found.fq) ? null : found;
}

function isClassNew(call: AstNode): boolean {
  return call.childForFieldName("receiver")?.text === "Class" && call.childForFieldName("method")?.text === "new";
}

function argumentsOf(call: AstNode): AstNode[] {
  return call.childForFieldName("arguments")?.namedChildren.filter((c) => c.type !== "comment") ?? [];
}

/** `Base` from `Class.new(Base …)`, or null for no / a computed superclass. */
function superclassOf(classNew: AstNode): string | null {
  const first = argumentsOf(classNew)[0];
  if (first === undefined) return null;
  const text =
    first.type === "scope_resolution" ? readScopeResolution(first) : first.type === "constant" ? first.text : "";
  return CONSTANT_PATH.test(text) ? text : null;
}

/** `<recv>.const_set(<name>, <value>)` → its receiver and arguments, or null. */
function constSetParts(call: AstNode): { receiver: AstNode | null; args: AstNode[] } | null {
  if (call.type !== "call" || call.childForFieldName("method")?.text !== "const_set") return null;
  const args = argumentsOf(call);
  if (args.length !== 2) return null;
  return { receiver: call.childForFieldName("receiver"), args };
}

/** Inline and through-a-local registrations of a `Class.new` call. */
function classNewRegistration(classNew: AstNode): ConstSetClass | null {
  const superclass = superclassOf(classNew);
  if (superclass === null) return null;
  const registration = inlineRegistration(classNew) ?? localRegistration(classNew);
  if (registration === null) return null;
  const name = literalConstantName(registration.args[0]);
  if (name === null) return null;
  const owner = ownerNamespace(registration.call, registration.receiver);
  if (owner === null) return null;
  return { fq: owner === "" ? name : `${owner}::${name}`, superclass };
}

interface Registration {
  readonly call: AstNode;
  readonly receiver: AstNode | null;
  readonly args: AstNode[];
}

function inlineRegistration(classNew: AstNode): Registration | null {
  const list = classNew.parent;
  const call = list?.type === "argument_list" ? list.parent : null;
  if (!call) return null;
  const parts = constSetParts(call);
  if (parts?.args[1].startIndex !== classNew.startIndex) return null;
  return { call, ...parts };
}

function localRegistration(classNew: AstNode): Registration | null {
  const assignment = classNew.parent;
  if (assignment?.type !== "assignment") return null;
  const left = assignment.childForFieldName("left");
  if (left?.type !== "identifier") return null;
  const statements = assignment.parent?.namedChildren ?? [];
  const at = statements.findIndex((s) => s.startIndex === assignment.startIndex);
  for (const statement of statements.slice(at + 1)) {
    if (assigns(statement, left.text)) return null;
    const parts = constSetParts(statement);
    if (parts !== null && parts.args[1].type === "identifier" && parts.args[1].text === left.text) {
      return { call: statement, ...parts };
    }
  }
  return null;
}

function assigns(statement: AstNode, local: string): boolean {
  if (statement.type !== "assignment" && statement.type !== "operator_assignment") return false;
  const left = statement.childForFieldName("left");
  return left?.type === "identifier" && left.text === local;
}

/** `:Widget` / `"Widget"` → `Widget`; anything else (interpolation, a call) → null. */
function literalConstantName(arg: AstNode): string | null {
  const text = literalText(arg);
  return text !== null && CONSTANT_NAME.test(text) ? text : null;
}

function literalText(arg: AstNode): string | null {
  if (arg.type === "simple_symbol") return arg.text.slice(1);
  if (arg.type === "string") {
    const parts = arg.namedChildren;
    if (parts.length === 1 && parts[0].type === "string_content") return parts[0].text;
  }
  return null;
}

/**
 * The namespace a `const_set` registers into: its constant receiver (`Object`
 * = top level), or — receiver-less / `self` — the class whose singleton
 * context the call runs in. An instance method's `self` has no `const_set`.
 */
function ownerNamespace(call: AstNode, receiver: AstNode | null): string | null {
  if (receiver !== null && receiver.type !== "self") {
    const text =
      receiver.type === "scope_resolution"
        ? readScopeResolution(receiver)
        : receiver.type === "constant"
          ? receiver.text
          : "";
    if (!CONSTANT_PATH.test(text)) return null;
    return text === "Object" ? "" : text;
  }
  for (let n = call.parent; n !== null; n = n.parent) {
    if (n.type === "method") return null;
    if (n.type === "singleton_method" || n.type === "singleton_class") break;
    if (n.type === "class" || n.type === "module") break;
  }
  return enclosingNamespace(call);
}

function enclosingNamespace(node: AstNode): string {
  const names: string[] = [];
  for (let n = node.parent; n !== null; n = n.parent) {
    if (n.type !== "class" && n.type !== "module") continue;
    const nameNode = n.childForFieldName("name");
    if (nameNode === null) continue;
    names.unshift(nameNode.type === "scope_resolution" ? readScopeResolution(nameNode) : nameNode.text);
  }
  return names.join("::");
}

/** `m :literal do … end` calling a same-file builder `m`. */
function builderCallRegistration(call: AstNode): ConstSetClass | null {
  const receiver = call.childForFieldName("receiver");
  if (receiver !== null && receiver.type !== "self") return null;
  if (!call.children.some((c) => c.type === "do_block" || c.type === "block")) return null;
  const method = call.childForFieldName("method")?.text;
  if (method === undefined) return null;
  const builder = fileIndexOf(call).builders.get(method);
  if (builder === undefined) return null;
  const arg = argumentsOf(call)[builder.name.paramIndex];
  const literal = arg === undefined ? null : literalText(arg);
  if (literal === null || arg.type !== "simple_symbol") return null;
  const name = builder.name.camelize ? camelize(literal) : literal;
  if (!CONSTANT_PATH.test(name)) return null;
  const owner = enclosingNamespace(call);
  return { fq: owner === "" ? name : `${owner}::${name}`, superclass: builder.superclass };
}

function camelize(text: string): string {
  return text
    .split("/")
    .map((segment) =>
      segment
        .split("_")
        .map((word) => (word === "" ? "" : word[0].toUpperCase() + word.slice(1)))
        .join(""),
    )
    .join("::");
}

function rootOf(node: AstNode): AstNode {
  let n = node;
  while (n.parent !== null) n = n.parent;
  return n;
}

function fileIndexOf(node: AstNode): FileIndex {
  const root = rootOf(node);
  const cached = fileIndexCache.get(root);
  if (cached !== undefined) return cached;
  const builders = new Map<string, Builder>();
  const declared = new Set<string>();
  if (!root.text.includes("const_set")) {
    const empty: FileIndex = { builders, declared };
    fileIndexCache.set(root, empty);
    return empty;
  }
  const visit = (n: AstNode, scope: readonly string[]): void => {
    let childScope = scope;
    if (n.type === "class" || n.type === "module") {
      const nameNode = n.childForFieldName("name");
      if (nameNode !== null) {
        const local = nameNode.type === "scope_resolution" ? readScopeResolution(nameNode) : nameNode.text;
        childScope = [...scope, local];
        declared.add(childScope.join("::"));
      }
    } else if (n.type === "singleton_method") {
      const builder = builderOf(n);
      const name = n.childForFieldName("name")?.text;
      if (builder !== null && name !== undefined) builders.set(name, builder);
    }
    for (const child of n.namedChildren) visit(child, childScope);
  };
  visit(root, []);
  const index: FileIndex = { builders, declared };
  fileIndexCache.set(root, index);
  return index;
}

/** `def self.m(…, name, …, &block)` whose body registers `Class.new(Base, &block)` under a name from `name`. */
function builderOf(def: AstNode): Builder | null {
  const params = def.childForFieldName("parameters")?.namedChildren ?? [];
  const blockParam = params.find((p) => p.type === "block_parameter")?.childForFieldName("name")?.text;
  if (blockParam === undefined) return null;
  let found: Builder | null = null;
  const visit = (n: AstNode): void => {
    if (found !== null) return;
    const parts = constSetParts(n);
    if (parts !== null && (parts.receiver === null || parts.receiver.type === "self")) {
      const value = parts.args[1];
      const superclass = value.type === "call" && isClassNew(value) ? superclassOf(value) : null;
      const passesBlock = value.type === "call" && argumentsOf(value).some((a) => isBlockPass(a, blockParam));
      const name = passesBlock ? nameFromParam(parts.args[0], params) : null;
      if (superclass !== null && name !== null) found = { name, superclass };
    }
    for (const child of n.namedChildren) visit(child);
  };
  const body = def.childForFieldName("body");
  if (body !== null) visit(body);
  return found;
}

function isBlockPass(arg: AstNode, blockParam: string): boolean {
  return arg.type === "block_argument" && arg.namedChildren[0]?.text === blockParam;
}

/** `name`, `name.to_s.camelize`, `"#{name.to_s.camelize}"` → the parameter and whether it is camelized. */
function nameFromParam(expr: AstNode, params: readonly AstNode[]): NameFromParam | null {
  let node = expr;
  if (node.type === "string") {
    const parts = node.namedChildren;
    if (parts.length !== 1 || parts[0].type !== "interpolation") return null;
    const inner = parts[0].namedChildren;
    if (inner.length !== 1) return null;
    node = inner[0];
  }
  let camelized = false;
  while (node.type === "call") {
    const method = node.childForFieldName("method")?.text ?? "";
    const receiver = node.childForFieldName("receiver");
    if (!NAME_TRANSFORMS.has(method) || receiver === null || node.childForFieldName("arguments") !== null) return null;
    if (method === "camelize") camelized = true;
    node = receiver;
  }
  if (node.type !== "identifier") return null;
  const paramIndex = params.findIndex((p) => p.type === "identifier" && p.text === node.text);
  return paramIndex < 0 ? null : { paramIndex, camelize: camelized };
}
