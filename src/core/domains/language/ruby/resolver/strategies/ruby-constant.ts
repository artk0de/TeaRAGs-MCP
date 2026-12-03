import { identifierEntry } from "../../../../../contracts/identifier-record.js";
import { CONTINUE, deferred, resolved } from "../../../../../contracts/resolution.js";
import {
  pickSingleCandidate,
  type CallContext,
  type CallRef,
  type SymbolLookupRole,
  type SymbolResolutionTarget,
} from "../../../../../contracts/types/codegraph.js";
import type { SymbolResolutionOutcome, SymbolResolutionStrategy } from "../../../../../contracts/types/language.js";
import {
  lookupRubySymbolsByShortName,
  resolveConstant,
  resolveRubyInitializer,
  resolveTypeStaticMethod,
  rubyNearestScopedTypeName,
  type ResolverConfig,
} from "./shared.js";
import { isAttributeWriter, rubyMemberLookupRole } from "./short-name-lookup.js";

/**
 * Zeitwerk-style: receiver is a (possibly nested) constant chain. The walker's
 * `imports[]` already contains `zeitwerk:User`-shaped entries; we re-derive from
 * the receiver here so call sites without a matching ImportRef (e.g. `User`
 * referenced once and used by multiple calls) still resolve. When the constant
 * itself doesn't own the method, walk its `classAncestors` chain — this is the
 * class-method form of the same inheritance fix used by the local-type pass.
 *
 * Continues (NOT drops) when the receiver doesn't look like a constant or the
 * constant can't be resolved to a file — later passes (explicit require,
 * AR-relation guard, receiver-set drop, bare-call fallback) still apply. Once a
 * constant file IS found, an unpinnable member yields a file-only edge that is
 * DEFERRED rather than committed (bd tea-rags-mcp-xipzw): `chainType` and
 * `conventionReceiver` sit further down the chain and may still pin the member,
 * and `receiverSetDrop` — the catch-all at position 13 — emits the park rather
 * than clearing it, so the module edge survives either way.
 *
 * `C.new` with no singleton `new` lands on the `initialize` C's ancestry finds,
 * the same constructor rule as `self.class.new`; no `initialize` keeps the
 * deferred file-only edge.
 */
export class RubyConstantSymbolResolutionStrategy implements SymbolResolutionStrategy {
  readonly name = "constant";
  constructor(private readonly cfg: ResolverConfig) {}

  attempt(call: CallRef, ctx: CallContext): SymbolResolutionOutcome {
    if (!call.receiver || !looksLikeConstant(call.receiver)) return CONTINUE;
    if (isAttributeWriter(call)) {
      // A file may declare the receiver, its wrapper and several unrelated setters.
      const owner = rubyNearestScopedTypeName(call.receiver, ctx) ?? call.receiver;
      const target = resolveTypeStaticMethod(owner, call.member, ctx, this.cfg.mode);
      if (!target) return CONTINUE;
      return target.targetSymbolId === null ? deferred(target) : resolved(target);
    }
    const targetFile = resolveConstant(call.receiver, ctx);
    if (!targetFile) return CONTINUE;
    // Class.method call → prefer the `.`-form (class/static method)
    // over the `#`-form (instance method). A class can declare both
    // `def self.authorize!` and `def authorize!` — only the former
    // is reachable via `Klass.authorize!(...)`.
    const role = rubyMemberLookupRole(call);
    const candidates = lookupRubySymbolsByShortName(ctx, call.member, { role }).filter(
      (def) => def.relPath === targetFile && symbolIdIsClassMethod(def.symbolId, call.member),
    );
    const target = pickSingleCandidate(candidates, this.cfg.mode);
    if (target) return resolved({ targetRelPath: target.relPath, targetSymbolId: target.symbolId });
    const inherited = this.walkAncestorsForConstantCall(
      call.receiver,
      call.member,
      role,
      ctx,
      new Set([call.receiver]),
    );
    if (inherited) return resolved(inherited);
    const initializer = call.member === "new" ? resolveRubyInitializer(call.receiver, ctx, this.cfg.mode) : null;
    if (initializer) return resolved(initializer);
    return deferred({ targetRelPath: targetFile, targetSymbolId: null });
  }

  /**
   * Walk class ancestors for a Zeitwerk-style class-method call
   * (`Klass.method`). Mirrors the local-type inheritance walk but for the
   * Class.method dispatch surface — when ProductPolicy doesn't define
   * `authorize!` but inherits it from AbstractPolicy, the
   * ProductPolicy.authorize! call should land on AbstractPolicy.authorize!.
   * `visited` defends against ancestor cycles.
   */
  private walkAncestorsForConstantCall(
    receiver: string,
    member: string,
    role: SymbolLookupRole,
    ctx: CallContext,
    visited: Set<string>,
  ): SymbolResolutionTarget | null {
    const ancestors = identifierEntry(ctx.classAncestors, receiver);
    if (!ancestors) return null;
    for (const ancestor of ancestors) {
      if (visited.has(ancestor)) continue;
      visited.add(ancestor);
      const ancestorFile = resolveConstant(ancestor, ctx);
      if (!ancestorFile) continue;
      // Same Class.method preference as the outer Zeitwerk branch:
      // only consider class-form symbols (`Ancestor.method`), not
      // instance-form (`Ancestor#method`).
      const candidates = lookupRubySymbolsByShortName(ctx, member, { role }).filter(
        (def) => def.relPath === ancestorFile && symbolIdIsClassMethod(def.symbolId, member),
      );
      const target = pickSingleCandidate(candidates, this.cfg.mode);
      if (target) return { targetRelPath: target.relPath, targetSymbolId: target.symbolId };
      // Method not on this ancestor either — recurse one level deeper.
      const deeper = this.walkAncestorsForConstantCall(ancestor, member, role, ctx, visited);
      if (deeper && deeper.targetSymbolId !== null) return deeper;
    }
    return null;
  }
}

function looksLikeConstant(text: string): boolean {
  // Ruby constants begin with an uppercase letter. Scope_resolution
  // segments are joined by `::`. Both forms accepted.
  return /^[A-Z][A-Za-z0-9_]*(?:::[A-Z][A-Za-z0-9_]*)*$/.test(text);
}

/**
 * True when a symbolId is a class-form method (uses `.` as the
 * class↔method separator) rather than an instance-form (`#`). Used by
 * the Zeitwerk constant-receiver resolution path to prefer
 * `Klass.method` over `Klass#method` when both exist with the same
 * short name. Top-level functions (no `.` or `#` between class and
 * method) also match — they're callable as `name()` without a class
 * prefix, but `Module.function()` style top-level helpers fit the
 * `Class.method` shape and should resolve. The match is anchored on
 * the final segment `.<member>` to avoid colliding with namespace
 * separators like `Acme::Auth::Login.call`.
 */
function symbolIdIsClassMethod(symbolId: string, member: string): boolean {
  // Top-level function — no separator at all, symbolId === member.
  if (symbolId === member) return true;
  // Class.method or Acme::Klass.method — last `.` connects class to member.
  return symbolId.endsWith(`.${member}`);
}
