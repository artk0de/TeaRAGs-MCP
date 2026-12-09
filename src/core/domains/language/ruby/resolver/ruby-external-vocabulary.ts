import {
  DEFAULT_AMBIGUOUS_RESOLVE_MODE,
  type AmbiguousResolveMode,
  type CallContext,
  type CallRef,
} from "../../../../contracts/types/codegraph.js";
import type { ExternalVocabulary, TypeRef } from "../../../../contracts/types/language.js";
import { splitReceiverHops, type NominalTypeRef } from "../../kernel/index.js";
import {
  catalogueFor,
  isCoreAmbiguousMember,
  isExternalQualifiedMember,
  RUBY_CLASS_OBJECT_MEMBERS,
} from "../dsl/index.js";
import { SUPER_RECEIVER_SENTINEL } from "../super-receiver-sentinel.js";
import { localHoldsExternalReturn } from "./external-return-local.js";
import {
  boundCallValueType,
  collectAncestorChain,
  frameworkAnswersMember,
  frameworkMemberMisses,
  isModuleOnlyConstant,
  lookupRubySymbolsByShortName,
  receiverChainTailIsExternal,
  receiverChainTailIsFrameworkProvided,
  receiverIsIndexAccess,
  resolveConstant,
  resolveIvarType,
  RUBY_RUNTIME_HOOKS,
  symbolIdIsClassMethod,
  typedChainLeavesProject,
  typeOfReceiver,
} from "./strategies/index.js";
import {
  literalMemberIsExternal,
  railsMemberTargetsFramework,
  railsReachableOverrides,
  rubyLiteralClass,
} from "./unreachable-namesakes.js";

/**
 * Ruby implementation of `ExternalVocabulary`, bridging the `dsl/` framework
 * registry (bare-call names) with the resolver's `resolveConstant` (qualified
 * receivers). A no-receiver member is external iff it is a registered framework
 * macro / runtime / kernel name (`isExternalBareCall`). A constant receiver
 * (`Net::HTTP`, `Base64`) is external iff `resolveConstant` cannot map it to a
 * project / Zeitwerk file — a gem or stdlib constant. A lowercase receiver
 * (local var / `self`) cannot be told apart from a project method, so it stays
 * non-external (conservative). A project method shadowing a framework name
 * resolves first via the chain and never reaches this hook (tea-rags-mcp-5os8y).
 */
export class RubyExternalVocabulary implements ExternalVocabulary {
  constructor(private readonly mode: AmbiguousResolveMode = DEFAULT_AMBIGUOUS_RESOLVE_MODE) {}

  isBareCallExternal(member: string, ctx?: CallContext): boolean {
    // Gem-gated: a framework/gem bare-call name counts as external only when the
    // gem is declared for THIS project (`catalogueFor(ctx.declaredDependencies)`).
    // No ctx (or no Gemfile) → the FULL catalogue, identical to the pre-gating check.
    return catalogueFor(ctx?.declaredDependencies).isExternalBareCall(member);
  }

  isQualifiedMemberExternal(member: string): boolean {
    return isExternalQualifiedMember(member);
  }

  isQualifiedReceiverExternal(receiver: string, ctx: CallContext, atLine?: number, member?: string): boolean {
    if (this.receiverTargetsExternal(receiver, ctx, atLine, member)) return true;
    // bd tea-rags-mcp-m99j1.2.6 — an untyped local holding a library call's
    // result; a core member stays with `coreAmbiguous`.
    if (
      atLine !== undefined &&
      member !== undefined &&
      !this.isCoreAmbiguousMember(member) &&
      !this.isReceiverTyped(receiver, ctx, atLine) &&
      localHoldsExternalReturn(receiver, member, atLine, ctx)
    ) {
      return true;
    }
    // bd tea-rags-mcp-2m83f.24 — LAST, for what the receiver arms declined: a
    // Rails framework member on a receiver no static evidence types.
    return (
      member !== undefined && !this.isReceiverTyped(receiver, ctx, atLine) && railsMemberTargetsFramework(member, ctx)
    );
  }

