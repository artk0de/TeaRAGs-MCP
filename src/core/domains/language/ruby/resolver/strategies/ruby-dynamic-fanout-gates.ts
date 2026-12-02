/**
 * Which receivers the dynamic short-name fan-out must NOT touch.
 *
 * `RubyDynamicDispatchResolver` is the last-resort component: it turns a call
 * whose receiver carries no static type into N discounted `dynamic` edges. That
 * is only correct for receivers nothing better can answer, so the component
 * opens with a run of gates, and every one of them is a measured decision with a
 * bead behind it. {@link rubyDynamicFanoutSuppressed} is that run, extracted
 * whole (bd tea-rags-mcp-uetqq) so the fan-out itself reads as the four lines it
 * actually is.
 *
 * Two reasons a gate fires, interleaved in the order the component evaluates
 * them — and the ORDER IS THE BEHAVIOUR, so it is preserved exactly:
 *
 *  - **the exact chain OWNS the receiver.** A precise strategy in `resolve()`
 *    pins one target for it, and fanning out first would bury that target under
 *    every same-named def in the project. These gates are on the RESOLVED
 *    target wherever a pass can decline, so a receiver the exact path cannot
 *    answer still fans out and the resolve tally is unchanged.
 *  - **the receiver is provably EXTERNAL.** The true target is a gem / stdlib /
 *    framework base class, so a same-name in-project def is wrong-type noise.
 *    Suppressing lets the external classifier reclassify the call as
 *    `externalSkipped` rather than persisting a meaningless
 *    `cg_ambiguous_fanout` aggregate, so recall is not falsely penalised.
 */

import {
  resolveLocalBinding,
  type AmbiguousResolveMode,
  type CallContext,
  type CallRef,
} from "../../../../../contracts/types/codegraph.js";
import { receiverIsAssignedLocal, type ExactChainAnswerProbe } from "../../../kernel/index.js";
import { isExternalQualifiedMember } from "../../dsl/index.js";
import { SUPER_RECEIVER_SENTINEL } from "../../super-receiver-sentinel.js";
import { receiverLooksLikeArRelationChain } from "./ruby-ar-relation-guard.js";
import { resolveConventionReceiverTarget } from "./ruby-convention-receiver.js";
import { ivarFieldOwnsReceiver, resolveIvarFieldTarget } from "./ruby-ivar-field.js";
import { RubyRelationChainSymbolResolutionStrategy } from "./ruby-relation-chain.js";
import { resolveBoundCallTarget } from "./ruby-return-type-binding.js";
import { resolveSelfClassTarget, selfClassReceiverType } from "./ruby-self-class.js";
import { frameworkAnswersMember } from "./ruby-type-member-lookup.js";
import { receiverChainTailIsExternal, receiverIsIndexAccess, resolveConstant, type ResolverConfig } from "./shared.js";
import { boundCallValueType, isRubyRelationClass, typeOfReceiver } from "./type-propagation.js";

/**
 * Default of the assigned-local gate when `CODEGRAPH_RB_ASSIGNED_LOCAL_GATE` is
 * unset: OFF since bd tea-rags-mcp-o9mk8. A manual triage of 60 dropped sites
 * (bd m99j1.1.59; 40 mastodon, 20 huginn) found 51 of 59 decidable fabricated
 * (86%) — `Array` / `Hash` / AR-relation / gem values fanned onto project
 * classes that happen to spell `#empty?`, `#size`, `#merge!`, `#host` — but the
 * 14% TRUE remainder are correct edges the gate loses, and a lost correct edge
 * is a regression, so ON is not acceptable as a default. `=1` opts in;
 * flipping it back ON is epic tea-rags-mcp-qg12x (type-source program).
 */
export const RUBY_ASSIGNED_LOCAL_GATE_DEFAULT = false;

/** Ruby constants begin uppercase; `::`-joined segments form a scope chain. */
const CONSTANT_RE = /^[A-Z][A-Za-z0-9_]*(?:::[A-Z][A-Za-z0-9_]*)*$/;

