/**
 * Parameter types from statically resolved callers (bd tea-rags-mcp-2m83f.44) —
 * the language-agnostic half, beside Increment 1's fold (`call-arg-param-types.ts`): binding a call site's arguments to the callee's
 * parameters, folding the bindings of every caller into one answer per
 * parameter, and the round bound of the fixpoint that re-observes callers once
 * a parameter they forward has been typed.
 *
 * A language supplies the two halves that are its own: the TYPE of each
 * argument expression at the call site, and the callee's parameter SHAPE.
 */

import { createIdentifierRecord } from "../../../../contracts/identifier-record.js";
import { typeRefEquals } from "../../../../contracts/type-ref-equals.js";
import type { CallerArgObservation } from "../../../../contracts/types/codegraph.js";
import type { RubyTypeRef } from "../../../../contracts/types/language.js";

export type { CallerArgObservation };

/** Rounds of caller → parameter → forwarded-argument propagation, the first one included. */
export const CALLER_PARAM_MAX_ROUNDS = 3;

/** What the binder needs to know about the callee's parameter list. */
export interface CalleeParamShape {
  /** The leading run of plain required positional names. */
  readonly positional: readonly string[];
  /** Positional capacity; absent when unknown. */
  readonly maxPositional?: number;
  readonly hasRestPositional?: boolean;
  /** Declared keyword names (required ∪ optional); absent when unknown. */
  readonly keywords?: readonly string[];
  readonly hasKeywordRest?: boolean;
}

/**
 * The callee parameters one call site binds, each to its argument's type or to
 * `null` (an untyped caller for that parameter). `null` for the whole site when
 * its argument count does not fit the callee — the edge and the signature
 * disagree, so the site is no evidence at all.
 *
 * Refusals: a positional splat binds no positional parameter (its width is
 * unknown); a `**opts` binds no keyword parameter; a keyword the callee does not
 * declare, or a callee whose keywords are unknown, binds nothing. A declared
 * keyword the site does not pass takes its default — an untyped caller for it.
 */
export function bindCallArgsToParams(
  site: CallerArgObservation,
  shape: CalleeParamShape,
): Map<string, RubyTypeRef | null> | null {
  const { argCount } = site;
  if (
    argCount !== undefined &&
    shape.maxPositional !== undefined &&
    shape.hasRestPositional !== true &&
    argCount > shape.maxPositional
  ) {
    return null;
  }
  const bound = new Map<string, RubyTypeRef | null>();
  if (argCount !== undefined) {
    for (let i = 0; i < shape.positional.length && i < argCount; i++) {
      bound.set(shape.positional[i], site.positional[i] ?? null);
    }
  }
  if (site.hasKwargSplat !== true && shape.keywords !== undefined) {
    for (const name of shape.keywords) {
      if (bound.has(name)) continue;
      const passed = site.keyword !== undefined && Object.hasOwn(site.keyword, name);
      bound.set(name, passed ? (site.keyword?.[name] ?? null) : null);
    }
  }
  return bound;
}

/** Everything the callers said about one parameter. */
export interface CallerParamEvidence {
  /** The type the callers agree on when the agreement rule admits it: one type, or the union of several. */
  readonly agreed?: RubyTypeRef;
  /** Distinct types the typed callers passed, in first-seen order. */
  readonly types: readonly RubyTypeRef[];
  readonly typedCallers: number;
  readonly untypedCallers: number;
}

/** A ref that names only `Object` / `BasicObject`: every value is one, so it types nothing. */
function isObjectOnly(ref: RubyTypeRef): boolean {
  return (ref.form === "instance" || ref.form === "class") && (ref.name === "Object" || ref.name === "BasicObject");
}

/** One parameter's running tally inside {@link foldCallerParamTypes}. */
interface ParamTally {
  types: RubyTypeRef[];
  typed: number;
  untyped: number;
}

/** `callee symbolId → parameter name → evidence`. */
export type CallerParamTypes = Readonly<Record<string, Readonly<Record<string, CallerParamEvidence>>>>;

/**
 * The type a parameter takes from its callers, or `undefined` for none.
 *
 * Every type has to be a class or an instance. One type is admitted while the
 * untyped callers do not outnumber the typed ones; several are admitted as their
 * UNION only when NO caller is untyped (bd tea-rags-mcp-m99j1.2.1) — an untyped
 * caller may pass a class outside the set, so beside one there is no union to
 * type, never a partial one. The union dispatches as a cone over its arms.
 * Ruby may remove votes covered by another observed vote when callers remain
 * untyped; one remaining vote follows the same untyped-caller bound (58rsl).
 */
function agreedTypeOf(
  tally: ParamTally,
  covers?: (type: RubyTypeRef, member: RubyTypeRef) => boolean,
): RubyTypeRef | undefined {
  const [first] = tally.types;
  if (first === undefined || tally.types.some((type) => type.form !== "instance" && type.form !== "class")) {
    return undefined;
  }
  // Complete evidence retains every arm, including a covered subclass/includer.
  if (tally.types.length > 1 && tally.untyped === 0) return { form: "union", members: [...tally.types] };
  // Incomplete evidence follows the existing single-vote rule after dropping
  // redundant votes. Keep raw types/counts; a cycle keeps its first equivalent arm.
  const members =
    covers === undefined
      ? tally.types
      : tally.types.filter(
          (member, index) =>
            !tally.types.some(
              (type, other) => other !== index && covers(type, member) && (!covers(member, type) || other < index),
            ),
        );
  return members.length === 1 && tally.untyped <= tally.typed ? members[0] : undefined;
}

