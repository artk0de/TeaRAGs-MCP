/**
 * Ruby's answers to the kernel's return-inference engine for the MEMBER body
 * channels (bd tea-rags-mcp-m99j1.1.61) — the flat `functionReturnTypes` map
 * (`collectRubyBodyReturnTypes`) and its owner-keyed twin
 * (`collectRubyScopedBodyReturnTypes`), both in `walker/local-bindings.ts`.
 *
 * Those channels used to run their own engine (body tail → `constInstanceType`)
 * beside the kernel's `inferReturnTypeName`, which the service-entry source
 * (`body-last-expr.ts`) already used — two places deciding what a Ruby def
 * returns. Both now ask the kernel; what differs is only the PORT SET:
 *
 *  - the service-entry ports follow a bare binding to its single plain
 *    assignment, peel `.freeze` / `.tap` tails and type coercion ternaries;
 *  - the member ports below do none of that. They answer `isBinding` with
 *    `false`, so the kernel never indirects, and type an expression with
 *    `constInstanceType` alone — plus, on the owner-keyed channel only, the
 *    memoized-reader tail, which needs the declaring class body.
 *
 * The narrowness is the contract the channels always had (an identity lift):
 * widening them to the service-entry shapes would be a behaviour change and
 * belongs to its own measured bead, not here.
 *
 * One measured widening exists, on the OWNER-KEYED channel only (bd
 * tea-rags-mcp-0qaht.54): a site carrying its {@link RubyMemberReturnOwner} also
 * types a receiverless `new` in a singleton method, a self-returning tail, and
 * qualifies a relative constant by the def's lexical nesting. A second (bd
 * tea-rags-mcp-2m83f.32.5) splits an `if`/`unless`/ternary tail into its arms
 * and types an arm reading one of the owner's singular association readers.
 * The flat channel passes no owner and answers exactly as before.
 *
 * {@link rubyBodyTailExpression} (`shared/body-tail.ts`) is the ONE tail
 * selection both port sets use.
 */
import type { AstNode } from "../../../../contracts/types/ast.js";
import { inferReturnTypeName, type ReturnInferencePorts } from "../../kernel/index.js";
import type { RubyDslCatalogue } from "../dsl/index.js";
import { rubyBodyTailExpression } from "./shared/index.js";
import { constInstanceType, isOrAssignment, singletonNewInstanceType } from "./type-sources/ast-inference.js";

/**
 * The def whose body return the member ports are asked about. `classBody` is the
 * declaring class's body for the owner-keyed channel — it unlocks the memoized-
 * reader tail, whose soundness check scans sibling methods — and `null` for the
 * flat channel, which never typed that tail.
 */
export interface RubyMemberReturnSite {
  readonly method: AstNode;
  readonly classBody: AstNode | null;
  /** The declaring class or module, which only the owner-keyed channel knows. */
  readonly owner?: RubyMemberReturnOwner;
}

/**
 * The declaring class / module of an owner-keyed site (bd tea-rags-mcp-0qaht.54).
 * Its presence unlocks the three shapes that need the owner — a receiverless
 * `new` in a singleton method, a self-returning tail, and a relative constant
 * qualified by the def's lexical nesting. Absent (the flat channel), the ports
 * answer exactly as they did before those shapes existed.
 */
export interface RubyMemberReturnOwner {
  /** The owner's fq, as `forEachClassScope` composes it. */
  readonly fq: string;
  /** A `class` — `new` and an instance `self` name an instance of it; a module has neither. */
  readonly isClass: boolean;
  /** The fq of every class / module lexically enclosing the def, innermost first (`fq` itself first). */
  readonly nesting: readonly string[];
  /** Every class / module fq this FILE declares — the bound of the relative-constant read. */
  readonly declaredTypes: ReadonlySet<string>;
  /** The owner's own INSTANCE defs by name, for a self-returning sibling call. */
  readonly instanceMethods: ReadonlyMap<string, readonly AstNode[]>;
  /** `"<fq>#<reader>"` → instance, for every singular association reader this FILE declares. */
  readonly associationReaders: ReadonlyMap<string, string>;
  /** `"<fq>#<reader>"` → element class, for every `has_many` / habtm reader this FILE declares. */
  readonly associationCollections: ReadonlyMap<string, string>;
}

