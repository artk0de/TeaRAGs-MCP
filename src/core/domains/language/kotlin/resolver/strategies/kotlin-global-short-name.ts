import { CONTINUE, resolved } from "../../../../../contracts/resolution.js";
import { pickSingleCandidate, type CallContext, type CallRef } from "../../../../../contracts/types/codegraph.js";
import type { SymbolResolutionOutcome, SymbolResolutionStrategy } from "../../../../../contracts/types/language.js";
import { lookupKotlinSymbolsByShortName } from "../kotlin-symbol-lookup.js";
import type { ResolverConfig } from "./shared.js";

/**
 * Unique short name of a BARE callee among the JVM sources. A call whose
 * receiver no pass typed continues: one project-wide `save` says nothing about
 * what `x` is in `x.save()` (bd tea-rags-mcp-hwwtw measured every such edge
 * fabricated in JavaScript). Not in `KotlinCallResolver`'s chain, which has no
 * project-wide tail.
 */
export class KotlinGlobalShortNameSymbolResolutionStrategy implements SymbolResolutionStrategy {
  readonly name = "globalShortName";
  constructor(private readonly cfg: ResolverConfig) {}

  attempt(call: CallRef, ctx: CallContext): SymbolResolutionOutcome {
    if (call.receiver !== null) return CONTINUE;
    const candidates = lookupKotlinSymbolsByShortName(ctx, call.member, { role: "callee" });
    const hit = pickSingleCandidate(candidates, this.cfg.mode);
    if (hit) return resolved({ targetRelPath: hit.relPath, targetSymbolId: hit.symbolId });
    return CONTINUE;
  }
}
