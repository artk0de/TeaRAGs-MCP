import type { CallContext, CallRef, SymbolDefinition } from "../../../../../contracts/types/codegraph.js";
import type { RubyTypeRef } from "../../../../../contracts/types/language.js";
import {
  dispatchFanoutPolicyFor,
  DynamicDispatchResolver,
  EXPLICIT_RECEIVER_VISIBILITY_ACCESS,
} from "../../../kernel/index.js";
import { RUBY_CORE_MEMBERS } from "../../dsl/index.js";
import { railsVocabularyActive } from "./rails-vocabulary-gate.js";
import { activeRecordRelationModel } from "./ruby-active-record-return-types.js";
import { isProjectDeclaredConstant } from "./ruby-bound-call-return-types.js";
import { RUBY_DUCK_VOCAB } from "./ruby-duck-vocabulary.js";
import {
  RUBY_ASSIGNED_LOCAL_GATE_DEFAULT,
  rubyDynamicFanoutSuppressed,
  RubyExactPassAnswerProbe,
} from "./ruby-dynamic-fanout-gates.js";
import { frameworkAnswersMember } from "./ruby-type-member-lookup.js";
import {
  collectAncestorChain,
  collectResolvedAncestorChain,
  DYNAMIC_RECEIVER_CONFIDENCE_DEFAULT,
  enclosingTypeOf,
  isRubyWordLiteral,
  lastConstantSegment,
  lookupRubySymbolsByShortName,
  type ResolverConfig,
} from "./shared.js";
import { RUBY_FANOUT_POPULATION, rubyMemberLookupRole } from "./short-name-lookup.js";
import {
  boundCallReturnType,
  callResultRelationOwnsMember,
  canonicalOwner,
  isRubyRelationClass,
  receiverChainTailIsFrameworkProvided,
  relationAnswersMember,
  typedChainLeavesProject,
  typeOfReceiver,
} from "./type-propagation.js";

/**
 * Map a literal-receiver source text to its Ruby core type (bd d9o7o), or
 * `null` when the receiver is not a recognised literal. Fed to the neutral
 * `LiteralReceiverNarrower`: a literal receiver's type is statically certain,
 * so a same-name in-project method on an UNRELATED class is wrong-type noise.
 * `true`/`false`/`nil` are skipped (no useful in-project reopen target).
 *
 * `%w` / `%W` / `%i` / `%I` with any delimiter are an Array like `[]` (bd
 * tea-rags-mcp-m99j1.2.3): the external classifier already typed them, so
 * `%w(a b).include?` was `externalSkipped` with no namesake and bound to the
 * first in-project `#include?` the moment one existed.
 */
export function classifyRubyLiteralReceiver(receiver: string | null): string | null {
  if (receiver === null || receiver.length === 0) return null;
  const c = receiver[0];
  if (c === '"' || c === "'") return "String";
  if (c === "[") return "Array";
  if (c === "{") return "Hash";
  if (c === ":") return "Symbol";
  if (/^-?\d+$/.test(receiver)) return "Integer";
  if (/^-?\d+\.\d+$/.test(receiver)) return "Float";
  if (isRubyWordLiteral(receiver)) return "Array";
  return null;
}

/**
 * The core classes {@link classifyRubyLiteralReceiver} names — the external
 * types a project can answer on only by reopening the class in a file of its
 * own (`String#blank?` under fast_blank).
 */
const RUBY_CORE_LITERAL_CLASSES: ReadonlySet<string> = new Set([
  "String",
  "Array",
  "Hash",
  "Symbol",
  "Integer",
  "Float",
]);

/**
 * Evidence that an untyped receiver is a value of a CORE class (bd
 * tea-rags-mcp-m99j1.2.3). Either the callee is a Ruby core member: on a
 * receiver no fact types it is the core method, and a same-named project def a
 * namesake (`x.keys` → `Settings#keys`). Or the receiver chain ends in a member
 * the framework supplies ({@link receiverChainTailIsFrameworkProvided}), so the
 * value it returns is theirs to type (`record.errors.add` → `Report#add`). On
 * mastodon 88 of 200 sampled single-survivor edges were wrong; the core-member
 * evidence alone named 38 of them against 1 correct edge.
 */