  /**
   * The project overrides a Rails framework member on an untyped receiver may
   * land on, when they are what kept the call from being external (bd
   * tea-rags-mcp-2m83f.48); `null` for any other call.
   */
  railsOverrideMenu(receiver: string, member: string, ctx: CallContext, atLine?: number): string[] | null {
    if (this.isReceiverTyped(receiver, ctx, atLine)) return null;
    const overrides = railsReachableOverrides(member, ctx);
    return overrides !== null && overrides.length > 0 ? overrides : null;
  }

  private receiverTargetsExternal(receiver: string, ctx: CallContext, atLine?: number, member?: string): boolean {
    // Index-access receiver (`opts[k]`): element type untrackable → external.
    // Paired with the dynamic-dispatch suppression (mktkk increment A) so the
    // suppressed call leaves the inProjectEdgeRecall denominator as
    // callsExternalSkipped instead of becoming a recall hole.
    if (receiverIsIndexAccess(receiver)) return true;
    if (receiverChainTailIsExternal(receiver)) return true; // provably-external chain tail (B-suppress)
    // A chain whose tail the framework supplies on a root no evidence types (bd
    // tea-rags-mcp-m99j1.2.3), paired with the dynamic fan's core-typed narrowing
    // the same way: once no core-class patch answers, the call is externalSkipped,
    // not a recall hole. Two carve-outs keep the earlier verdicts theirs: a core
    // member goes to `coreAmbiguous`, the more specific bucket for an untyped
    // receiver (bd tea-rags-mcp-83cl7), and a typed receiver to the later arms.
    if (
      atLine !== undefined &&
      member !== undefined &&
      !this.isCoreAmbiguousMember(member) &&
      !this.isReceiverTyped(receiver, ctx, atLine) &&
      receiverChainTailIsFrameworkProvided(receiver, ctx, atLine)
    ) {
      return true;
    }
    // A chain rooted in a typed value whose hop leaves the project — an attachment
    // accessor, a hop every arm declares nil (bd tea-rags-mcp-6vpb3). Positive
    // evidence from the hop's DECLARATION, so it holds where the arm above stops:
    // at a typed root, whatever the chain itself types to.
    if (
      atLine !== undefined &&
      member !== undefined &&
      !this.isCoreAmbiguousMember(member) &&
      typedChainLeavesProject(`${receiver}.${member}`, ctx, atLine)
    ) {
      return true;
    }
    if (receiver === SUPER_RECEIVER_SENTINEL) return superTargetsExternal(ctx, member);
    const literalClass = rubyLiteralClass(receiver);
    if (literalClass !== undefined) return member !== undefined && literalMemberIsExternal(literalClass, member, ctx);
    if (member !== undefined && classObjectMemberIsExternal(receiver, member, ctx, atLine)) return true;
    if (IVAR_RECEIVER.test(receiver)) return ivarTargetsExternal(receiver, ctx);
    if (CONSTANT_RECEIVER.test(receiver)) return resolveConstant(receiver.replace(TOP_LEVEL_SCOPE, ""), ctx) === null;
    // Lowercase receiver: check if it's a locally-typed core/gem variable (dnd9s).
    // Only when atLine is provided (threaded from CallRef.startLine by ExternalCallClassifier).
    if (atLine !== undefined) return localBindingTypedReceiverIsExternal(receiver, atLine, ctx);
    return false;
  }

  /** bd tea-rags-mcp-83cl7 — the CORE vocabulary fold (`ruby-core`'s
   *  `coreAmbiguousMembers` facet), the same registry `isExternalBareCall` folds. */
  isCoreAmbiguousMember(member: string): boolean {
    return isCoreAmbiguousMember(member);
  }

