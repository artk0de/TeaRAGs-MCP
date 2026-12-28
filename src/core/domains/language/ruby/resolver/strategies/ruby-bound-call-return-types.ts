/**
 * The `localCallBindings` channel: the type a receiver carries because it was
 * assigned the RESULT OF A CALL (`result = Svc.call(…)`), plus the constant
 * lookup that makes an unqualified return-fact type name resolvable.
 *
 * The walker cannot type such a receiver — that needs another file's return
 * fact — so it records only what was called. {@link boundCallReturnType} turns
 * that record into a type through the same channels every other reader uses,
 * and {@link qualifyFactTypeName} then reads the resulting constant name the way
 * Ruby would, from the scope the annotation was WRITTEN in
 * (bd tea-rags-mcp-7fn5f).
 *
 * Split out of `type-propagation.ts` (bd tea-rags-mcp-uetqq); both gates on the
 * qualification and the two binding forms are unchanged.
 */

import { identifierEntry } from "../../../../../contracts/identifier-record.js";
import {
  isInsideModifierCondition,
  type CallContext,
  type CallRef,
  type CallResultBinding,
} from "../../../../../contracts/types/codegraph.js";
import type { RubyTypeRef } from "../../../../../contracts/types/language.js";
import { RunScopedMemo } from "../../../kernel/index.js";
import { rubyReceiverForm } from "../../type-ref.js";
import { isModuleOnlyConstant } from "./ruby-active-record-return-types.js";
import { qualifyFactTypeName } from "./ruby-fact-type-qualification.js";
import { includerAgreement, returnTypeOf } from "./ruby-member-return-types.js";
import { selfMemberReturnType } from "./ruby-return-facts.js";
import { lookupRubySymbolsByShortName } from "./short-name-lookup.js";

/**
 * The type a receiver BOUND TO A METHOD CALL carries — `result = Svc.call(…)`
 * leaves `result` with no `localBindings` entry (the walker cannot know another
 * file's return type), only a `localCallBindings` one naming what was called.
 * This is the ONE authority for that channel (bd tea-rags-mcp-j9xpf), read by
 * both the `returnTypeBinding` pass and the dynamic-dispatch component that
 * defers to it, so the two can never disagree about which receivers the exact
 * path owns.
 *
 * Two binding forms, mirroring what the walker records:
 *  - SCOPE-QUALIFIED (`"Billing::Create.call"`, recorded when the RHS receiver
 *    was a constant) — the receiver's type is known, so `returnTypeOf`
 *    answers over the CLASS object and every scoped channel applies (structured
 *    fact at the entry coordinate, ancestor MRO, then the flat map);
 *  - BARE (`"fetch"`) — no receiver was written, but the call is not
 *    context-free: it dispatches on `self`, so `selfMemberReturnType` asks
 *    the CALLER's own class and its ancestors first (bd tea-rags-mcp-rwv3o).
 *    Only when no owner-qualified fact sits on that MRO does the flat,
 *    project-wide `functionReturnTypes` map answer, exactly as before — the
 *    h4hxh close measured that silencing the flat map here costs 758 honest
 *    edges, so nothing is taken away, only overridden where a fact that
 *    demonstrably describes THIS method exists.
 *
 * The answer passes through {@link rubyReceiverForm} for the same reason
 * `typeOfReceiver`'s does (bd tea-rags-mcp-27q0z): this is a RECEIVER
 * type, and `returnTypeBinding` — its only consumer — pins a SINGLE target and
 * gives up on anything that is not class/instance form. A `[RuleHit, nil]`
 * return left as a raw union would silently cost the exact edge the same
 * annotation used to produce as a bare `[RuleHit]`.
 *
 * `site` places the call: given a column, a call inside the condition of a
 * modifier guarding the binding's own assignment reads the binding above it
 * instead ({@link callBindingOutsideCondition}). Omitted, the chunk-wide entry
 * answers, as before.
 *
 * A BARE binding whose assignment wrote a RECEIVER (`x = Svc.new.call(…)`,
 * `x = client.call(…)`) is not a self-dispatch at all: the walker keeps only the
 * outermost method, so the spelling looks receiver-less, but the positioned
 * write still names what `call` was sent to (bd tea-rags-mcp-0qaht.56). When
 * that receiver is typed it decides — {@link receiverCallReturnType} — and the
 * flat map, whose one `call` fact describes some unrelated class, cannot
 * override it; an untyped receiver keeps the bare reading. `receiverTypeOf` is the receiver-chain fold (`typeOfReceiver`), injected so
 * this module stays below the engine that re-exports it.
 */
