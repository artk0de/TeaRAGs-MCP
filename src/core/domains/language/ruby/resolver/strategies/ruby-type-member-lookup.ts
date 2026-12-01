/**
 * Ruby's {@link TypeMemberLookup} (bd tea-rags-mcp-m99j1.1.4) — a delegation,
 * not a new walk. The form picks which existing MRO walk answers:
 *
 *   - `class`    → `resolveTypeStaticMethod`   (`Type.m`, a class-valued receiver)
 *   - `instance` → `resolveTypeInstanceMethod` (`Type#m`, an instance receiver)
 *
 * Both walk prepends, the type's own scope, and the ancestors in MRO order, and
 * both fall back to a file-only target on the type's own file when no ancestor
 * declares the member — what the typed-receiver strategies answer, except for a
 * member the framework answers ({@link pinnedOrFrameworkMiss}, bd
 * tea-rags-mcp-m99j1.2.1).
 */
import type {
  AmbiguousResolveMode,
  CallContext,
  SymbolResolutionTarget,
} from "../../../../../contracts/types/codegraph.js";
import { createTypeMemberLookup, type NominalTypeRef, type TypeMemberLookup } from "../../../kernel/index.js";
import { isExternalQualifiedMember, RAILS_UNTYPED_RECEIVER_MEMBERS, RUBY_CORE_MEMBERS } from "../../dsl/index.js";
import { railsVocabularyActive } from "./rails-vocabulary-gate.js";
import { RUBY_DUCK_VOCAB } from "./ruby-duck-vocabulary.js";
import {
  enclosingTypeOf,
  lookupRubySymbolsByShortName,
  projectSubtypesOf,
  resolveTypeInstanceMethod,
  resolveTypeStaticMethod,
  rubyConstantDeclarers,
} from "./shared.js";

/**
 * Members every Ruby object answers (`Object` / `Kernel` / `Exception`), left
 * out of `RUBY_CORE_MEMBERS` because on an UNTYPED receiver they say nothing
 * about the callee. On a receiver whose type is known they do: `nil?`,
 * `error.message` and `actor.class` name a project def only when the type's own
 * chain declares one.
 */
const RUBY_OBJECT_UNIVERSALS: ReadonlySet<string> = new Set([
  "nil?",
  "class",
  "message",
  "respond_to?",
  "send",
  "__send__",
  "public_send",
  "instance_variable_get",
  "instance_variable_set",
  "instance_variables",
  "instance_of?",
  "is_a?",
  "kind_of?",
  "to_s",
  "inspect",
  "object_id",
  "frozen?",
  "freeze",
  "tap",
  "then",
  "yield_self",
  "itself",
]);

/**
 * True when Ruby or Rails answer `member` on any receiver: a core member, a
 * member every object answers, an ActiveRecord builtin, or — with the Rails
 * vocabulary active — a Rails instance member whose project namesakes are
 * incidental (bd tea-rags-mcp-2m83f.24). A type's chain that DECLARES one of
 * these pins it, and then this predicate is never consulted.
 */
export function frameworkAnswersMember(member: string, ctx: CallContext): boolean {
  return (
    RUBY_CORE_MEMBERS.has(member) ||
    RUBY_DUCK_VOCAB.has(member) ||
    RUBY_OBJECT_UNIVERSALS.has(member) ||
    isExternalQualifiedMember(member) ||
    (railsVocabularyActive(ctx) && RAILS_UNTYPED_RECEIVER_MEMBERS.has(member))
  );
}

const memberWalk = (
  type: NominalTypeRef,
  member: string,
  ctx: CallContext,
  mode: AmbiguousResolveMode,
): SymbolResolutionTarget | null =>
  type.form === "class"
    ? resolveTypeStaticMethod(type.name, member, ctx, mode)
    : resolveTypeInstanceMethod(type.name, member, ctx, mode);

/**
 * True when a project class BELOW `type` declares `member` in the form the
 * receiver takes (bd tea-rags-mcp-6dbms). A rescued `MarketplaceError` whose
 * `RequestError` and `UnavailableError` override `message` is reached in the
 * project one level down the hierarchy; the type's own chain cannot say so.
 */
function subtypeDeclares(type: NominalTypeRef, member: string, ctx: CallContext): boolean {
  // The ancestry record spells classes qualified; the receiver's type may be typed bare.
  const subtypes = projectSubtypesOf(rubyConstantDeclarers(type.name, ctx)?.fq ?? type.name, ctx);
  if (subtypes.length === 0) return false;
  const below = new Set(subtypes);
  const separator = type.form === "class" ? "." : "#";
  return lookupRubySymbolsByShortName(ctx, member, { role: "callee" }).some((def) => {
    const owner = enclosingTypeOf(def.symbolId);
    return owner !== null && below.has(owner) && def.symbolId.endsWith(`${separator}${member}`);
  });
}

/**
 * Whether a member the framework answers is a MISS on a receiver of `type`: the
 * type's chain pins nothing under the member (the walk's answer is file-only or
 * none), and no project subtype declares it. The one authority for that
 * question — the typed-receiver walks ({@link pinnedOrFrameworkMiss}) and the
 * miss classifier (`isReceiverDefinitionExternal`) both ask it, so a call the
 * walk drops is the call the classifier reads as external, and no other.
 */
export function frameworkMemberMisses(
  type: NominalTypeRef,
  member: string,
  ctx: CallContext,
  mode: AmbiguousResolveMode,
): boolean {
  if (!frameworkAnswersMember(member, ctx)) return false;
  if (memberWalk(type, member, ctx, mode)?.targetSymbolId) return false;
  return !subtypeDeclares(type, member, ctx);
}

/**
 * The typed-receiver walk's answer, with its file-only fallback refused for a
 * member the framework answers (bd tea-rags-mcp-m99j1.2.1). The fallback says
 * "this type, a member no in-project ancestor declares" — right for a member a
 * gem mixin or a declaration in the file supplies, wrong for `save!`, `id`,
 * `nil?`: those the framework answers wherever they are called, unless a
 * subtype declares them ({@link subtypeDeclares}). On the monolith 39 of 43
 * file-only edges on caller-typed parameters were labelled wrong, the 4 right
 * ones members no vocabulary names. A refused answer is `null`, the typed miss
 * the strategy already owns; the miss classifier reads it as external.
 */
export function pinnedOrFrameworkMiss(
  type: NominalTypeRef,
  target: SymbolResolutionTarget | null,
  member: string,
  ctx: CallContext,
): SymbolResolutionTarget | null {
  if (target?.targetSymbolId) return target;
  if (!frameworkAnswersMember(member, ctx) || subtypeDeclares(type, member, ctx)) return target;
  return null;
}

export function createRubyTypeMemberLookup(mode: AmbiguousResolveMode): TypeMemberLookup {
  return createTypeMemberLookup((type, member, ctx) =>
    pinnedOrFrameworkMiss(type, memberWalk(type, member, ctx, mode), member, ctx),
  );
}