  /**
   * bd tea-rags-mcp-m99j1.2.1 — a TYPED receiver calling a member the framework
   * answers that its type pins nowhere in-project and no subtype declares
   * (`frameworkMemberMisses`, the walks' own question): the callee is defined
   * outside the project, so the call leaves it. The typed-receiver walks refuse
   * their file-only answer for exactly these calls; this reads the same fact
   * from the miss side. On the monolith `firm.id`, `actor.class`, `job.nil?`
   * and `error.message` were file-only edges into the type's file 39 times to
   * 4 right.
   *
   * `self` is its enclosing class, an `@ivar` its recorded type, anything else
   * what `typeOfReceiver` threads it to; a union qualifies when every arm is
   * nominal and misses. Asked only for an UNRESOLVED call, after the text arms
   * — a call the chain answered never gets here.
   */
  isReceiverDefinitionExternal(call: CallRef, ctx: CallContext): boolean {
    const { receiver, member } = call;
    if (receiver === null || !frameworkAnswersMember(member, ctx)) return false;
    // A container's own members are the framework's — an Array's, an ActiveRecord relation's
    // (`bills.present?`, `relations.count`); a project class's members are its element's.
    if (factTypeOf(receiver, ctx, call.startLine)?.form === "container") return true;
    const types = this.nominalTypesOf(receiver, ctx, call.startLine);
    if (types.length === 0) return false;
    return types.every((type) => frameworkMemberMisses(type, member, ctx, this.mode));
  }

  /**
   * The nominal types a fact gives `receiver` — one, or every arm of a union. A
   * constant receiver is the external arm's own (`resolveConstant`), and `super`
   * names no type of its own (its ancestor may be unknown, so the super arm
   * decides) — both answer nothing here.
   */
  private nominalTypesOf(receiver: string, ctx: CallContext, atLine: number): readonly NominalTypeRef[] {
    const nominal = (type: TypeRef | undefined): readonly NominalTypeRef[] => {
      if (type === undefined) return [];
      if (type.form === "class" || type.form === "instance") return [type];
      if (type.form !== "union") return [];
      const arms = type.members.filter((arm): arm is NominalTypeRef => arm.form === "class" || arm.form === "instance");
      return arms.length === type.members.length ? arms : [];
    };
    if (receiver === "self") {
      return ctx.callerScope.length === 0 ? [] : [{ form: "instance", name: ctx.callerScope.join("::") }];
    }
    if (receiver === SUPER_RECEIVER_SENTINEL || CONSTANT_RECEIVER.test(receiver)) return [];
    if (IVAR_RECEIVER.test(receiver)) {
      return nominal(resolveIvarType(receiver, ctx));
    }
    return nominal(factTypeOf(receiver, ctx, atLine));
  }

  /**
   * bd tea-rags-mcp-83cl7 — does this receiver carry a KNOWN static type? The
   * precision guard of the core-homonym bucket: `true` forbids reclassification,
   * so every branch that cannot PROVE the receiver is untyped answers `true`.
   *
   * - `self` / `super` — typed by the enclosing class (`ctx.callerScope`).
   * - a literal (`7`, `"a"`, `:sym`, `%w[a]`) — typed by its core class.
   * - a CONSTANT (`Report.each`) — self-identifying. If it names no project file
   *   the external arm already claimed the call; if it does, the miss is real.
   * - `@ivar` / local var / chain — delegated to {@link typeOfReceiver} and
   *   {@link resolveIvarType}, the SAME authorities the resolution strategies use,
   *   so the classifier and the chain can never disagree about which receivers
   *   are typed. (An index-access or provably-external chain receiver never
   *   arrives here — {@link isQualifiedReceiverExternal} claims it one branch
   *   earlier, as `externalSkipped`.)
   * - no `atLine` — position-aware binding lookup is impossible, so answer
   *   `true` (conservative: the bucket stays empty rather than swallowing a miss).
   */
  isReceiverTyped(receiver: string, ctx: CallContext, atLine?: number): boolean {
    if (receiver === SUPER_RECEIVER_SENTINEL || receiver === "self") return true;
    if (CONSTANT_RECEIVER.test(receiver) || rubyLiteralClass(receiver) !== undefined) return true;
    if (IVAR_RECEIVER.test(receiver)) return resolveIvarType(receiver, ctx) !== undefined;
    if (atLine === undefined) return true;
    return factTypeOf(receiver, ctx, atLine) !== undefined;
  }
}