/**
 * Must the dynamic short-name fan-out stand down for this call?
 *
 * The gates run in exactly the order `RubyDynamicDispatchResolver.resolveDispatch`
 * has always run them — `||` short-circuits left to right, so the first gate that
 * fires is the same one that fired before the extraction. Reordering them would
 * be a silent behaviour change measurable only as `resolveSuccessRate` /
 * `inProjectEdgeRecall` drift on a real corpus; do not.
 *
 * INDEX-ACCESS (`opts[k]`, `arr[i]`) is an unconditional suppress, and both of
 * its cases arrive at that for their own reason (bd tea-rags-mcp-mktkk increment
 * A; Task 1.6 typed-container lift):
 *
 *   - UNTYPED base — the element type is untrackable, so a fan-out is ~10%-
 *     precision noise. This gate is the only thing stopping it: delete the gate
 *     and `opts[k].fetch` sprays an edge at every in-project `#fetch`.
 *   - TYPED container base (`posts : Array<Post>`) — the element type IS known,
 *     so `chainType` resolves the method precisely and a discounted spray beside
 *     an exact answer is noise of a different kind.
 *
 * The gate used to probe `resolveLocalBinding` to tell the two apart and then
 * return `true` either way. Removed: it decided nothing, and the deferral it was
 * written to express is already implemented downstream — with this gate stubbed
 * out, `exactChainTypesReceiver` catches the typed-container case on its own
 * (`typeOfReceiver("posts[0]")` threads the element type), while the untyped
 * case falls through to a live fan-out. Both halves pinned in
 * ruby-dynamic-dispatch.test.ts.
 *
 * ASSIGNED LOCAL (bd tea-rags-mcp-m99j1.1.59, behind `assignedLocalGate`): a
 * receiver the caller's def assigns (`conn = connection_helper`,
 * `ext = File.extname(path)`) reaches this gate only when no typed channel
 * answered it — a typed local is already owned by `exactChainOwnsReceiverShape`.
 * Its value is decided by an expression, so the project class that happens to
 * spell the member (`#empty?`, `#get`, `#shift`) is a coincidence. The walker's
 * set excludes params and block params, which stay duck-typed fan sources. It
 * runs ahead of `exactPass.answers`: every gate is a pure predicate, so the
 * position changes cost, not result.
 */
export function rubyDynamicFanoutSuppressed(
  call: CallRef,
  ctx: CallContext,
  mode: AmbiguousResolveMode,
  exactPass: ExactChainAnswerProbe,
  assignedLocalGate: boolean = RUBY_ASSIGNED_LOCAL_GATE_DEFAULT,
): boolean {
  const r = call.receiver;
  if (r === null) return true; // bare call — bare-call exact path
  return (
    exactChainOwnsReceiverShape(r, ctx) ||
    (assignedLocalGate && receiverIsAssignedLocal(call, ctx)) ||
    exactPass.answers(call, ctx) ||
    receiverLooksLikeArRelationChain(r) || // AR::Relation chain
    receiverIsIndexAccess(r) || // `opts[k]`, `arr[i]` — element type untrackable
    receiverChainIsExternal(r, ctx) ||
    exactChainTypesReceiver(r, call, ctx, mode) ||
    externalQualifiedMemberOnUntypedReceiver(call)
  );
}

/**
 * Receiver SHAPES the exact chain owns outright — decided from the text and the
 * binding table alone, with no strategy consulted:
 *   - super sentinel / `self`                 → super, self/bare exact path
 *   - constant receiver (`User`, `A::B`)      → constant exact path
 *   - receiver with a local binding           → localType exact path / cone
 */
function exactChainOwnsReceiverShape(receiver: string, ctx: CallContext): boolean {
  if (receiver === SUPER_RECEIVER_SENTINEL || receiver === "self") return true;
  if (CONSTANT_RE.test(receiver)) return true; // constant / type receiver
  if (ctx.localBindings && Object.prototype.hasOwnProperty.call(ctx.localBindings, receiver)) return true; // typed local
  return false;
}

/**
 * An exact pass ANSWERS this call — gated on the resolved TARGET, not on a type
 * probe, so a receiver the pass declines still fans out. Ruby's
 * `ExactChainAnswerProbe`: it asks the two named passes that own an untyped
 * receiver, not the whole chain (Python's probe runs its chain — see
 * `PythonChainAnswerProbe`).
 *
 * Receiver bound to a CALL whose return type is known (`result = Svc.call(…)`;
 * bd tea-rags-mcp-j9xpf). The walker cannot type it — that needs another
 * file's return fact — so there is no `localBindings` entry, yet the
 * `returnTypeBinding` pass in `resolve()` DOES own it and emits ONE precise
 * edge. Defer to it, exactly as the typeable-chain gate below defers to
 * `chainType`. Gated on the resolved TARGET, so a binding the exact path
 * cannot answer still fans out and recall is unchanged.
 *
 * Bare `@ivar` receiver the `ivarField` pass ANSWERS (bd tea-rags-mcp-bvalc).
 * It pins exactly one target, but the fan-out ran first and buried that
 * target under every same-named def in the project — `@firm.owner` emitted
 * `Firm#owner` AND `Person#owner`. Same gate shape and same reasoning as the
 * bound-call one above: gated on the RESOLVED target, so an ivar the exact
 * path cannot answer still fans out and the resolve tally is unchanged; only
 * the wrong-type edges beside the right one go.
 *
 * "Answers" spans every tier the pass has, which is why this reads the
 * helper and not a type probe. When the naming convention became its last
 * tier (bd r2gjj) a receiver no fact typed started resolving here, and a
 * fact-only gate could not see it: 1173 taxdome sites kept 6343 discounted
 * `dynamic` edges while the chain emitted their exact edge. Reading the
 * whole answer collapses them, 1173 of 1173 agreeing with what lands
 * (bd tea-rags-mcp-eaml5, `CODEGRAPH_C2COLLAPSE_ORACLE=1` cut 3).
 *
 * Relation chain the `relationChain` pass PINS (bd tea-rags-mcp-2m83f.32.5).
 * Its head may be rooted on the naming convention, which `typeOfReceiver`
 * deliberately withholds from the typed gate below — so
 * `document.resolved_doc_dir.documents.ordered` fanned out to every `ordered`
 * in the project (over the cap on taxdome: an ambiguous residual) before the
 * chain ever ran. Same target gate: an unpinned member still fans out.
 *
 * `self.class` receiver the `selfClass` pass PINS (bd tea-rags-mcp-2m83f.58) —
 * `self.class.kind` fanned out to every `kind`, instance namesakes included.
 */
