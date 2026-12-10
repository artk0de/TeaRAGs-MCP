import { createIdentifierRecord } from "../../../../contracts/identifier-record.js";
import type { AstNode } from "../../../../contracts/types/ast.js";
import {
  resolveLocalBindingType,
  type CallResultBinding,
  type LocalBinding,
} from "../../../../contracts/types/codegraph.js";
import type { RubyTypeRef } from "../../../../contracts/types/language.js";
import { FULL_RUBY_CATALOGUE, type RubyDslCatalogue } from "../dsl/index.js";
import { RUBY_SELF_COPY_METHODS } from "../self-copy-methods.js";
import { collectMethodLocalBindings } from "./bare-call-detection.js";
import { inferRubyMemberReturnType, relationReaderChain, type RubyMemberReturnOwner } from "./body-return.js";
import { extractOperands } from "./macro-expansion.js";
import { forEachClassScope, readScopeResolution, walk } from "./shared/index.js";
import {
  collectRubyAssociationCollectionElements,
  collectRubyAssociationReaderInstances,
} from "./type-sources/associations.js";
import { constInstanceType, isOrAssignment } from "./type-sources/ast-inference.js";
import { collectYardParamTypes, YARD_CONST } from "./type-sources/yard.js";

export { collectYardParamTypes, collectYardReturnTypes, YARD_CONST } from "./type-sources/yard.js";
export { RUBY_BLOCK_ITERATOR_METHODS } from "./type-sources/ast-inference.js";

/**
 * Env-gate for the Ruby local variable type inference path. When `false`,
 * walker emits `localBindings: undefined` and the resolver falls back to
 * legacy import + short-name resolution. Default `true`.
 */
export function localTypeTrackingEnabled(): boolean {
  const raw = process.env.CODEGRAPH_RB_LOCAL_TYPE_TRACKING;
  if (raw === undefined) return true;
  return raw !== "false" && raw !== "0";
}

/**
 * Per-class `@ivar -> typeName` map for the universal `classFieldTypes` channel
 * (Ruby is the 5th implementation after TS/Java/Python/Rust). Walks each class /
 * module and records `@ivar = Const.new` (or instance-returning finder, via
 * {@link constInstanceType}) assignments found ANYWHERE in that class's own
 * method bodies — `initialize`, lazy memoization, setup helpers — but NOT in
 * nested classes, which get their own fq map. The class key is the fully
 * qualified scope-stack name (`Outer::Inner`), matching `collectRubyClassAncestors`
 * and the resolver's `ctx.callerScope.join("::")`. The `@`-prefixed field key
 * matches the call-site receiver text verbatim (`@client`). Mirrors
 * `collectPythonClassFieldTypes`: within-class conflict is last-write-wins; a
 * non-constructor RHS records nothing (the uppercase-constant gate lives in
 * `constInstanceType`).
 */
export function collectRubyIvarFieldTypes(
  root: AstNode,
  associationTypes: Record<string, Record<string, string>> = {},
  code = "",
  catalogue: RubyDslCatalogue = FULL_RUBY_CATALOGUE,
): Record<string, Record<string, string>> {
  const yardParamsByLine = code ? collectYardParamTypes(code) : new Map<number, Record<string, string>>();
  const out: Record<string, Record<string, string>> = createIdentifierRecord();
  forEachClassScope(root, (node, fq) => {
    // Collect typed `@ivar = …` across THIS class's own bodies. Stop at any
    // nested class/module — those are attributed to their own fq by the
    // forEachClassScope recursion. Method bodies get a method-scoped type env
    // (YARD params + local `Const.new`/copy) so a param/local-copy or an
    // association-chain RHS types the ivar, not just `@x = Const.new`.
    const fields: Record<string, string> = createIdentifierRecord();
    const collectInClass = (n: AstNode): void => {
      if (n.type === "class" || n.type === "module") return;
      if (n.type === "method" || n.type === "singleton_method") {
        const env = methodTypeEnv(n, yardParamsByLine, catalogue);
        collectIvarAssignmentsInMethod(n, env, fields, associationTypes, catalogue);
        return; // collectIvarAssignmentsInMethod walks the body
      }
      // Class-body-level ivar assignment (rare) — no method env.
      recordIvarAssignment(n, {}, fields, associationTypes, catalogue);
      for (const child of n.children) collectInClass(child);
    };
    const body = node.childForFieldName("body");
    for (const child of (body ?? node).children) collectInClass(child);
    if (Object.keys(fields).length > 0) out[fq] = { ...(out[fq] ?? {}), ...fields };
  });
  return out;
}