/** The member channels' port set. Built per file (it closes over the catalogue). */
export function rubyMemberReturnPorts(
  catalogue: RubyDslCatalogue,
): ReturnInferencePorts<AstNode, RubyMemberReturnSite> {
  return {
    terminalExpressions: (defNode, site) => {
      const tail = rubyBodyTailExpression(defNode);
      if (tail === null) return [];
      return site.owner === undefined ? [tail] : conditionalArms(tail);
    },
    typeOfExpression: (node, site) =>
      memberExpressionType(node, site, catalogue) ??
      (site.classBody === null ? null : memoizedTailInstanceType(node, site, site.classBody, catalogue)),
    // The member channels never followed a binding: the kernel's rule 2 stays off.
    isBinding: () => false,
    bindingName: (node) => node.text,
    assignmentEvents: () => [],
  };
}

/**
 * The constant a def's body evaluates to as an INSTANCE through the kernel
 * engine under the member ports, or `null` (silence). `classBody` as on
 * {@link RubyMemberReturnSite}.
 */
export function inferRubyMemberReturnType(
  method: AstNode,
  catalogue: RubyDslCatalogue,
  classBody: AstNode | null,
  owner?: RubyMemberReturnOwner,
): string | null {
  const site: RubyMemberReturnSite = owner === undefined ? { method, classBody } : { method, classBody, owner };
  return inferReturnTypeName(method, site, rubyMemberReturnPorts(catalogue));
}

/**
 * The instance type of a value expression at a member site: a constructor /
 * finder (`constInstanceType`), and — on an owner-keyed site only — that
 * constant qualified by the def's lexical nesting, a receiverless `new` in a
 * singleton method, or a self-returning expression.
 */
function memberExpressionType(node: AstNode, site: RubyMemberReturnSite, catalogue: RubyDslCatalogue): string | null {
  const direct = constInstanceType(node, catalogue);
  const { owner } = site;
  if (owner === undefined) return direct;
  if (direct !== null) return qualifyByLexicalNesting(direct, owner);
  if (!owner.isClass) return null;
  return (
    singletonNewInstanceType(node) ??
    associationReaderType(node, site.method, owner) ??
    associationElementType(node, site.method, owner) ??
    (selfReturning(node, site.method, owner, new Set()) ? owner.fq : null)
  );
}

/** The branching shapes whose value is one of their arms: `if`/`unless`/`elsif` and the ternary. */
const CONDITIONAL_TAILS: ReadonlySet<string> = new Set(["if", "unless", "elsif", "conditional"]);

/**
 * The value-producing arms of a conditional tail, nested conditionals expanded
 * (bd tea-rags-mcp-2m83f.32.5); any other tail is its own single arm. A
 * conditional with no `else`, or with an empty arm, stays one arm — the node
 * itself, which types to nothing: its missing arm is `nil`.
 */
function conditionalArms(tail: AstNode): AstNode[] {
  if (!CONDITIONAL_TAILS.has(tail.type)) return [tail];
  const consequence = armValue(tail.childForFieldName("consequence"));
  const alternative = armValue(tail.childForFieldName("alternative"));
  if (consequence === null || alternative === null) return [tail];
  return [...conditionalArms(consequence), ...conditionalArms(alternative)];
}

/** The value an arm yields: a ternary operand as is, a `then` / `else` block's last statement, an `elsif` itself. */
function armValue(arm: AstNode | null): AstNode | null {
  if (arm === null) return null;
  if (arm.type !== "then" && arm.type !== "else") return arm;
  const statements = arm.namedChildren.filter((n) => n.type !== "comment");
  return statements.at(-1) ?? null;
}

/**
 * A receiverless identifier in an INSTANCE method that names a singular
 * association reader of the owner (`doc_dir` under `belongs_to :doc_dir`) is
 * that association's model — unless the def binds the name itself, as a
 * parameter or a local.
 */