/**
 * The type a FACT gives a bare receiver: what `typeOfReceiver` threads it to, or — a
 * channel that read misses for the bare name — the return of the call the walker saw
 * assigned to it (`user = signer.user`, bd tea-rags-mcp-94b5a). The fan's typedness gate
 * reads the same two, so the classifier and the chain agree on which receivers are typed.
 */
function factTypeOf(receiver: string, ctx: CallContext, atLine: number): TypeRef | undefined {
  return typeOfReceiver(receiver, atLine, ctx) ?? boundCallValueType(receiver, ctx, { startLine: atLine });
}

/**
 * A member called on an UNTYPED `x.class` (bd tea-rags-mcp-2m83f.53): the
 * receiver is a class object, so a project definition answers only as a class
 * method or through a module a class can `extend` (or a `ClassMethods` block).
 * With neither in the project the callee is a Module / Class member —
 * `error.class.name` — and the call is external. A module's own singleton
 * method is never one of them: a class object is no module. A core
 * Module / Class member ({@link RUBY_CLASS_OBJECT_MEMBERS}) is answered by a
 * project class method only — a module instance method of that name is read as
 * an include, not an extend. A typed `x.class` is the typed-receiver passes' to
 * resolve.
 */
function classObjectMemberIsExternal(receiver: string, member: string, ctx: CallContext, atLine?: number): boolean {
  const hops = splitReceiverHops(receiver);
  if (hops.length < 2 || hops[hops.length - 1] !== "class") return false;
  if (atLine === undefined || typeOfReceiver(receiver, atLine, ctx) !== undefined) return false;
  const extendable = !RUBY_CLASS_OBJECT_MEMBERS.has(member);
  return !lookupRubySymbolsByShortName(ctx, member, { role: "callee" }).some((def) => {
    const moduleOwned = isModuleOnlyConstant(ownerOf(def.symbolId), ctx);
    return symbolIdIsClassMethod(def.symbolId, member) ? !moduleOwned : extendable && moduleOwned;
  });
}

/** A constant receiver, top-level scoped (`::Api::Types`) or not. */
const CONSTANT_RECEIVER = /^(?:::)?[A-Z]/;

/** The `::` that scopes a constant path to the top level. */
const TOP_LEVEL_SCOPE = /^::/;

/** `Owner#member` → `Owner`; a top-level `member` → `""`. */
function ownerOf(symbolId: string): string {
  return symbolId.slice(0, Math.max(symbolId.lastIndexOf("#"), symbolId.lastIndexOf("."), 0));
}

/** A single instance-variable receiver (`@client`); a chained `@a.b` is out of scope. */
const IVAR_RECEIVER = /^@\w+$/;

/**
 * An `@ivar` receiver whose inferred type resolves to NO project file is a gem /
 * stdlib instance (`@http = Net::HTTP.new`): the ivar strategy DROPs it, so it
 * reaches this classifier unresolved and is honestly external — excluded from the
 * resolveSuccessRate denominator, not an internal miss (cai0 imass). An
 * in-project type → false (the strategy resolved it). An unrecorded ivar → false
 * (genuinely attempted-unresolved; we don't know it's a gem, so we never
 * over-shrink the denominator).
 *
 * The type comes from {@link resolveIvarType} — the same authority the ivar strategy
 * uses (bd tea-rags-mcp-wr7ku), so the classifier and the strategy can never
 * disagree about which ivars are typed.
 */
function ivarTargetsExternal(receiver: string, ctx: CallContext): boolean {
  const type = resolveIvarType(receiver, ctx);
  if (type === undefined) return false;
  const arms = type.form === "union" ? type.members : [type];
  return arms.length > 0 && arms.every((arm) => arm.form === "instance" && resolveConstant(arm.name, ctx) === null);
}

