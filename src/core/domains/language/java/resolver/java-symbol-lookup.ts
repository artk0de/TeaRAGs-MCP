/**
 * The Java resolver's ONLY way into the symbol table
 * (`.claude/rules/resolver-architecture.md` §2, bd tea-rags-mcp-329tb).
 *
 * The table is one polyglot index with no `language` field, so an unfiltered
 * lookup binds a Java call to a TypeScript or Python namesake, and a
 * cardinality gate reads that namesake as ambiguity. Kotlin definitions stay:
 * the filter is the JVM family (`isJvmSourcePath`), not the extension `.java`.
 */

import type { CallContext, SymbolDefinition } from "../../../../contracts/types/codegraph.js";
import { isJvmSourcePath, symbolLookupOptionsFor, type CallRoleSymbolLookupOptions } from "../../kernel/index.js";
import { capability } from "../capability.js";

/** Which symbol kinds each part of a Java call can name; no role is a type lookup. */
const JAVA_SYMBOL_KIND_ROLES = capability.codegraph.symbolKindRoles;

/** Exact-id lookup (`Client`, `Client#fetch`, `Client.of`) over JVM definitions only. */
export function lookupJavaSymbols(
  ctx: CallContext,
  symbolId: string,
  options?: Pick<CallRoleSymbolLookupOptions, "role">,
): SymbolDefinition[] {
  return ctx.symbolTable
    .lookup(symbolId, symbolLookupOptionsFor(JAVA_SYMBOL_KIND_ROLES, options))
    .filter((def) => isJvmSourcePath(def.relPath));
}

/** Short-name lookup over JVM definitions only. */
export function lookupJavaSymbolsByShortName(
  ctx: CallContext,
  name: string,
  options?: CallRoleSymbolLookupOptions,
): SymbolDefinition[] {
  return ctx.symbolTable
    .lookupByShortName(name, symbolLookupOptionsFor(JAVA_SYMBOL_KIND_ROLES, options))
    .filter((def) => isJvmSourcePath(def.relPath));
}
