/**
 * The Bash resolver's ONLY way into the symbol table
 * (`.claude/rules/resolver-architecture.md` §2, bd tea-rags-mcp-329tb).
 *
 * The table is one polyglot index with no `language` field, and every command
 * a script runs is recorded as a bare call, so an unfiltered lookup binds
 * `deploy prod` to a TypeScript `deploy`. A shell runs another language's
 * program by file, never its function by name, so no foreign definition is a
 * legitimate target. The extensions are the Bash rows of `CODEGRAPH_LANGUAGES`.
 */

import type { CallContext, SymbolDefinition } from "../../../../contracts/types/codegraph.js";
import { symbolLookupOptionsFor, type CallRoleSymbolLookupOptions } from "../../kernel/index.js";
import { capability } from "../capability.js";

const BASH_SOURCE_EXTENSIONS: readonly string[] = [".sh", ".bash"];

/** Whether a symbol-table `relPath` is a Bash source file. */
function isBashSourcePath(relPath: string): boolean {
  return BASH_SOURCE_EXTENSIONS.some((extension) => relPath.endsWith(extension));
}

/** Which symbol kinds each part of a Bash call can name; no role is a type lookup. */
const BASH_SYMBOL_KIND_ROLES = capability.codegraph.symbolKindRoles;

/** Short-name lookup over Bash definitions only. */
export function lookupBashSymbolsByShortName(
  ctx: CallContext,
  name: string,
  options?: CallRoleSymbolLookupOptions,
): SymbolDefinition[] {
  return ctx.symbolTable
    .lookupByShortName(name, symbolLookupOptionsFor(BASH_SYMBOL_KIND_ROLES, options))
    .filter((def) => isBashSourcePath(def.relPath));
}
