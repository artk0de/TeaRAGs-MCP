import type {
  CallContext,
  CallRef,
  DispatchEdge,
  DispatchFanoutOutcome,
  SymbolDefinition,
} from "../../../contracts/types/codegraph.js";
import type { NarrowedFanoutOptions, VisibilityAccessPolicy } from "../../../contracts/types/language.js";
import { dispatchFanoutPolicyFor } from "./fanout-policy.js";

export type { NarrowedFanoutOptions, VisibilityAccessPolicy };

/** A candidate filter in the untyped-dispatch narrowing cascade (bd xlnub).
 *  Drops a candidate ONLY on PROVEN incompatibility; missing evidence ⇒ keep. */
export interface DispatchCandidateNarrower {
  narrow: (call: CallRef, candidates: SymbolDefinition[], ctx: CallContext) => SymbolDefinition[];
}

/** Keep `c` iff its positional arity can accept `call.argCount`. */
export class ArityNarrower implements DispatchCandidateNarrower {
  narrow(call: CallRef, candidates: SymbolDefinition[]): SymbolDefinition[] {
    const n = call.argCount;
    if (n === undefined) return candidates;
    return candidates.filter((c) => {
      const a = c.arity;
      if (!a) return true;
      if (n < a.minRequired) return false;
      if (!a.hasSplat && n > a.maxPositional) return false;
      return true;
    });
  }
}

/** Drop a candidate whose REQUIRED kwarg the call omits — a runtime
 *  `ArgumentError: missing keyword`. A call `**`-splat (unknown runtime keys)
 *  or no captured kwargKeys ⇒ keep (missing evidence). Candidates with no
 *  recorded `kwargs` are kept. `kwargs.hasSplat` is reserved for the deferred
 *  extra-unknown-key direction. */
export class KwargNarrower implements DispatchCandidateNarrower {
  narrow(call: CallRef, candidates: SymbolDefinition[]): SymbolDefinition[] {
    const keys = call.kwargKeys;
    if (keys === undefined || call.hasKwargSplat) return candidates;
    const have = new Set(keys);
    return candidates.filter((c) => {
      const kw = c.kwargs;
      if (!kw) return true;
      // (1) omitted-required — every required kwarg must be supplied.
      if (!kw.required.every((k) => have.has(k))) return false;
      // (2) extra-unknown — every passed key must be declared, UNLESS the def
      // has a `**` splat (accepts arbitrary keys) or `optional` was not captured
      // (full declared set unknown → conservative keep).
      if (kw.hasSplat || kw.optional === undefined) return true;
      const declared = new Set([...kw.required, ...kw.optional]);
      return keys.every((k) => declared.has(k));
    });
  }
}

/**
 * The EXPLICIT-RECEIVER access rule: an explicit-receiver call can never reach a
 * `private` method, whoever makes it. Ruby's semantics — `other.priv` raises
 * `NoMethodError` even inside the declaring class — and the narrower's default,
 * because Ruby is the language the cascade was relocated from (bd w205u).
 */
export const EXPLICIT_RECEIVER_VISIBILITY_ACCESS: VisibilityAccessPolicy = {
  canReach: (_call, candidate) => candidate.visibility !== "private",
};

/**
 * The ENCLOSING-CLASS access rule (bd tea-rags-mcp-jwjyr.1): a `private`
 * candidate is reachable only from a call site lexically inside a class of the
 * candidate's declaring-class NAME — TypeScript/Java class privacy, and Python
 * name mangling (`obj.__x` inside `class A` compiles to `obj._A__x`, which
 * reaches `A.__x` in any file). `protected` / `public` are always reachable.
 *
 * Deliberately wider than each language's exact rule so it never drops a legal
 * edge: ANY enclosing scope segment of that name counts (Java nested classes
 * read the outer class's privates; Python mangles by the innermost class, which
 * a same-named outer segment over-approximates), and the file is not compared.
 * Missing evidence keeps: no caller scope on the context, or a candidate with no
 * declaring class. The caller's own `callerSymbolId` is consulted too, because a
 * class-BODY chunk's `callerScope` omits the class it is the body of.
 */