/**
 * Fold the bindings of every caller into evidence per parameter, and decide
 * which parameters are typed.
 *
 * A parameter is typed only when (a) at least one caller is typed, (b) every
 * type the typed callers pass is of instance or class form, and (c) the callers
 * agree: on ONE type, with the untyped callers not outnumbering the typed ones,
 * or — with no untyped caller at all — on a UNION of several (bd
 * tea-rags-mcp-m99j1.2.1). Anything else types nothing — no common-ancestor join
 * here; the evidence keeps every type so a consumer that can intersect member
 * sets (the receiver constraint set) reads them. The untyped-caller bounds are
 * the precision guard: one typed caller among many untyped ones is a sample, not
 * a contract, and an untyped caller may pass anything.
 * Optional nominal coverage removes only redundant observed votes beside an
 * untyped caller, never synthesizes an ancestor and never reduces a complete union.
 *
 * An argument a caller holds as a UNION — a forwarded parameter this same rule
 * typed — is evidence for each of its arms: the callee receives either, and the
 * forwarding caller counts once (bd tea-rags-mcp-1rxqg: read as one opaque type
 * it typed nothing, and `form.client_id` lost its real `IndexForm` target). An
 * arm that is neither a class nor an instance stays an arm, so such a union
 * still types nothing under (b).
 */
export function foldCallerParamTypes(
  bindings: Iterable<{ readonly target: string; readonly params: ReadonlyMap<string, RubyTypeRef | null> }>,
  covers?: (target: string, type: RubyTypeRef, member: RubyTypeRef) => boolean,
): CallerParamTypes {
  const acc = new Map<string, Map<string, ParamTally>>();
  for (const { target, params } of bindings) {
    let byParam = acc.get(target);
    if (byParam === undefined) acc.set(target, (byParam = new Map<string, ParamTally>()));
    for (const [name, type] of params) {
      let entry = byParam.get(name);
      if (entry === undefined) byParam.set(name, (entry = { types: [], typed: 0, untyped: 0 }));
      if (type === null) {
        entry.untyped += 1;
        continue;
      }
      // `Object` and `BasicObject` say nothing — every argument is one — so an arm spelled
      // that way is dropped, and a caller left with no arm is an untyped caller (bd
      // tea-rags-mcp-m99j1.2.1: a parameter agreed on `Object` typed its receiver, and
      // `result.all_types` reached a file-only edge into the project's reopen of Object).
      const arms = (type.form === "union" ? type.members : [type]).filter((arm) => !isObjectOnly(arm));
      if (arms.length === 0) {
        entry.untyped += 1;
        continue;
      }
      entry.typed += 1;
      // A forwarded union is evidence for each of its arms, from this one caller.
      for (const arm of arms) {
        if (!entry.types.some((seen) => typeRefEquals(seen, arm))) entry.types.push(arm);
      }
    }
  }
  const out: Record<string, Record<string, CallerParamEvidence>> = createIdentifierRecord();
  for (const [target, byParam] of acc) {
    const params: Record<string, CallerParamEvidence> = createIdentifierRecord();
    for (const [name, tally] of byParam) {
      const agreed = agreedTypeOf(
        tally,
        covers === undefined ? undefined : (type, member) => covers(target, type, member),
      );
      params[name] = {
        ...(agreed !== undefined ? { agreed } : {}),
        types: tally.types,
        typedCallers: tally.typed,
        untypedCallers: tally.untyped,
      };
    }
    out[target] = params;
  }
  return out;
}

/** `callee → parameter → type` for the parameters {@link foldCallerParamTypes} typed. */
export function agreedCallerParamTypes(evidence: CallerParamTypes): Record<string, Record<string, RubyTypeRef>> {
  const out: Record<string, Record<string, RubyTypeRef>> = createIdentifierRecord();
  for (const [target, params] of Object.entries(evidence)) {
    for (const [name, { agreed }] of Object.entries(params)) {
      if (agreed !== undefined) (out[target] ??= createIdentifierRecord())[name] = agreed;
    }
  }
  return out;
}

/** Callees whose typed parameters differ between two agreed maps — the ones a next round must re-observe from. */
export function changedCallerParamTargets(
  before: Readonly<Record<string, Readonly<Record<string, RubyTypeRef>>>>,
  after: Readonly<Record<string, Readonly<Record<string, RubyTypeRef>>>>,
): string[] {
  const changed: string[] = [];
  for (const target of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[target] ?? {};
    const b = after[target] ?? {};
    const names = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const name of names) {
      const x = a[name];
      const y = b[name];
      if (x === undefined || y === undefined ? x !== y : !typeRefEquals(x, y)) {
        changed.push(target);
        break;
      }
    }
  }
  return changed.sort();
}