export class RubyExactPassAnswerProbe implements ExactChainAnswerProbe {
  private readonly mode: AmbiguousResolveMode;
  private readonly relationChain: RubyRelationChainSymbolResolutionStrategy;

  constructor(cfg: ResolverConfig) {
    this.mode = cfg.mode;
    this.relationChain = new RubyRelationChainSymbolResolutionStrategy(cfg);
  }

  answers(call: CallRef, ctx: CallContext): boolean {
    if (resolveBoundCallTarget(call, ctx, this.mode) !== null) return true;
    if (resolveIvarFieldTarget(call, ctx, this.mode) !== null) return true;
    const selfClass = selfClassReceiverType(call, ctx);
    if (selfClass !== null && resolveSelfClassTarget(selfClass, call.member, ctx, this.mode) !== null) return true;
    return this.relationChain.attempt(call, ctx).kind === "resolved";
  }
}

/**
 * The receiver CHAIN dispatches on something outside the project.
 *
 * Provably-external chain tail (`req.headers`, `type.constantize`): the element
 * is core/runtime, no in-project target. Suppress; the external classifier
 * reclassifies so recall is not falsely penalised (bd Increment B / B-suppress).
 *
 * Root-segment external gate (bd tea-rags-mcp-z9pky / DEFECT 1): a chain
 * rooted in an external constant is external regardless of its tail — the
 * general signal the narrow tail vocab above defers to. Suppress so the
 * external classifier reclassifies to externalSkipped rather than persisting
 * an ambiguous aggregate (taxdome `Capybara…action…release.perform` noise).
 */
function receiverChainIsExternal(receiver: string, ctx: CallContext): boolean {
  if (receiverChainTailIsExternal(receiver)) return true;
  return chainRootConstantIsExternal(receiver, ctx);
}

/**
 * A chain receiver ROOTED in an external constant (`Capybara.<…>.perform`,
 * `Selenium::WebDriver.<…>.foo`): the whole chain dispatches on a gem / stdlib
 * object, so a same-name in-project def of the member is wrong-type noise.
 *
 * `receiverChainTailIsExternal` only knows a NARROW set of core TAILS
 * (`.headers` / `.backtrace` / …) — its own doc defers the general case to a
 * "root-segment vocab gate". An external ROOT is that general signal. Require:
 *   - a chain (`.`) — a bare constant is the constant-exact path, returned above;
 *   - a constant root (`/^[A-Z]/`) — a lowercase root can't be told apart from a
 *     project receiver, so it stays non-external (conservative, no over-suppress);
 *   - the root resolves to NO in-project file (`resolveConstant → null`) — a
 *     gem / stdlib constant. An in-project root still fans out (unchanged).
 *
 * Suppressing here (not materialising an ambiguous fan-out) lets the external
 * classifier reclassify the drop as `externalSkipped` instead of persisting a
 * meaningless `cg_ambiguous_fanout` aggregate. bd tea-rags-mcp-z9pky (DEFECT 1).
 */
