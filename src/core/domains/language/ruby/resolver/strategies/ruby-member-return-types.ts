/**
 * What calling a member on a typed receiver yields — the five-channel authority.
 *
 * {@link returnTypeOf} is the ONE place the channel precedence is written down:
 * declared structured fact, Rails association DSL, ancestor MRO, the flat
 * owner-less `functionReturnTypes` map, then ActiveRecord query vocabulary. The
 * order is load-bearing and each guard closes a named bug — do not reorder it,
 * and do not add a channel without measuring `resolveSuccessRate` /
 * `inProjectEdgeRecall` on a real corpus.
 *
 * The container vocabularies are re-exported here: {@link CONTAINER_ELEMENT_RETURNING_METHODS}
 * is the unwrap set {@link returnTypeOf} applies to a `container` receiver, and
 * {@link CONTAINER_BLOCK_ITERATION_METHODS} is its walk-time sibling for block
 * parameters. Both are defined in the `walker/shared/` leaf (so the walker reads
 * them without importing the resolver) and re-exported by `type-propagation.ts`,
 * which is the address every resolver consumer imports them from.
 *
 * Split out of `type-propagation.ts` (bd tea-rags-mcp-uetqq) with channel order,
 * guards and vocabulary byte-identical.
 */

import { identifierEntry } from "../../../../../contracts/identifier-record.js";
import type { CallContext } from "../../../../../contracts/types/codegraph.js";
import type { RubyTypeRef, TypeRef } from "../../../../../contracts/types/language.js";
import { MemberReturnTypeResolver, type NominalTypeRef } from "../../../kernel/index.js";
import { rubyNonNilArms, rubyTypeRefEquals } from "../../type-ref.js";
import { CONTAINER_ELEMENT_RETURNING_METHODS } from "../../walker/shared/index.js";
import {
  activeRecordQueryReturn,
  activeRecordRelationModel,
  createRubyTypeRefOverReceiver,
} from "./ruby-active-record-return-types.js";
import {
  declaredReturnType,
  flatReturnFactMayOverrideKnownReceiver,
  RUBY_DECLARED_RETURN_FACT_PORTS,
} from "./ruby-return-facts.js";

export { CONTAINER_BLOCK_ITERATION_METHODS, CONTAINER_ELEMENT_RETURNING_METHODS } from "../../walker/shared/index.js";

/**
 * Channels 1–4 of {@link returnTypeOf} as the kernel `MemberReturnTypeResolver`
 * walks them (bd tea-rags-mcp-m99j1.1.12): Ruby's declared-fact reads, with two
 * Ruby-only placements kept inside the ports rather than bent to the kernel's
 * order.
 *
 *  - The Rails association DSL sits in the OWNER read, after the owner's own
 *    fact and before any ancestor. `belongs_to :firm` declares `#firm` on the
 *    class that writes it, and the channel has only ever been asked for the
 *    receiver's own class — never through the MRO. INSTANCE receivers only:
 *    `belongs_to :firm` defines `#firm` on instances, never on the class
 *    object, so `SomeClass.firm` is a different method that must fall through
 *    to the scoped/flat return channels (j9xpf: without this guard a
 *    class-form receiver silently borrows an instance accessor's type and
 *    shadows the correct one).
 *  - The flat `functionReturnTypes` fallback — YARD @return map — is owner-less,
 *    so it answers only for a member the corpus does not multiply define
 *    (bd tea-rags-mcp-h4hxh).
 *
 * The ActiveRecord query vocabulary is NOT the kernel's framework hook: it runs
 * after the flat fact, which the kernel's order puts last, so it stays in
 * {@link returnTypeOf} after the kernel call.
 */
const RUBY_MEMBER_RETURN_TYPES = new MemberReturnTypeResolver({
  ...RUBY_DECLARED_RETURN_FACT_PORTS,
  declaredReturnType: rubyOwnerReturnType,
  ancestorReturnType: rubyAncestorReturnType,
  flatReturnType: (member, ctx) => {
    const flatName = identifierEntry(ctx.functionReturnTypes, member);
    return flatName !== undefined && flatReturnFactMayOverrideKnownReceiver(member, ctx)
      ? { form: "instance", name: flatName }
      : null;
  },
});

/** The owner read: the class's own fact, then — for an INSTANCE receiver — the Rails association DSL. */
function rubyOwnerReturnType(owner: NominalTypeRef, member: string, ctx: CallContext): TypeRef | null {
  const direct = RUBY_DECLARED_RETURN_FACT_PORTS.declaredReturnType(owner, member, ctx);
  if (direct !== null || owner.form !== "instance") return direct;
  const assocName = ctx.associationTypes?.[owner.name]?.[member];
  return assocName === undefined
    ? relationReaderReturnType(owner.name, member, ctx)
    : { form: "instance", name: assocName };
}