/**
 * Build a method-scoped `localName → typeName` env: YARD `@param` types at the
 * def line, then a pass binding `local = Const.new`/finder (constInstanceType)
 * and copy-propagation `local = otherTypedLocal`. Last-write-wins. Stops at a
 * nested class / module / method (those have their own scope).
 */
function methodTypeEnv(
  method: AstNode,
  yardParamsByLine: Map<number, Record<string, string>>,
  catalogue: RubyDslCatalogue = FULL_RUBY_CATALOGUE,
): Record<string, string> {
  const env: Record<string, string> = Object.assign(
    createIdentifierRecord<string>(),
    yardParamsByLine.get(method.startPosition.row + 1),
  );
  const scan = (n: AstNode): void => {
    if (n.type === "class" || n.type === "module" || n.type === "method" || n.type === "singleton_method") return;
    if (n.type === "assignment") {
      const lhs = n.childForFieldName("left");
      const rhs = n.childForFieldName("right");
      if (lhs?.type === "identifier" && rhs) {
        const direct = constInstanceType(rhs, catalogue);
        if (direct) {
          env[lhs.text] = direct;
        } else if (rhs.type === "identifier") {
          const copied = env[rhs.text];
          if (copied) env[lhs.text] = copied;
        }
      }
    }
    for (const child of n.children) scan(child);
  };
  const body = method.childForFieldName("body");
  for (const child of (body ?? method).children) scan(child);
  return env;
}

/** Walk a method body recording every `@ivar = <rhs>` against the method's type env. */
function collectIvarAssignmentsInMethod(
  method: AstNode,
  env: Record<string, string>,
  fields: Record<string, string>,
  associationTypes: Record<string, Record<string, string>>,
  catalogue: RubyDslCatalogue = FULL_RUBY_CATALOGUE,
): void {
  const walkBody = (n: AstNode): void => {
    if (n.type === "class" || n.type === "module") return;
    recordIvarAssignment(n, env, fields, associationTypes, catalogue);
    for (const child of n.children) walkBody(child);
  };
  const body = method.childForFieldName("body");
  for (const child of (body ?? method).children) walkBody(child);
}

/**
 * Record `@ivar = <rhs>` into `fields` using (in precedence order):
 *  1. constInstanceType(rhs) — `@x = Const.new`/finder (preserves prior behaviour).
 *  2. env[rhs] — typed-param / typed-local copy (`@x = account`).
 *  3. chain-RHS threading — `@x = head.assoc[.assoc][.new]` (association walk).
 * Last-write-wins. Mutates `fields`.
 */
function recordIvarAssignment(
  n: AstNode,
  env: Record<string, string>,
  fields: Record<string, string>,
  associationTypes: Record<string, Record<string, string>>,
  catalogue: RubyDslCatalogue = FULL_RUBY_CATALOGUE,
): void {
  if (n.type !== "assignment" && !isOrAssignment(n)) return;
  const lhs = n.childForFieldName("left");
  const rhs = n.childForFieldName("right");
  if (lhs?.type !== "instance_variable" || !rhs) return;
  const direct = constInstanceType(rhs, catalogue);
  if (direct) {
    fields[lhs.text] = direct;
    return;
  }
  if (rhs.type === "identifier") {
    const copied = env[rhs.text];
    if (copied) {
      fields[lhs.text] = copied;
      return;
    }
  }
  const chained = threadChainRhsType(rhs.text, env, fields, associationTypes, catalogue);
  if (chained) fields[lhs.text] = chained;
}

