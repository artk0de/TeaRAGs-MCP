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
import { createTypeMemberLookup, type TypeMemberLookup } from "../../../kernel/index.js";
import { isExternalQualifiedMember, RAILS_UNTYPED_RECEIVER_MEMBERS, RUBY_CORE_MEMBERS } from "../../dsl/index.js";
import { railsVocabularyActive } from "./rails-vocabulary-gate.js";
import { RUBY_DUCK_VOCAB } from "./ruby-duck-vocabulary.js";
import { resolveTypeInstanceMethod, resolveTypeStaticMethod } from "./shared.js";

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

/**
 * The typed-receiver walk's answer, with its file-only fallback refused for a
 * member the framework answers (bd tea-rags-mcp-m99j1.2.1). The fallback says
 * "this type, a member no in-project ancestor declares" — right for a member a
 * gem mixin or a declaration in the file supplies, wrong for `save!`, `id`,
 * `nil?`: those the framework answers wherever they are called. On the monolith
 * 39 of 43 file-only edges on caller-typed parameters were labelled wrong, the
 * 4 right ones members no vocabulary names. A refused answer is `null`, the
 * typed miss the strategy already owns; the miss classifier reads it as
 * external (`RubyExternalVocabulary#isReceiverDefinitionExternal`).
 */
export function pinnedOrFrameworkMiss(
  target: SymbolResolutionTarget | null,
  member: string,
  ctx: CallContext,
): SymbolResolutionTarget | null {
  if (target !== null && target.targetSymbolId === null && frameworkAnswersMember(member, ctx)) return null;
  return target;
}

export function createRubyTypeMemberLookup(mode: AmbiguousResolveMode): TypeMemberLookup {
  return createTypeMemberLookup((type, member, ctx) =>
    pinnedOrFrameworkMiss(
      type.form === "class"
        ? resolveTypeStaticMethod(type.name, member, ctx, mode)
        : resolveTypeInstanceMethod(type.name, member, ctx, mode),
      member,
      ctx,
    ),
  );
}
