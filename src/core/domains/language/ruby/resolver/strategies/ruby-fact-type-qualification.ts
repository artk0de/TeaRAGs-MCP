/**
 * A return fact's class name, read from the scope the fact was WRITTEN in (bd
 * tea-rags-mcp-7fn5f). A leaf, so every reader of a declared fact — the chain's
 * owner-qualified read, the bound-call bindings — states the rule once.
 */

import { identifierEntry } from "../../../../../contracts/identifier-record.js";
import type { CallContext } from "../../../../../contracts/types/codegraph.js";
import type { RubyTypeRef } from "../../../../../contracts/types/language.js";

/** Does the RUN declare this constant? The question `resolveConstant` asks first. */
export function isProjectDeclaredConstant(name: string, ctx: CallContext): boolean {
  return identifierEntry(ctx.classAncestors, name) !== undefined || ctx.symbolTable.lookup(name).length > 0;
}

/**
 * Ruby's own constant lookup for an UNQUALIFIED type name, run from the scope
 * the fact was written in: `<owner>::<name>` first, then each outer nesting
 * prefix. Only candidates the project DECLARES survive.
 *
 * The top level is deliberately absent: this runs only after the literal name —
 * which IS the top-level candidate — was shown to name nothing. A RELATIVE
 * qualified name (`Question::Condition` written inside `…::Question`, the cast of
 * `attribute :display_conditions`) is read the same way: its first segment is
 * looked up from each nesting prefix, so `TaxPreparation::OrganizerTemplate::
 * Question::Condition` is the class (bd tea-rags-mcp-kd3te — left relative, the
 * chain's constant lookup fell to the Zeitwerk convention and found
 * `Section::Condition` instead).
 */
function ownerScopedConstantCandidates(name: string, owner: string, ctx: CallContext): string[] {
  if (owner.length === 0) return [];
  const segments = owner.split("::");
  const candidates: string[] = [];
  for (let i = segments.length; i >= 1; i--) {
    const candidate = `${segments.slice(0, i).join("::")}::${name}`;
    if (isProjectDeclaredConstant(candidate, ctx)) candidates.push(candidate);
  }
  return candidates;
}

/**
 * Qualify an UNQUALIFIED return-fact type name against the scope the fact was
 * written in (bd tea-rags-mcp-7fn5f).
 *
 * `@return [Payment]` inside `GettingPaid::RefundHelper` names
 * `GettingPaid::Payment` in Ruby — the constant is resolved from the WRITING
 * scope, not from the top level. Every type source stores the annotation's text
 * verbatim, so the engine derives a receiver type naming a class the run
 * declares nowhere, and the call dies at `receiverSetDrop`.
 *
 * Two gates make this additive rather than a guess:
 *  - it runs ONLY when the literal name names nothing the project declares. A
 *    fact whose text IS a declared class keeps its literal reading, so no call
 *    that resolves today can change target;
 *  - EXACTLY ONE nesting prefix may survive. Two declared candidates is a
 *    question the annotation genuinely does not answer, and a wrong receiver
 *    type poisons every downstream hop — the literal (dead) reading stays.
 *
 * Measured on taxdome over the 296 recall-hole misses this channel types and
 * `typeOfReceiver` does not: 50 qualify uniquely, and re-asking the production
 * terminal with the qualified name yields 49 method-level edges and 1 file-only
 * edge. The other 246 name nothing under any prefix — a genuine floor.
 *
 * Nominal refs only: a container / union / nil ref names no single constant to
 * look up and passes through untouched.
 */
export function qualifyFactTypeName(
  ref: RubyTypeRef | undefined,
  owner: string,
  ctx: CallContext,
): RubyTypeRef | undefined {
  if (ref === undefined || (ref.form !== "class" && ref.form !== "instance")) return ref;
  if (isProjectDeclaredConstant(ref.name, ctx)) return ref;
  const candidates = ownerScopedConstantCandidates(ref.name, owner, ctx);
  return candidates.length === 1 ? { form: ref.form, name: candidates[0] } : ref;
}