function chainRootConstantIsExternal(receiver: string, ctx: CallContext): boolean {
  if (!receiver.includes(".")) return false;
  const root = receiver.split(/[.([]/)[0]?.trim() ?? "";
  if (!/^[A-Z]/.test(root)) return false;
  return resolveConstant(root, ctx) === null;
}

/**
 * An exact strategy TYPES this receiver, by fact or by convention.
 *
 * Typeable receiver: the propagation engine threads it to a known class/
 * instance type, so the precise `chainType` strategy (in resolve()) must own it
 * — suppressing here defers to it instead of fanning out speculative dynamic
 * edges. (bd tea-rags-mcp-epydb)
 *
 * The gate is TYPEDNESS, not receiver shape. It used to also require a dot,
 * mirroring the entry guard `chainType` carried at the time; `chainType`
 * dropped that guard in bd tea-rags-mcp-e8feo once `nullaryReceiverType` and
 * `scopedReceiverType` began typing bare identifiers that `localType` (needs a
 * `localBindings` entry) and `ivarField` (needs an `@`) both decline. Leaving
 * the dot here kept 1188 taxdome sites fanning out to 3794 discounted
 * `dynamic` edges where the chain had an exact answer for 848 of them
 * (bd tea-rags-mcp-55950, `CODEGRAPH_BAREDEFER_ORACLE=1`).
 *
 * The 340 sites the chain does NOT answer lose their fan-out — every one of
 * them because the derived type resolves to no in-project file (`StandardError`,
 * `Array`, `ActionController::Parameters`, `Faraday`), so the edges being
 * removed pointed at a coincidental same-named in-project def. All 340
 * reclassify to `externalSkipped`, and `missWithInProjectDef` does not move by
 * a single call — the recall hole is untouched, only false positives go.
 *
 * CONVENTION tier of the same deferral (bd tea-rags-mcp-htffz, residual C2).
 * The gate above defers when a FACT types the receiver. `conventionReceiver`
 * (bd wob7g) derives one exact target for a class of receivers no fact
 * types — the very population that reaches this line — and the fan-out did
 * not know it, so 2704 taxdome sites kept 15554 discounted `dynamic` edges
 * while an exact edge was derivable for every one of them.
 *
 * Gated on the RESOLVED target, exactly like the `ivarField` and bound-call
 * gates above: a receiver the convention cannot type, whose derived class has
 * subtypes, or whose class declares no such member still fans out, so the
 * resolve tally is unchanged and only wrong-type edges go.
 *
 * `ivarFieldOwnsReceiver` is the one carve-out, and it is a REACHABILITY fact
 * rather than a precision one: `ivarField` terminates the chain nine slots
 * before `conventionReceiver` runs, so deferring to that pass for a receiver
 * `ivarField` DROPs would trade N discounted edges for NO edge at all. The
 * `@ivar` receivers the convention CAN answer no longer reach this line —
 * the gate above collapses them through `ivarField`'s own tier (bd eaml5) —
 * so what remains here is exactly the DROP population the carve-out is for.
 */
function exactChainTypesReceiver(
  receiver: string,
  call: CallRef,
  ctx: CallContext,
  mode: AmbiguousResolveMode,
): boolean {
  const t = typeOfReceiver(receiver, call.startLine, ctx, call.startColumn);
  // An explicit local union has already tried its own arms. It is typed
  // evidence even on a miss: no global namesake fan may invent another arm.
  // Decline dispatch normally so external/core classification can still run.
  if (
    t?.form === "union" &&
    resolveLocalBinding(ctx.localBindings, receiver, call.startLine, call.startColumn)?.typeRef?.form === "union"
  ) {
    return true;
  }
  // A relation the annotation names without its model is no type the exact chain can
  // walk: its scopes are the models' class methods, and the fan's relation scoping reads
  // them (bd tea-rags-mcp-51j76).
  if (t && (t.form === "class" || t.form === "instance") && !isRubyRelationClass(t.name)) return true;
  // A local the walker saw ASSIGNED from a call (`user = signer.user`) is typed through that
  // call's return — a channel `typeOfReceiver` does not read for the bare name. For a member the
  // framework answers the bound-call pass refuses its file-only answer (bd tea-rags-mcp-m99j1.2.1),
  // and that answer used to keep the fan off the call: the typing must now (bd
  // tea-rags-mcp-94b5a). For any OTHER member the j9xpf contract stands — a binding the exact
  // path cannot answer still fans out — and that fan is often the right edge: `signature_request
  // .declined_for?` on a local assigned from an association (bd tea-rags-mcp-qgmm6).
  if (frameworkAnswersMember(call.member, ctx) && boundCallValueType(receiver, ctx, call) !== undefined) {
    return true;
  }
  return !ivarFieldOwnsReceiver(call, ctx) && resolveConventionReceiverTarget(call, ctx, mode) !== null;
}

/**
 * AR/core instance member on an untyped receiver (`agent.update`): the true
 * target is an external base class (ActiveRecord::Base, ActiveModel). Fanning
 * out to a coincidental in-project def of the same name is wrong-type noise.
 * Suppress; the external classifier (Consumer 2) reclassifies so recall is not
 * penalised (bd tea-rags-mcp-i9id8). The receiver is already untyped here — all
 * typed/constant/relation/index/external-chain receivers suppressed above.
 */
function externalQualifiedMemberOnUntypedReceiver(call: CallRef): boolean {
  return isExternalQualifiedMember(call.member);
}
