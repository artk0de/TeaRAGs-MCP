import type { DispatchCascadeOptions } from "../../../contracts/types/language.js";
import {
  ArityNarrower,
  BlockNarrower,
  CoreTypedReceiverNarrower,
  DuckVocabularyNarrower,
  KwargNarrower,
  LiteralReceiverNarrower,
  VisibilityNarrower,
  type DispatchCandidateNarrower,
} from "./dispatch-narrowing.js";

export type { DispatchCascadeOptions };

/**
 * The untyped-dispatch narrowing CASCADE, in the one order every language runs
 * it (relocated from `RubyDynamicDispatchResolver`'s private array, bd
 * tea-rags-mcp-w205u / E4.1). The narrowers themselves are neutral and stay in
 * `dispatch-narrowing.ts`; what is shared here is the ORDER and the
 * language-data injections.
 *
 * Language-specific narrowers run FIRST because they can empty the set outright
 * — a duck-vocabulary member has no meaningful in-project target at all, a
 * literal receiver's type is statically certain, and a core-typed receiver
 * answers only a reopened core class — and the signature narrowers, which only
 * ever drop PROVEN-incompatible candidates, run after. A language that supplies
 * none gets the signature half, which is exactly what Python needs.
 * `BlockNarrower` keeps every candidate when the walker records no
 * `acceptsBlock`; `VisibilityNarrower` keeps every candidate with no recorded
 * `visibility` and asks the injected `visibilityAccess` rule about the rest —
 * the MEANING of `private` is language data (bd tea-rags-mcp-jwjyr.1), so a
 * language whose walker records visibility injects its own rule.
 *
 * `CoreTypedReceiverNarrower` sits between the other two: a duck-vocabulary
 * member is dropped outright whatever its owner, while a core-typed receiver
 * keeps a core-class patch the literal narrower then pins to the exact class.
 */
export function buildDispatchCascade(opts: DispatchCascadeOptions = {}): DispatchCandidateNarrower[] {
  const cascade: DispatchCandidateNarrower[] = [];
  if (opts.duckVocabulary !== undefined) cascade.push(new DuckVocabularyNarrower(opts.duckVocabulary));
  if (opts.isReceiverCoreTyped !== undefined && opts.coreClasses !== undefined) {
    cascade.push(new CoreTypedReceiverNarrower(opts.isReceiverCoreTyped, opts.coreClasses));
  }
  if (opts.classifyLiteralReceiver !== undefined) {
    cascade.push(new LiteralReceiverNarrower(opts.classifyLiteralReceiver));
  }
  cascade.push(
    new ArityNarrower(),
    new KwargNarrower(),
    new VisibilityNarrower(opts.visibilityAccess),
    new BlockNarrower(),
  );
  return cascade;
}