/**
 * The name-matched candidates of `call`, scoped when its receiver is a CONTAINER
 * of a project class (bd tea-rags-mcp-e399r). An Active Record relation
 * delegates its members to its model's CLASS, so an in-project instance method
 * is never their callee: `tasks.pending` is `Workflow::Task.pending`, not the
 * fourteen other `pending`s the project spells, instance ones included. What
 * the model and its ancestors DECLARE are the callees first — a scope on a
 * concern the model includes, and a reader the model declares too: the walker
 * types `X.from(arg)` as a relation by the query vocabulary even where the
 * project declares its own `from` returning an instance, and
 * `GettingPaid::Firm.from(firm).payment_setting` is `GettingPaid::Firm#payment_setting`
 * (bd tea-rags-mcp-oahaw — reading only class methods dropped 1 230 such sites
 * on the monolith). The association spells the model bare (`Task`) while the
 * ancestry record and the definitions carry the project's spelling
 * (`Workflow::Task`), so the bare name is read lexically first, as
 * {@link canonicalOwner} does. The record does not always say a model is
 * Active Record's: a container of a project class delegates for a member no
 * framework answers all the same, while a framework member on a container the
 * record does not know as a relation is the container's own. When nothing of the
 * model's is among them, the class methods of the name stand — the walker's
 * model may be off: a `has_many … through:` is typed by the association's name
 * (`followers` → `Follower`), not by the class it ranges over (`Account`). A
 * receiver that is no container keeps every candidate.
 */
function lookupThroughRelation(call: CallRef, ctx: CallContext): SymbolDefinition[] {
  if (callResultRelationOwnsMember(call, ctx)) return [];
  const found = lookupRubySymbolsByShortName(ctx, call.member, { role: rubyMemberLookupRole(call) });
  const typed =
    typeOfReceiver(call.receiver ?? "", call.startLine, ctx, call.startColumn) ??
    boundCallReturnType(call.receiver ?? "", ctx, call);
  // A relation named without its model (`# @return [ActiveRecord::Relation]`): its scopes are
  // the class methods of the name, its own members the framework's (bd tea-rags-mcp-51j76).
  if (typed !== undefined && (typed.form === "instance" || typed.form === "class") && isRubyRelationClass(typed.name)) {
    return railsVocabularyActive(ctx) && relationAnswersMember(call.member, ctx)
      ? []
      : found.filter((def) => def.symbolId.endsWith(`.${call.member}`));
  }
  if (typed !== undefined) {
    const named = lookupWithinReceiverClassName(found, typed, ctx);
    if (named !== null) return named;
  }
  if (typed?.form !== "container" || typed.element.form !== "instance") return found;
  const classMethods = found.filter((def) => def.symbolId.endsWith(`.${call.member}`));
  const { element } = typed;
  const lexical = canonicalOwner(element, ctx);
  const relation = activeRecordRelationModel(typed, ctx);
  const model =
    relation ?? activeRecordRelationModel({ form: "container", element: { ...element, name: lexical } }, ctx);
  // The ancestry record does not always say a model is Active Record's: a container of
  // a project class delegates for a member no framework answers all the same, while a
  // framework member on a container the record does not know as a relation is the
  // container's own (`context.blank?` on a column of strings is not the `String` reopen's).
  if (model === undefined && frameworkAnswersMember(call.member, ctx)) return classMethods;
  const spelled = model ?? lexical;
  // An association spells its class bare (`Task`); when the nesting names no `Task`, the
  // bare spelling cannot tell `Workflow::Task` from another and matches by last segment.
  const bare = !spelled.includes("::");
  const ancestors = new Set(collectAncestorChain(spelled, ctx).flatMap((owner) => [owner, lastConstantSegment(owner)]));
  const own = found.filter((def) => {
    const owner = enclosingTypeOf(def.symbolId) ?? "";
    return (bare ? lastConstantSegment(owner) === spelled : owner === spelled) || ancestors.has(owner);
  });
  return own.length > 0 ? own : classMethods;
}