/** An ancestor's fact, then — on an INSTANCE receiver — the ancestor's relation single-record reader. */
function rubyAncestorReturnType(
  ancestor: string,
  owner: NominalTypeRef,
  member: string,
  ctx: CallContext,
): TypeRef | null {
  const declared = RUBY_DECLARED_RETURN_FACT_PORTS.ancestorReturnType(ancestor, owner, member, ctx);
  if (declared !== null || owner.form !== "instance") return declared;
  return relationReaderReturnType(ancestor, member, ctx);
}

/** Reader chains being typed right now — a wrapper reaching itself through its own hops answers nothing. */
const RELATION_READERS_IN_FLIGHT = new Set<string>();

/**
 * The record a relation single-record reader answers (bd tea-rags-mcp-m99j1.2.4):
 * `def pinned_post; posts.pinned.first; end` on an `owner` instance. The walker
 * recorded the chain's spelling; here every hop is typed from the owner through
 * {@link returnTypeOf}, each hop after the first must be called on one model's
 * relation, and the last must answer exactly that model's instance — a
 * `has_one`, an untyped reader or a hop leaving the relation answers nothing.
 */
function relationReaderReturnType(owner: string, member: string, ctx: CallContext): TypeRef | null {
  const key = `${owner}#${member}`;
  const chain = ctx.relationReaderChains?.[key];
  if (chain === undefined || RELATION_READERS_IN_FLIGHT.has(key)) return null;
  RELATION_READERS_IN_FLIGHT.add(key);
  try {
    let current: RubyTypeRef | undefined = { form: "instance", name: owner };
    let model: string | undefined;
    for (const [index, hop] of chain.entries()) {
      if (index > 0) {
        model = activeRecordRelationModel(current, ctx);
        if (model === undefined) return null;
      }
      current = returnTypeOf(current, hop, ctx);
      if (current === undefined) return null;
    }
    return current.form === "instance" && current.name === model ? current : null;
  } finally {
    RELATION_READERS_IN_FLIGHT.delete(key);
  }
}

/**
 * Channels 1–3 alone — what the project DECLARES for `member` on a receiver of
 * type `recv`: its own fact, the association DSL, an ancestor's fact. No flat
 * by-name fallback and no ActiveRecord vocabulary, so a `null` here means "no
 * declaration of this member on this type's chain", which {@link returnTypeOf}
 * cannot say. The reader of a chain that must know whether a hop is DECLARED
 * (bd tea-rags-mcp-6vpb3) asks this; every other reader asks {@link returnTypeOf}.
 */
const RUBY_DECLARED_ONLY_MEMBER_RETURN_TYPES = new MemberReturnTypeResolver({
  ...RUBY_DECLARED_RETURN_FACT_PORTS,
  declaredReturnType: rubyOwnerReturnType,
  ancestorReturnType: rubyAncestorReturnType,
});

export function declaredReturnTypeOf(recv: RubyTypeRef, member: string, ctx: CallContext): RubyTypeRef | null {
  if (recv.form !== "class" && recv.form !== "instance") return null;
  const declared = RUBY_DECLARED_ONLY_MEMBER_RETURN_TYPES.returnTypeOf(recv, member, ctx);
  return declared === null ? null : createRubyTypeRefOverReceiver(declared, recv.name, ctx);
}

/**
 * What a MODULE's includers declare for `member`, when every includer that
 * declares it declares the same type; `null` otherwise.
 */
export function includerAgreement(
  owner: string,
  form: NominalTypeRef["form"],
  member: string,
  ctx: CallContext,
): RubyTypeRef | null {
  const agreed = new Set<string>();
  let answered: RubyTypeRef | null = null;
  for (const includer of ctx.includedBy?.[owner] ?? []) {
    const value = declaredReturnTypeOf({ form, name: includer }, member, ctx);
    if (value === null) continue;
    agreed.add(JSON.stringify(value));
    answered = value;
  }
  return agreed.size === 1 ? answered : null;
}