/**
 * Thread a dotted-chain assignment RHS (`@account.statuses.new`, `acct.posts.first`)
 * to its element-model type. The head's type comes from `fields` (a prior `@ivar`)
 * or `env` (a typed param/local). Each association hop walks `associationTypes`;
 * an instance-returning tail link (`new`/`build`/`create!`/`first`/`find`…) on an
 * association keeps the element model. Returns `undefined` at the first unknown
 * hop (no fabrication) or for a non-chain / untyped-head RHS.
 */
function threadChainRhsType(
  text: string,
  env: Record<string, string>,
  fields: Record<string, string>,
  associationTypes: Record<string, Record<string, string>>,
  catalogue: RubyDslCatalogue = FULL_RUBY_CATALOGUE,
): string | undefined {
  if (!text.includes(".")) return undefined;
  const segments = text.split(".");
  const head = segments[0];
  if (head === undefined) return undefined;
  let current: string | undefined = head.startsWith("@") ? fields[head] : env[head];
  if (!current) return undefined;
  const seen = new Set<string>([current]); // cycle guard (self-referential has_many)
  for (let i = 1; i < segments.length; i++) {
    const link = stripArgsLocal(segments[i]);
    if (catalogue.instanceReturning.has(link)) continue; // `.new`/`.first` on a relation → keep element model
    const next: string | undefined = associationTypes[current]?.[link];
    if (!next) return undefined; // unknown hop STOPS (honest fan-out)
    if (seen.has(next)) return next;
    seen.add(next);
    current = next;
  }
  return current;
}

/** Strip a trailing call argument list from a chain segment (`new(post)` → `new`). */
function stripArgsLocal(segment: string): string {
  const paren = segment.indexOf("(");
  return paren === -1 ? segment : segment.slice(0, paren);
}

/**
 * Infer `methodName → returnTypeName` from each method's BODY when no YARD
 * `@return` is present (cai0 a71lj body-inference). The return value of a Ruby
 * method is its LAST evaluated expression (implicit return) or an explicit
 * `return EXPR`; when that expression is a constructor / instance-returning
 * factory (`Widget.new`, `User.find(id)` — typed by {@link constInstanceType}),
 * the method's return type is that constant. Conservative: a conditional /
 * identifier / literal last expression records NOTHING (no guessing across
 * branches), mirroring the single-concrete-return discipline of
 * `collectYardReturnTypes`. Keyed by the bare method name (`def self.make` →
 * `make`), matching how the resolver reads `localCallBindings` short names.
 * YARD annotations win over body inference at the merge site (the walker).
 *
 * The inference itself is the kernel's `inferReturnTypeName` under Ruby's member
 * ports (`walker/body-return.ts`, bd tea-rags-mcp-m99j1.1.61) — the same
 * engine the service-entry source runs, so one place decides what a def returns.
 */
export function collectRubyBodyReturnTypes(
  root: AstNode,
  catalogue: RubyDslCatalogue = FULL_RUBY_CATALOGUE,
): Record<string, string> {
  const out: Record<string, string> = createIdentifierRecord();
  walk(root, (node) => {
    if (node.type !== "method" && node.type !== "singleton_method") return;
    const nameNode = node.childForFieldName("name");
    if (!nameNode) return;
    const type = inferRubyMemberReturnType(node, catalogue, null);
    if (type) out[nameNode.text] = type;
  });
  return out;
}

/**
 * The OWNER-QUALIFIED twin of {@link collectRubyBodyReturnTypes} (bd
 * tea-rags-mcp-rwv3o): the same body-last-expression inference keyed
 * `"<fqClass>#<method>"` — the engine's `structuredReturnTypes` convention —
 * instead of by the bare method name.
 *
 * ── WHY A SECOND KEY FOR THE SAME INFERENCE ──
 * The flat map carries no owning class, so one `def data; ReportRow.new; end`
 * speaks for every `data` in the corpus — on taxdome `data` has 244 definitions.
 * `returnTypeOf` therefore refuses the flat fact whenever the receiver's class is
 * known and the member is multiply defined (bd tea-rags-mcp-h4hxh), which leaves
 * a KNOWN receiver with no answer at all. The same fact under the declaring
 * class's coordinate has no such ambiguity: it describes exactly one method, so
 * the engine's precise path (`structuredReturnTypes["Klass#member"]`) can apply
 * it without a corpus-uniqueness gate, and a bare self-call can find it through
 * the CALLER's own class and ancestors.
 *
 * Singleton defs (`def self.build`) are keyed with `#` like every other
 * body-inferred fact — the engine reads that coordinate for class receivers too
 * (see `RubyTypeFactStore.structuredReturnTypesMap`), and only an explicit
 * `@!method self.x` directive claims the `.` form. A method declared outside any
 * class has no owner and is skipped; the flat map still carries it.
 *
 * Merged by the walker only where the type-fact store has nothing at that
 * coordinate, so declared sources (YARD, associations, the service-entry
 * body source) keep their precedence.
 */
