import { hasAbsoluteTypeReference } from "../../../../../contracts/absolute-type-ref.js";
/**
 * ActiveRecord association / scope RETURN-type source (G1a).
 *
 * Reads the SAME class-body macro invocations the codegraph already parses for
 * `declares` / `emits` and emits `kind:"return"` facts so association / scope
 * accessors get a static receiver type in `resolver/type-propagation.ts`:
 *
 *   - `belongs_to` / `has_one`               → `instance(model)`
 *   - `has_many` / `has_and_belongs_to_many` → `container(model)` (a relation)
 *   - `scope`                                → `container(self)`  (a relation)
 *
 * The macro→shape mapping is DATA (`RubyDslEntry.returnShape` in `dsl/rails.ts`);
 * this file is the INTERPRETER. The container form reuses the existing
 * `RubyTypeRef` container that `returnTypeOf` already unwraps.
 *
 * SILENCE (precision, never fabricate): `polymorphic: true` and a non-literal
 * `class_name:` emit NO fact. Facts are tagged `source: "associations"` so the
 * store ranks a YARD `@return` of the same name ABOVE inflection.
 *
 * Model derivation is precision-GATED here (it silences polymorphic +
 * non-literal `class_name:`), unlike the walker's best-effort edge helper
 * `associationModelConstant` which falls through to convention — a distinct
 * function, not a copy. It reuses the shared `singularizeAssociation` inflection
 * primitive (the part most prone to drift) but stays runtime-decoupled from
 * `walker.ts`: importing `walker.ts` at runtime would cycle
 * walker → type-sources/index → associations → walker and leave
 * `INLINE_TYPE_SOURCES` holding an undefined source (yard.ts / ast-inference.ts
 * likewise only TYPE-import `walker.ts`).
 */
import type { AstNode } from "../../../../../contracts/types/ast.js";
import type { RubyTypeRef } from "../../../../../contracts/types/language.js";
import { ACTIVE_RECORD_COLUMN_VALUE_TYPES, RUBY_DSL, singularizeAssociation } from "../../dsl/index.js";
import {
  readAssociationClassName,
  readScopeResolution,
  type AssociationModelReference,
  type RubyExtractInput,
} from "../shared/index.js";
import type { RubyInlineTypeSource, RubyTypeFact } from "./types.js";

/** A constant name (`Foo`, `Acme::User`) — the accepted `class_name:` literal shape. */
const RUBY_CONST = /^[A-Z][A-Za-z0-9_]*(?:::[A-Z][A-Za-z0-9_]*)*$/;

/** `blog_posts` → `BlogPost`: upcase each `_`-separated segment (Rails camelize). */
function camelizeModel(snake: string): string {
  return snake
    .split("_")
    .filter((s) => s.length > 0)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join("");
}

/** The macro call's argument list node, or `null` for an arg-less call. */
function macroArgs(node: AstNode): AstNode | null {
  return node.childForFieldName("arguments") ?? node.children.find((c) => c.type === "argument_list") ?? null;
}

/** First `simple_symbol` arg → accessor / method name (`belongs_to :owner` → "owner"). */
function firstSymbolName(args: AstNode): string | null {
  const first = args.namedChildren[0];
  if (first?.type !== "simple_symbol") return null;
  const base = first.text.startsWith(":") ? first.text.slice(1) : first.text;
  return base.length > 0 ? base : null;
}

