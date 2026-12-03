import { identifierEntry } from "../../../../../contracts/identifier-record.js";
import { CONTINUE, resolved } from "../../../../../contracts/resolution.js";
import type {
  AmbiguousResolveMode,
  CallContext,
  CallRef,
  SymbolResolutionTarget,
} from "../../../../../contracts/types/codegraph.js";
import type { SymbolResolutionOutcome, SymbolResolutionStrategy } from "../../../../../contracts/types/language.js";
import { receiverWriteOf } from "./ruby-bound-call-return-types.js";
import { declaredReturnTypeOf } from "./ruby-member-return-types.js";
import { pinnedOrFrameworkMiss } from "./ruby-type-member-lookup.js";
import { conventionReceiverType } from "./ruby-unbound-receiver-types.js";
import {
  resolveTypeInstanceMethod,
  resolveTypeMethod,
  resolveTypeStaticMethod,
  type ResolverConfig,
} from "./shared.js";
import {
  boundCallReturnType,
  callResultRelationModel,
  isOwnAssignmentRightHandSide,
  typeOfReceiver,
} from "./type-propagation.js";

/**
 * The single precise target the `returnTypeBinding` pass emits for `call`, or
 * `null` when it cannot answer. Exported so `RubyDynamicDispatchResolver` can
 * DEFER to this pass exactly when it will produce an edge — the same deference
 * `chainType` already gets there via `typeOfReceiver` (bd tea-rags-mcp-epydb).
 *
 * The predicate is the resolved TARGET, not merely a known type: a binding whose
 * return type is a gem / stdlib class yields `null` here, so the dynamic fan-out
 * keeps firing for it and recall is unchanged wherever the exact path is silent.
 */
/** A convention can pin an edge, but never becomes an inferred value type. */
function conventionCallResultTarget(
  call: CallRef,
  ctx: CallContext,
  mode: AmbiguousResolveMode,
): SymbolResolutionTarget | null {
  const local = call.receiver;
  if (!local || identifierEntry(ctx.localBindings, local)?.some((binding) => binding.line <= call.startLine)) {
    return null;
  }
  const writes = identifierEntry(ctx.localAssignmentLines, local);
  if (!writes) return null;
  const lastWrite = Math.max(...writes.filter((line) => line <= call.startLine));
  const binding = identifierEntry(ctx.callResultBindings, local)?.find(
    (entry) => !entry.coalesces && entry.line === lastWrite,
  );
  if (
    binding?.unconditionalUntilLine === undefined ||
    call.startLine > binding.unconditionalUntilLine ||
    (binding.endLine ?? binding.line) >= call.startLine
  ) {
    return null;
  }
  const match = /^(@?[a-z_]\w*)\.([a-z_]\w*[!?]?)$/.exec(binding.callee);
  if (!match) return null;
  const receiver = match[1];
  if (typeOfReceiver(receiver, binding.line, ctx) !== undefined) return null;
  const owner = conventionReceiverType(receiver, ctx);
  if (!owner) return null;
  const result = declaredReturnTypeOf(owner, match[2], ctx);
  if (result?.form !== "instance") return null;
  const target = resolveTypeInstanceMethod(result.name, call.member, ctx, mode);
  return target?.targetSymbolId ? target : null;
}

const UNOWNED_CHAIN_FILE_ANSWER = Symbol("unowned chain file answer");