export function collectRubyScopedBodyReturnTypes(
  root: AstNode,
  catalogue: RubyDslCatalogue = FULL_RUBY_CATALOGUE,
): Record<string, RubyTypeRef> {
  const out: Record<string, RubyTypeRef> = createIdentifierRecord();
  const scopes: { classNode: AstNode; fq: string; scope: readonly string[] }[] = [];
  forEachClassScope(root, (classNode, fq, scope) => scopes.push({ classNode, fq, scope }));
  const declaredTypes = new Set(scopes.map((s) => s.fq));
  const associationReaders = collectRubyAssociationReaderInstances(root);
  const associationCollections = collectRubyAssociationCollectionElements(root);
  const nestingByFq = new Map<string, readonly string[]>();
  for (const { classNode, fq, scope } of scopes) {
    const classBody = classNode.childForFieldName("body") ?? classNode;
    const methods = ownMethods(classBody);
    const nesting = [fq, ...(nestingByFq.get(scope.join("::")) ?? [])];
    nestingByFq.set(fq, nesting);
    const owner: RubyMemberReturnOwner = {
      fq,
      isClass: classNode.type === "class",
      nesting,
      declaredTypes,
      instanceMethods: instanceMethodsByName(methods),
      associationReaders,
      associationCollections,
    };
    for (const def of methods) {
      const nameNode = def.childForFieldName("name");
      if (nameNode === null) continue;
      const type = inferRubyMemberReturnType(def, catalogue, classBody, owner);
      if (type !== null) out[`${fq}#${nameNode.text}`] = { form: "instance", name: type };
    }
  }
  return out;
}

/**
 * `"<fqClass>#<method>"` → the member chain its tail reads one record through
 * (bd tea-rags-mcp-m99j1.2.4), for every instance def of a class whose tail is
 * a {@link relationReaderChain}. Half a fact: the resolver types the chain from
 * the owner and answers only when every hop keeps one model's relation.
 */
export function collectRubyRelationReaderChains(root: AstNode): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = createIdentifierRecord();
  forEachClassScope(root, (classNode, fq) => {
    if (classNode.type !== "class") return;
    for (const def of ownMethods(classNode.childForFieldName("body") ?? classNode)) {
      const name = def.childForFieldName("name")?.text;
      const chain = name === undefined ? null : relationReaderChain(def);
      if (chain !== null) out[`${fq}#${name}`] = chain;
    }
  });
  return out;
}

/** Ruby-core macros whose reader answers the same-named `@ivar` verbatim. */
const IVAR_READER_MACROS: ReadonlySet<string> = new Set(["attr_reader", "attr_accessor"]);

/**
 * `"<fqClass>#<reader>"` → the type of the `@ivar` an `attr_reader` /
 * `attr_accessor` answers (bd tea-rags-mcp-2m83f.36), read off this file's own
 * `ivarFieldTypes`. Keyed like every declared return fact, so a bare `model.x`
 * in a subclass finds it through the caller's MRO exactly as an inherited
 * `def model` would. A reader whose ivar the class never types is skipped.
 */
