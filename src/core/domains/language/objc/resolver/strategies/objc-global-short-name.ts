import { CONTINUE, resolved } from "../../../../../contracts/resolution.js";
import { pickSingleCandidate, type CallContext, type CallRef } from "../../../../../contracts/types/codegraph.js";
import type { SymbolResolutionOutcome, SymbolResolutionStrategy } from "../../../../../contracts/types/language.js";
import { lookupObjcSymbolsByShortName } from "../objc-symbol-lookup.js";
import type { ResolverConfig } from "./shared.js";

/**
 * Unique short name of a BARE callee — a C function call — among the
 * Objective-C sources. A message send continues: its selector is shared by
 * every class, so one project-wide `save` says nothing about what `x` is in
 * `[x save]` (bd tea-rags-mcp-hwwtw measured every such edge fabricated in
 * JavaScript). Not in `ObjcCallResolver`'s chain, which has no project-wide tail.
 */
export class ObjcGlobalShortNameSymbolResolutionStrategy implements SymbolResolutionStrategy {
  readonly name = "globalShortName";
  constructor(private readonly cfg: ResolverConfig) {}

  attempt(call: CallRef, ctx: CallContext): SymbolResolutionOutcome {
    if (call.receiver !== null) return CONTINUE;
    const candidates = lookupObjcSymbolsByShortName(ctx, call.member, { role: "callee" });
    const hit = pickSingleCandidate(candidates, this.cfg.mode);
    if (hit) return resolved({ targetRelPath: hit.relPath, targetSymbolId: hit.symbolId });
    return CONTINUE;
  }
}