function associationReaderType(node: AstNode, method: AstNode, owner: RubyMemberReturnOwner): string | null {
  if (node.type !== "identifier" || inSingletonContext(method)) return null;
  const type = owner.associationReaders.get(`${owner.fq}#${node.text}`);
  if (type === undefined) return null;
  return bindsLocally(method, node.text) ? null : type;
}

/** Relation readers that answer one record (or nil) when called without a count. */
const NULLARY_ELEMENT_READERS: ReadonlySet<string> = new Set(["first", "last", "take", "sole"]);

/** Relation readers that answer one record (or raise / nil) for any argument list. */
const KEYED_ELEMENT_READERS: ReadonlySet<string> = new Set(["find_by", "find_by!"]);

/**
 * The element class of `assoc.first` / `.last` / `.take` / `.sole` / `.find(id)` /
 * `.find_by(...)` / `.find_by!(...)` on a collection association reader of the
 * owner (bd tea-rags-mcp-2m83f.56) — `@owner ||= __owners.first` is an `Owner`.
 * A count argument (`first(2)`) or a multi-id `find` answers an array: silence.
 */
function associationElementType(node: AstNode, method: AstNode, owner: RubyMemberReturnOwner): string | null {
  if (node.type !== "call" || inSingletonContext(method)) return null;
  const name = node.childForFieldName("method")?.text;
  if (name === undefined || !answersOneElement(name, node.childForFieldName("arguments"))) return null;
  const reader = collectionReaderName(node.childForFieldName("receiver"), method);
  if (reader === null) return null;
  return owner.associationCollections.get(`${owner.fq}#${reader}`) ?? null;
}

function answersOneElement(name: string, args: AstNode | null): boolean {
  if (NULLARY_ELEMENT_READERS.has(name)) return args === null;
  if (KEYED_ELEMENT_READERS.has(name)) return args !== null;
  if (name !== "find" || args === null) return false;
  const operands = args.namedChildren.filter((n) => n.type !== "comment");
  return operands.length === 1 && operands[0].type !== "array" && operands[0].type !== "splat_argument";
}

/**
 * The members an INSTANCE def's tail calls in order when that tail reads one
 * record off a receiverless reader through relation hops (bd
 * tea-rags-mcp-m99j1.2.4): `posts.visible_scope.recent.first` →
 * `["posts", "visible_scope", "recent", "first"]`. The walker cannot type the hops — a scope lives
 * on the element class, usually in another file — so it records the spelling
 * and the resolver proves each hop keeps the relation. A hop carrying a block,
 * a counted reader (`first(2)`) or a reader bound locally yields `null`.
 */
export function relationReaderChain(method: AstNode): string[] | null {
  if (method.type !== "method" || inSingletonContext(method)) return null;
  const tail = rubyBodyTailExpression(method);
  if (tail?.type !== "call" || tail.childForFieldName("block") !== null) return null;
  const reader = tail.childForFieldName("method")?.text;
  if (reader === undefined || !answersOneElement(reader, tail.childForFieldName("arguments"))) return null;
  const hops: string[] = [];
  let receiver = tail.childForFieldName("receiver");
  while (receiver?.type === "call" && receiver.childForFieldName("receiver")?.type !== "self") {
    if (receiver.childForFieldName("block") !== null) return null;
    const name = receiver.childForFieldName("method")?.text;
    if (name === undefined) return null;
    hops.unshift(name);
    receiver = receiver.childForFieldName("receiver");
  }
  const root = collectionReaderName(receiver, method);
  return root === null ? null : [root, ...hops, reader];
}

/** The reader a receiver names: a bare identifier not bound in `method`, or `self.<reader>`. */
function collectionReaderName(receiver: AstNode | null, method: AstNode): string | null {
  if (receiver === null) return null;
  if (receiver.type === "identifier") return bindsLocally(method, receiver.text) ? null : receiver.text;
  if (receiver.type !== "call" || receiver.childForFieldName("receiver")?.type !== "self") return null;
  if (receiver.childForFieldName("arguments") !== null) return null;
  return receiver.childForFieldName("method")?.text ?? null;
}