export function boundCallReturnTypeVia(
  receiver: string,
  ctx: CallContext,
  receiverTypeOf: RubyCallReceiverTypeOf,
  site?: Pick<CallRef, "startLine" | "startColumn">,
): RubyTypeRef | undefined {
  const chunkWide = identifierEntry(ctx.localCallBindings, receiver);
  if (chunkWide === undefined) return undefined;
  const binding = site === undefined ? chunkWide : callBindingOutsideCondition(receiver, chunkWide, site, ctx);
  if (binding === undefined) return undefined;
  const write = binding.includes(".") ? undefined : receiverWriteOf(receiver, binding, ctx, site);
  const writtenReceiverType = write && receiverTypeOf(write.receiver, write.line, ctx);
  if (writtenReceiverType !== undefined && isNominalRubyTypeRef(writtenReceiverType)) {
    const owned = receiverCallReturnType(writtenReceiverType, binding, ctx);
    if (owned === undefined || isNominalRubyTypeRef(owned)) return owned;
  }
  const derived = rubyReceiverForm(boundCallTypeRef(binding, ctx));
  const qualified = qualifyFactTypeName(derived, boundCallFactOwner(binding, ctx), ctx);
  // The flat map's fact was annotated on SOME definition of the member; where the
  // project defines it once, that definition's class is the scope its bare class
  // name is read from (bd tea-rags-mcp-furdj).
  return qualified === derived ? qualifyFactTypeName(derived, flatFactOwner(binding, ctx) ?? "", ctx) : qualified;
}

/**
 * The one type that defines `member` in the project, when the project defines it
 * once — the scope a FLAT return fact's unqualified class name is read from. The
 * flat `functionReturnTypes` map carries no owner; with two definitions the
 * annotation could describe either, and nothing is claimed.
 */
function flatFactOwner(member: string, ctx: CallContext): string | undefined {
  const owners = new Set<string>();
  for (const def of lookupRubySymbolsByShortName(ctx, member, { role: "callee" })) {
    const cut = Math.max(def.symbolId.lastIndexOf("#"), def.symbolId.lastIndexOf("."));
    const owner = cut > 0 ? def.symbolId.slice(0, cut) : "";
    if (owner.length > 0) owners.add(owner);
  }
  return owners.size === 1 ? [...owners][0] : undefined;
}

/** The receiver-chain fold a bound call's written receiver is typed by. */
export type RubyCallReceiverTypeOf = (receiver: string, atLine: number, ctx: CallContext) => RubyTypeRef | undefined;

/** A positioned write whose callee was sent to a receiver, split at its last link. */
interface RubyReceiverCallWrite {
  readonly line: number;
  readonly receiver: string;
}

/**
 * The positioned write behind a BARE chunk-wide spelling, when that write named
 * a receiver (bd tea-rags-mcp-0qaht.56) — or `undefined`, and the bare reading
 * stands exactly as before.
 *
 * It is the write the chunk-wide entry KEPT: the latest positioned write,
 * spelled as the entry — the same identification {@link callBindingOutsideCondition}
 * uses. A call inside that write's own modifier condition reads the write ABOVE
 * it; that placement is the condition reader's, so there this answers nothing.
 * A chain rooted at `self` or a literal is never positioned, so a self-dispatch
 * never reaches the receiver path.
 */