export function collectRubyIvarReaderReturnTypes(
  root: AstNode,
  ivarFieldTypes: Readonly<Record<string, Record<string, string>>>,
): Record<string, RubyTypeRef> {
  const out: Record<string, RubyTypeRef> = createIdentifierRecord();
  forEachClassScope(root, (classNode, fq) => {
    const fields = ivarFieldTypes[fq];
    if (fields === undefined) return;
    const scan = (n: AstNode): void => {
      if (n.type === "class" || n.type === "module" || n.type === "method" || n.type === "singleton_method") return;
      for (const reader of ivarReaderOperands(n)) {
        const type = fields[`@${reader}`];
        if (type !== undefined) out[`${fq}#${reader}`] = { form: "instance", name: type };
      }
      for (const child of n.children) scan(child);
    };
    for (const child of (classNode.childForFieldName("body") ?? classNode).children) scan(child);
  });
  return out;
}

/** The operands of a receiver-less `attr_reader` / `attr_accessor` call, else `[]`. */
function ivarReaderOperands(node: AstNode): string[] {
  if (node.type !== "call" || node.childForFieldName("receiver")) return [];
  const macro = node.childForFieldName("method")?.text;
  if (macro === undefined || !IVAR_READER_MACROS.has(macro)) return [];
  return extractOperands(node.childForFieldName("arguments"), "leading-symbols");
}

/** The defs a class body owns — nested class / module bodies belong to their own fq. */
function ownMethods(classBody: AstNode): AstNode[] {
  const methods: AstNode[] = [];
  const scan = (n: AstNode): void => {
    if (n.type === "class" || n.type === "module") return;
    if (n.type === "method" || n.type === "singleton_method") {
      methods.push(n);
      return;
    }
    for (const child of n.children) scan(child);
  };
  for (const child of classBody.children) scan(child);
  return methods;
}

/** Instance defs by name — a `def self.x` and a def inside `class << self` are not. */
function instanceMethodsByName(methods: readonly AstNode[]): Map<string, AstNode[]> {
  const byName = new Map<string, AstNode[]>();
  for (const def of methods) {
    if (def.type !== "method" || def.parent?.parent?.type === "singleton_class") continue;
    const name = def.childForFieldName("name")?.text;
    if (name === undefined) continue;
    const list = byName.get(name);
    if (list === undefined) byName.set(name, [def]);
    else list.push(def);
  }
  return byName;
}

/**
 * Collect `varName → calledMethod` for assignments whose RHS is a method call
 * WITHOUT a directly-knowable type (`x = client.fetch`, `x = build_thing()`).
 * Pairs with the run-global `functionReturnTypes` channel so the resolver binds
 * `x.member` to `<fetch's return type>#member` (the universal return-type channel;
 * Go fills it via `collectGoLocalBindingsForChunk`, bd 6g9c). Constructor /
 * factory RHS (`Foo.new`, `Model.find`) is EXCLUDED — `constInstanceType` already
 * types those directly into `localBindings`, so recording them here too would be
 * a redundant weaker binding. The method name is the OUTERMOST call's method
 * (`x = a.b.c` → `c`), matching how `collectYardReturnTypes` keys return types.
 * Simple `Record` (last-write-wins), mirroring Go's `localCallBindings`.
 *
 * ── SCOPE-QUALIFIED FORM (bd tea-rags-mcp-j9xpf) ──
 * When the outermost receiver is a CONSTANT the value keeps it —
 * `result = Billing::X::Create.call(…)` records `"Billing::X::Create.call"`, not
 * `"call"`. The constant IS the receiver's type, so the resolver can consult the
 * SCOPED return-type channels (`structuredReturnTypes["Type#member"]`, the
 * ancestor MRO) instead of the flat, project-wide map keyed by the bare name —
 * and `call` is the most collided method name in a Rails codebase. The two forms
 * are unambiguous: a Ruby method name never contains `.`. Anything else — a
 * lowercase/ivar receiver, a chained tail, a leading-`::` constant — keeps the
 * bare form, so the flat path is byte-identical for every binding that had no
 * statically-known receiver type to begin with.
 */