/** Whether `name` is a parameter of `method` or assigned anywhere in its body. */
function bindsLocally(method: AstNode, name: string): boolean {
  const params = method.childForFieldName("parameters");
  if (params !== null && namesIdentifier(params, name)) return true;
  return countAssignmentsTo(method, name, false) > 0;
}

function namesIdentifier(root: AstNode, name: string): boolean {
  if (root.type === "identifier" && root.text === name) return true;
  return root.namedChildren.some((child) => namesIdentifier(child, name));
}

/**
 * A constant written relative to the def's lexical scope, read the way Ruby's
 * lexical lookup reads it: the innermost enclosing class / module under which
 * THIS FILE declares the name wins (`Query.new` inside `class Trends::Links`,
 * whose body declares `class Query` → `Trends::Links::Query`). A compact
 * `class A::B` nests only `A::B`, never `A`. Nothing declared under any nesting
 * level → the literal stays, and the resolver's own qualification runs as before.
 *
 * File-scoped like every walker inference: a reopening in another file that
 * declares the same name under an INNER level would win at runtime.
 */
function qualifyByLexicalNesting(name: string, owner: RubyMemberReturnOwner): string {
  for (const scope of owner.nesting) {
    const candidate = `${scope}::${name}`;
    if (owner.declaredTypes.has(candidate)) return candidate;
  }
  return name;
}

/** Copying / passthrough methods whose result is (a copy of) their receiver. */
const RECEIVER_RETURNING_METHODS = new Set(["clone", "dup", "tap"]);

/**
 * Whether an expression in an INSTANCE method evaluates to the receiver or a
 * copy of it: `self`, a receiverless `clone` / `dup`, `clone` / `dup` / `tap`
 * on such an expression, or a call on one to a sibling instance method — defined
 * exactly once in the owner's body — whose own tail is self-returning
 * (`clone.allowed!` with `def allowed!; …; self; end`). `visiting` breaks a
 * mutual recursion (`ping → clone.pong → clone.ping`) by answering no.
 *
 * The answer names the DECLARING class: a subclass receiver gets its parent's
 * type, as every other owner-keyed fact does.
 */
function selfReturning(node: AstNode, method: AstNode, owner: RubyMemberReturnOwner, visiting: Set<string>): boolean {
  if (inSingletonContext(method)) return false;
  switch (node.type) {
    case "self":
      return true;
    case "identifier":
      return node.text === "clone" || node.text === "dup";
    case "call":
      return selfReturningCall(node, method, owner, visiting);
    default:
      return false;
  }
}

function selfReturningCall(
  node: AstNode,
  method: AstNode,
  owner: RubyMemberReturnOwner,
  visiting: Set<string>,
): boolean {
  const name = node.childForFieldName("method")?.text;
  if (name === undefined) return false;
  const receiver = node.childForFieldName("receiver");
  if (receiver === null) return (name === "clone" || name === "dup") && node.childForFieldName("arguments") === null;
  if (!selfReturning(receiver, method, owner, visiting)) return false;
  if (RECEIVER_RETURNING_METHODS.has(name)) return true;
  const defs = owner.instanceMethods.get(name);
  const sibling = defs?.length === 1 ? defs[0] : undefined;
  if (sibling === undefined || visiting.has(name)) return false;
  const tail = rubyBodyTailExpression(sibling);
  if (tail === null) return false;
  visiting.add(name);
  return selfReturning(tail, sibling, owner, visiting);
}

/** A def whose `self` is the class object: `def self.x`, or any def inside `class << self`. */
function inSingletonContext(method: AstNode): boolean {
  if (method.type === "singleton_method") return true;
  for (let p = method.parent; p !== null; p = p.parent) {
    if (p.type === "singleton_class") return true;
    if (p.type === "class" || p.type === "module") return false;
  }
  return false;
}

/**
 * How many times `name` is assigned (plain or operator) under `root`.
 *
 * A nested class / module is always a different scope and is never entered. A
 * nested `def` is entered only when counting an `@ivar`: ivars belong to the
 * INSTANCE, so every method of the class can write the same one, and that is
 * precisely what the memoization guard needs to see. Locals are method-scoped,
 * so for them a nested def is a different scope too.
 */