export function receiverWriteOf(
  receiver: string,
  spelling: string,
  ctx: CallContext,
  site: Pick<CallRef, "startLine" | "startColumn"> | undefined,
): RubyReceiverCallWrite | undefined {
  const entries = identifierEntry(ctx.callResultBindings, receiver);
  if (entries === undefined) return undefined;
  let kept: CallResultBinding | undefined;
  for (const entry of entries) if (!entry.coalesces && (kept === undefined || entry.line >= kept.line)) kept = entry;
  if (kept === undefined || localCallBindingSpelling(kept.callee) !== spelling) return undefined;
  if (
    site?.startColumn !== undefined &&
    isInsideModifierCondition(kept.conditionSpan, site.startLine, site.startColumn)
  ) {
    return undefined;
  }
  const separator = kept.callee.lastIndexOf(".");
  return separator > 0 ? { line: kept.line, receiver: kept.callee.slice(0, separator) } : undefined;
}

/**
 * What `<receiver>.<member>` returns, read off the receiver's OWN type
 * (bd tea-rags-mcp-0qaht.56): {@link returnTypeOf} — its class's declared fact,
 * the MRO, then the flat map only where the member has at most one definition —
 * and nothing else. The bare-name flat fact, which describes whichever class
 * annotated a namesake, never overrides a receiver whose class is known.
 *
 * Only a NOMINAL receiver comes here, and only a nominal answer — or none —
 * leaves. Everything else keeps the bare reading exactly as before, because
 * there the flat map is still the only knowledge the single-target consumer can
 * use: a receiver the fold cannot type, a relation / union receiver, and a
 * relation answer (`agents = current_user.agents` is `container(Agent)`, which
 * `returnTypeBinding` cannot pin, while the flat `Agent` is what huginn's
 * `agents.build_clone` edges have always read).
 *
 * The fact was written in the receiver's class, so the receiver is the scope an
 * unqualified answer is qualified from.
 */
export function receiverCallReturnType(
  receiverType: NominalRubyTypeRef,
  member: string,
  ctx: CallContext,
): RubyTypeRef | undefined {
  const declared = returnTypeOf(receiverType, member, ctx);
  if (declared !== undefined) return qualifyFactTypeName(rubyReceiverForm(declared), receiverType.name, ctx);
  // A MODULE names no class of its own: a parameter typed with a concern (`@actor` an `Actor`)
  // holds an includer's instance, and the includers' declarations are where its members live
  // (`User#firm`, `Employee#firm`). Where every includer that declares the member agrees, that
  // is the answer; the flat map stays out of it either way (bd tea-rags-mcp-82c5q — with the
  // pass typing the parameter, `firm = @actor.firm` lost `Firm#clients`).
  if (!isModuleOnlyConstant(receiverType.name, ctx)) return undefined;
  return includerAgreement(receiverType.name, receiverType.form, member, ctx) ?? undefined;
}

/** A class or instance ref — the one shape that names a single constant. */
type NominalRubyTypeRef = RubyTypeRef & { name: string; form: "instance" | "class" };

function isNominalRubyTypeRef(ref: RubyTypeRef): ref is NominalRubyTypeRef {
  return ref.form === "class" || ref.form === "instance";
}

/**
 * The call binding a call site sees when it sits inside the CONDITION of a
 * modifier guarding the assignment that binding came from (bd
 * tea-rags-mcp-0qaht.55): `record = record.status unless record.visible?`
 * evaluates `record.visible?` BEFORE it rebinds, so there the name holds what
 * it held above the statement.
 *
 * The chunk-wide `localCallBindings` entry carries no position, so the
 * statement is read off the positioned `callResultBindings` the walker records
 * for the same assignments: the one whose `conditionSpan` holds the call. It
 * speaks only when it IS the write the entry kept — the latest positioned
 * write, spelled exactly as the entry — and then the call reads the latest
 * positioned write above it in that same spelling, or nothing when there is
 * none. Anything else — no column, no span holding the call, a later write the
 * entry kept instead — leaves the chunk-wide entry in force, exactly as before.
 */