export function collectRubyLocalCallBindingsForChunk(
  root: AstNode,
  startLine: number,
  endLine: number,
  catalogue: RubyDslCatalogue = FULL_RUBY_CATALOGUE,
): Record<string, string> {
  const out: Record<string, string> = createIdentifierRecord();
  walk(root, (node) => {
    const line = node.startPosition.row + 1;
    if (line < startLine || line > endLine) return;
    if (node.type !== "assignment") return;
    const lhs = node.childForFieldName("left");
    const rhs = node.childForFieldName("right");
    if (lhs?.type !== "identifier" || !rhs) return;
    if (rhs.type !== "call" && rhs.type !== "method_call") return;
    if (constInstanceType(rhs, catalogue) !== null) return; // directly typed → localBindings owns it
    const method = rhs.childForFieldName("method");
    if (!method) return;
    const receiver = rhs.childForFieldName("receiver");
    const receiverText =
      receiver === null ? "" : receiver.type === "scope_resolution" ? readScopeResolution(receiver) : receiver.text;
    // last-write-wins
    out[lhs.text] = YARD_CONST.test(receiverText) ? `${receiverText}.${method.text}` : method.text;
  });
  return out;
}

/**
 * Collect `varName → CallResultBinding[]` for every assignment in the chunk
 * whose right-hand side is a call the walker cannot type (bd
 * tea-rags-mcp-m99j1.1.62): `filter = @account.custom_filters.create!(…)`
 * records `@account.custom_filters.create!`. The resolver folds that spelling
 * through the receiver-type chain, because the hop types (an ivar, an
 * association, another file's return fact) are in scope only there.
 *
 * The second channel beside `localCallBindings`, not a widening of it: that one
 * keeps only the OUTERMOST method, chunk-wide and last-write-wins, which loses
 * both the receiver a member-return walk needs and the position a
 * `scope = scope.filtered_for(x)` reassignment needs. Here every assignment is
 * kept, and `endLine` is the statement's last line — the binding is visible
 * only BELOW its statement, since Ruby evaluates the right-hand side against
 * the previous value.
 *
 * Every link's arguments are stripped (`Agent.of_type(X).active.find_by(…)` →
 * `Agent.of_type.active.find_by`), so a dotted argument can never split a hop.
 * A chain rooted at anything but a name — `self`, an index access, a literal,
 * a parenthesised expression — is omitted, as is a right-hand side
 * `constInstanceType` types directly (`localBindings` owns `Foo.new`).
 */
function ordinaryBodyEndLine(body: AstNode): number {
  let endLine = body.endPosition.row + 1;
  walk(body, (node) => {
    if (
      [
        "rescue",
        "ensure",
        "for",
        "while",
        "until",
        "while_modifier",
        "until_modifier",
        "block",
        "do_block",
        "lambda",
      ].includes(node.type)
    ) {
      endLine = Math.min(endLine, node.startPosition.row);
    }
  });
  return endLine;
}

/** A query local captured by parameterless blocks stays visible only when never rebound. */
function immutableQueryScopeEnd(body: AstNode, local: string): number | undefined {
  let assignments = 0;
  let unsafe = false;
  walk(body, (node) => {
    if (node.type === "assignment" || node.type === "operator_assignment") {
      const left = node.childForFieldName("left");
      if (left) {
        walk(left, (target) => {
          if (target.type === "identifier" && target.text === local) assignments++;
        });
      }
    }
    if (
      [
        "rescue",
        "ensure",
        "for",
        "while",
        "until",
        "while_modifier",
        "until_modifier",
        "lambda",
        "method",
        "singleton_method",
        "class",
        "module",
      ].includes(node.type)
    ) {
      unsafe = true;
    }
    if (
      (node.type === "block" || node.type === "do_block") &&
      (node.childForFieldName("parameters")?.namedChildren.length ?? 0) > 0
    ) {
      unsafe = true;
    }
  });
  return !unsafe && assignments === 1 ? body.endPosition.row + 1 : undefined;
}