/**
 * The candidates of a receiver the facts type by a BARE class name the project
 * declares only under a namespace (bd tea-rags-mcp-furdj): a flat return fact says
 * `signature_request` is a `SignatureRequest`, and of nineteen `placeholders` only
 * the one on a class named `SignatureRequest` can be its member — a namesake on
 * `Client`, on a serializer, is not. A name the project declares as written is
 * the relation's or the exact chain's business; `null` when no candidate sits on
 * a class of that name.
 *
 * The namesake must also stand in the caller's own namespace (bd
 * tea-rags-mcp-01my6): a bare `Result` from a notification service's return fact
 * narrowed `result.failure?` from four targets — the right one inherited from
 * `Api::Contracts::Results::Base` among them — to the only `Result` of that name
 * in the project, `Tech::Clammit::Api::Transport::Result`, at confidence 1. A
 * class under a namespace the caller never names is no namesake of the caller's:
 * the narrowing stands down and the fan keeps every candidate.
 */
function lookupWithinReceiverClassName(
  found: SymbolDefinition[],
  typed: RubyTypeRef,
  ctx: CallContext,
): SymbolDefinition[] | null {
  if ((typed.form !== "instance" && typed.form !== "class") || isProjectDeclaredConstant(typed.name, ctx)) return null;
  const segment = lastConstantSegment(typed.name);
  // A bare return spelling is ambiguous across declarations, not across every
  // method owner. Keep the union of the declared families, including inherited
  // readers whose owner's name does not contain the return spelling.
  if (!typed.name.includes("::")) {
    const declarations = lookupRubySymbolsByShortName(ctx, segment).filter((def) => def.symbolKind === "class");
    // An uncertain bare spelling may narrow an existing fan, but cannot unlock
    // a fan the population policy already rejected as too ambiguous.
    if (
      declarations.length > 0 &&
      found.length <=
        dispatchFanoutPolicyFor(ctx.symbolTable, { runScope: ctx.runScope, population: RUBY_FANOUT_POPULATION }).cap
    ) {
      const side = typed.form === "instance" ? "instance" : "unscoped";
      const owners = new Set(
        declarations.flatMap((def) => [
          def.symbolId,
          ...collectResolvedAncestorChain(def.symbolId, ctx, new Set(), side),
        ]),
      );
      const separator = typed.form === "instance" ? "#" : ".";
      const reachable = found.filter((def) => owners.has(enclosingTypeOf(def.symbolId) ?? ""));
      // Flat facts can come from an unrelated definition of the producer. If
      // no family answers the member, that conflicting fact cannot erase a fan.
      return reachable.length === 0 ? null : reachable.filter((def) => def.symbolId.includes(separator));
    }
  }
  const ownerSegments = (def: SymbolDefinition): string[] => (enclosingTypeOf(def.symbolId) ?? "").split("::");
  const own = found.filter((def) => ownerSegments(def).includes(segment));
  if (own.length === 0) return null;
  const callerNamespace = new Set(ctx.callerScope.flatMap((scope) => scope.split("::")));
  return own.some((def) => ownerSegments(def).some((owner) => owner !== segment && callerNamespace.has(owner)))
    ? own
    : null;
}

function receiverIsCoreTyped(call: CallRef, ctx: CallContext): boolean {
  const receiver = call.receiver ?? "";
  return (
    RUBY_CORE_MEMBERS.has(call.member) ||
    receiverChainTailIsFrameworkProvided(receiver, ctx, call.startLine, call.startColumn) ||
    // A chain rooted in a typed value whose hop leaves the project (bd tea-rags-mcp-6vpb3).
    // The called member is the chain's last link.
    typedChainLeavesProject(`${receiver}.${call.member}`, ctx, call.startLine, call.startColumn)
  );
}