function callBindingOutsideCondition(
  receiver: string,
  chunkWide: string,
  site: Pick<CallRef, "startLine" | "startColumn">,
  ctx: CallContext,
): string | undefined {
  const entries = identifierEntry(ctx.callResultBindings, receiver);
  if (entries === undefined || site.startColumn === undefined) return chunkWide;
  const kept = keptCallResultBinding(entries);
  if (kept === undefined || !isInsideModifierCondition(kept.conditionSpan, site.startLine, site.startColumn)) {
    return chunkWide;
  }
  if (localCallBindingSpelling(kept.callee) !== chunkWide) return chunkWide;
  const above = latestCallResultBindingAbove(entries, kept.line);
  return above === undefined ? undefined : localCallBindingSpelling(above.callee);
}

/**
 * Whether `call` is the RIGHT-HAND SIDE of the assignment its receiver's
 * chunk-wide `localCallBindings` entry records — `record = record.status` read
 * at `record.status` — with an earlier positioned write of the same name above
 * that statement (bd tea-rags-mcp-0qaht.57).
 *
 * Such a call runs BEFORE the assignment, yet the chunk-wide entry types its
 * receiver as the statement's own result: `status`'s return. That reading is a
 * fixed-point guess — it holds only when the type it yields declares the
 * member (a type-preserving scope chain, `scope = scope.not_excluded_by(…)`),
 * which is what `resolveBoundCallTarget` checks. The statement
 * is identified the way {@link callBindingOutsideCondition} identifies it: the
 * latest positioned write, spelled exactly as the entry, on the call's line,
 * its callee chain starting at `receiver.member`. A call the 0qaht.55
 * condition span already places is not a right-hand side. With no earlier
 * positioned write (a parameter, an unrecorded write) nothing says the name
 * held anything else, and the answer is `false` — the reading stays as before.
 */
export function isOwnAssignmentRightHandSide(
  call: Pick<CallRef, "receiver" | "member" | "startLine" | "startColumn">,
  ctx: CallContext,
): boolean {
  const { receiver } = call;
  if (!receiver) return false;
  const chunkWide = identifierEntry(ctx.localCallBindings, receiver);
  const entries = identifierEntry(ctx.callResultBindings, receiver);
  if (chunkWide === undefined || entries === undefined) return false;
  const kept = keptCallResultBinding(entries);
  if (kept?.line !== call.startLine || localCallBindingSpelling(kept.callee) !== chunkWide) return false;
  if (isInsideModifierCondition(kept.conditionSpan, call.startLine, call.startColumn)) return false;
  const own = `${receiver}.${call.member}`;
  if (kept.callee !== own && !kept.callee.startsWith(`${own}.`)) return false;
  return latestCallResultBindingAbove(entries, kept.line) !== undefined;
}

/** The positioned write the chunk-wide entry keeps: the latest, the last one on a tie. */
function keptCallResultBinding(entries: readonly CallResultBinding[]): CallResultBinding | undefined {
  let kept: CallResultBinding | undefined;
  for (const entry of entries) if (!entry.coalesces && (kept === undefined || entry.line >= kept.line)) kept = entry;
  return kept;
}

/** The latest positioned write strictly above `line`, or `undefined`. */
function latestCallResultBindingAbove(
  entries: readonly CallResultBinding[],
  line: number,
): CallResultBinding | undefined {
  let above: CallResultBinding | undefined;
  for (const entry of entries) {
    if (entry.coalesces || entry.line >= line) continue;
    if (above === undefined || entry.line >= above.line) above = entry;
  }
  return above;
}

/** A constant spelled as `localCallBindings` records a scope-qualified receiver. */
const LOCAL_CALL_BINDING_CONSTANT = /^[A-Z]\w*(?:::[A-Z]\w*)*$/;

/**
 * A positioned callee (`callResultBindings`) in the spelling `localCallBindings`
 * records for the same assignment: `Const.method` when the method is called on
 * a constant directly, the bare outermost method otherwise.
 */