function countAssignmentsTo(root: AstNode, name: string, crossMethods: boolean, ignoreNilResets = false): number {
  let seen = 0;
  const scan = (n: AstNode): void => {
    if (n.type === "class" || n.type === "module") return;
    if (!crossMethods && (n.type === "method" || n.type === "singleton_method")) return;
    if (n.type === "assignment" || n.type === "operator_assignment") {
      if (n.childForFieldName("left")?.text === name) {
        if (!(ignoreNilResets && n.type === "assignment" && n.childForFieldName("right")?.type === "nil")) seen += 1;
      }
    }
    for (const child of n.children) scan(child);
  };
  for (const child of root.children) scan(child);
  return seen;
}

/**
 * The instance type of a MEMOIZED-READER tail — `@x ||= Const.new` / `x = Const.new`
 * (bd tea-rags-mcp-smvyk). `null` for every other tail.
 *
 * ── WHY THIS SHAPE AND NO OTHER ──
 * The taxdome census classified all 1 678 nullary-receiver misses whose callee
 * carries no return fact. Ranked by miss reach, the classes are: opaque qualified
 * call tails (118), memoized tails whose RHS is opaque (108), memoized tails
 * whose RHS is a `Const.m()` with no fact of its own (85), literals (56), and
 * then THIS — a memoized tail whose RHS types, 49 misses over 13 defs. Everything
 * above it is a genuine floor: an opaque RHS has no nominal type to name, and the
 * `Const.m()` cases bottom out in nilable conditionals (`HostHelper.current_firm`
 * returns a Firm or nil). The conditional-agree and passthrough-tail shapes the
 * design anticipated measured 1 and 0 sites respectively, so neither is built.
 *
 * ── WHY IT IS SOUND ──
 * The value of `x = e` IS `e`, unconditionally. The value of `x ||= e` is `e`
 * whenever `x` was falsy — so the fact holds exactly when nothing else could have
 * put a different value in `x`. That is checked, not assumed: an `@ivar` must be
 * assigned exactly once in the whole class body (no sibling method writes it), a
 * local exactly once in the method. `+=` and `&&=` are arithmetic and guard
 * idioms, not memoization, and are rejected outright.
 *
 * The check is file-scoped, like every walker inference: a class reopened in
 * another file could assign the same ivar. That is the same bound
 * `collectRubyIvarFieldTypes` and the service-entry source already accept.
 */
function memoizedTailInstanceType(
  tail: AstNode,
  site: RubyMemberReturnSite,
  classBody: AstNode,
  catalogue: RubyDslCatalogue,
): string | null {
  const { method } = site;
  const plain = tail.type === "assignment";
  if (!plain && !isOrAssignment(tail)) return null;
  const lhs = tail.childForFieldName("left");
  const rhs = tail.childForFieldName("right");
  if (!lhs || !rhs) return null;
  if (lhs.type !== "identifier" && lhs.type !== "instance_variable") return null;
  const siblingType = singletonSiblingConstructorType(rhs, site, catalogue);
  const type = memberExpressionType(rhs, site, catalogue) ?? siblingType;
  if (type === null) return null;
  if (plain) return type;
  const ivar = lhs.type === "instance_variable";
  return countAssignmentsTo(ivar ? classBody : method, lhs.text, ivar, siblingType !== null) === 1 ? type : null;
}

/** A singleton memoizer's nullary sibling constructor; nil resets cannot change its non-nil type. */
function singletonSiblingConstructorType(
  node: AstNode,
  site: RubyMemberReturnSite,
  catalogue: RubyDslCatalogue,
): string | null {
  const body = site.method.parent;
  if (body?.parent?.type !== "singleton_class" || body.parent.childForFieldName("value")?.text !== "self") return null;
  const name = node.type === "identifier" ? node.text : undefined;
  if (name === undefined) return null;
  const siblings = body.namedChildren.filter(
    (def) => def.type === "method" && def.childForFieldName("name")?.text === name,
  );
  if (siblings.length !== 1) return null;
  const tail = rubyBodyTailExpression(siblings[0]);
  return tail === null ? null : constInstanceType(tail, catalogue);
}
