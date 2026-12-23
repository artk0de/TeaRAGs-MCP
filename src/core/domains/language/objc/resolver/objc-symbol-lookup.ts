/**
 * The Objective-C resolver's ONLY way into the symbol table
 * (`.claude/rules/resolver-architecture.md` §2, bd tea-rags-mcp-329tb).
 *
 * The table is one polyglot index with no `language` field, so an unfiltered
 * lookup binds an Objective-C call to any language's namesake.
 *
 * Swift is NOT kept, though the two share iOS projects. Objective-C reaches
 * Swift only by a message send to an `@objc` class, whose receiver no pass
 * types today; a bare call here is a C function call, and Swift exports no
 * function to that syntax. A pass that types such a receiver should widen this
 * filter with it. `.h` files declare no codegraph symbols, so there is none to
 * keep.
 */

import type { CallContext, SymbolDefinition } from "../../../../contracts/types/codegraph.js";
import { symbolLookupOptionsFor, type CallRoleSymbolLookupOptions } from "../../kernel/index.js";
import { capability } from "../capability.js";

const OBJC_SOURCE_EXTENSIONS: readonly string[] = [".m", ".mm"];

/** Whether a symbol-table `relPath` is an Objective-C or Objective-C++ source file. */
function isObjcSourcePath(relPath: string): boolean {
  return OBJC_SOURCE_EXTENSIONS.some((extension) => relPath.endsWith(extension));
}

/** Which symbol kinds each part of a Objective-C call can name; no role is a type lookup. */
const OBJC_SYMBOL_KIND_ROLES = capability.codegraph.symbolKindRoles;

/** Exact-id lookup (`Widget#layout`) over Objective-C definitions only. */
export function lookupObjcSymbols(
  ctx: CallContext,
  symbolId: string,
  options?: Pick<CallRoleSymbolLookupOptions, "role">,
): SymbolDefinition[] {
  return ctx.symbolTable
    .lookup(symbolId, symbolLookupOptionsFor(OBJC_SYMBOL_KIND_ROLES, options))
    .filter((def) => isObjcSourcePath(def.relPath));
}

/** Short-name lookup over Objective-C definitions only. */
export function lookupObjcSymbolsByShortName(
  ctx: CallContext,
  name: string,
  options?: CallRoleSymbolLookupOptions,
): SymbolDefinition[] {
  return ctx.symbolTable
    .lookupByShortName(name, symbolLookupOptionsFor(OBJC_SYMBOL_KIND_ROLES, options))
    .filter((def) => isObjcSourcePath(def.relPath));
}