export class EnclosingClassPrivateAccess implements VisibilityAccessPolicy {
  canReach(_call: CallRef, candidate: SymbolDefinition, ctx: CallContext): boolean {
    if (candidate.visibility !== "private") return true;
    const declaringClass = candidate.scope.at(-1);
    if (declaringClass === undefined) return true;
    const callerScope = ctx.callerScope as string[] | undefined;
    if (callerScope === undefined) return true;
    if (callerScope.includes(declaringClass)) return true;
    return ctx.callerSymbolId?.split(/[#.:]+/).includes(declaringClass) ?? false;
  }
}

/**
 * Drop a candidate whose declared `visibility` the call site cannot reach. What
 * "reach" means is language data, injected as a {@link VisibilityAccessPolicy};
 * a candidate that records no visibility is kept without asking.
 */
export class VisibilityNarrower implements DispatchCandidateNarrower {
  constructor(private readonly access: VisibilityAccessPolicy = EXPLICIT_RECEIVER_VISIBILITY_ACCESS) {}
  narrow(call: CallRef, candidates: SymbolDefinition[], ctx: CallContext): SymbolDefinition[] {
    return candidates.filter((c) => c.visibility === undefined || this.access.canReach(call, c, ctx));
  }
}

/** Block presence is legal-but-unused in Ruby (an unused block is silently
 *  ignored), so it DISCRIMINATES rather than proving incompatibility: when a
 *  call passes a block, prefer definers that yield/take a block — UNLESS none
 *  do, in which case keep all (the block is defensive, or yield-detection
 *  missed it). Never empties the set. `acceptsBlock === undefined` (not
 *  captured) is treated as a possible yielder → kept. */
export class BlockNarrower implements DispatchCandidateNarrower {
  narrow(call: CallRef, candidates: SymbolDefinition[]): SymbolDefinition[] {
    if (!call.passesBlock) return candidates;
    const yielders = candidates.filter((c) => c.acceptsBlock !== false);
    return yielders.length > 0 ? yielders : candidates;
  }
}

/**
 * `candidate` is defined in a reopen of core class `coreClass`: its WHOLE scope
 * is that one name. A project class that merely spells a core class inside a
 * namespace (`Project::Hash#keys`) is a different class, and answering a
 * `Hash` receiver with it is the same wrong-type edge the narrowers exist to
 * drop (bd tea-rags-mcp-nkar2) — so the last scope segment alone is no proof.
 */
const reopensCoreClass = (candidate: SymbolDefinition, coreClass: string): boolean =>
  candidate.scope.length === 1 && candidate.scope[0] === coreClass;

/** A literal receiver (`"s".m`, `[].m`) has a statically-certain core type T.
 *  Keep only candidates that reopen T in-project (enclosing class === T); none
 *  ⇒ empty the fan-out (every match is a coincidental same-name method on an
 *  unrelated class → wrong for a core-typed receiver). `classify` returns the
 *  core type name or null (non-literal / unknown ⇒ keep all). The literal→type
 *  map is language-specific and injected; the scope comparison is neutral. */
export class LiteralReceiverNarrower implements DispatchCandidateNarrower {
  constructor(private readonly classify: (receiver: string | null) => string | null) {}
  narrow(call: CallRef, candidates: SymbolDefinition[]): SymbolDefinition[] {
    const t = this.classify(call.receiver);
    if (t === null) return candidates;
    return candidates.filter((c) => reopensCoreClass(c, t));
  }
}

/**
 * A receiver with the language's evidence of being a value of a CORE class —
 *  one the project does not declare but may reopen (bd tea-rags-mcp-m99j1.2.3)
 *  — keeps only the candidates that reopen a core class. The literal narrower
 *  above already covers the receiver whose class a literal names; this is the
 *  case that names only the KIND: the callee is the language's own member
 *  (`x.keys` is the Hash method whatever `x` holds) or the receiver chain ends
 *  in a member the framework supplies (`record.errors.add`). A same-named def on
 *  an ordinary project class is then a namesake, and a name-matched edge to it
 *  counts a wrong target as resolved at full confidence. A def on a reopened
 *  core class (`String#blank?`) does answer on such a receiver, so it survives.
 *  Both the evidence and the class set are language data, injected; absent
 *  evidence ⇒ keep all. A reopen is top-level, as in the literal narrower.
 */
export class CoreTypedReceiverNarrower implements DispatchCandidateNarrower {
  constructor(
    private readonly evidenced: (call: CallRef, ctx: CallContext) => boolean,
    private readonly coreClasses: ReadonlySet<string>,
  ) {}
  narrow(call: CallRef, candidates: SymbolDefinition[], ctx: CallContext): SymbolDefinition[] {
    if (!this.evidenced(call, ctx)) return candidates;
    return candidates.filter((c) => c.scope.length === 1 && this.coreClasses.has(c.scope[0]));
  }
}

/** Members in the language duck/runtime vocabulary are never short-name
 *  resolvable to a meaningful in-project target → empty the whole fan-out. */
export class DuckVocabularyNarrower implements DispatchCandidateNarrower {
  constructor(private readonly vocab: ReadonlySet<string>) {}
  narrow(call: CallRef, candidates: SymbolDefinition[]): SymbolDefinition[] {
    return this.vocab.has(call.member) ? [] : candidates;
  }
}

const edgeFor = (c: SymbolDefinition, confidence: number, edgeKind: DispatchEdge["edgeKind"]): DispatchEdge => ({
  sourceSymbolId: null,
  targetRelPath: c.relPath,
  targetSymbolId: c.symbolId,
  edgeKind,
  confidence,
});

/** Run the cascade, then the consumer-split terminal: 1 survivor → one edge
 *  confidence 1.0; m>1 → m edges confidence discount/m; 0 → empty edges.
 *  Survivors above the corpus-adaptive DispatchFanoutPolicy cap → `ambiguous`
 *  outcome, NO edges (bd tea-rags-mcp-f2jsb: unbounded fan-out on ubiquitous
 *  members — `#firm` in 240 multi-tenant models — flooded taxdome with 1.5M
 *  noise edges and made codegraph enrichment non-terminating). */
export function resolveNarrowedFanout(
  call: CallRef,
  candidates: SymbolDefinition[],
  ctx: CallContext,
  narrowers: DispatchCandidateNarrower[],
  discount: number,
  opts: NarrowedFanoutOptions = {},
): DispatchFanoutOutcome {
  const edgeKind = opts.edgeKind ?? "dynamic";
  let survivors = candidates;
  for (const narrower of narrowers) {
    survivors = narrower.narrow(call, survivors, ctx);
    if (survivors.length === 0) return { kind: "edges", edges: [] };
  }
  if (survivors.length === 1) return { kind: "edges", edges: [edgeFor(survivors[0], 1.0, edgeKind)] };
  // The policy cap is the ceiling; a language may only ask for a TIGHTER one.
  const policyCap = dispatchFanoutPolicyFor(ctx.symbolTable, {
    runScope: ctx.runScope,
    population: opts.population,
  }).cap;
  const cap = opts.cap === undefined ? policyCap : Math.min(opts.cap, policyCap);
  if (survivors.length > cap) {
    return { kind: "ambiguous", member: call.member, candidateCount: survivors.length };
  }
  const confidence = discount / survivors.length;
  return { kind: "edges", edges: survivors.map((c) => edgeFor(c, confidence, edgeKind)) };
}