/**
 * Dynamic-receiver short-name fan-out (bd tea-rags-mcp-wbj3). A call `recv.m`
 * whose receiver carries NO static type — `arr.map`, `items.each`,
 * `obj[k].call`, a chained/indexed expression — is currently DROPPED by the
 * `receiverSetDrop` guard in the exact chain (the dynamic type is unknown, and
 * guessing a single target fabricates false positives). Rather than drop, this
 * component resolves `m` by global short-name lookup and emits the matches as
 * **discounted** `dynamic` edges: low confidence beats `null`.
 *
 * The engine is the kernel `DynamicDispatchResolver` (K1, bd
 * tea-rags-mcp-m99j1.1.14); this class is Ruby's port set — the gate runner,
 * the role-aware ruby-only lookup, the duck-vocabulary and literal-receiver
 * cascade data, the configurable discount, and no language cap.
 *
 * This is a **fan-out** (N edges with per-edge `confidence`), so it implements
 * `DispatchResolverComponent` — NOT the single-target `SymbolResolutionStrategy`
 * chain, whose `SymbolResolutionTarget` carries no confidence field. It composes
 * behind `RubyCallResolver.resolveDispatch` AFTER the CHA cone: the provider
 * runs `resolveDispatch` first and falls back to the exact chain on `[]`, so a
 * dynamic fan-out slots into the same cone-first path.
 *
 * `resolveDispatch` returns `[]` for every receiver the exact chain OWNS, so
 * exact precedence is preserved and the cone/exact paths stay the default:
 *   - bare call (`receiver === null`)        → bare-call exact path
 *   - super sentinel                          → super exact path
 *   - `self`                                  → self/bare exact path
 *   - constant receiver (`User`, `A::B`)      → constant exact path
 *   - receiver with a local binding           → localType exact path / cone
 *   - AR::Relation chain receiver             → AR-relation guard drop
 *
 * The full gate run — those shapes plus the exact passes that answer, the
 * index-access suppression, the external-chain signals, the typed/convention
 * deferrals and the external-member gate — lives in
 * {@link rubyDynamicFanoutSuppressed}, in the order it has always evaluated.
 *
 * Invariant: an `external` receiver is either a constant (gem class →
 * constant path) or an untyped dynamic receiver whose member has no in-project
 * ruby definition (`[]`) — external receivers never produce a dynamic edge that
 * points outside the project, and `lookupRubySymbolsByShortName` blocks cross-language pollution
 * (bug pl7k: `arr.map` → vendored `d3.js#map`).
 */
export class RubyDynamicDispatchResolver extends DynamicDispatchResolver {
  constructor(cfg: ResolverConfig) {
    const exactPass = new RubyExactPassAnswerProbe(cfg);
    const assignedLocalGate = cfg.assignedLocalGate ?? RUBY_ASSIGNED_LOCAL_GATE_DEFAULT;
    super({
      suppressed: (call, ctx) => rubyDynamicFanoutSuppressed(call, ctx, cfg.mode, exactPass, assignedLocalGate),
      // Truly dynamic receiver: short-name lookup, ruby-files only — and through a
      // RELATION, the model's own class members (bd tea-rags-mcp-e399r).
      lookupByShortName: lookupThroughRelation,
      cascade: {
        duckVocabulary: RUBY_DUCK_VOCAB,
        isReceiverCoreTyped: receiverIsCoreTyped,
        coreClasses: RUBY_CORE_LITERAL_CLASSES,
        classifyLiteralReceiver: classifyRubyLiteralReceiver,
        // Ruby `private` forbids any explicit receiver but `self`, and this cascade
        // only sees non-`self` explicit receivers (`self` and bare calls belong to
        // the exact chain, `exactChainOwnsReceiverShape`) — so a private candidate
        // is never reachable here.
        visibilityAccess: EXPLICIT_RECEIVER_VISIBILITY_ACCESS,
      },
      discount: cfg.dynamicReceiverConfidence ?? DYNAMIC_RECEIVER_CONFIDENCE_DEFAULT,
      population: RUBY_FANOUT_POPULATION,
      // No language cap: Ruby fans out up to the policy cap alone.
    });
  }
}
