/**
 * Bash implementation of the `CallResolver` contract. Relocated from
 * `domains/trajectory/codegraph/symbols/resolvers/bash/bash-resolver.ts` into
 * the native Bash language provider per the `domains/language` consolidation
 * (spec §3; bd tea-rags-mcp-cen6). Behaviour-preserving.
 *
 * `resolve` runs an ordered chain of single-purpose `SymbolResolutionStrategy`
 * passes (see `./strategies/`) via the shared `resolveViaChain` engine. Bash
 * has a single pass — `globalShortName` — because Bash functions are global
 * within the sourced file set: `source ./other.sh` and `. ./other.sh` produce
 * ImportRefs with the literal path, and internal function calls (no receiver)
 * resolve via global short-name lookup over the symbol table, narrowed by the
 * caller's source list on ambiguity.
 *
 * File edges are a separate question, answered by `BashImportFileMapper` from
 * the statement's path and never by the chain (bd tea-rags-mcp-d9z2r.3).
 */

import {
  DEFAULT_AMBIGUOUS_RESOLVE_MODE,
  type AmbiguousResolveMode,
  type CallContext,
  type CallRef,
  type CallResolver,
  type FileExtraction,
  type GraphEdges,
  type SymbolResolutionTarget,
} from "../../../../contracts/types/codegraph.js";
import type { SymbolResolutionStrategy } from "../../../../contracts/types/language.js";
import { resolveImportFileEdges, resolveViaChain } from "../../kernel/index.js";
import { BashImportFileMapper, BashProjectFiles } from "./bash-import-file-mapper.js";
import { lookupBashSymbolsByShortName } from "./bash-symbol-lookup.js";
import {
  BashGlobalShortNameSymbolResolutionStrategy,
  mapBashSourceToFile,
  type ResolverConfig,
} from "./strategies/index.js";

export { mapBashSourceToFile };

export class BashCallResolver implements CallResolver {
  readonly language = "bash";
  private readonly strategies: SymbolResolutionStrategy[];
  private readonly projectFiles = new BashProjectFiles();

  constructor(private readonly mode: AmbiguousResolveMode = DEFAULT_AMBIGUOUS_RESOLVE_MODE) {
    const cfg: ResolverConfig = { mode };
    this.strategies = [new BashGlobalShortNameSymbolResolutionStrategy(cfg)];
  }

  resolve(call: CallRef, ctx: CallContext): SymbolResolutionTarget | null {
    return resolveViaChain(this.strategies, call, ctx);
  }

  /** One edge per `source` / `.` statement whose path names a project file (bd tea-rags-mcp-d9z2r.3). */
  resolveFileEdges(extraction: FileExtraction, ctx: CallContext): GraphEdges["fileEdges"] {
    return resolveImportFileEdges(
      extraction,
      new BashImportFileMapper(extraction.sourcedScriptPaths, this.projectFiles),
      ctx,
    );
  }

  /**
   * Whether a Bash file declares the member — the miss classifier's denominator
   * question (bd tea-rags-mcp-329tb.1). The chain lands on Bash files only, so a
   * namesake a `.ts` / `.py` file declares is no edge this call can have; the
   * runner's unfiltered fallback charged it as a miss.
   */
  hasInProjectDefinition(call: CallRef, ctx: CallContext): boolean {
    return lookupBashSymbolsByShortName(ctx, call.member, { role: "callee" }).length > 0;
  }
}