export function collectRubyCallResultBindingsForChunk(
  root: AstNode,
  startLine: number,
  endLine: number,
  catalogue: RubyDslCatalogue = FULL_RUBY_CATALOGUE,
): Record<string, CallResultBinding[]> {
  const out: Record<string, CallResultBinding[]> = createIdentifierRecord();
  const methodLocals = new Map<number, ReadonlySet<string>>();
  walk(root, (node) => {
    const coalesces = node.type === "operator_assignment" && node.childForFieldName("operator")?.text === "||=";
    if (node.type !== "assignment" && !coalesces) return;
    const line = node.startPosition.row + 1;
    if (line < startLine || line > endLine) return;
    const lhs = node.childForFieldName("left");
    const rhs = node.childForFieldName("right");
    if (lhs?.type !== "identifier" || !rhs) return;
    // Extend only an existing positioned call-result local. Constructor-only
    // locals keep their native binding channel; this is evidence for a join.
    if (coalesces && out[lhs.text] === undefined) return;
    // A paren-less `copy = dup` / `result = collection_items` parses as an
    // identifier, not a call (bd m99j1.1.91, 89k7k.35.29).
    if (!coalesces && rhs.type === "identifier") {
      if (RUBY_SELF_COPY_METHODS.has(rhs.text) || isNullarySelfCall(rhs, methodLocals)) {
        (out[lhs.text] ??= []).push({ line, endLine: node.endPosition.row + 1, callee: rhs.text });
      }
      return;
    }
    if (!coalesces && rhs.type !== "call" && rhs.type !== "method_call") return;
    if (!coalesces && constInstanceType(rhs, catalogue) !== null) return; // directly typed → localBindings owns it
    const links = calleeLinks(rhs);
    if (links === null && !coalesces) return;
    const body = node.parent;
    const unconditional =
      body?.type === "body_statement" &&
      (body.parent?.type === "method" || body.parent?.type === "singleton_method") &&
      !body.namedChildren.some(
        (sibling) =>
          sibling !== node &&
          sibling.type !== "comment" &&
          sibling.startPosition.row <= node.endPosition.row &&
          sibling.endPosition.row >= node.startPosition.row,
      );
    const ordinaryEnd = unconditional ? ordinaryBodyEndLine(body) : undefined;
    // The join reader proves only straight-line method-body writes. An entry
    // from a block would mask the established ordinary binding without proof.
    if (coalesces && ordinaryEnd === undefined) return;
    const queryScopeEnd =
      unconditional &&
      links !== null &&
      links.length >= 3 &&
      links.slice(-2).every((member) => catalogue.relationReturning.has(member))
        ? immutableQueryScopeEnd(body, lhs.text)
        : undefined;
    (out[lhs.text] ??= []).push({
      line,
      endLine: node.endPosition.row + 1,
      callee: links?.join(".") ?? rhs.text,
      ...(coalesces ? { coalesces: true as const } : {}),
      ...(receiverChainTakesBlock(rhs) ? { takesBlock: true as const } : {}),
      ...(ordinaryEnd !== undefined ? { unconditionalUntilLine: ordinaryEnd } : {}),
      ...(queryScopeEnd !== undefined && ordinaryEnd !== undefined && queryScopeEnd > ordinaryEnd
        ? { scopeEndLine: queryScopeEnd }
        : {}),
    });
  });
  return out;
}

/**
 * Whether a paren-less identifier on an assignment's right-hand side is a
 * NULLARY SELF-CALL (`result = collection_items`), not a local read (bd
 * tea-rags-mcp-89k7k.35.29). Ruby decides that lexically: a name the enclosing
 * `def` never binds — no parameter, no assignment target anywhere in its body
 * ({@link collectMethodLocalBindings}, the set the bare-call emitter reads) —
 * can only be a method call. Outside a `def` nothing is recorded: a class body
 * or a script reads its names under rules this set does not model.
 *
 * `methodLocals` memoises the set per enclosing `def` (keyed by its start
 * offset) across one chunk's walk.
 */
function isNullarySelfCall(rhs: AstNode, methodLocals: Map<number, ReadonlySet<string>>): boolean {
  let scope = rhs.parent;
  while (scope !== null && scope.type !== "method" && scope.type !== "singleton_method") {
    if (scope.type === "class" || scope.type === "module" || scope.type === "singleton_class") return false;
    scope = scope.parent;
  }
  if (scope === null) return false;
  let locals = methodLocals.get(scope.startIndex);
  if (locals === undefined) {
    locals = collectMethodLocalBindings(scope);
    methodLocals.set(scope.startIndex, locals);
  }
  return !locals.has(rhs.text);
}