function localCallBindingSpelling(callee: string): string {
  const links = callee.split(".");
  const method = links[links.length - 1] ?? callee;
  return links.length === 2 && LOCAL_CALL_BINDING_CONSTANT.test(links[0] ?? "") ? callee : method;
}

/**
 * The scope a bound-call return fact was WRITTEN in. A scope-qualified binding
 * names it outright (`Billing::Create.call` → `Billing::Create`); a bare binding
 * dispatches on `self`, so the caller's own scope owns the fact.
 */
function boundCallFactOwner(binding: string, ctx: CallContext): string {
  const separator = binding.lastIndexOf(".");
  return separator > 0 ? binding.slice(0, separator) : ctx.callerScope.join("::");
}

/** {@link boundCallReturnType}'s lookup, before the receiver-form collapse. */
function boundCallTypeRef(binding: string, ctx: CallContext): RubyTypeRef | undefined {
  const separator = binding.lastIndexOf(".");
  if (separator <= 0) {
    const owned = selfMemberReturnType(binding, ctx);
    if (owned !== undefined) return owned;
    const flat = identifierEntry(ctx.functionReturnTypes, binding);
    return flat ? { form: "instance", name: flat } : scopedCastReturnType(binding, ctx);
  }
  return returnTypeOf({ form: "class", name: binding.slice(0, separator) }, binding.slice(separator + 1), ctx);
}

interface RubyCastReturnFact {
  readonly owner: string;
  readonly type: RubyTypeRef;
}

const castReturnFactsMemo = new RunScopedMemo<
  Readonly<Record<string, RubyTypeRef>>,
  ReadonlyMap<string, readonly RubyCastReturnFact[]>
>();

/** The run's cast facts on instance method `member`, in declaration order; indexed once per run (bd tea-rags-mcp-pb435). */
function castReturnFactsOf(member: string, ctx: CallContext): readonly RubyCastReturnFact[] {
  const { attributeCastReturnTypes, runScope } = ctx;
  if (attributeCastReturnTypes === undefined) return [];
  let index = castReturnFactsMemo.get(runScope, attributeCastReturnTypes);
  if (index === undefined) {
    const byMember = new Map<string, RubyCastReturnFact[]>();
    for (const [key, type] of Object.entries(attributeCastReturnTypes)) {
      const separator = key.lastIndexOf("#");
      if (separator === -1) continue;
      const name = key.slice(separator + 1);
      const fact = { owner: key.slice(0, separator), type };
      const facts = byMember.get(name);
      if (facts === undefined) byMember.set(name, [fact]);
      else facts.push(fact);
    }
    index = byMember;
    castReturnFactsMemo.set(runScope, attributeCastReturnTypes, index);
  }
  return index.get(member) ?? [];
}

/**
 * An untyped written receiver can read a cast declaration in the caller's nearest
 * namespace when its declaring owners agree. Only the cast channel participates:
 * agreeing body/attr_reader facts say nothing about this unknown receiver (m99j1.2.7).
 * A disagreement at the nearest namespace stops the read rather than widening it.
 */
function scopedCastReturnType(member: string, ctx: CallContext): RubyTypeRef | undefined {
  const facts = castReturnFactsOf(member, ctx);
  if (facts.length === 0) return undefined;
  const nesting = ctx.callerScope.flatMap((scope) => scope.split("::"));
  for (let { length } = nesting; length > 0; length--) {
    const namespace = nesting.slice(0, length).join("::");
    const agreed = new Set<string>();
    let answered: RubyTypeRef | undefined;
    for (const { owner, type } of facts) {
      if (owner !== namespace && !owner.startsWith(`${namespace}::`)) continue;
      const qualified = qualifyFactTypeName(type, owner, ctx);
      if (qualified === undefined) continue;
      agreed.add(JSON.stringify(qualified));
      answered = qualified;
    }
    if (agreed.size > 0) return agreed.size === 1 ? answered : undefined;
  }
  return undefined;
}

export { isProjectDeclaredConstant, qualifyFactTypeName } from "./ruby-fact-type-qualification.js";