/** A `class_name:` value as a constant name when it is a literal, else `null` (silence). */
function literalClassName(value: AstNode | null): string | null {
  if (!value) return null;
  if (value.type === "string" || value.type === "string_literal") {
    const inner = value.namedChildren.find((c) => c.type === "string_content");
    const literal = inner ? inner.text : value.text.replace(/^["']|["']$/g, "");
    return RUBY_CONST.test(literal) ? literal : null;
  }
  if (value.type === "constant") return value.text;
  if (value.type === "scope_resolution") return readScopeResolution(value);
  return null; // a non-literal expression → no static target
}

/**
 * The associated model constant for an association macro, or `null` (silence):
 * `polymorphic: true` and a non-literal `class_name:` both yield `null`; a literal
 * `class_name:` wins; otherwise the first symbol is camelized — singularized
 * first only for a collection shape (`has_many` / `habtm`), as Rails does.
 */
function deriveAssociationModel(args: AstNode, shape: string): AssociationModelReference | null {
  let classNameModel: AssociationModelReference | null | undefined; // undefined ⇒ no class_name: pair seen
  let sourceTypeModel: AssociationModelReference | null | undefined; // undefined ⇒ no source_type: pair seen
  for (const arg of args.namedChildren) {
    if (arg.type !== "pair") continue;
    const key = arg.childForFieldName("key");
    const value = arg.childForFieldName("value");
    if (key?.text === "polymorphic" && value?.type === "true") return null; // no single static target
    if (key?.text === "class_name") classNameModel = readAssociationClassName(value, RUBY_CONST);
    if (key?.text === "source_type") sourceTypeModel = readAssociationClassName(value, RUBY_CONST);
  }
  if (classNameModel !== undefined) return classNameModel; // present: literal wins, non-literal silences
  // A `through:` over a polymorphic source names its class in `source_type:`, not the reader.
  if (sourceTypeModel !== undefined) return sourceTypeModel;
  const sym = firstSymbolName(args);
  if (sym === null) return null;
  // Rails: a collection's class is `name.singularize.camelize`, a singular
  // association's `name.camelize` — `belongs_to :status` is `Status`, not `Statu`.
  const model = camelizeModel(shape === "association-collection" ? singularizeAssociation(sym) : sym);
  return model.length > 0 ? { name: model } : null;
}

/**
 * The `RubyTypeRef` an association / scope accessor returns, or `undefined` when
 * silenced / underivable. `scope-relation` is a relation over the enclosing
 * model; the association shapes derive the model and wrap it as instance or
 * container (a relation).
 */
/** The ActiveStorage proxy class each attachment macro's reader returns. */
const ATTACHMENT_PROXY_CLASSES: Readonly<Record<string, string>> = {
  "attachment-one": "ActiveStorage::Attached::One",
  "attachment-many": "ActiveStorage::Attached::Many",
};

/**
 * What `attribute :name, <cast>` reads as (bd tea-rags-mcp-bafe8): the cast type
 * is the macro's first positional argument after the name. A column symbol is
 * the column's value class; a caster a project class builds with `to_type` —
 * `OutboxEvent::Payload.to_type` — yields that class's instances. A bare
 * constant, `Klass.new`, a gem type's constructor, anything else: nothing is
 * claimed, and the schema column's type stands.
 */
function attributeCastType(args: AstNode): RubyTypeRef | undefined {
  let afterName = false;
  for (const arg of args.namedChildren) {
    if (arg.type === "pair") continue;
    if (!afterName) {
      if (arg.type === "simple_symbol") afterName = true;
      continue;
    }
    if (arg.type === "simple_symbol") return ACTIVE_RECORD_COLUMN_VALUE_TYPES[arg.text.replace(/^:/, "")];
    if (arg.type !== "call" && arg.type !== "method_call") return undefined;
    const receiver = arg.childForFieldName("receiver");
    const method = arg.childForFieldName("method");
    if (method === null || method === undefined || !CAST_BUILDER_METHODS.has(method.text)) return undefined;
    const caster = receiver === null || receiver === undefined ? null : literalClassName(receiver);
    return caster === null ? undefined : { form: "instance", name: caster.replace(/^::/, "") };
  }
  return undefined;
}

/**
 * The one caster idiom read here: a class answering `to_type` returns an Active
 * Model type that casts the column to ITS OWN instances (`Payload.to_type`).
 * `Klass.new` is deliberately not: `Money.new` would read the same as
 * `ActiveModel::Type::String.new`, whose values are Strings, not that class.
 */
const CAST_BUILDER_METHODS: ReadonlySet<string> = new Set(["to_type"]);

function returnTypeForShape(args: AstNode, shape: string, scope: readonly string[]): RubyTypeRef | undefined {
  if (shape === "attribute-cast") return attributeCastType(args);
  const proxy = ATTACHMENT_PROXY_CLASSES[shape];
  if (proxy !== undefined) return { form: "instance", name: proxy };
  if (shape === "scope-relation") {
    const self = scope.join("::");
    if (self.length === 0) return undefined;
    return { form: "container", element: { form: "instance", name: self } };
  }
  const model = deriveAssociationModel(args, shape);
  if (model === null) return undefined;
  const modelRef: RubyTypeRef = { form: "instance", ...model };
  return shape === "association-collection" ? { form: "container", element: modelRef } : modelRef;
}

/** Emit the return fact for a single class-body macro call, if it declares one. */
function emitMacroReturnFact(
  node: AstNode,
  scope: readonly string[],
  out: RubyTypeFact[],
  shapes: ReadonlySet<string> | undefined,
): void {
  // Class-body macro form only: bare call, or an explicit `self` receiver.
  const receiver = node.childForFieldName("receiver");
  if (receiver && receiver.type !== "self") return;
  const method = node.childForFieldName("method") ?? node.children.find((c) => c.type === "identifier");
  if (!method) return;
  const shape = RUBY_DSL[method.text]?.returnShape;
  if (!shape || (shapes !== undefined && !shapes.has(shape))) return;
  const args = macroArgs(node);
  if (!args) return;
  const accessor = firstSymbolName(args);
  if (accessor === null) return;
  const type = returnTypeForShape(args, shape, scope);
  if (type === undefined) return;
  out.push({
    kind: "return",
    source: shape === "attribute-cast" ? "attribute-cast" : "associations",
    symbolScope: [...scope],
    methodName: accessor,
    type,
  });
}

/**
 * Where class-body scope ends: the `def` forms, past which `self` is no longer
 * the class that would be declaring the accessor.
 *
 * Deliberately NARROWER than `ASSOCIATION_SCOPE_STOPS` in
 * `walker/association-types.ts`, which carries the same two plus `class` and
 * `module`. That set feeds a collector that must not leak into a nested class;
 * this walk RE-SCOPES into one instead, attributing its macros to the nested
 * name, so stopping there would drop facts the sibling never had to emit.
 *
 * Everything else keeps collecting, blocks included — a Ruby block keeps the
 * `self` of the code that wrote it, so `included do … end`, `concerning :X do …
 * end` and a plain class-body `if` are all still declaring scope.
 */
const DEF_SCOPE_STOPS: ReadonlySet<string> = new Set(["method", "singleton_method"]);

/**
 * Walk the tree tracking the enclosing class/module scope (mirroring
 * `collectRubyAssociationTypes` / `buildDefScopeMap`), attributing each macro's
 * return fact to that scope. A macro inside a Concern's `included do` block is
 * NOT a class/module node, so it keeps the module scope — attributing the fact to
 * the CONCERN, which the includer reaches via its ancestor MRO. Descent ends at a
 * `def` — see {@link DEF_SCOPE_STOPS} for where the scope stops and why.
 */
function collectAssociationReturnFacts(root: AstNode, shapes?: ReadonlySet<string>): RubyTypeFact[] {
  const facts: RubyTypeFact[] = [];
  const walkScope = (node: AstNode, scope: readonly string[]): void => {
    if (DEF_SCOPE_STOPS.has(node.type)) return;
    if (node.type === "class" || node.type === "module") {
      const nameNode = node.childForFieldName("name");
      if (nameNode) {
        const localName = nameNode.type === "scope_resolution" ? readScopeResolution(nameNode) : nameNode.text;
        const body = node.childForFieldName("body");
        const nextScope = [...scope, ...localName.split("::")];
        for (const child of (body ?? node).children) walkScope(child, nextScope);
        return;
      }
      for (const child of node.children) walkScope(child, scope);
      return;
    }
    if (node.type === "call" || node.type === "method_call") emitMacroReturnFact(node, scope, facts, shapes);
    for (const child of node.children) walkScope(child, scope);
  };
  walkScope(root, []);
  return facts;
}

/**
 * `"<fqClass>#<reader>"` → the instance a singular association reader returns
 * (`belongs_to` / `has_one` / an attachment), for the owner-keyed member returns
 * (bd tea-rags-mcp-2m83f.32.5). A collection or scope reader is a relation, never
 * an instance, and is left out; so is a reader one class declares twice with
 * different targets.
 */
export function collectRubyAssociationReaderInstances(root: AstNode): ReadonlyMap<string, string> {
  return readerMap(collectAssociationReturnFacts(root), (type) => (type.form === "instance" ? type.name : null));
}

const COLLECTION_ASSOCIATION_SHAPES: ReadonlySet<string> = new Set(["association-collection"]);

/**
 * `"<fqClass>#<reader>"` → the element class of a `has_many` /
 * `has_and_belongs_to_many` reader (bd tea-rags-mcp-2m83f.56), so `assoc.first`
 * types as one element. A `scope` relation is left out.
 */
export function collectRubyAssociationCollectionElements(root: AstNode): ReadonlyMap<string, string> {
  const facts = collectAssociationReturnFacts(root, COLLECTION_ASSOCIATION_SHAPES);
  return readerMap(facts, (type) =>
    type.form === "container" && type.element.form === "instance" ? type.element.name : null,
  );
}

/** Reader key → picked type name; a reader one class declares twice with different targets is dropped. */
function readerMap(facts: readonly RubyTypeFact[], pick: (type: RubyTypeRef) => string | null): Map<string, string> {
  const out = new Map<string, string>();
  const conflicting = new Set<string>();
  for (const fact of facts) {
    if (fact.kind !== "return" || hasAbsoluteTypeReference(fact.type)) continue;
    const name = pick(fact.type);
    if (name === null) continue;
    const key = `${fact.symbolScope.join("::")}#${fact.methodName}`;
    const seen = out.get(key);
    if (seen !== undefined && seen !== name) conflicting.add(key);
    out.set(key, name);
  }
  for (const key of conflicting) out.delete(key);
  return out;
}

export const rubyAssociationTypeSource: RubyInlineTypeSource = {
  name: "associations",
  extract(input: RubyExtractInput): RubyTypeFact[] {
    const root = input.tree?.rootNode;
    if (!root) return [];
    return collectAssociationReturnFacts(root);
  },
};