/**
 * The ONE authority for "what type does calling `member` on a receiver of type
 * `recv` yield" (bd tea-rags-mcp-j9xpf — same single-authority discipline as
 * `ivarTypeName`). Every reader — the chain engine's hop walk and the
 * `returnTypeBinding` pass's scope-qualified lookup — MUST go through here, so
 * the channel precedence below is stated once and cannot drift between callers.
 *
 * Resolution order (first non-undefined wins):
 * 1. `ctx.structuredReturnTypes?.["${recv.name}#${member}"]` — precise structured ref.
 * 2. `ctx.associationTypes?.[recv.name]?.[member]` → `{form:"instance", name}` —
 *    Rails belongs_to / has_many / has_one DSL associations.
 * 3. Ancestor MRO: walk `ctx.classAncestors?.[recv.name]` for an inherited
 *    `structuredReturnTypes["${ancestor}#${member}"]`.
 * 4. `ctx.functionReturnTypes?.[member]` → `{form:"instance", name}` — flat
 *    fallback (YARD @return map, already populated today). Applied LAST so the
 *    more-precise paths win when available, and only for a member the corpus
 *    does not multiply define (see {@link flatReturnFactMayOverrideKnownReceiver}) — the
 *    map carries no owning class, so an ambiguous name makes it a guess about
 *    a receiver whose class is already known.
 * 5. ActiveRecord query interface (G1b) — consulted AFTER every declared fact
 *    (a declared type beats vocabulary), gated on the AR-model check.
 *
 * Container element-returning methods unwrap to the element type (Task 1.6).
 * A UNION receiver folds over its arms (bd tea-rags-mcp-27q0z, see below).
 */
export function returnTypeOf(recv: RubyTypeRef, member: string, ctx: CallContext): RubyTypeRef | undefined {
  // Container form: element-returning methods unwrap to the element type (Task 1.6).
  // Non-element methods (size, count, map, …) → undefined (Array/Enumerable = external).
  // An AR RELATION delegates every other member to its model's class (bd
  // tea-rags-mcp-89k7k.35.29): a scope declared there keeps the relation, a
  // class method answers its declared fact, a query method its vocabulary. No
  // flat by-name fallback — that map carries no owner, and the delegation
  // reaches class-level members only.
  if (recv.form === "container") {
    if (CONTAINER_ELEMENT_RETURNING_METHODS.has(member)) return recv.element;
    const model = activeRecordRelationModel(recv, ctx);
    if (model === undefined) return undefined;
    const declaredOnModel = declaredReturnType(model, member, ctx);
    if (declaredOnModel !== undefined) return createRubyTypeRefOverReceiver(declaredOnModel, model, ctx);
    return activeRecordQueryReturn(model, member, ctx);
  }

  // Union / nil receiver: the agreement fold (bd tea-rags-mcp-27q0z).
  if (recv.form === "union" || recv.form === "nil") return unionReturnType(recv, member, ctx);

  // Tuple receiver: read by position, never dispatched on — no member type.
  if (recv.form === "tuple") return undefined;

  // `x.class` is the class x is an instance of (bd tea-rags-mcp-2m83f.53).
  if (member === "class" && recv.form === "instance") return { form: "class", name: recv.name };

  // 1–4. Declared on the class, Rails association DSL, ancestor MRO, flat
  //      fallback — the kernel walk over Ruby's ports (bd tea-rags-mcp-m99j1.1.12).
  const declared = RUBY_MEMBER_RETURN_TYPES.returnTypeOf(recv, member, ctx);
  if (declared !== null) return createRubyTypeRefOverReceiver(declared, recv.name, ctx);

  // 5. ActiveRecord query-interface vocabulary — AR-model receivers only,
  //    consulted last so every declared fact above wins over it (G1b).
  return activeRecordQueryReturn(recv.name, member, ctx);
}

/**
 * What calling `member` on a UNION (or `nil`) receiver yields
 * (bd tea-rags-mcp-27q0z) — the resolution half of the nilable substrate, kept
 * beside {@link returnTypeOf} because it is that function's union case and
 * shares its channel precedence by construction (it RECURSES into it per arm).
 *
 * Two rules, and both of them are about not guessing:
 *
 *  - the `nil` arm is DROPPED. `nil.foo` reaches no in-project definition —
 *    Ruby raises — so a nilable receiver can only ever produce the edges its
 *    nominal arms produce. This is what lets a `Firm`-or-`nil` fact be stated
 *    honestly at the source and still thread like a plain `Firm` here.
 *  - the remaining arms must AGREE. Every arm answering the same type is the
 *    only case where the answer holds no matter which arm the value actually
 *    was; one silent arm or two different answers is a question this map cannot
 *    settle, and a wrong receiver type poisons every downstream hop. Same
 *    conservatism, same reason, as `selfMemberReturnType`'s disagreeing
 *    ancestors.
 *
 * A union of nothing but `nil` therefore answers `undefined`, exactly as a bare
 * `nil` receiver does.
 */
function unionReturnType(recv: RubyTypeRef, member: string, ctx: CallContext): RubyTypeRef | undefined {
  let agreed: RubyTypeRef | undefined;
  for (const arm of rubyNonNilArms(recv)) {
    const armReturn = returnTypeOf(arm, member, ctx);
    if (armReturn === undefined) return undefined; // a silent arm silences the fold
    if (agreed === undefined) agreed = armReturn;
    else if (!rubyTypeRefEquals(agreed, armReturn)) return undefined; // arms disagree
  }
  return agreed;
}