function inspectBoundCall(
  call: CallRef,
  ctx: CallContext,
  mode: AmbiguousResolveMode,
): SymbolResolutionTarget | typeof UNOWNED_CHAIN_FILE_ANSWER | null {
  if (!call.receiver) return null;
  // A local holding an AR relation (bd tea-rags-mcp-89k7k.35.29): Rails sends
  // the member to the model's class, so a scope / class method declared there is
  // the exact target — never the flat map's namesake. Pinned answers only; any
  // other member reads exactly as before.
  const relationModel = callResultRelationModel(call, ctx);
  if (relationModel !== undefined) {
    const onModel = resolveTypeStaticMethod(relationModel, call.member, ctx, mode);
    if (onModel?.targetSymbolId) return onModel;
  }
  const conventionTarget = conventionCallResultTarget(call, ctx, mode);
  if (conventionTarget) return conventionTarget;
  const spelling = identifierEntry(ctx.localCallBindings, call.receiver);
  const write = spelling === undefined ? undefined : receiverWriteOf(call.receiver, spelling, ctx, call);
  // A collection's build returns its element, not an arbitrary factory's
  // result. Other chained calls keep their established resolution paths.
  const chainedBuild =
    spelling === "build" && write !== undefined && write.line < call.startLine && write.receiver.includes(".");
  const positionedType = chainedBuild
    ? typeOfReceiver(call.receiver, call.startLine, ctx, call.startColumn)
    : undefined;
  const returnType = positionedType ?? boundCallReturnType(call.receiver, ctx, call);
  // Container / union results are not threaded here — a member call on a relation
  // is the cone resolver's business, not a single-target binding.
  if (returnType?.form !== "class" && returnType?.form !== "instance") return null;
  const target = pinnedOrFrameworkMiss(
    returnType,
    resolveTypeMethod(returnType.name, call.member, ctx, mode),
    call.member,
    ctx,
  );
  // The right-hand side of `x = x.m` read through its own statement's binding
  // (bd tea-rags-mcp-0qaht.57): the type is `m`'s return, a guess that holds
  // only when that type declares `m`. A file-only answer means it does not —
  // the edge would be fabricated, so the pass stays silent.
  if (target?.targetSymbolId === null && isOwnAssignmentRightHandSide(call, ctx)) return null;
  // A flat fact on the last link of an untyped chain can justify neither a
  // file answer nor a new fan of unrelated methods.
  if (target?.targetSymbolId === null && chainedBuild && positionedType === undefined) {
    return UNOWNED_CHAIN_FILE_ANSWER;
  }
  return target;
}

export function resolveBoundCallTarget(
  call: CallRef,
  ctx: CallContext,
  mode: AmbiguousResolveMode,
): SymbolResolutionTarget | null {
  const answer = inspectBoundCall(call, ctx, mode);
  return answer === UNOWNED_CHAIN_FILE_ANSWER ? null : answer;
}

export function boundCallSuppressesFanout(call: CallRef, ctx: CallContext, mode: AmbiguousResolveMode): boolean {
  return inspectBoundCall(call, ctx, mode) !== null;
}

/**
 * Method-return-type binding (cai0 a71lj). A receiver bound by the walker to a
 * called method (`x = client.fetch`, recorded in `localCallBindings` as
 * `x -> fetch`) whose method has a known return type (`functionReturnTypes`,
 * filled from Ruby YARD `@return [T]`) resolves `x.member` to
 * `<returnType>#member` via the shared `resolveTypeMethod` (scope-tail + prepend
 * + ancestor MRO). Mirrors `GoReturnTypeBindingSymbolResolutionStrategy` — the
 * same universal `localCallBindings` + `functionReturnTypes` channels (bd 6g9c).
 *
 * Unlike the Go variant (which DROPs on a known-type-but-missing-member, m46z),
 * this pass CONTINUEs whenever it cannot pin a type: the binding is a WEAK
 * inference (the return annotation is optional), so an unknown return type
 * (gem / stdlib / unannotated) must fall through to the later passes rather than
 * terminate the chain — keeping the pass purely additive (it only ADDS
 * resolutions, never removes one another pass would have made). A return type
 * that DOES resolve to a project file but whose method is inherited yields a
 * file-only edge (resolved), matching the Ruby local-type convention.
 *
 * ── SCOPE-QUALIFIED BINDINGS (bd tea-rags-mcp-j9xpf) ──
 * A binding whose RHS receiver was a CONSTANT is recorded qualified
 * (`result = Billing::X::Create.call(…)` → `"Billing::X::Create.call"`); a
 * Ruby method name never contains `.`, so the two forms are unambiguous. The
 * qualified form knows the receiver's type, so it asks {@link returnTypeOf} —
 * the ONE return-type authority — about the CLASS object, reaching the SCOPED
 * channels (`structuredReturnTypes["Type#member"]`, the ancestor MRO) that the
 * bare form structurally cannot: the flat map is keyed by bare method name, and
 * `call` is the most collided name in a Rails codebase. `returnTypeOf` consults
 * that same flat map last, so the qualified path is a strict SUPERSET of the
 * bare one. Container / union results are not threaded (a member call on a
 * relation is the cone resolver's business) and CONTINUE.
 */
export class RubyReturnTypeBindingSymbolResolutionStrategy implements SymbolResolutionStrategy {
  readonly name = "returnTypeBinding";
  constructor(private readonly cfg: ResolverConfig) {}

  attempt(call: CallRef, ctx: CallContext): SymbolResolutionOutcome {
    const target = resolveBoundCallTarget(call, ctx, this.cfg.mode);
    // `null` = no binding, or the return type resolves to no project file
    // (gem/stdlib) — weak inference, so fall through to later passes rather
    // than DROP.
    return target ? resolved(target) : CONTINUE;
  }
}
