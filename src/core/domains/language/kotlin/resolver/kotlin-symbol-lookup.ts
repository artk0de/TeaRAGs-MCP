/**
 * The Kotlin resolver's ONLY way into the symbol table
 * (`.claude/rules/resolver-architecture.md` §2, bd tea-rags-mcp-329tb).
 *
 * The table is one polyglot index with no `language` field, so an unfiltered
 * lookup binds a Kotlin call to a TypeScript or Swift namesake, and a
 * cardinality gate reads that namesake as ambiguity. Java definitions stay:
 * the filter is the JVM family (`isJvmSourcePath`), not the extension `.kt`.
 */

import type { CallContext, SymbolDefinition } from "../../../../contracts/types/codegraph.js";
import { isJvmSourcePath, symbolLookupOptionsFor, type CallRoleSymbolLookupOptions } from "../../kernel/index.js";
import { capability } from "../capability.js";

/** Which symbol kinds each part of a Kotlin call can name; no role is a type lookup. */
const KOTLIN_SYMBOL_KIND_ROLES = capability.codegraph.symbolKindRoles;

/** Exact-id lookup (`Repo#save`, `Repo.of`, a top-level `run`) over JVM definitions only. */
export function lookupKotlinSymbols(
  ctx: CallContext,
  symbolId: string,
  options?: Pick<CallRoleSymbolLookupOptions, "role">,
): SymbolDefinition[] {
  return ctx.symbolTable
    .lookup(symbolId, symbolLookupOptionsFor(KOTLIN_SYMBOL_KIND_ROLES, options))
    .filter((def) => isJvmSourcePath(def.relPath));
}

/** Short-name lookup over JVM definitions only. */
export function lookupKotlinSymbolsByShortName(
  ctx: CallContext,
  name: string,
  options?: CallRoleSymbolLookupOptions,
): SymbolDefinition[] {
  return ctx.symbolTable
    .lookupByShortName(name, symbolLookupOptionsFor(KOTLIN_SYMBOL_KIND_ROLES, options))
    .filter((def) => isJvmSourcePath(def.relPath));
}