/**
 * A `super` call (receiver `<super>`) is classified EXTERNAL in two cases:
 *
 * 1. `callerScope` is empty — `super` is inside an anonymous `Module.new { }`
 *    block. The enclosing class is unknown so the target is always a Ruby
 *    runtime ancestor (BasicObject / Module) — honestly external
 *    (bd tea-rags-mcp-08tss Part 3).
 *
 * 2. The enclosing class's FULL ancestor chain resolves to ZERO in-project files
 *    — targets a gem / runtime ancestor method (`class Agent < ActiveRecord::Base`
 *    → `super` is `ActiveRecord::Base#…`, bd cai0). The super pass correctly
 *    DROPs it (no in-project file to pin), so it reaches this hook unresolved;
 *    it is honestly EXTERNAL. Conservative: a class with no declared ancestor
 *    chain is NOT flagged — `every` over an empty chain would be vacuously true,
 *    so guard `length > 0`. A super with even ONE in-project ancestor resolves
 *    (file-only) and never reaches here.
 *
 * 3. `member` is a Ruby runtime hook (`method_missing`, `respond_to_missing?`,
 *    `inherited`, …) — its `super` targets BasicObject / Module in the runtime.
 *    Reaching this classifier means the super pass already DROPPED it: a
 *    METHOD-LEVEL ancestor match would have resolved earlier, so no in-project
 *    ancestor DEFINES the hook (the file-only fallback is suppressed by
 *    RUBY_RUNTIME_HOOKS). Honestly EXTERNAL even when the enclosing class has
 *    in-project ancestors (`module Octokit; class << self; include Configurable;
 *    def method_missing(...); super`, octokit.rb:61 — bd 08tss follow-up).
 */
function superTargetsExternal(ctx: CallContext, member?: string): boolean {
  if (member !== undefined && RUBY_RUNTIME_HOOKS.has(member)) return true;
  if (ctx.callerScope.length === 0) return true;
  const enclosingClass = ctx.callerScope.join("::");
  const chain = collectAncestorChain(enclosingClass, ctx);
  return chain.length > 0 && chain.every((ancestor) => resolveConstant(ancestor, ctx) === null);
}

/**
 * A LOWERCASE receiver (local variable / method parameter) is external when its
 * static type is KNOWN via the type-propagation engine AND that type does NOT
 * resolve to any in-project file (Ruby core `Hash`/`String`/`Integer` or a gem
 * type like `Sawyer::Resource`). This gate fires ONLY when the resolver already
 * DROPs the call (strategies exhausted with no edge); it re-classifies the drop
 * from "in-project miss" to "external skip" so `inProjectEdgeRecall` is honest.
 *
 * PRECISION gate — over-classification is the real risk:
 * - Unknown receiver (`typeOfReceiver → undefined`) → FALSE: we don't know it's
 *   external, so we don't shrink the miss denominator.
 * - Known type resolveConstant → non-null → FALSE: in-project class; a drop
 *   there IS a real miss and must remain in the denominator.
 * - Known type resolveConstant → null → TRUE: external class (core/gem); the
 *   drop is a CORRECT external skip. (bd tea-rags-mcp-dnd9s)
 *
 * Union form: a union with ALL members resolveConstant→null is external (all
 * branches are external). A single in-project member → false (drop is real miss).
 * Container: the container itself (Array/Hash) is always external; the element
 * type does not affect classification of the container's own methods.
 */
function localBindingTypedReceiverIsExternal(receiver: string, atLine: number, ctx: CallContext): boolean {
  const typeRef = factTypeOf(receiver, ctx, atLine);
  if (typeRef === undefined) return false;

  if (typeRef.form === "class" || typeRef.form === "instance") {
    return resolveConstant(typeRef.name, ctx) === null;
  }

  if (typeRef.form === "union") {
    // External only when EVERY member of the union is external.
    // A single in-project member means there is a possible in-project target.
    return (
      typeRef.members.length > 0 &&
      typeRef.members.every(
        (m) => (m.form === "class" || m.form === "instance") && resolveConstant(m.name, ctx) === null,
      )
    );
  }

  // container form: the container itself (Array, Hash, Relation…) is external — its
  // own structural methods (size, count, each…) are not in-project. Calls that DO
  // reach a typed element are handled by the chain strategy before hitting this
  // classifier, so a container receiver arriving here is genuinely an external drop.
  if (typeRef.form === "container") return true;

  return false;
}