/** Does a call on `node`'s receiver chain carry a block (`{ }` / `do … end`)? */
function receiverChainTakesBlock(node: AstNode): boolean {
  for (let link: AstNode | null = node; link?.type === "call" || link?.type === "method_call"; ) {
    if (link.childForFieldName("block") !== null) return true;
    link = link.childForFieldName("receiver");
  }
  return false;
}

/** The argument-free links of a call chain rooted at a name, or `null`. */
function calleeLinks(node: AstNode): string[] | null {
  switch (node.type) {
    case "self": {
      // A method's self has a declaring scope; top-level self remains unbound.
      for (let { parent } = node; parent !== null; { parent } = parent) {
        if (parent.type === "method" || parent.type === "singleton_method") return ["self"];
        if (parent.type === "class" || parent.type === "module") break;
      }
      return null;
    }
    case "identifier":
    case "instance_variable":
    case "constant":
      return [node.text];
    case "scope_resolution":
      return [readScopeResolution(node)];
    case "call":
    case "method_call": {
      const method = node.childForFieldName("method");
      if (!method) return null;
      const receiver = node.childForFieldName("receiver");
      if (!receiver) return [method.text];
      const head = calleeLinks(receiver);
      return head === null ? null : [...head, method.text];
    }
    default:
      return null;
  }
}

/** A dotted member chain whose root is a bare local — `event.user.agents`.
 *  Rejects constants, `::` scopes, `()` calls, `[]` index access, and `self`. */
const COMPOUND_CHAIN_RE = /^[a-z_][A-Za-z0-9_]*(?:\.[a-z_][A-Za-z0-9_]*)+$/;

/**
 * Walk every distinct dotted-chain call receiver in the chunk range and bind
 * each prefix to its association model type. For `event.user.agents` with
 * `event : Event`, `Event belongs_to :user` (→User), `User has_many :agents`
 * (→Agent): binds `event.user → User`, then `event.user.agents → Agent`. The
 * binding line is the receiver's own line so the position-aware lookup attaches
 * it correctly. Honours `class_name:` implicitly — the association map already
 * carries the rewritten model (`event.author → User`). Exported for use by the
 * walker's store-path rewire (Task 0.5) as a post-store association-chain pass.
 */
export function bindCompoundReceiverChains(
  root: AstNode,
  startLine: number,
  endLine: number,
  associationTypes: Record<string, Record<string, string>>,
  out: Record<string, LocalBinding[]>,
  push: (name: string, type: string, line: number) => void,
): void {
  // Distinct chain receiver texts (longest first so a deeper chain's prefixes
  // are all reachable) paired with the call line they appear on.
  const chains = new Map<string, number>();
  walk(root, (node) => {
    if (node.type !== "call" && node.type !== "method_call") return;
    const receiver = node.childForFieldName("receiver");
    if (!receiver) return;
    const line = receiver.startPosition.row + 1;
    if (line < startLine || line > endLine) return;
    const { text } = receiver;
    if (!COMPOUND_CHAIN_RE.test(text)) return;
    if (!chains.has(text)) chains.set(text, line);
  });

  for (const [chain, line] of chains) {
    const segments = chain.split(".");
    const root0 = segments[0];
    if (!root0) continue;
    // Root segment type from an already-established binding at this line.
    const rootType = resolveLocalBindingType(out, root0, line);
    if (!rootType) continue; // untyped root → no walk (honest fan-out)
    let currentType: string = rootType;
    let prefix = root0;
    const seenTypes = new Set<string>([currentType]); // cycle-guard
    // Cap at the chain's own segment count (a self-referential has_many can't loop).
    for (let i = 1; i < segments.length; i++) {
      const accessor = segments[i];
      if (!accessor) break;
      const nextType: string | undefined = associationTypes[currentType]?.[accessor];
      if (!nextType) break; // unknown hop STOPS the walk
      prefix = `${prefix}.${accessor}`;
      // Bind the prefix only when not already typed (e.g. a single-var binding).
      if (resolveLocalBindingType(out, prefix, line) === undefined) push(prefix, nextType, line);
      if (seenTypes.has(nextType)) break; // self-referential chain → stop
      seenTypes.add(nextType);
      currentType = nextType;
    }
  }
}
